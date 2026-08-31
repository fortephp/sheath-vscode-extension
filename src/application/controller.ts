import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DiagnosticPublisher } from '../diagnostics/publisher';
import type { SheathFileResult } from '../protocol/report';
import { getProjectConfiguration, isRelevantConfigurationChange } from '../laravel/configuration';
import { findLaravelProject, isBladeDocument, projectAtWorkspaceRoot, type LaravelProject } from '../laravel/project';
import { areSamePaths, resolveExistingBladeResultPath } from '../laravel/paths';
import { KeyedDebouncer } from '../linting/debounce';
import { buildProjectScanArgs, shouldRestartEditorForSavedFile } from '../linting/policy';
import { ProjectFailureTracker } from './failureTracker';
import { SheathRunner } from './runner';

export class SheathController implements vscode.Disposable {
    private readonly output = vscode.window.createOutputChannel('Sheath', { log: true });
    private readonly diagnostics = new DiagnosticPublisher(this.output);
    private readonly failures = new ProjectFailureTracker(this.output);
    private readonly runner = new SheathRunner(this.output, this.failures);
    private readonly disposables: vscode.Disposable[];
    private readonly timers = new Map<string, NodeJS.Timeout>();
    private readonly editorInvalidations = new KeyedDebouncer(500, (root) => this.runner.invalidateEditor(root));
    private started = false;
    private disposed = false;
    private refreshGeneration = 0;

    constructor(private readonly context: vscode.ExtensionContext) {
        const runtimeFileWatchers = [
            vscode.workspace.createFileSystemWatcher('**/*.php'),
            vscode.workspace.createFileSystemWatcher('**/composer.{json,lock}'),
        ];
        this.disposables = [
            ...runtimeFileWatchers,
            ...runtimeFileWatchers.flatMap((watcher) => [
                watcher.onDidCreate((uri) => this.onRuntimeFileChanged(uri)),
                watcher.onDidChange((uri) => this.onRuntimeFileChanged(uri)),
                watcher.onDidDelete((uri) => this.onRuntimeFileChanged(uri)),
            ]),
            this.diagnostics,
            this.output,
            vscode.workspace.onDidOpenTextDocument((document) => this.scheduleDocument(document, 0)),
            vscode.workspace.onDidCloseTextDocument((document) => this.onDocumentClosed(document)),
            vscode.workspace.onDidChangeTextDocument((event) => this.onDocumentChanged(event.document)),
            vscode.workspace.onDidSaveTextDocument((document) => this.onDocumentSaved(document)),
            vscode.workspace.onDidDeleteFiles((event) => event.files.forEach((uri) => this.diagnostics.delete(uri))),
            vscode.workspace.onDidChangeConfiguration((event) => this.onConfigurationChanged(event)),
            vscode.workspace.onDidChangeWorkspaceFolders(() => this.onWorkspaceFoldersChanged()),
            vscode.workspace.onDidGrantWorkspaceTrust(() => this.start()),
            vscode.commands.registerCommand('sheath.lintFile', () => this.lintActiveFile()),
            vscode.commands.registerCommand('sheath.lintWorkspace', () => this.lintSelectedWorkspace()),
            vscode.commands.registerCommand('sheath.showOutput', () => this.output.show(true)),
        ];
    }

    start(): void {
        if (this.started || this.disposed || !vscode.workspace.isTrusted) {
            return;
        }
        this.started = true;
        this.refreshDiagnostics();
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.clearTimers();
        this.editorInvalidations.dispose();
        this.runner.dispose();
        this.failures.reset();
        vscode.Disposable.from(...this.disposables).dispose();
    }

    private onDocumentChanged(document: vscode.TextDocument): void {
        const project = this.configuredProjectFor(document);
        if (!project) {
            return;
        }
        const settings = getProjectConfiguration(project.folder).sheath;
        if (settings.lintOnChange) {
            this.scheduleDocument(document, settings.debounceMilliseconds);
        }
    }

    private onDocumentSaved(document: vscode.TextDocument): void {
        const project = this.configuredProjectFor(document);
        if (project && getProjectConfiguration(project.folder).sheath.lintOnSave) {
            this.scheduleDocument(document, 0);
            return;
        }

        const laravelProject = findLaravelProject(document.uri);
        if (laravelProject && document.uri.scheme === 'file' && shouldRestartEditorForSavedFile(document.fileName)) {
            this.runner.invalidateEditor(laravelProject.root);
        }
    }

