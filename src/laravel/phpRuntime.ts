import { exec, execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export type PhpRuntime =
    { kind: 'executable'; command: string; source: string } | { kind: 'template'; command: string; source: string };

export interface LaravelConfiguration {
    get<T>(section: string, defaultValue: T): T;
}

export type DetectionRunner = (executable: string, args: string[], cwd: string) => Promise<string>;

export async function resolvePhpRuntime(
    projectRoot: string,
    sheathCommand: string,
    laravel: LaravelConfiguration,
    runDetection: DetectionRunner = runDetectionCommand,
): Promise<PhpRuntime> {
    if (sheathCommand.trim()) {
        return commandToRuntime(sheathCommand.trim(), 'Sheath setting');
    }

    const laravelCommand = laravel.get('phpCommand', '').trim();
    if (laravelCommand) {
        return { kind: 'template', command: laravelCommand, source: 'Laravel.phpCommand' };
    }

    const selected = laravel.get('phpEnvironment', 'auto').toLowerCase();
    const managedCandidates: Array<[string, () => Promise<PhpRuntime | undefined>]> = [
        [
            'herd',
            () =>
                binaryFrom(
                    'herd',
                    ['which-php'],
                    projectRoot,
                    'Laravel Herd',
                    runDetection,
                    (output) => !output.includes('No usable PHP version found'),
                ),
        ],
        ['valet', () => binaryFrom('valet', ['which-php'], projectRoot, 'Laravel Valet', runDetection)],
        [
            'sail',
            () =>
                wrapperIfHealthy(
                    path.join(projectRoot, 'vendor', 'bin', 'sail'),
                    ['ps'],
                    './vendor/bin/sail php',
                    projectRoot,
                    'Laravel Sail',
                    runDetection,
                ),
        ],
        [
            'lando',
            () =>
                wrapperWithPhpBinary(
                    'lando',
                    ['php', '-r', 'echo PHP_BINARY;'],
                    'lando php',
                    projectRoot,
                    'Lando',
                    runDetection,
                ),
        ],
        [
            'ddev',
            () =>
                wrapperWithPhpBinary(
                    'ddev',
                    ['php', '-r', 'echo PHP_BINARY;'],
                    'ddev php',
                    projectRoot,
                    'DDEV',
                    runDetection,
                ),
        ],
    ];
    const localCandidate: [string, () => Promise<PhpRuntime | undefined>] = [
        'local',
        () => binaryFrom('php', ['-r', 'echo PHP_BINARY;'], projectRoot, 'system PHP', runDetection),
    ];
    // Herd's Windows CLI may wait for its desktop app even when PHP is on PATH.
    const candidates =
        process.platform === 'win32' ? [localCandidate, ...managedCandidates] : [...managedCandidates, localCandidate];

    for (const [name, detect] of candidates) {
        if (selected !== 'auto' && selected !== name) {
            continue;
        }
        const runtime = await detect();
        if (runtime) {
            return runtime;
        }
    }

    return process.platform === 'win32'
        ? { kind: 'template', command: 'php', source: 'system PATH' }
        : { kind: 'executable', command: 'php', source: 'system PATH' };
}

export function commandToRuntime(command: string, source: string): PhpRuntime {
    if (
        command.includes('{code}') ||
        (/\s/.test(command) && !fs.existsSync(command)) ||
        (process.platform === 'win32' && !fs.existsSync(command)) ||
        /\.(?:bat|cmd)$/i.test(command)
    ) {
        return { kind: 'template', command, source };
    }
    return { kind: 'executable', command, source };
}

export function buildTemplateCommand(
    runtime: Extract<PhpRuntime, { kind: 'template' }>,
    artisan: string,
    args: string[],
): string {
    const base = runtime.command.includes('{code}')
        ? runtime.command.replaceAll('{code}', quoteShellArgument(artisan))
        : `${runtime.command} ${quoteShellArgument(artisan)}`;
    return args.length > 0 ? `${base} ${args.map(quoteShellArgument).join(' ')}` : base;
}

export function quoteShellArgument(value: string): string {
    if (process.platform === 'win32') {
        if (value.includes('%')) {
            throw new Error(
                `Sheath cannot pass ${value} through the Windows shell because percent signs are expanded as environment variables. Set sheath.phpCommand to a direct PHP executable path so Sheath can run without a shell.`,
            );
        }
        return `"${value.replaceAll('"', '""')}"`;
    }
    return `'${value.replaceAll("'", "'\\''")}'`;
}

async function binaryFrom(
    executable: string,
    args: string[],
    cwd: string,
    source: string,
    runDetection: DetectionRunner,
    test: (output: string) => boolean = () => true,
): Promise<PhpRuntime | undefined> {
    try {
        const output = await runDetection(executable, args, cwd);
        if (output && test(output)) {
            return { kind: 'executable', command: output, source };
        }
    } catch {
        // Try the next environment, matching Laravel's auto-detection behavior.
    }
    return undefined;
}

async function wrapperIfHealthy(
    executable: string,
    checkArgs: string[],
    command: string,
    cwd: string,
    source: string,
    runDetection: DetectionRunner,
): Promise<PhpRuntime | undefined> {
    if (!fs.existsSync(executable)) {
        return undefined;
    }
    try {
        await runDetection(executable, checkArgs, cwd);
        return { kind: 'template', command, source };
    } catch {
        return undefined;
    }
}

async function wrapperWithPhpBinary(
    executable: string,
    checkArgs: string[],
    command: string,
    cwd: string,
    source: string,
    runDetection: DetectionRunner,
): Promise<PhpRuntime | undefined> {
    try {
        const output = await runDetection(executable, checkArgs, cwd);
        return output ? { kind: 'template', command, source } : undefined;
    } catch {
        return undefined;
    }
}

function runDetectionCommand(executable: string, args: string[], cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const options = {
            cwd,
            timeout: 5000,
            windowsHide: true,
            maxBuffer: 64 * 1024,
        };
        const complete = (error: Error | null, stdout: string): void => {
            if (error) {
                reject(error);
                return;
            }
            resolve(stdout.trim());
        };

        if (process.platform === 'win32') {
            const command = [executable, ...args].map(quoteShellArgument).join(' ');
            exec(command, { ...options, encoding: 'utf8' }, complete);
            return;
        }
        execFile(executable, args, { ...options, encoding: 'utf8' }, complete);
    });
}
