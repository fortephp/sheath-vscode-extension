import * as path from 'node:path';
import * as vscode from 'vscode';

const failureBackoffMilliseconds = 10_000;

export class ProjectFailureTracker {
    private readonly failedUntil = new Map<string, number>();
    private readonly notifiedProjects = new Set<string>();

    constructor(private readonly output: vscode.LogOutputChannel) {}

    isBackedOff(root: string): boolean {
        return (this.failedUntil.get(root) ?? 0) > Date.now();
    }

    success(root: string): void {
        this.failedUntil.delete(root);
        this.notifiedProjects.delete(root);
    }

    failure(project: { root: string }, prefix: string, error: unknown): void {
        this.failedUntil.set(project.root, Date.now() + failureBackoffMilliseconds);
        const message = error instanceof Error ? error.message : String(error);
        this.output.error(`${prefix}: ${message}`);
        if (this.notifiedProjects.has(project.root)) {
            return;
        }

        this.notifiedProjects.add(project.root);
        void vscode.window
            .showWarningMessage(`Sheath could not run for ${path.basename(project.root)}.`, 'Show Output')
            .then((selection) => {
                if (selection === 'Show Output') {
                    this.output.show(true);
                }
            });
    }

    reset(): void {
        this.failedUntil.clear();
        this.notifiedProjects.clear();
    }
}
