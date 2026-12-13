# Phase 2 review · reliability and recovery

Checkpoint A was accepted manually and committed as `c6f7b0e`. The [v0.1.5 baseline](checkpoint-a.md) still applies. Version remains 0.1.5. The macOS target now uses the already locked objc2 and AppKit bindings directly. No new package or version was added to the dependency graph.

## Reproduced before fixes

- A malformed base resource advanced the revision while the old data remained active. Each language now parses its replacement data before publishing the revision, headers and caches together. Individual unreadable dependencies still generate notes.
- Failed reload discarded Explorer rename history. A slow successful reload could overwrite a newer edit. History now clears only on successful replacement, and a changed document or active composition cancels replacement.
- Two panes could start reading the same language. The later response could overwrite the first pane's draft. The second response now leaves the existing session and focus alone.
- Edits during the picker escaped discard confirmation. Edits during discovery could be lost even after the picker returned. The editor checks the actual drafts before switching and reopens the original project with drafts intact if editing continues during discovery.
- Reverting an edit during refresh could leave native state dirty. The first candidate retried notification failures, but manual acceptance exposed a separate silent quit. The revised build removes the Tauri dirty mirror and its IPC command entirely. Electron retains its development-only notifications.

Save already acknowledged the submitted snapshot separately from later edits. Added coverage for this behavior and for the draft remaining available to retry after a simulated write failure. Editing remains available during pending reads and saves.

## Release blocker · native quit

In the original Phase 2 logic, packaged AppKit ⌘Q exited both immediately and after the WebView observed native dirty state and waited another 750 ms. In both cases native state was dirty and the Tauri exit handler never ran. AppKit's predefined Quit uses `terminate:`. The pinned Tao delegate handles `applicationWillTerminate:`, which is too late to veto termination. Separately, ⌘W reached the close handler but accepted the stale clean flag when the dirty notification was held.

The editor now adds the missing `applicationShouldTerminate:` decision to the existing delegate at startup. It refuses to replace an existing implementation. AppKit termination, window close and Tauri exit requests are stopped while the main window exists. They share one live check of all loaded language sessions and active composition. Only an explicit clean response or explicit discard destroys the single window. A clean response also blocks input for the final handoff. An unknown answer prompts. A failed evaluation leaves the window open. No delay or dirty acknowledgement is required.

The macOS test runner posts AppKit shortcuts, watches for a real attached sheet, and ends it with the cancel or discard return code. This tests the native callback but does not physically click a button. The tests check draft contents, subsequent editing, unchanged fixture bytes, and normal termination for clean or discard cases. Held and rejected notifications were exercised with the original bridge present and are simulated through the optional notification hook after its removal. The obsolete Node retry test was replaced by packaged exit coverage.

## Verification

Generated fixtures and disposable desktop profiles only. TypeScript, production renderer build, Rust formatting and diff checks passed. Node passed 85 tests with three opt-in skips. ARM64 release-profile Rust passed 26 with two opt-in tests ignored.

All 16 packaged Tauri WKWebView scenarios passed on the final run. The ten exit cases cover the following behavior.

| Request | Setup | Verified outcome |
| --- | --- | --- |
| ⌘Q | Edit and key queued together, or 750 ms after edit | Sheet, cancellation and continued editing |
| ⌘Q | Held notification, rejected notification, or unavailable live check | Sheet, cancellation and continued editing |
| ⌘W | Held notification | Sheet, cancellation and continued editing |
| Tauri programmatic exit | Edited document | Sheet, cancellation and continued editing |
| ⌘Q | Explicit discard | Normal exit with original file intact |
| ⌘W and ⌘Q | Clean document | Normal exit without a sheet |

The six existing scenarios also passed. The regression cases delay or fail selected bridge calls, simulate picker and discard responses, and restrict native I/O to the generated project. The reload probe now observes English reads only, so background scans cannot overwrite the result with a different language.

The separate Tauri review app is ARM64, version 0.1.5, with a dedicated Phase 2B bundle identifier. It was built without the functional-test feature. Strict ad hoc signature verification and the bundled notices comparison passed. No test markers were found in the executable. It is not notarized. Manual acceptance is pending.

Chromium smoke passed on the revised build. During the original Phase 2 run, Chromium smoke failed twice on selection. The punctuation fix produced the right text but the caret was at 0 instead of 1, then Wave formatting inserted empty tags after the intended selection. A fresh Checkpoint A control and the unchanged candidate both passed on the next comparison. The cause remains open. Both checks use the same DOM selection helper with a fixed 100 ms wait. No assertions or delays were changed.

### Chromium measurements before the quit fix

Same harness and units as [Checkpoint A](checkpoint-a.md). Two alternating runs per size, followed by an extra 2,000-ID run. Times in ms, typing and switching shown as medians.

| IDs | Launch | Editor switch | Preview switch | Source typing | Visual typing | Dual Visual typing | Retained JS MiB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2,000 | 868.7 / 695.4 | 28.1 / 28.7 | 28.7 / 29.5 | 16.7 / 16.8 | 25 / 16.8 | 16.8 / 16.7 | 8.3 / 8.3 |
| 10,000 | 743.7 / 673.7 | 29.5 / 33.5 | 30.2 / 34.4 | 16.8 / 16.7 | 24.7 / 24.9 | 24.8 / 16.8 | 13.6 / 13.6 |
| 2,000 repeat | 666.8 | 32.4 | 33.2 | 16.7 | 24.2 | 24.4 | 8.3 |

All five reached the final ID with 16 Explorer and 19 picker rows. Typing medians show no consistent slowdown against v0.1.5. One 2,000-ID Source typing run reported a 1,029.3 ms p95 over ten samples. The extra run reported 24.8 ms. The outlier is unexplained. These samples cannot establish a speedup or native timing.

## Remaining risks and manual review

- Try an immediate close or quit after typing, cancel discard, then save and reopen. Also try the Dock Quit command and red window button. These physical interactions remain manual. A nonresponsive WebView may keep the editor open. Forced termination and crashes are outside this guard.
- Try switching between two disposable projects during editing. If the original directory becomes inaccessible during recovery, drafts remain in memory and the editor requests a refresh before saving. This failure branch was not exercised. A cancelled switch may affect recent-project order.
- Refresh is coherent per language. A partial failure can leave different languages on different resource snapshots.
- The intermittent v0.1.5 WKWebView Unicode focus timeout remains unresolved despite a passing run. Investigate in Phase 5A before finalizing Phase 4 ownership changes to Visual editing or preview navigation.
- Physical IME, real resources, other platforms and native interaction timings remain unverified. Stop for review before Phase 3.
