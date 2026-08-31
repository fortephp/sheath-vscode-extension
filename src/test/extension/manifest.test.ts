import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';

const manifest = JSON.parse(readFileSync(path.resolve(__dirname, '..', '..', '..', 'package.json'), 'utf8'));

test('declares safe workspace and remote execution capabilities', () => {
    assert.deepEqual(manifest.activationEvents, ['workspaceContains:**/artisan']);
    assert.deepEqual(manifest.extensionKind, ['workspace']);
    assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
    assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
});

test('keeps launch-critical defaults and public metadata stable', () => {
    assert.equal(manifest.contributes.configuration.properties['sheath.projectScanProcesses'].default, 8);
    assert.equal(manifest.contributes.configuration.properties['sheath.timeoutMilliseconds'].default, 60_000);
    assert.equal(manifest.publisher, 'stillat-llc');
    assert.equal(manifest.repository.url, 'https://github.com/fortephp/sheath-vscode-extension.git');
    assert.equal(manifest.homepage, 'https://github.com/fortephp/sheath-vscode-extension#readme');
    assert.equal(manifest.bugs.url, 'https://github.com/fortephp/sheath-vscode-extension/issues');
});
