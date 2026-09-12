import assert from 'node:assert/strict';
import test from 'node:test';
import { isSheathUnavailable } from '../../process/unavailable';

test('recognizes only Artisan missing Sheath command messages, including ANSI output', () => {
    for (const message of [
        'There are no commands defined in the "sheath" namespace.',
        'Command "sheath:lint" is not defined.',
        "Command 'sheath:editor' is not defined.",
        'The command "sheath:lint" does not exist.',
    ]) {
        assert.equal(isSheathUnavailable(`\n  \u001b[37;41m ERROR \u001b[0m ${message}  \n`), true);
    }
    for (const message of [
        'Fatal error: Class "Sheath" not found',
        'Command "migrate" is not defined.',
        'There are no commands defined in the "other" namespace.',
        JSON.stringify({ message: 'Command "sheath:lint" is not defined.' }),
        'Unexpected token E',
    ]) {
        assert.equal(isSheathUnavailable(message), false);
    }
});
