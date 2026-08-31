# Contributing to Sheath for VS Code

Bug reports, focused improvements, documentation fixes, and tests are welcome. For security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Local setup

Install Node.js 20 or newer, npm, and PHP, then run:

```bash
npm ci
npm run compile
```

Open the repository in VS Code and press `F5`. The included launch configuration starts the TypeScript watcher and opens an Extension Development Host with `test-fixtures/trusted` as its Laravel workspace.

## Tests and packaging

```bash
npm run format:check
npm run test:unit
npm run test:integration
npm run test:integration:minimum
npm run package
```

Unit tests use Node's test runner. Integration tests launch a real VS Code Extension Host and use the PHP-based Artisan fixture, so PHP must be available on `PATH`. The packaging command produces `sheath-<version>.vsix` and applies `.vscodeignore`.

Before opening a pull request, run `npm audit --omit=dev`, `npm run format:check`, and `npm run test:all`. Run `npm run format` to apply the repository's Prettier configuration. Add focused coverage for protocol parsing, PHP discovery, process behavior, scheduling, diagnostics, or extension registration when those areas change.

## Code layout

- `src/application` owns editor events, commands, orchestration, and failure state.
- `src/diagnostics` maps Sheath findings into VS Code diagnostics.
- `src/laravel` discovers projects, validates result paths, and resolves PHP.
- `src/linting` contains scan policy and latest-request scheduling.
- `src/process` owns persistent and one-shot child-process transports.
- `src/protocol` validates the editor protocol and JSON report schema.
- `src/test` contains unit tests; `src/integration` contains Extension Host tests.

## Pull requests

Keep changes focused and explain user-visible behavior. Update `README.md` and `CHANGELOG.md` when settings, requirements, commands, or diagnostics change. By contributing, you agree that your contribution is licensed under the repository's MIT license.
