import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { validateSheathReport, type SheathReport } from '../protocol/report';
import { EDITOR_PROTOCOL_VERSION, REPORT_SCHEMA_VERSION } from '../protocol/version';
import type { PhpRuntime } from '../laravel/phpRuntime';
import { DEFAULT_MAX_OUTPUT_BYTES, spawnRuntime, terminateProcessTree } from './command';
import { isSheathUnavailable, SheathUnavailableError } from './unavailable';

export class SheathEditorRequestError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SheathEditorRequestError';
    }
}

export class SheathEditorProtocolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SheathEditorProtocolError';
    }
}

export interface SheathEditorProcessOptions {
    runtime: PhpRuntime;
    artisan: string;
    cwd: string;
    timeoutMilliseconds: number;
    maximumMessageBytes?: number;
    onStderr?: (value: string) => void;
}

interface PendingRequest {
    resolve(report: SheathReport): void;
    reject(error: Error): void;
    timeout: NodeJS.Timeout;
}

export class SheathEditorProcess {
    readonly child: ChildProcessWithoutNullStreams;
    readonly ready: Promise<void>;

    private readonly pending = new Map<string, PendingRequest>();
    private readonly maximumMessageBytes: number;
    private stdoutBuffer = '';
    private stderrBuffer = '';
    private nextRequestId = 0;
    private readySettled = false;
    private closed = false;
    private disposed = false;
    private resolveReady!: () => void;
    private rejectReady!: (error: Error) => void;
    private readonly readyTimeout: NodeJS.Timeout;

    constructor(private readonly options: SheathEditorProcessOptions) {
        this.maximumMessageBytes = options.maximumMessageBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        this.child = spawnRuntime(options.runtime, options.artisan, ['sheath:editor'], options.cwd);
        this.ready = new Promise<void>((resolve, reject) => {
            this.resolveReady = resolve;
            this.rejectReady = reject;
        });
        this.readyTimeout = setTimeout(() => {
            this.fail(
                new SheathEditorProtocolError(
                    `Sheath editor startup timed out after ${options.timeoutMilliseconds}ms.`,
                ),
            );
        }, options.timeoutMilliseconds);

        this.child.stdout.setEncoding('utf8');
        this.child.stderr.setEncoding('utf8');
        this.child.stdout.on('data', (chunk) => this.onStdout(chunk));
        this.child.stderr.on('data', (chunk) => {
            this.stderrBuffer = (this.stderrBuffer + chunk).slice(-64 * 1024);
            options.onStderr?.(String(chunk).trim());
        });
        this.child.stdin.on('error', () => {
            // Per-write callbacks and the close handler drive recovery for stdin failures.
        });
        this.child.on('error', (error) => this.fail(new SheathEditorProtocolError(error.message)));
        this.child.on('close', (code) => {
            this.closed = true;
            if (!this.disposed) {
                const stderr = this.stderrBuffer.trim();
                if (!this.readySettled && isSheathUnavailable(`${this.stdoutBuffer}\n${stderr}`)) {
                    this.fail(new SheathUnavailableError());
                    return;
                }
                this.fail(
                    new SheathEditorProtocolError(
                        `Sheath editor exited with code ${code ?? 'unknown'}.${stderr ? ` ${stderr}` : ''}`,
                    ),
                );
            }
        });
    }

