# Maintaining Celeste Dialogue Editor

Tauri is the distribution runtime. Electron runs the shared renderer for development and Chromium tests. The [original port proposal](tauri-architecture.md) and milestone reports describe earlier designs.

## Follow an edit

1. [Rust](../src-tauri/src/project.rs) resolves the authorized project, indexes mounted layers, and reads bytes with disk and resource revisions. The [Tauri adapter](../src/renderer/tauri-entry.ts) validates binary frames at the [bridge](../src/shared.ts).
2. [App](../src/renderer/index.tsx) coordinates workspace operations, open languages, current ID, pane focus, settings and Explorer history. Each loaded language has one [session](../src/renderer/session.ts), even if its pane closes. A session owns immutable current and saved [documents](../src/core/document.ts), their entry spans and the effective language built from mounted resources.
3. [CodeMirror](../src/renderer/editor.tsx) owns the editable entry, selection, composition and text history. Source and Visual are presentations of that entry. The session maps normalized editor newlines and UTF-16 offsets back to the authored span. Preserve encoding, BOM, untouched line endings, comments, unknown commands and surrounding whitespace. Skip unchanged edits before creating a history item.
4. The [compiler](../src/core/dialogue.ts) derives a score and maps rendered glyphs back through inserts. [Preview](../src/renderer/preview.tsx) owns playback and the project renderer. A layout used for navigation must match the session, document snapshot, entry and context. A later selection or page choice supersedes an older pending jump. A project switch retires old requests.
5. A save acknowledges the exact submitted snapshot and returned disk revision. Further edits stay dirty. Rust checks the project and file revision before writing. Save All can complete some files before a failure. Inspect individual drafts before retrying.

## Changes that cross boundaries

| Operation | Invariant | Regression coverage |
| --- | --- | --- |
| Refresh | Parse the replacement resource chain before publishing its revision and invalidating derived caches. Keep drafts, selection history and the previous usable data on a failed language refresh. | [Session tests](../tests/editor.test.mjs), [Chromium](../tests/electron-smoke.mjs) |
| Reload or replace | Check the current draft and composition after asynchronous work. Discard history only on successful replacement. Reject obsolete language reads. | [Recovery scenarios](phase-2.md) |
| Rename or format | Use the shared [syntax rules](../src/core/dialogue-syntax.ts) and [dialogue semantics](dialogue-behavior.md). A selection controls effect scope. With a caret alone the attribute bar edits the run. | [Fidelity](../tests/source-fidelity.test.mjs), [pages and formatting](../tests/visual-pages.test.mjs) |
| Quit or close | Tauri asks the live renderer about all drafts and composition. Only a clean answer or explicit discard permits exit. The AppKit veto runs before termination. Electron retains its development-only notification. | [Packaged exit cases](../tests/tauri/exit.js) |
| Release resources | Project changes invalidate engines and pending work. The picker loads its preview on demand. Closing Font Generator discards its native stage. Open drafts, active language caches and bounded texture caches have distinct owners. | [Lifetime checks](performance.md#cache-lifetime-checks), [packaged checks](../tests/tauri/checks.js) |

See [Phase 4](phase-4.md) for retained coordination and the [testing guide](testing.md) for isolated runs. Keep renderer performance, native interactions and package validation separate.
