const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const path = require('node:path');

function findTests(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const entryPath = path.join(directory, entry.name);

        if (entry.isDirectory()) {
            return findTests(entryPath);
        }

        return entry.isFile() && entry.name.endsWith('.test.js') ? [entryPath] : [];
    });
}

const testDirectory = path.join(__dirname, '..', 'out', 'test');
const testFiles = findTests(testDirectory).sort();

if (testFiles.length === 0) {
    console.error(`No compiled unit tests found in ${testDirectory}`);
    process.exitCode = 1;
} else {
    const result = spawnSync(process.execPath, ['--test', ...testFiles], { stdio: 'inherit' });

    if (result.error) {
        throw result.error;
    }

    process.exitCode = result.status ?? 1;
}
