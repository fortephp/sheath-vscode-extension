import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProjectScanArgs, shouldRestartEditorForSavedFile } from '../../linting/policy';

test('restarts persistent sessions only for project runtime files', () => {
    assert.equal(shouldRestartEditorForSavedFile('resources/views/page.blade.php'), false);
    assert.equal(shouldRestartEditorForSavedFile('app/Providers/AppServiceProvider.php'), true);
    assert.equal(shouldRestartEditorForSavedFile('composer.json'), true);
    assert.equal(shouldRestartEditorForSavedFile('composer.lock'), true);
    assert.equal(shouldRestartEditorForSavedFile('README.md'), false);
});

test('progressively enables parallel project scans', () => {
    assert.deepEqual(buildProjectScanArgs('C:/cache/sheath.json', 8), [
        'sheath:lint',
        '--format=json',
        '--cache',
        '--cache-location=C:/cache/sheath.json',
        '--parallel-if-available',
        '--processes=8',
    ]);
    assert.deepEqual(buildProjectScanArgs('C:/cache/sheath.json', 1), [
        'sheath:lint',
        '--format=json',
        '--cache',
        '--cache-location=C:/cache/sheath.json',
    ]);
});
