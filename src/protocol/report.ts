import { REPORT_SCHEMA_VERSION } from './version';

export interface SheathViolation {
    ruleId: string;
    message: string;
    severity: string;
    filePath: string;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
}

export interface SheathFileResult {
    filePath: string;
    violations: SheathViolation[];
}

export interface SheathReport {
    schemaVersion: number;
    results: SheathFileResult[];
}

export function parseSheathReport(output: string): SheathReport {
    const value: unknown = JSON.parse(output.replace(/^\uFEFF/, '').trim());
    return validateSheathReport(value);
}

export function validateSheathReport(value: unknown): SheathReport {
    if (typeof value !== 'object' || value === null) {
        throw new Error('Unsupported or malformed Sheath JSON output.');
    }
    const report = value as Record<string, unknown>;
    if (report.schemaVersion !== REPORT_SCHEMA_VERSION || !Array.isArray(report.results)) {
        throw new Error('Unsupported or malformed Sheath JSON output.');
    }

    const results = report.results.map((item: unknown): SheathFileResult => {
        if (typeof item !== 'object' || item === null) {
            throw new Error('Malformed Sheath file result.');
        }
        const result = item as Record<string, unknown>;
        if (typeof result.filePath !== 'string' || !result.filePath.trim() || !Array.isArray(result.violations)) {
            throw new Error('Malformed Sheath file result.');
        }

        const filePath = result.filePath;
        return {
            filePath,
            violations: result.violations.map((violation: unknown) => parseViolation(violation, filePath)),
        };
    });

    return { schemaVersion: REPORT_SCHEMA_VERSION, results };
}

function parseViolation(value: unknown, resultFilePath: string): SheathViolation {
    if (typeof value !== 'object' || value === null) {
        throw new Error('Malformed Sheath violation.');
    }
    const violation = value as Record<string, unknown>;

    const requiredStrings = ['ruleId', 'message', 'severity', 'filePath'] as const;
    const requiredNumbers = ['line', 'column', 'endLine', 'endColumn'] as const;
    for (const key of requiredStrings) {
        if (typeof violation[key] !== 'string' || !violation[key].trim()) {
            throw new Error(`Malformed Sheath violation field: ${key}.`);
        }
    }
    for (const key of requiredNumbers) {
        if (typeof violation[key] !== 'number' || !Number.isSafeInteger(violation[key]) || violation[key] < 1) {
            throw new Error(`Malformed Sheath violation field: ${key}.`);
        }
    }

    const line = violation.line as number;
    const column = violation.column as number;
    const endLine = violation.endLine as number;
    const endColumn = violation.endColumn as number;
    if (endLine < line || (endLine === line && endColumn < column)) {
        throw new Error('Malformed Sheath violation range.');
    }
    const filePath = violation.filePath as string;
    if (normalizeReportPath(filePath) !== normalizeReportPath(resultFilePath)) {
        throw new Error('Sheath violation path did not match its file result.');
    }

    return {
        ruleId: violation.ruleId as string,
        message: violation.message as string,
        severity: violation.severity as string,
        filePath,
        line,
        column,
        endLine,
        endColumn,
    };
}

function normalizeReportPath(value: string): string {
    return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

/** Convert Sheath's one-based Unicode-code-point column to a UTF-16 editor column. */
export function toUtf16Column(line: string, oneBasedCodePointColumn: number): number {
    const wantedCodePoints = Math.max(0, oneBasedCodePointColumn - 1);
    return Array.from(line).slice(0, wantedCodePoints).join('').length;
}