    async lint(filePath: string, source: string): Promise<SheathReport> {
        await this.ready;
        if (this.closed || this.disposed) {
            throw new SheathEditorProtocolError('Sheath editor is not running.');
        }

        const id = String(++this.nextRequestId);
        const result = new Promise<SheathReport>((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pending.delete(id);
                const error = new SheathEditorProtocolError(
                    `Sheath editor request timed out after ${this.options.timeoutMilliseconds}ms.`,
                );
                reject(error);
                this.fail(error);
            }, this.options.timeoutMilliseconds);
            this.pending.set(id, { resolve, reject, timeout });
        });

        const payload = `${JSON.stringify({ id, filePath, source })}\n`;
        this.child.stdin.write(payload, 'utf8', (error) => {
            if (!error) {
                return;
            }
            const pending = this.takePending(id);
            pending?.reject(new SheathEditorProtocolError(error.message));
        });

        return result;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        clearTimeout(this.readyTimeout);
        for (const [id, pending] of this.pending) {
            clearTimeout(pending.timeout);
            pending.reject(new SheathEditorProtocolError('Sheath editor was disposed.'));
            this.pending.delete(id);
        }
        if (!this.closed) {
            this.child.stdin.write('{"type":"shutdown"}\n', () => this.child.stdin.end());
            const force = setTimeout(() => terminateProcessTree(this.child), 1000);
            force.unref();
        }
    }

    private onStdout(chunk: string): void {
        this.stdoutBuffer += chunk;

        let newline: number;
        while ((newline = this.stdoutBuffer.indexOf('\n')) >= 0) {
            const rawLine = this.stdoutBuffer.slice(0, newline);
            this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
            if (Buffer.byteLength(rawLine, 'utf8') > this.maximumMessageBytes) {
                this.failMessageLimit();
                return;
            }
            const line = rawLine.trim();
            if (line) {
                this.handleLine(line);
            }
        }
        if (Buffer.byteLength(this.stdoutBuffer, 'utf8') > this.maximumMessageBytes) {
            this.failMessageLimit();
        }
    }

    private handleLine(line: string): void {
        if (!this.readySettled && isSheathUnavailable(line)) {
            this.fail(new SheathUnavailableError());
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch (error) {
            this.fail(
                new SheathEditorProtocolError(
                    `Sheath editor returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
                ),
            );
            return;
        }
        if (typeof parsed !== 'object' || parsed === null) {
            this.fail(new SheathEditorProtocolError('Sheath editor returned a malformed protocol message.'));
            return;
        }
        const message = parsed as Record<string, unknown>;
        if (typeof message.type !== 'string') {
            this.fail(new SheathEditorProtocolError('Sheath editor returned a malformed protocol message.'));
            return;
        }

        if (message.type === 'ready') {
            if (
                message.protocolVersion !== EDITOR_PROTOCOL_VERSION ||
                message.reportSchemaVersion !== REPORT_SCHEMA_VERSION
            ) {
                this.fail(new SheathEditorProtocolError('Sheath editor uses an unsupported protocol version.'));
                return;
            }
            if (!this.readySettled) {
                this.readySettled = true;
                clearTimeout(this.readyTimeout);
                this.resolveReady();
            }
            return;
        }

        const id = typeof message.id === 'string' ? message.id : undefined;
        const pending = id ? this.takePending(id) : undefined;
        if (!pending) {
            return;
        }
        if (message.type === 'error') {
            pending.reject(
                new SheathEditorRequestError(
                    typeof message.message === 'string' ? message.message : 'Sheath editor request failed.',
                ),
            );
            return;
        }
        if (message.type !== 'result' || typeof message.report !== 'object' || message.report === null) {
            pending.reject(new SheathEditorProtocolError('Sheath editor returned a malformed result.'));
            return;
        }

        try {
            pending.resolve(validateSheathReport(message.report));
        } catch (error) {
            pending.reject(new SheathEditorProtocolError(error instanceof Error ? error.message : String(error)));
        }
    }

    private takePending(id: string): PendingRequest | undefined {
        const pending = this.pending.get(id);
        if (pending) {
            clearTimeout(pending.timeout);
            this.pending.delete(id);
        }
        return pending;
    }

    private failMessageLimit(): void {
        this.fail(
            new SheathEditorProtocolError(`Sheath editor exceeded the ${this.maximumMessageBytes}-byte message limit.`),
        );
    }

    private fail(error: Error): void {
        if (!this.readySettled) {
            this.readySettled = true;
            clearTimeout(this.readyTimeout);
            this.rejectReady(error);
        }
        for (const [id, pending] of this.pending) {
            clearTimeout(pending.timeout);
            pending.reject(error);
            this.pending.delete(id);
        }
        if (!this.closed) {
            terminateProcessTree(this.child);
        }
    }
}