    private onDocumentClosed(document: vscode.TextDocument): void {
        const key = document.uri.toString();
        const timer = this.timers.get(key);
        if (timer) {
            clearTimeout(timer);
            this.timers.delete(key);
        }
        this.runner.cancel(key);

        const project = this.configuredProjectFor(document);
        if (!project) {
            return;
        }
        void fs.readFile(document.uri.fsPath, 'utf8').then(
            (source) => {
                const reopened = vscode.workspace.textDocuments.some((candidate) => candidate.uri.toString() === key);
                if (
                    !this.disposed &&
                    vscode.workspace.isTrusted &&
                    !reopened &&
                    getProjectConfiguration(project.folder).sheath.enabled
                ) {
                    void this.lintSource(document.uri, source, project);
                }
            },
            () => this.diagnostics.delete(document.uri),
        );
    }

    private onConfigurationChanged(event: vscode.ConfigurationChangeEvent): void {
        if (!isRelevantConfigurationChange(event)) {
            return;
        }
        this.resetExecution();
        const affectedFolders = (vscode.workspace.workspaceFolders ?? []).filter((folder) =>
            isRelevantConfigurationChange(event, folder.uri),
        );
        if (affectedFolders.length === 0) {
            this.diagnostics.clear();
        } else {
            this.diagnostics.clearProjectsWithin(affectedFolders.map((folder) => path.resolve(folder.uri.fsPath)));
        }
        this.refreshDiagnostics();
    }

    private onRuntimeFileChanged(uri: vscode.Uri): void {
        if (uri.scheme !== 'file' || !shouldRestartEditorForSavedFile(uri.fsPath)) {
            return;
        }
        const project = findLaravelProject(uri);
        if (project) {
            this.editorInvalidations.schedule(project.root);
        }
    }

    private onWorkspaceFoldersChanged(): void {
        this.resetExecution();
        const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((folder) =>
            path.resolve(folder.uri.fsPath),
        );
        this.diagnostics.removeProjectsOutside(workspaceRoots);
        this.refreshDiagnostics();
    }

    private refreshDiagnostics(): void {
        if (!vscode.workspace.isTrusted || this.disposed) {
            return;
        }
        const generation = ++this.refreshGeneration;
        const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
        const documents = vscode.workspace.textDocuments
            .filter((document) => this.configuredProjectFor(document) !== undefined)
            .sort((left, right) => {
                const activeDifference =
                    Number(right.uri.toString() === activeUri) - Number(left.uri.toString() === activeUri);
                if (activeDifference !== 0) {
                    return activeDifference;
                }
                return Number(right.isDirty) - Number(left.isDirty);
            });

        void Promise.all(
            documents.map((document) => {
                const project = this.configuredProjectFor(document);
                return project ? this.lintDocument(document, project) : Promise.resolve();
            }),
        ).then(async () => {
            if (this.disposed || generation !== this.refreshGeneration) {
                return;
            }
            const projects = this.workspaceProjects().filter((project) => {
                const settings = getProjectConfiguration(project.folder).sheath;
                return settings.enabled && settings.runOnStartup;
            });
            await Promise.all(projects.map((project) => this.lintProject(project)));
        });
    }

    private configuredProjectFor(document: vscode.TextDocument): LaravelProject | undefined {
        if (!vscode.workspace.isTrusted || !isBladeDocument(document)) {
            return undefined;
        }
        const project = findLaravelProject(document.uri);
        return project && getProjectConfiguration(project.folder).sheath.enabled ? project : undefined;
    }

    private scheduleDocument(document: vscode.TextDocument, delay: number): void {
        const project = this.configuredProjectFor(document);
        if (!project) {
            return;
        }

        const key = document.uri.toString();
        this.runner.cancel(key);
        const previous = this.timers.get(key);
        if (previous) {
            clearTimeout(previous);
        }
        this.timers.set(
            key,
            setTimeout(() => {
                this.timers.delete(key);
                void this.lintDocument(document, project);
            }, delay),
        );
    }

    private async lintDocument(document: vscode.TextDocument, project: LaravelProject, force = false): Promise<void> {
        return this.lintSource(document.uri, document.getText(), project, force);
    }

