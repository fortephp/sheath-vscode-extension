export class SheathUnavailableError extends Error {
    constructor() {
        super('Sheath is not available in this Laravel project.');
        this.name = 'SheathUnavailableError';
    }
}

// Match Artisan's missing-command output, never arbitrary JSON or PHP failures.
export function isSheathUnavailable(output: string): boolean {
    return output
        .replace(/\u001b\[[0-9;]*m/g, '')
        .split(/\r?\n/)
        .some((line) =>
            /^(?:ERROR\s+)?(?:There are no commands defined in the ["']sheath["'] namespace\.|Command ["']sheath:(?:lint|editor)["'] is not defined\.|The command ["']sheath:(?:lint|editor)["'] does not exist\.)$/.test(
                line.trim(),
            ),
        );
}
