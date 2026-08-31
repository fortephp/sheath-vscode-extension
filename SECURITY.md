# Security policy

Security reports are welcome for the latest released version of Sheath for VS Code.

Please do not open a public issue for a suspected vulnerability. Use GitHub's private vulnerability reporting for this repository when available, or email `john@stillat.com` with a description, reproduction steps, and the affected version. Reports will be acknowledged as soon as practical and coordinated privately until a fix is available.

The extension executes the Laravel application's Artisan entry point, so it deliberately stays disabled in untrusted workspaces. It does not collect telemetry or transmit project source code.
