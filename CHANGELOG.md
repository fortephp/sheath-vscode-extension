# Changelog

## 1.0.1 - 2026-09-12

- Quietly skip projects where Artisan reports that Sheath is unavailable, and retry after PHP or Composer files change.

## 1.0.0 - 2026-08-31

- Add trusted-workspace Sheath diagnostics for saved and unsaved Blade files.
- Add asynchronous Laravel-aware PHP discovery.
- Add per-project serialization, stale-run cancellation, process-tree termination, output limits, timeouts, and failure backoff.
- Validate schema version, positions, and project-contained Blade result paths.
- Restart the background editor process when PHP or Composer files change outside VS Code.
- Keep live diagnostics for open files that workspace scans do not cover, and scope configuration-change resets to the affected workspace folders.
- Reject Windows shell arguments containing percent signs instead of letting `cmd.exe` expand them.
- Add unit and Extension Host integration coverage.
