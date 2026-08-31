import assert from 'node:assert/strict';
import test from 'node:test';
import {
    buildTemplateCommand,
    commandToRuntime,
    quoteShellArgument,
    resolvePhpRuntime,
} from '../../laravel/phpRuntime';

test('uses the platform-appropriate launcher for a bare PHP command', () => {
    assert.deepEqual(commandToRuntime('php', 'test'), {
        kind: process.platform === 'win32' ? 'template' : 'executable',
        command: 'php',
        source: 'test',
    });
});

test('runs Windows command wrappers through the shell', () => {
    assert.deepEqual(commandToRuntime('C:\\tools\\php.bat', 'test'), {
        kind: 'template',
        command: 'C:\\tools\\php.bat',
        source: 'test',
    });
});

test('replaces the Laravel-style code placeholder', () => {
    const runtime = { kind: 'template' as const, command: 'docker exec app php {code}', source: 'test' };
    const command = buildTemplateCommand(runtime, '/workspace/artisan', ['sheath:lint', '--format=json']);
    assert.equal(
        command,
        process.platform === 'win32'
            ? 'docker exec app php "/workspace/artisan" "sheath:lint" "--format=json"'
            : "docker exec app php '/workspace/artisan' 'sheath:lint' '--format=json'",
    );
});

test('does not append a trailing separator when a template command has no arguments', () => {
    const runtime = { kind: 'template' as const, command: 'php', source: 'test' };

    assert.equal(
        buildTemplateCommand(runtime, '/workspace/artisan', []),
        process.platform === 'win32' ? 'php "/workspace/artisan"' : "php '/workspace/artisan'",
    );
});

test('refuses percent signs in shell arguments on Windows instead of mis-executing', () => {
    const runtime = { kind: 'template' as const, command: 'php', source: 'test' };
    if (process.platform === 'win32') {
        assert.throws(() => quoteShellArgument('%USERPROFILE%'), /sheath\.phpCommand/);
        assert.throws(
            () => buildTemplateCommand(runtime, 'C:\\Users\\%name%\\project\\artisan', ['sheath:lint']),
            /percent signs/,
        );
    } else {
        assert.equal(quoteShellArgument('%USERPROFILE%'), "'%USERPROFILE%'");
        assert.equal(
            buildTemplateCommand(runtime, '/srv/%odd%/artisan', ['sheath:lint']),
            "php '/srv/%odd%/artisan' 'sheath:lint'",
        );
    }
});

test('quotes percent-free arguments on every platform', () => {
    assert.equal(
        quoteShellArgument('/workspace/artisan'),
        process.platform === 'win32' ? '"/workspace/artisan"' : "'/workspace/artisan'",
    );
});

test('quotes embedded shell delimiters', () => {
    assert.equal(quoteShellArgument('a"b'), process.platform === 'win32' ? '"a""b"' : "'a\"b'");
    assert.equal(quoteShellArgument("a'b"), process.platform === 'win32' ? '"a\'b"' : "'a'\\''b'");
});

test('prefers an explicit Sheath command without probing the environment', async () => {
    let detections = 0;
    const runtime = await resolvePhpRuntime(
        '/workspace',
        'docker exec app php {code}',
        {
            get: <T>(_key: string, fallback: T): T => fallback,
        },
        async () => {
            detections++;
            return '/usr/local/bin/php';
        },
    );

    assert.deepEqual(runtime, {
        kind: 'template',
        command: 'docker exec app php {code}',
        source: 'Sheath setting',
    });
    assert.equal(detections, 0);
});

test('honors the Laravel PHP command before automatic detection', async () => {
    let detections = 0;
    const runtime = await resolvePhpRuntime(
        '/workspace',
        '',
        {
            get: <T>(key: string, fallback: T): T => (key === 'phpCommand' ? 'sail php {code}' : fallback) as T,
        },
        async () => {
            detections++;
            return '/usr/local/bin/php';
        },
    );

    assert.deepEqual(runtime, {
        kind: 'template',
        command: 'sail php {code}',
        source: 'Laravel.phpCommand',
    });
    assert.equal(detections, 0);
});

test('resolves PHP with an asynchronous detection runner', async () => {
    const calls: string[] = [];
    const runtime = await resolvePhpRuntime(
        '/workspace',
        '',
        {
            get: <T>(key: string, fallback: T): T => (key === 'phpEnvironment' ? 'local' : fallback) as T,
        },
        async (executable, args) => {
            calls.push([executable, ...args].join(' '));
            return '/usr/local/bin/php';
        },
    );

    assert.deepEqual(runtime, {
        kind: 'executable',
        command: '/usr/local/bin/php',
        source: 'system PHP',
    });
    assert.deepEqual(calls, ['php -r echo PHP_BINARY;']);
});
