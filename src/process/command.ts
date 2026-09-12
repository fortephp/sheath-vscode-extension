import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { buildTemplateCommand, type PhpRuntime } from '../laravel/phpRuntime';
import { parseSheathReport, type SheathReport } from '../protocol/report';
import { isSheathUnavailable, SheathUnavailableError } from './unavailable';

export const DEFAULT_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export class SheathProcessCancelledError extends Error {
    constructor() {
        super('Sheath process was cancelled.');
        this.name = 'SheathProcessCancelledError';
    }
}

export interface RunningSheathProcess {
    readonly child: ChildProcessWithoutNullStreams;
    readonly result: Promise<SheathReport>;
    cancel(): void;
}

export interface SheathProcessOptions {
    runtime: PhpRuntime;
    artisan: string;
    args: string[];
    cwd: string;
    stdin?: string;
    timeoutMilliseconds: number;
    maximumOutputBytes?: number;
    onStderr?: (value: string) => void;
}

export function startSheathProcess(options: SheathProcessOptions): RunningSheathProcess {
    const child = spawnRuntime(options.runtime, options.artisan, options.args, options.cwd);
    let cancelProcess: () => void = () => terminateProcessTree(child);
    const result = new Promise<SheathReport>((resolve, reject) => {
        const stdoutChunks: string[] = [];
        const stderrChunks: string[] = [];
        let outputBytes = 0;
        let settled = false;
        let terminationError: Error | undefined;
        let terminationFallback: NodeJS.Timeout | undefined;
        const maximumOutputBytes = options.maximumOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        const timeoutHandle = setTimeout(() => {
            requestTermination(new Error(`Sheath timed out after ${options.timeoutMilliseconds}ms.`));
        }, options.timeoutMilliseconds);

        const finish = (callback: () => void): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeoutHandle);
            if (terminationFallback) {
                clearTimeout(terminationFallback);
            }
            callback();
        };

        const requestTermination = (error: Error): void => {
            if (settled || terminationError) {
                return;
            }
            terminationError = error;
            terminateProcessTree(child);
            terminationFallback = setTimeout(() => finish(() => reject(error)), 5000);
            terminationFallback.unref();
        };

        const append = (chunks: string[], chunk: string): void => {
            outputBytes += Buffer.byteLength(chunk, 'utf8');
            if (outputBytes > maximumOutputBytes) {
                requestTermination(new Error(`Sheath exceeded the ${maximumOutputBytes}-byte output limit.`));
                return;
            }
            chunks.push(chunk);
        };

        cancelProcess = () => {
            requestTermination(new SheathProcessCancelledError());
        };

        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => append(stdoutChunks, chunk));
        child.stderr.on('data', (chunk) => append(stderrChunks, chunk));
        child.on('error', (error) => finish(() => reject(terminationError ?? error)));
        child.stdin.on('error', (error) => {
            if (!terminationError) {
                requestTermination(error);
            }
        });
        child.on('close', (code) =>
            finish(() => {
                if (terminationError) {
                    reject(terminationError);
                    return;
                }
                const stdout = stdoutChunks.join('');
                const stderr = stderrChunks.join('');
                if (code !== 0 && isSheathUnavailable(`${stdout}\n${stderr}`)) {
                    reject(new SheathUnavailableError());
                    return;
                }
                if (code !== 0 && code !== 1) {
                    reject(
                        new Error(
                            `Sheath exited with code ${code ?? 'unknown'}.${stderr.trim() ? ` ${stderr.trim()}` : ''}`,
                        ),
                    );
                    return;
                }
                if (stderr.trim()) {
                    options.onStderr?.(stderr.trim());
                }
                if (!stdout.trim()) {
                    reject(
                        new Error(
                            stderr.trim() ||
                                'Sheath did not return JSON output. Ensure the installed fortephp/sheath supports sheath:lint --format=json and JSON schema 1.',
                        ),
                    );
                    return;
                }
                try {
                    resolve(parseSheathReport(stdout));
                } catch (error) {
                    reject(error);
                }
            }),
        );

        child.stdin.end(options.stdin, 'utf8');
    });

    return { child, result, cancel: () => cancelProcess() };
}

export function spawnRuntime(
    runtime: PhpRuntime,
    artisan: string,
    args: string[],
    cwd: string,
): ChildProcessWithoutNullStreams {
    const common = {
        cwd,
        stdio: 'pipe' as const,
        windowsHide: true,
        detached: process.platform !== 'win32',
    };
    if (runtime.kind === 'executable') {
        return spawn(runtime.command, [artisan, ...args], common);
    }
    return spawn(buildTemplateCommand(runtime, artisan, args), { ...common, shell: true });
}

export function terminateProcessTree(child: ChildProcessWithoutNullStreams): void {
    const pid = child.pid;
    if (!pid || !isProcessRunning(child)) {
        return;
    }
    if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
        });
        killer.on('error', () => child.kill());
        killer.on('close', (code) => {
            if (code !== 0 && isProcessRunning(child)) {
                child.kill();
            }
        });
        return;
    }

    try {
        process.kill(-pid, 'SIGTERM');
    } catch {
        child.kill('SIGTERM');
    }
    const forceKill = setTimeout(() => {
        if (!isProcessRunning(child)) {
            return;
        }
        try {
            process.kill(-pid, 'SIGKILL');
        } catch {
            child.kill('SIGKILL');
        }
    }, 1000);
    forceKill.unref();
}

function isProcessRunning(child: ChildProcessWithoutNullStreams): boolean {
    return child.exitCode === null && child.signalCode === null;
}
