import * as path from 'node:path';
import type * as vscode from 'vscode';
import { getProjectConfiguration } from '../laravel/configuration';
import type { LaravelProject } from '../laravel/project';
import { LatestRunQueue } from '../linting/queue';
import { buildTemplateCommand, resolvePhpRuntime, type PhpRuntime } from '../laravel/phpRuntime';
import type { SheathReport } from '../protocol/report';
import { SheathProcessCancelledError, startSheathProcess, type RunningSheathProcess } from '../process/command';
import { SheathEditorProcess, SheathEditorRequestError } from '../process/editor';
import type { ProjectFailureTracker } from './failureTracker';
import { SheathUnavailableError } from '../process/unavailable';

interface SheathRunBaseOptions {
    project: LaravelProject;
    key: string;
    force?: boolean;
}

export type SheathRunOptions = SheathRunBaseOptions &
    ({ mode: 'editor'; filePath: string; source: string } | { mode: 'command'; args: string[]; stdin?: string });

export class SheathRunner {
    private readonly processes = new Map<string, RunningSheathProcess>();
    private readonly queue = new LatestRunQueue();
    private readonly runtimeCache = new Map<string, Promise<PhpRuntime>>();
    private readonly editorProcesses = new Map<string, SheathEditorProcess>();
    private readonly unavailableProjects = new Set<string>();
    private availabilityGeneration = 0;
    private disposed = false;

    constructor(
        private readonly output: vscode.LogOutputChannel,
        private readonly failures: ProjectFailureTracker,
    ) {}

    run(options: SheathRunOptions): Promise<SheathReport | undefined> {
        const version = this.cancel(options.key);
        const group = `${options.mode}:${options.project.root}`;
        return this.queue.enqueue(group, options.key, version, async () => {
            if (this.disposed || !this.queue.isCurrent(options.key, version)) {
                return undefined;
            }
            if (this.unavailableProjects.has(options.project.root)) {
                return undefined;
            }
            if (!options.force && this.failures.isBackedOff(options.project.root)) {
                this.output.debug(
                    `Skipping Sheath for ${path.basename(options.project.root)} during the failure backoff.`,
                );
                return undefined;
            }
            const availabilityGeneration = this.availabilityGeneration;
            try {
                return await this.execute(options, version);
            } catch (error) {
                if (error instanceof SheathUnavailableError) {
                    // An installation/configuration change may have happened while Artisan was starting.
                    if (availabilityGeneration !== this.availabilityGeneration) {
                        return undefined;
                    }
                    this.unavailableProjects.add(options.project.root);
                    this.output.debug(
                        `Sheath is unavailable in ${options.project.root}; skipping lint requests until PHP or Composer files change.`,
                    );
                    return undefined;
                }
                throw error;
            }
        });
    }

    cancel(key: string): number {
        const version = this.queue.invalidate(key);
        const running = this.processes.get(key);
        if (running) {
            this.processes.delete(key);
            running.cancel();
        }
        return version;
    }

    reset(): void {
        this.availabilityGeneration++;
        this.queue.invalidateAll();
        for (const process of this.processes.values()) {
            process.cancel();
        }
        this.processes.clear();
        for (const editor of this.editorProcesses.values()) {
            editor.dispose();
        }
        this.editorProcesses.clear();
        this.runtimeCache.clear();
        this.unavailableProjects.clear();
    }

    invalidateEditor(root: string): void {
        this.availabilityGeneration++;
        this.unavailableProjects.delete(root);
        this.removeEditor(root);
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.reset();
    }

    private async execute(options: SheathRunOptions, version: number): Promise<SheathReport | undefined> {
        const runtime = await this.runtimeFor(options.project);
        if (this.disposed || !this.queue.isCurrent(options.key, version)) {
            return undefined;
        }

        const configuration = getProjectConfiguration(options.project.folder).sheath;
        if (options.mode === 'editor') {
            const editor = this.editorFor(options.project, runtime, configuration.timeoutMilliseconds);
            try {
                const report = await editor.lint(options.filePath, options.source);
                return this.queue.isCurrent(options.key, version) ? report : undefined;
            } catch (error) {
                const wasInvalidated = this.editorProcesses.get(options.project.root) !== editor;
                if (wasInvalidated) {
                    return undefined;
                }
                if (error instanceof SheathEditorRequestError) {
                    throw error;
                }
                this.removeEditor(options.project.root);
                throw error;
            }
        }

        const running = startSheathProcess({
            runtime,
            artisan: options.project.artisan,
            args: options.args,
            cwd: options.project.root,
            stdin: options.stdin,
            timeoutMilliseconds: configuration.timeoutMilliseconds,
            onStderr: (value) => this.output.debug(value),
        });
        this.processes.set(options.key, running);
        this.output.debug(
            `Running with ${runtime.source}: ${displayInvocation(runtime, options.project.artisan, options.args)}`,
        );
        try {
            return await running.result;
        } catch (error) {
            if (error instanceof SheathProcessCancelledError) {
                return undefined;
            }
            throw error;
        } finally {
            if (this.processes.get(options.key) === running) {
                this.processes.delete(options.key);
            }
        }
    }

    private editorFor(project: LaravelProject, runtime: PhpRuntime, timeoutMilliseconds: number): SheathEditorProcess {
        let editor = this.editorProcesses.get(project.root);
        if (!editor) {
            editor = new SheathEditorProcess({
                runtime,
                artisan: project.artisan,
                cwd: project.root,
                timeoutMilliseconds,
                onStderr: (value) => value && this.output.debug(value),
            });
            this.editorProcesses.set(project.root, editor);
        }
        return editor;
    }

    private removeEditor(root: string): void {
        const editor = this.editorProcesses.get(root);
        if (editor) {
            this.editorProcesses.delete(root);
            editor.dispose();
        }
    }

    private runtimeFor(project: LaravelProject): Promise<PhpRuntime> {
        let runtime = this.runtimeCache.get(project.root);
        if (!runtime) {
            const configuration = getProjectConfiguration(project.folder);
            runtime = resolvePhpRuntime(project.root, configuration.sheath.phpCommand, configuration.laravel);
            this.runtimeCache.set(project.root, runtime);
            void runtime.catch(() => {
                if (this.runtimeCache.get(project.root) === runtime) {
                    this.runtimeCache.delete(project.root);
                }
            });
        }
        return runtime;
    }
}

function displayInvocation(runtime: PhpRuntime, artisan: string, args: string[]): string {
    return runtime.kind === 'executable'
        ? [runtime.command, artisan, ...args].join(' ')
        : buildTemplateCommand(runtime, artisan, args);
}
