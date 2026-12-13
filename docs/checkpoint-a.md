# Checkpoint A · stabilization baseline

The control is tag `v0.1.5` at `de229aa2f6956f1226c8ac3755ba2fa4ad9783db`. The candidate keeps version 0.1.5. No changes to editing behavior are intended. Run the [existing suites](testing.md) with generated fixtures, disposable desktop profiles and real-resource checks disabled.

## Behavior to preserve

| Workflow | What to compare | Existing coverage |
| --- | --- | --- |
| Open, refresh and save | Resource order, conflicts, draft retention, untouched bytes, encoding, BOM and mixed newlines | Node editor and packs, Rust project, both desktop suites |
| Explorer and bilingual work | Templates, selection, rename with references, reorder, deletion, undo, independent drafts and reopen | Node editor and rename, Chromium smoke, WKWebView |
| Source and Visual | UTF-16 offsets, hidden tags, page affinity, command movement, selection, formatting and undo | Node visual pages and authoring, Chromium pointer and composition, WKWebView selection and effects |
| Preview and Problems | Nested references, portrait and emoji rendering, glyphs, animation, navigation, quick fixes and scan cancellation | Core and diagnostics, desktop suites, effects and scan benchmarks |
| Fonts | Stale jobs, cancellation, staged pixels, export, collision handling, install recovery and refreshed coverage | Rust font suites and WKWebView |
| Preferences and native UI | Theme, scale, locale, shortcuts, menu routing and restart isolation | Node, Chromium smoke and WKWebView AppKit checks |

Manual acceptance still covers physical pointer gestures, real IME commit and cancel, clipboard, picker cancellation and immediate close/quit with unsaved edits. Record results separately for each platform. The [performance guide](performance.md) contains historical measurements and optional stress workloads.

## Measurements

macOS 26.6.2 ARM64, Node 26.12.0, Electron 45.6.0, standard renderer. Run `npm run build` and then `BENCH_IDS=2000 node tests/performance-electron.mjs` and its 10000-ID equivalent twice in alternating size order per build. Values below are milliseconds for each run. Typing uses unfiltered stage medians of ten samples including two animation callbacks. Switching uses eight samples. Launch is a single observation per run. Background work and display scheduling vary. Use these samples for orientation only.

| Chromium build · IDs | Launch | Switch editor | Switch preview | Source caret | Source typing | Visual typing | Dual Visual typing | Retained JS MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v0.1.5 · 2,000 | 1003.6 / 938 | 27.2 / 36.8 | 27.9 / 47.1 | 16.7 / 21.4 | 16.7 / 17.4 | 24.9 / 32.2 | 24.9 / 24.7 | 8.3 / 8.3 |
| Checkpoint A · 2,000 | 831.6 / 696.7 | 27.2 / 28.6 | 28 / 29.5 | 16.8 / 16.6 | 16.7 / 16.7 | 24.9 / 24.9 | 17.7 / 24.9 | 8.3 / 8.3 |
| v0.1.5 · 10,000 | 695.5 / 988.4 | 31.9 / 30 | 33.3 / 30.8 | 16.7 / 17 | 16.8 / 16.7 | 25.1 / 24.8 | 24.3 / 28.5 | 13.6 / 13.6 |
| Checkpoint A · 10,000 | 699.6 / 720.2 | 30 / 29.5 | 30.8 / 30.1 | 16.6 / 16.7 | 16.7 / 16.5 | 25 / 24.9 | 24.9 / 24.4 | 13.6 / 13.6 |

The heap column is measured after explicit collection. All eight runs reached the final offscreen ID with 16 Explorer and 19 picker rows mounted. The sample shows no consistent typing slowdown. It cannot establish a speedup or a native WebView timing baseline.

## Checkpoint A verification

- The clean offline npm install in an empty directory passed. The lockfile dropped from 359 to 98 non-root entries with all retained package integrities unchanged. The removed overrides had no remaining targets. Only the Electron resource backend imports yaml and yauzl.
- Before and after cleanup, Chromium smoke and TypeScript passed, Node passed 83 tests with three external checks skipped, and ARM64 release-profile Rust tests passed 26 with two opt-in checks ignored.
- The Tauri and Chromium renderer JS and CSS each matched their respective baseline SHA-256 hashes. The retired range helpers had only one test consumer. Its crossing speed and nested color cases now exercise the editor's live formatting planner.
- The baseline packaged WKWebView suite passed five scenarios before timing out waiting for Visual editor focus in the Unicode fixture. The candidate passed all six, including that focus check. The cause of the baseline timeout remains open.
- The separate ARM64 Tauri review app is ad hoc signed, version 0.1.5, with a dedicated Checkpoint A identifier. Strict signature verification passed. The build omitted the functional-test feature and the executable lacked its test markers. The bundle includes notices for 288 Rust crates, 15 JS packages and FreeType.
- Manual interaction acceptance is pending. Other platforms, real resources, extended stress, dedicated effects and scan benchmarks, native performance and font generation timings were outside this lightweight run.

Stop for manual review before Phase 2. Keep recovery, source normalization, reference handling, formatting scope and page affinity issues open. Complete the Phase 5A interaction investigation before finalizing any Phase 4 ownership changes affecting Visual editing or preview navigation.