    private async lintSource(uri: vscode.Uri, source: string, project: LaravelProject, force = false): Promise<void> {
        const relativeFile = path.relative(project.root, uri.fsPath).replaceAll(path.sep, '/');
        try {
            const report = await this.runner.run({
                project,
                key: uri.toString(),
                mode: 'editor',
                filePath: relativeFile,
                source,
                force,
            });
            if (!report) {
                return;
            }

            let result: SheathFileResult | undefined;
            for (const item of report.results) {
                const resultPath = await resolveExistingBladeResultPath(project.root, item.filePath);
                if (resultPath !== undefined && areSamePaths(resultPath, uri.fsPath)) {
                    result = item;
                    break;
                }
            }
            if (!result && report.results.length > 0) {
                throw new Error(`Sheath returned diagnostics for a different file while linting ${relativeFile}.`);
            }
            const openDocument = vscode.workspace.textDocuments.find(
                (candidate) => candidate.uri.toString() === uri.toString(),
            );
            if (openDocument && openDocument.getText() !== source) {
                return;
            }
            this.diagnostics.publishDocument(project.root, uri, result?.violations ?? [], source);
            this.failures.success(project.root);
        } catch (error) {
            this.failures.failure(project, `Could not lint ${relativeFile}`, error);
        }
    }

    private async lintProject(project: LaravelProject, force = false): Promise<void> {
        try {
            const settings = getProjectConfiguration(project.folder).sheath;
            const args = buildProjectScanArgs(await this.projectCachePath(project), settings.projectScanProcesses);
            const report = await this.runner.run({
                project,
                key: `project:${project.root}`,
                mode: 'command',
                args,
                force,
            });
            if (!report) {
                return;
            }
            await this.diagnostics.publishProject(project.root, report.results);
            this.failures.success(project.root);
        } catch (error) {
            this.failures.failure(project, `Could not lint ${project.root}`, error);
        }
    }

    private async projectCachePath(project: LaravelProject): Promise<string> {
        const cacheDirectory = path.join(this.context.globalStorageUri.fsPath, 'lint-cache');
        await fs.mkdir(cacheDirectory, { recursive: true });
        const normalizedRoot = process.platform === 'win32' ? project.root.toLowerCase() : project.root;
        const key = createHash('sha256').update(normalizedRoot).digest('hex').slice(0, 24);
        return path.join(cacheDirectory, `${key}.json`);
    }

    private async lintActiveFile(): Promise<void> {
        if (!vscode.workspace.isTrusted) {
            void vscode.window.showWarningMessage('Trust this workspace before running Sheath.');
            return;
        }
        const document = vscode.window.activeTextEditor?.document;
        if (!document || !isBladeDocument(document)) {
            void vscode.window.showInformationMessage('Open a Blade file to lint it with Sheath.');
            return;
        }
        const project = findLaravelProject(document.uri);
        if (!project) {
            void vscode.window.showWarningMessage('Sheath could not find an Artisan project for this file.');
            return;
        }
        if (!getProjectConfiguration(project.folder).sheath.enabled) {
            void vscode.window.showInformationMessage('Sheath is disabled for this workspace folder.');
            return;
        }
        await this.lintDocument(document, project, true);
    }

    private async lintSelectedWorkspace(): Promise<void> {
        if (!vscode.workspace.isTrusted) {
            void vscode.window.showWarningMessage('Trust this workspace before running Sheath.');
            return;
        }
        const workspaceProjects = this.workspaceProjects();
        if (workspaceProjects.length === 0) {
            void vscode.window.showWarningMessage('Sheath could not find an Artisan file at a workspace root.');
            return;
        }
        const projects = workspaceProjects.filter((project) => getProjectConfiguration(project.folder).sheath.enabled);
        if (projects.length === 0) {
            void vscode.window.showInformationMessage('Sheath is disabled for every Laravel workspace folder.');
            return;
        }
        const documentLints = vscode.workspace.textDocuments.flatMap((document) => {
            if (!isBladeDocument(document)) {
                return [];
            }
            const project = findLaravelProject(document.uri);
            if (!project || !projects.some((candidate) => areSamePaths(candidate.root, project.root))) {
                return [];
            }
            return [this.lintDocument(document, project, true)];
        });
        await Promise.all([...projects.map((project) => this.lintProject(project, true)), ...documentLints]);
    }

    private clearTimers(): void {
        this.refreshGeneration++;
        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }
        this.timers.clear();
    }

    private resetExecution(): void {
        this.clearTimers();
        this.runner.reset();
        this.failures.reset();
    }

    private workspaceProjects(): LaravelProject[] {
        return (vscode.workspace.workspaceFolders ?? [])
            .map(projectAtWorkspaceRoot)
            .filter((project): project is LaravelProject => project !== undefined);
    }
}
