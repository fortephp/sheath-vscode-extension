import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { SheathEditorProcess, SheathEditorProtocolError, SheathEditorRequestError } from '../../process/editor';
import { SheathUnavailableError } from '../../process/unavailable';

const runtime = { kind: 'executable' as const, command: process.execPath, source: 'test Node runtime' };

const editorFixtureSource = `
const readline = require('node:readline');
console.log(JSON.stringify({type:'ready',protocolVersion:1,reportSchemaVersion:1}));
const input = readline.createInterface({input:process.stdin});
input.on('line', line => {
  const request = JSON.parse(line);
  if (request.type === 'shutdown') process.exit(0);
  if (request.source === 'error') {
    console.log(JSON.stringify({type:'error',id:request.id,message:'request failed'}));
    return;
  }
  console.log(JSON.stringify({type:'result',id:request.id,report:{schemaVersion:1,results:[{
    filePath:request.filePath,
    violations:[{ruleId:'test',message:request.source,severity:'warning',filePath:request.filePath,line:1,column:1,endLine:1,endColumn:2}]
  }]}}));
});
`;

function fixture(source = editorFixtureSource): { root: string; artisan: string } {
    const root = mkdtempSync(path.join(tmpdir(), 'sheath-vscode-editor-'));
    const artisan = path.join(root, 'artisan.js');
    writeFileSync(artisan, source, 'utf8');
    return { root, artisan };
}

function cleanUp(t: test.TestContext, editor: SheathEditorProcess, root: string): void {
    t.after(async () => {
        const closed =
            editor.child.exitCode === null && editor.child.signalCode === null
                ? once(editor.child, 'close')
                : undefined;
        editor.dispose();
        if (closed) {
            await closed;
        }
        rmSync(root, { recursive: true, force: true });
    });
}

for (const stream of ['stdout', 'stderr']) {
    for (const newline of ['', '\n']) {
        test(`classifies missing editor on ${stream} with ${newline ? 'a newline' : 'EOF'}`, async (t) => {
            const message = `\n  ERROR  Command "sheath:editor" is not defined.${newline}`;
            const { root, artisan } = fixture(
                `process.${stream}.write(${JSON.stringify(message)}); process.exitCode = 1;`,
            );
            const editor = new SheathEditorProcess({ runtime, artisan, cwd: root, timeoutMilliseconds: 5000 });
            cleanUp(t, editor, root);
            await assert.rejects(editor.lint('view.blade.php', ''), SheathUnavailableError);
        });
    }
}

test('still reports unrelated non-JSON editor startup errors', async (t) => {
    const { root, artisan } = fixture(`console.log('ERROR Database connection failed'); process.exitCode = 1;`);
    const editor = new SheathEditorProcess({ runtime, artisan, cwd: root, timeoutMilliseconds: 5000 });
    cleanUp(t, editor, root);
    await assert.rejects(editor.ready, SheathEditorProtocolError);
});

test('reuses one editor process for multiple lint requests', async (t) => {
    const { root, artisan } = fixture();
    const editor = new SheathEditorProcess({ runtime, artisan, cwd: root, timeoutMilliseconds: 5000 });
    cleanUp(t, editor, root);

    const first = await editor.lint('resources/views/first.blade.php', 'first source');
    const second = await editor.lint('resources/views/second.blade.php', 'second source');

    assert.deepEqual(
        first.results.map((result) => [result.filePath, result.violations.map((violation) => violation.message)]),
        [['resources/views/first.blade.php', ['first source']]],
    );
    assert.deepEqual(
        second.results.map((result) => [result.filePath, result.violations.map((violation) => violation.message)]),
        [['resources/views/second.blade.php', ['second source']]],
    );
    assert.equal(editor.child.exitCode, null);
});

test('survives stdin stream errors without crashing the host process', async (t) => {
    const { root, artisan } = fixture();
    const editor = new SheathEditorProcess({ runtime, artisan, cwd: root, timeoutMilliseconds: 2000 });
    cleanUp(t, editor, root);

    await editor.lint('resources/views/first.blade.php', 'first source');
    editor.child.stdin.destroy(new Error('write EPIPE'));

    await assert.rejects(editor.lint('resources/views/second.blade.php', 'second source'), SheathEditorProtocolError);
});

test('surfaces request errors without terminating the editor', async (t) => {
    const { root, artisan } = fixture();
    const editor = new SheathEditorProcess({ runtime, artisan, cwd: root, timeoutMilliseconds: 5000 });
    cleanUp(t, editor, root);

    await assert.rejects(editor.lint('resources/views/error.blade.php', 'error'), SheathEditorRequestError);
    const report = await editor.lint('resources/views/valid.blade.php', 'valid');

    assert.equal(report.results[0].violations[0].message, 'valid');
});

test('rejects incompatible editor protocol versions', async (t) => {
    const { root, artisan } = fixture(`
console.log(JSON.stringify({type:'ready',protocolVersion:2,reportSchemaVersion:1}));
setInterval(() => {}, 1000);
`);
    const editor = new SheathEditorProcess({ runtime, artisan, cwd: root, timeoutMilliseconds: 5000 });
    cleanUp(t, editor, root);

    await assert.rejects(editor.ready, (error: unknown) => {
        assert.ok(error instanceof SheathEditorProtocolError);
        assert.match(error.message, /unsupported protocol version/);
        return true;
    });
});

test('bounds editor protocol messages', async (t) => {
    const { root, artisan } = fixture(`
process.stdout.write(' '.repeat(1024) + '\\n');
setInterval(() => {}, 1000);
`);
    const editor = new SheathEditorProcess({
        runtime,
        artisan,
        cwd: root,
        timeoutMilliseconds: 5000,
        maximumMessageBytes: 128,
    });
    cleanUp(t, editor, root);

    await assert.rejects(editor.ready, (error: unknown) => {
        assert.ok(error instanceof SheathEditorProtocolError);
        assert.match(error.message, /message limit/);
        return true;
    });
});
