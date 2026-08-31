import { promises as fs } from 'node:fs';
import * as vscode from 'vscode';
import { isPathInside, resolveExistingBladeResultPath } from '../laravel/paths';
import { toUtf16Column, type SheathFileResult, type SheathViolation } from '../protocol/report';

const diagnosticSource = 'Sheath';

export class DiagnosticPublisher implements vscode.Disposable {
    private readonly collection = vscode.languages.createDiagnosticCollection('sheath');
    private readonly projectUris = new Map<string, Set<string>>();

    constructor(private readonly output: vscode.LogOutputChannel) {}

    publishDocument(root: string, uri: vscode.Uri, violations: SheathViolation[], text: string): void {
        this.set(uri, violations, text);
        this.trackedUris(root).add(uri.toString());
    }

    async publishProject(root: string, results: SheathFileResult[]): Promise<void> {
        const previousUris = this.projectUris.get(root) ?? new Set<string>();
        let canonicalRoot: string;
        try {
            canonicalRoot = await fs.realpath(root);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.output.warn(`Could not resolve the Laravel project path ${root}: ${message}`);
            return;
        }
        const published = await Promise.all(
            results.map((result) => this.publishProjectResult(root, canonicalRoot, result)),
        );
        const nextUris = new Set(published.filter((uri): uri is string => uri !== undefined));

        for (const previousUri of previousUris) {
            if (nextUris.has(previousUri)) {
                continue;
            }
            const uri = vscode.Uri.parse(previousUri);
            if (findOpenDocument(uri)) {
                nextUris.add(previousUri);
                continue;
            }
            this.collection.delete(uri);
        }
        this.projectUris.set(root, nextUris);
    }

    delete(uri: vscode.Uri): void {
        this.collection.delete(uri);
        for (const uris of this.projectUris.values()) {
            uris.delete(uri.toString());
        }
    }

    removeProjectsOutside(workspaceRoots: readonly string[]): void {
        for (const [root, uris] of this.projectUris) {
            if (workspaceRoots.some((workspaceRoot) => isPathInside(workspaceRoot, root))) {
                continue;
            }
            for (const uri of uris) {
                this.collection.delete(vscode.Uri.parse(uri));
            }
            this.projectUris.delete(root);
        }
    }

    clearProjectsWithin(folderPaths: readonly string[]): void {
        for (const [root, uris] of this.projectUris) {
            if (!folderPaths.some((folderPath) => isPathInside(folderPath, root))) {
                continue;
            }
            for (const uri of uris) {
                this.collection.delete(vscode.Uri.parse(uri));
            }
            this.projectUris.delete(root);
        }
    }

    clear(): void {
        this.collection.clear();
        this.projectUris.clear();
    }

    dispose(): void {
        this.collection.dispose();
        this.projectUris.clear();
    }

    private async publishProjectResult(
        root: string,
        canonicalRoot: string,
        result: SheathFileResult,
    ): Promise<string | undefined> {
        const resultPath = await resolveExistingBladeResultPath(root, result.filePath, canonicalRoot);
        if (!resultPath) {
            this.output.warn(
                `Ignoring Sheath result outside the Laravel project or for a non-Blade file: ${result.filePath}`,
            );
            return undefined;
        }

        const uri = vscode.Uri.file(resultPath);
        if (findOpenDocument(uri)) {
            return uri.toString();
        }
        if (result.violations.length === 0) {
            this.collection.set(uri, []);
            return uri.toString();
        }

        try {
            const text = await fs.readFile(resultPath, 'utf8');
            if (findOpenDocument(uri)) {
                return uri.toString();
            }
            this.set(uri, result.violations, text);
            return uri.toString();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.output.warn(`Could not read ${result.filePath} while publishing diagnostics: ${message}`);
            return undefined;
        }
    }

    private set(uri: vscode.Uri, violations: SheathViolation[], text: string): void {
        const lines = text.split(/\r?\n/);
        this.collection.set(
            uri,
            violations.map((violation) => toDiagnostic(violation, lines)),
        );
    }

    private trackedUris(root: string): Set<string> {
        const uris = this.projectUris.get(root) ?? new Set<string>();
        this.projectUris.set(root, uris);
        return uris;
    }
}

function findOpenDocument(uri: vscode.Uri): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
}

function toDiagnostic(violation: SheathViolation, lines: string[]): vscode.Diagnostic {
    const startLine = clamp(violation.line - 1, 0, Math.max(0, lines.length - 1));
    const endLine = clamp(violation.endLine - 1, startLine, Math.max(startLine, lines.length - 1));
    const startCharacter = toUtf16Column(lines[startLine] ?? '', violation.column);
    const endCharacter = toUtf16Column(lines[endLine] ?? '', violation.endColumn);
    const range = new vscode.Range(
        startLine,
        startCharacter,
        endLine,
        Math.max(endLine === startLine ? startCharacter : 0, endCharacter),
    );
    const diagnostic = new vscode.Diagnostic(range, violation.message, diagnosticSeverity(violation.severity));
    diagnostic.source = diagnosticSource;
    diagnostic.code = violation.ruleId;
    return diagnostic;
}

function diagnosticSeverity(severity: string): vscode.DiagnosticSeverity {
    switch (severity) {
        case 'error':
            return vscode.DiagnosticSeverity.Error;
        case 'info':
            return vscode.DiagnosticSeverity.Information;
        default:
            return vscode.DiagnosticSeverity.Warning;
    }
}

function clamp(value: number, minimum: number, maximum: number): number {
    return Math.min(Math.max(value, minimum), maximum);
}
