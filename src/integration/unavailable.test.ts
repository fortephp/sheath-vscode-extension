import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectFailureTracker } from '../application/failureTracker';
import { SheathRunner } from '../application/runner';

suite('Missing Sheath', () => {
    test('does not cache a missing-command response from before an installation change', async () => {
        const folder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(folder);
        const root = mkdtempSync(path.join(tmpdir(), 'sheath-install-race-'));
        const artisan = path.join(root, 'artisan');
        const marker = path.join(root, 'started');
        const output = { debug: () => {} } as unknown as vscode.LogOutputChannel;
        const runner = new SheathRunner(output, new ProjectFailureTracker(output));
        const options = {
            project: { root, artisan, folder },
            key: root,
            mode: 'command' as const,
            args: ['sheath:lint'],
        };
        try {
            writeFileSync(
                artisan,
                `<?php
file_put_contents(__DIR__.'/started', '');
while (!file_exists(__DIR__.'/release')) { usleep(10000); }
echo 'ERROR The command "sheath:lint" does not exist.';
exit(1);
`,
            );
            const pending = runner.run(options);
            const deadline = Date.now() + 5000;
            while (!existsSync(marker) && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
            assert.ok(existsSync(marker), 'Artisan did not start.');
            runner.invalidateEditor(root);
            writeFileSync(path.join(root, 'release'), '');
            assert.equal(await pending, undefined);
            writeFileSync(artisan, `<?php echo '{"schemaVersion":1,"results":[]}';`);
            assert.equal((await runner.run(options))?.schemaVersion, 1);
        } finally {
            runner.dispose();
            rmSync(root, { recursive: true, force: true });
        }
    });

    for (const mode of ['editor', 'command'] as const) {
        test(`quietly skips subsequent requests after missing ${mode}, then recovers`, async () => {
            const folder = vscode.workspace.workspaceFolders?.[0];
            assert.ok(folder);
            const root = mkdtempSync(path.join(tmpdir(), 'sheath-unavailable-'));
            const artisan = path.join(root, 'artisan');
            const marker = path.join(root, 'runs');
            const project = { root, artisan, folder };
            const errors: string[] = [];
            const output = {
                debug: () => {},
                error: (message: string) => errors.push(message),
            } as unknown as vscode.LogOutputChannel;
            const failures = new ProjectFailureTracker(output);
            const runner = new SheathRunner(output, failures);
            const run = (selected: 'editor' | 'command', force = false) =>
                runner.run(
                    selected === 'editor'
                        ? {
                              project,
                              key: 'view.blade.php',
                              mode: selected,
                              filePath: 'view.blade.php',
                              source: '',
                              force,
                          }
                        : { project, key: root, mode: selected, args: ['sheath:lint', '--format=json'], force },
                );
            try {
                writeFileSync(
                    artisan,
                    `<?php
file_put_contents(__DIR__.'/runs', 'x', FILE_APPEND);
fwrite(STDOUT, '\n  ERROR  There are no commands defined in the "sheath" namespace.\n');
exit(1);
`,
                );
                assert.equal(await run(mode), undefined);
                for (let attempt = 0; attempt < 3; attempt++) {
                    assert.equal(await run('editor', true), undefined);
                    assert.equal(await run('command', true), undefined);
                }
                assert.equal(readFileSync(marker, 'utf8'), 'x', 'Missing Sheath was launched repeatedly.');
                assert.equal(failures.isBackedOff(root), false);
                assert.deepEqual(errors, []);

                writeFileSync(
                    artisan,
                    `<?php
file_put_contents(__DIR__.'/runs', 'x', FILE_APPEND);
echo '{"schemaVersion":1,"results":[]}';
`,
                );
                runner.invalidateEditor(root);
                assert.equal((await run('command'))?.schemaVersion, 1);
                assert.equal(readFileSync(marker, 'utf8'), 'xx');

                // Runtime/configuration resets also permit a fresh probe.
                runner.reset();
                assert.equal((await run('command'))?.schemaVersion, 1);
            } finally {
                runner.dispose();
                rmSync(root, { recursive: true, force: true });
            }
        });
    }
});
