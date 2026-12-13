# Phase 4 · state ownership and readability

Checkpoint B is isolated in `e62e850`. The [Visual investigation](phase-5a.md) preceded Phase 4 edits to the editor and preview. The version remains 0.1.5. Dependency manifests and production window activation policy are unchanged. No interaction redesign is included.

## Compatibility check

The [first source fidelity fixture](../tests/source-fidelity.test.mjs#L14) covers the original rename defect. An ID change must update the reference after `CALL=# literal` while leaving the same spelling inside the indented continuation comment untouched. The assertion compares the complete UTF-16BE byte stream, including BOM and mixed line endings.

The [game implementation check](dialogue-behavior.md#inserted-dialogue-and-padding) found a difference. Both installed assemblies keep trailing whitespace in reference keys. The inspected vanilla executable and patched DLL had SHA-256 prefixes `3ee734ec8c76` and `e3dd2172f507` respectively. The approved editor accepts padding on either side. For a key named ID, prefer `{+ID}`. Keep a future compatibility decision separate from state cleanup. Changing lookup now would also change diagnostics, glyph scans and rename expectations.

## What was removed

| Area | Ownership after the change |
| --- | --- |
| Settings | Five diagnostic flags share one typed value, one update path and one key map. The settings dialog receives that value and one callback. Existing defaults, local keys, persistence failures and separate per-mod translation configuration remain. |
| Workspace | Opening and applying settings share the decision to leave a project alone, refresh its ordered extra layers or replace it. Both activation branches publish the project, clear preview state and reload preferences in one place. Only replacement clears the session map and Explorer history during activation. |
| Window actions | Keyboard and file-action subscriptions stay installed across renders. React effect events read the latest committed menu actions, editor and modal state. The old listener teardown and re-registration on every render is gone. |
| Explorer and status | Drag pinning, hover and drop read one dragged ID. All Explorer undo branches already notify through the edit path, so the second forced redraw was redundant. A single optional message carries its severity. |
| Editing | The editor mounts from current options without a copy in a ref. CodeMirror compartments still handle changes in place. The toolbar's color target is itself a picker state, so it cannot outlive that picker. |
| Preview | Speed and static mode each have one owner. The animation loop and pending compilation read the latest committed controls without restarting work. Headers, caret mapping and delayed Problems navigation share one live session, entry and source revision check. |

## What stayed and why

- The session owns the authored document. Draft refresh, saving and history have different lifetimes. Save captures a particular revision while the user keeps editing. The synchronous open guard covers the interval before the busy flag renders.
- Per-pane read counters allow independent language loads. Rename and Problems each invalidate earlier requests. Project identity prevents stale results crossing a switch. Appearance request ordering, the pending zoom value and serialized scale and native menu writes protect different asynchronous effects.
- The Electron-only dirty notification remains for its development bridge. Tauri still checks live documents and composition on exit. A partial refresh can leave languages on different resource snapshots. Inaccessible-project recovery remains unverified.
- The toolbar update signal confines caret refreshes to the toolbar. The editor's long-lived callbacks, compartment identities, compact warning summaries and live Problems subscription keep keystrokes local. Replacing them with whole-app state would need a measured benefit.
- Playback time, page requests, displayed page and pending navigation have different meanings. Keep the clock, one-shot handling, bounded layout cache, same-entry debounce, Windows caret workaround, virtualized rows, drag pinning and Visual diagnostics. Cached editor layouts can still represent an earlier preview context during recompilation. No stale-context failure was reproduced.

## Regression checks

TypeScript, JavaScript syntax, Rust formatting and diff checks passed. Node passed 92 with three real-resource skips. ARM64 release-profile Rust passed 26 with two opt-in checks ignored. The generated desktop fixtures used disposable profiles. No personal mod library, font download or live gameplay was involved.

The pre-change hidden Chromium run missed drag interception. The first candidate run intercepted the drag but missed the drop indicator. Four isolated drag, undo and redo runs and a traced full run passed. The harness now waits for the new entry to open, moves to the source and measures the target after drag start. The full hidden suite passed with the original drag and history assertions. The intermittent cause is unproven.

All three background packaged WKWebView scenarios passed. The fidelity case now checks playback settings after Visual edits and history operations in addition to unchanged source, dirty state and undo.

The single approved foreground batch passed 17 packaged Tauri scenarios in total, including the three compatible background cases. Native shortcuts, immediate and delayed Quit, cancellation, discard, held and failed exit probes, clean exit, independent diagnostic preferences across reload, restart isolation, glyph selection, Unicode focus and page synchronization passed. The runner compared generated dialogue files after save. The historical WKWebView focus and Chromium selection timeouts remain open. Physical gestures, real IME, other operating systems and native performance remain unverified.

## Visible Chromium measurements

Same [v0.1.5 workload](checkpoint-a.md), macOS 26.6.2 ARM64, Electron 45.6.0, Node 26.12.0. Two alternating runs per size, standard build, generated data. Times are milliseconds, with medians for switching, caret and unfiltered typing. Heap is MiB after collection.

| IDs | Launch | Editor switch | Preview switch | Source caret | Source typing | Visual typing | Dual Visual typing | Heap |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2,000 | 743.1 / 761.3 | 30.2 / 34.9 | 30.9 / 35.6 | 16.6 / 17.4 | 16.7 / 16.7 | 24.9 / 24.9 | 16.7 / 24.4 | 8.3 / 8.3 |
| 10,000 | 667.2 / 702.8 | 28.8 / 32.1 | 29.5 / 33.1 | 16.8 / 16.7 | 16.6 / 16.8 | 24.9 / 24.9 | 25.0 / 24.9 | 13.6 / 13.7 |

All runs reached the final ID with 16 Explorer and 19 picker rows mounted. Typing and switching stayed close to baseline. The [Phase 2](phase-2.md) Source typing p95 spike and [Checkpoint B](checkpoint-b.md) 10,000-ID switch outlier did not recur. The largest unfiltered Source typing p95 was 24.8 ms. Two runs per size cannot settle those findings or establish a speedup.

## Review

Use the separate `tauri-artifacts/Celeste Dialogue Editor - Phase 4.app`. Try changing diagnostic options independently, switching modes with a selection, adjusting playback speed and static mode, and reordering then undoing an entry. Refresh extra resources with an unsaved draft and verify that the draft and undo history survive.

The ARM64 Tauri review app was built without the functional-test feature, with a separate identifier and version 0.1.5. Its renderer JS and CSS SHA-256 checks matched the functional build inputs. Strict ad hoc signature verification, notice comparison, architecture and bundle metadata checks passed. The executable retained the AppKit termination selector and had none of the checked test markers. The app is unnotarized and remains unopened.
