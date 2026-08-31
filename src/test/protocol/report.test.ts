import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSheathReport, toUtf16Column } from '../../protocol/report';

test('parses the complete versioned Sheath JSON contract', () => {
    const report = parseSheathReport(
        JSON.stringify({
            schemaVersion: 1,
            results: [
                {
                    filePath: 'resources/views/example.blade.php',
                    violations: [
                        {
                            ruleId: 'a11y-alt-text',
                            message: 'Images must have an alt attribute',
                            severity: 'error',
                            filePath: 'resources/views/example.blade.php',
                            line: 2,
                            column: 3,
                            endLine: 2,
                            endColumn: 6,
                            ignoredMetadata: true,
                        },
                    ],
                },
            ],
            summary: {},
        }),
    );

    assert.deepEqual(report, {
        schemaVersion: 1,
        results: [
            {
                filePath: 'resources/views/example.blade.php',
                violations: [
                    {
                        ruleId: 'a11y-alt-text',
                        message: 'Images must have an alt attribute',
                        severity: 'error',
                        filePath: 'resources/views/example.blade.php',
                        line: 2,
                        column: 3,
                        endLine: 2,
                        endColumn: 6,
                    },
                ],
            },
        ],
    });
});

test('rejects an incompatible schema', () => {
    assert.throws(() => parseSheathReport('{"schemaVersion":2,"results":[]}'), /Unsupported/);
});

test('rejects non-positive or reversed diagnostic positions', () => {
    const report = (line: number, column: number, endLine: number, endColumn: number) =>
        JSON.stringify({
            schemaVersion: 1,
            results: [
                {
                    filePath: 'resources/views/example.blade.php',
                    violations: [
                        {
                            ruleId: 'test',
                            message: 'test',
                            severity: 'error',
                            filePath: 'resources/views/example.blade.php',
                            line,
                            column,
                            endLine,
                            endColumn,
                        },
                    ],
                },
            ],
        });

    assert.throws(() => parseSheathReport(report(0, 1, 1, 2)), /line/);
    assert.throws(() => parseSheathReport(report(2, 4, 2, 3)), /range/);
});

test('rejects empty fields and violations assigned to another file', () => {
    const report = (ruleId: string, violationFile: string) =>
        JSON.stringify({
            schemaVersion: 1,
            results: [
                {
                    filePath: 'resources/views/example.blade.php',
                    violations: [
                        {
                            ruleId,
                            message: 'test',
                            severity: 'warning',
                            filePath: violationFile,
                            line: 1,
                            column: 1,
                            endLine: 1,
                            endColumn: 2,
                        },
                    ],
                },
            ],
        });

    assert.throws(() => parseSheathReport(report(' ', 'resources/views/example.blade.php')), /ruleId/);
    assert.throws(() => parseSheathReport(report('test', 'resources/views/other.blade.php')), /did not match/);
});

test('converts Unicode code-point columns to UTF-16 columns', () => {
    assert.equal(toUtf16Column('a\u{1F600}b', 3), 3);
    assert.equal(toUtf16Column('plain', 4), 3);
});
