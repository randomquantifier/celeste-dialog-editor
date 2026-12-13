# Runtime and build policy

- Tauri is the primary application runtime and the only supported distribution target.
- Electron is retained solely for development and automated regression testing.
- All manual review applications and release packages must use Tauri.
- Passing Electron tests does not constitute packaged Tauri verification.
- Reuse existing build caches where practical.
- Avoid accumulating redundant review packages and temporary build directories.
- Do not perform destructive cleanup without explicit user approval.

## Test isolation

- Routine automated tests use generated fixtures or committed test-owned data. They must run without an installed game or access to a personal Mods library.
- Launch desktop tests with a disposable application profile. Keep preferences, recent projects, drafts, WebView storage, and application caches separate from production.
- Keep native test instrumentation feature-gated and out of review and release bundles. Use Tauri WKWebView for packaged functional tests and label Electron results as Chromium regression coverage.
- Require explicit opt-in for real-resource checks. Preflight external inputs, report missing prerequisites as skips, and keep real game and mod files read-only. Use a disposable copy for any external data a test needs to edit.
- Wait for managed test processes to exit before cleaning test-created projects, profiles, and bundles. Retain requested reports and diagnostics, and preserve reusable build caches and existing packages.

## Stabilization test workflow

- Default to background builds, portable and native unit tests, hidden Chromium smoke and hidden packaged WKWebView tests.
- Ask before one consolidated foreground batch for native focus, shortcuts, exit sheets and comparable performance measurements. See [testing](docs/testing.md) for the explicit foreground commands.
- Keep all foreground coverage available. Never compare timings from hidden windows to visible-window baselines.
- Provide manual review application paths without launching them.
