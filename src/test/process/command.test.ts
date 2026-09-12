import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { SheathProcessCancelledError, startSheathProcess } from '../../process/command';
import { SheathUnavailableError } from '../../process/unavailable';

function fixture(t: test.TestContext, source: string): { root: string; artisan: string } {
    const root = mkdtempSync(path.join(tmpdir(), 'sheath-vscode-'));
    const artisan = path.join(root, 'artisan.js');
    writeFileSync(artisan, source, 'utf8');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return { root, artisan };
}

const runtime = { kind: 'executable' as const, command: process.execPath, source: 'test Node runtime' };

for (const stream of ['stdout', 'stderr']) {
    test(`classifies missing Sheath on ${stream} before parsing a scan report`, async (t) => {
        const { root, artisan } = fixture(
            t,
            `process.${stream}.write('\\n  ERROR  There are no commands defined in the "sheath" namespace.\\n'); process.exitCode = 1;`,
        );
        const running = startSheathProcess({
            runtime,
            artisan,
            args: ['sheath:lint'],
            cwd: root,
            timeoutMilliseconds: 5000,
        });
        await assert.rejects(running.result, SheathUnavailableError);
    });
}

test('still rejects unrelated non-JSON startup failures', async (t) => {
    const { root, artisan } = fixture(t, `console.log('ERROR Database connection failed'); process.exitCode = 1;`);
    const running = startSheathProcess({
        runtime,
        artisan,
        args: ['sheath:lint'],
        cwd: root,
        timeoutMilliseconds: 5000,
    });
    await assert.rejects(
        running.result,
        (error: unknown) => error instanceof Error && !(error instanceof SheathUnavailableError),
    );
});

test('passes stdin, accepts diagnostic exit code 1, and parses JSON', async (t) => {
    const { root, artisan } = fixture(
        t,
        `
let source = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => source += chunk);
process.stdin.on('end', () => {
  console.log(JSON.stringify({schemaVersion:1,results:[{filePath:'resources/views/test.blade.php',violations:[{ruleId:'test',message:source,severity:'error',filePath:'resources/views/test.blade.php',line:1,column:1,endLine:1,endColumn:2}]}]}));
  process.exitCode = 1;
});
`,
    );
    const running = startSheathProcess({
        runtime,
        artisan,
        args: ['sheath:lint'],
        cwd: root,
        stdin: '<p>',
        timeoutMilliseconds: 5000,
    });

    const report = await running.result;
    assert.deepEqual(
        report.results.map((result) => [result.filePath, result.violations.map((violation) => violation.message)]),
        [['resources/views/test.blade.php', ['<p>']]],
    );
});

test('rejects unexpected exit codes even when stdout contains JSON', async (t) => {
    const { root, artisan } = fixture(
        t,
        `process.stdout.write(JSON.stringify({schemaVersion:1,results:[]})); process.exit(2);`,
    );
    const running = startSheathProcess({
        runtime,
        artisan,
        args: [],
        cwd: root,
        timeoutMilliseconds: 5000,
    });
    await assert.rejects(running.result, /exited with code 2/);
});

test('times out and terminates an unresponsive process', async (t) => {
    const { root, artisan } = fixture(t, `setInterval(() => {}, 1000);`);
    const running = startSheathProcess({ runtime, artisan, args: [], cwd: root, timeoutMilliseconds: 100 });

    await assert.rejects(running.result, /timed out/);
    if (running.child.exitCode === null && running.child.signalCode === null) {
        await new Promise<void>((resolve) => running.child.once('close', () => resolve()));
    }
    assert.ok(
        running.child.exitCode !== null || running.child.signalCode !== null,
        'The timed-out child process did not exit.',
    );
});

test('cancels explicitly', async (t) => {
    const waiting = fixture(t, `setInterval(() => {}, 1000);`);
    const cancelled = startSheathProcess({
        runtime,
        artisan: waiting.artisan,
        args: [],
        cwd: waiting.root,
        timeoutMilliseconds: 5000,
    });
    cancelled.cancel();
    await assert.rejects(cancelled.result, SheathProcessCancelledError);
});

test('bounds captured output', async (t) => {
    const noisy = fixture(t, `console.log('x'.repeat(2048));`);
    const bounded = startSheathProcess({
        runtime,
        artisan: noisy.artisan,
        args: [],
        cwd: noisy.root,
        timeoutMilliseconds: 5000,
        maximumOutputBytes: 128,
    });
    await assert.rejects(bounded.result, /output limit/);
});
