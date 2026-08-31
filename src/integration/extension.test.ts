import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

suite('Sheath extension', () => {
    test('publishes diagnostics while a workspace scan runs in a trusted workspace', async () => {
        const extension = vscode.extensions.getExtension('stillat-llc.sheath');
        assert.ok(extension, 'The Sheath extension was not loaded into the Extension Host.');
        assert.equal(
            vscode.workspace.isTrusted,
            true,
            'The trusted-workspace integration configuration is not trusted.',
        );

        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'The integration workspace was not opened.');
        const scanMarker = path.join(folder.uri.fsPath, 'scan-started');
        const scanFinishedMarker = path.join(folder.uri.fsPath, 'scan-finished');
        const scanReleaseMarker = path.join(folder.uri.fsPath, 'scan-release');
        const editorStartCountMarker = path.join(folder.uri.fsPath, 'editor-start-count');
        const editorRestartRequestedMarker = path.join(folder.uri.fsPath, 'editor-restart-requested');
        const editorStoppedMarker = path.join(folder.uri.fsPath, 'editor-stopped');
        const composerPath = path.join(folder.uri.fsPath, 'composer.json');
        const originalComposer = existsSync(composerPath) ? readFileSync(composerPath, 'utf8') : undefined;
        removeFile(scanMarker);
        removeFile(scanFinishedMarker);
        removeFile(scanReleaseMarker);
        removeFile(editorStartCountMarker);
        removeFile(editorRestartRequestedMarker);
        removeFile(editorStoppedMarker);
        const uri = vscode.Uri.file(path.join(folder.uri.fsPath, 'resources', 'views', 'test.blade.php'));
        const document = await vscode.workspace.openTextDocument(uri);
        const originalText = document.getText();
        try {
            await vscode.window.showTextDocument(document);
            await extension.activate();
            await vscode.commands.executeCommand('sheath.lintFile');

            const diagnostics = await waitForDiagnostics(uri);
            assert.equal(diagnostics.length, 1);
            assert.equal(diagnostics[0].source, 'Sheath');
            assert.equal(diagnostics[0].code, 'integration-rule');
            assert.equal(diagnostics[0].message, 'Integration diagnostic');
            assert.deepEqual(
                [
                    diagnostics[0].range.start.line,
                    diagnostics[0].range.start.character,
                    diagnostics[0].range.end.line,
                    diagnostics[0].range.end.character,
                ],
                [0, 0, 0, 4],
            );

            await waitFor(() => readCount(editorStartCountMarker) === 1, 'the first editor process to start');
            writeFileSync(editorRestartRequestedMarker, '');
            writeFileSync(composerPath, `${originalComposer ?? '{"name":"fortephp/integration-fixture"}'}\n`);
            await waitFor(
                () => existsSync(editorStoppedMarker),
                'the editor process to restart after composer.json changed',
            );
            removeFile(editorRestartRequestedMarker);
            removeFile(editorStoppedMarker);
            await vscode.commands.executeCommand('sheath.lintFile');
            await waitFor(() => readCount(editorStartCountMarker) === 2, 'the replacement editor process to start');

            const workspaceLint = vscode.commands.executeCommand('sheath.lintWorkspace');
            await waitFor(() => existsSync(scanMarker), 'the workspace scan to start');
            const edit = new vscode.WorkspaceEdit();
            edit.insert(uri, new vscode.Position(0, 0), '\n\n\n');
            assert.equal(await vscode.workspace.applyEdit(edit), true);
            assert.equal(await document.save(), true);

            try {
                await completesWithin(
                    vscode.commands.executeCommand('sheath.lintFile'),
                    5_000,
                    'Live lint waited for the blocked workspace scan.',
                );
            } finally {
                writeFileSync(scanReleaseMarker, '');
            }

            const shiftedDiagnostics = await waitForDiagnostics(uri, 3);
            assert.deepEqual(
                [shiftedDiagnostics[0].range.start.line, shiftedDiagnostics[0].range.start.character],
                [3, 0],
            );

            await waitFor(() => existsSync(scanFinishedMarker), 'the workspace scan to finish');
            await workspaceLint;
            const finalDiagnostics = vscode.languages.getDiagnostics(uri).filter((item) => item.source === 'Sheath');
            assert.equal(finalDiagnostics.length, 1);
            assert.equal(finalDiagnostics[0].range.start.line, 3, 'The workspace scan replaced a live diagnostic.');
        } finally {
            if (document.getText() !== originalText) {
                const restore = new vscode.WorkspaceEdit();
                restore.replace(
                    uri,
                    new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length)),
                    originalText,
                );
                await vscode.workspace.applyEdit(restore);
                await document.save();
            }
            if (originalComposer === undefined) {
                removeFile(composerPath);
            } else {
                writeFileSync(composerPath, originalComposer);
            }
            removeFile(scanMarker);
            removeFile(scanFinishedMarker);
            removeFile(scanReleaseMarker);
            removeFile(editorStartCountMarker);
            removeFile(editorRestartRequestedMarker);
            removeFile(editorStoppedMarker);
        }
    });

    test('does not run explicit lint commands when Sheath is disabled', async () => {
        const extension = vscode.extensions.getExtension('stillat-llc.sheath');
        assert.ok(extension, 'The Sheath extension was not loaded into the Extension Host.');
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder, 'The integration workspace was not opened.');
        const uri = vscode.Uri.file(path.join(folder.uri.fsPath, 'resources', 'views', 'test.blade.php'));
        const document = await vscode.workspace.openTextDocument(uri);
        const configuration = vscode.workspace.getConfiguration('sheath', uri);
        const originalEnabled = configuration.inspect<boolean>('enabled')?.workspaceFolderValue;

        try {
            await vscode.window.showTextDocument(document);
            await extension.activate();
            await configuration.update('enabled', false, vscode.ConfigurationTarget.WorkspaceFolder);
            await waitFor(
                () => vscode.languages.getDiagnostics(uri).every((item) => item.source !== 'Sheath'),
                'existing Sheath diagnostics to clear after disabling the extension',
            );

            await vscode.commands.executeCommand('sheath.lintFile');
            await vscode.commands.executeCommand('sheath.lintWorkspace');

            assert.deepEqual(
                vscode.languages.getDiagnostics(uri).filter((item) => item.source === 'Sheath'),
                [],
            );
        } finally {
            await configuration.update('enabled', originalEnabled, vscode.ConfigurationTarget.WorkspaceFolder);
        }
    });
});

async function waitForDiagnostics(uri: vscode.Uri, startLine = 0): Promise<readonly vscode.Diagnostic[]> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        const diagnostics = vscode.languages.getDiagnostics(uri).filter((item) => item.source === 'Sheath');
        if (diagnostics.length > 0 && diagnostics[0].range.start.line === startLine) {
            return diagnostics;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Timed out waiting for a Sheath diagnostic.');
}

async function completesWithin<T>(operation: PromiseLike<T>, milliseconds: number, message: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
    });
    try {
        return await Promise.race([Promise.resolve(operation), timeout]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

async function waitFor(condition: () => boolean, description: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        if (condition()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for ${description}.`);
}

function removeFile(filePath: string): void {
    if (existsSync(filePath)) {
        unlinkSync(filePath);
    }
}

function readCount(filePath: string): number {
    return existsSync(filePath) ? Number(readFileSync(filePath, 'utf8')) : 0;
}
