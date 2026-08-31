const path = require('node:path');
const { defineConfig } = require('@vscode/test-cli');

module.exports = defineConfig({
    label: 'trusted workspace',
    files: 'out/integration/**/*.test.js',
    workspaceFolder: path.join(__dirname, 'test-fixtures', 'trusted'),
    mocha: { timeout: 30_000 },
});
