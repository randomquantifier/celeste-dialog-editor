# Checkpoint C · Visual interaction refinement

Phase 4 was accepted and committed separately in `d6e5722`. The reference correction and Phase 5B await review. The version remains 0.1.5. No new dependencies, pending formatting state or Phase 6 changes.

## Where responsibility lives

| Before Phase 4 | After Phase 4 |
| --- | --- |
| App reconciled several diagnostic settings, duplicate paths for accepting projects, separate drag identities and changing window subscriptions. | App owns workspace decisions, active panes and shared settings. One decision distinguishes replacing a project from refreshing its resources. Window actions see current settings and menus without reinstalling listeners. |
| Editor and Preview maintained additional copies of mounting options, picker state and playback controls. | CodeMirror owns editing, selection and undo. The session owns source revisions and exact file bytes. Preview owns playback. React controls have a single stored value. Layouts connect these parts through session, entry and revision checks. |

Checkpoint C adds preview context to the layout check. It reuses the deferred Problems selection for ordinary Visual caret moves during compilation. A newer header replaces that intent, a newer caret cancels the pending header, and switching away retires an unhandled request. The engine samples playback immediately before replacing a prepared score, so navigation during asynchronous asset work survives. No new request counter is involved.

## Independent reference correction

I rechecked both installed assemblies against the hashes recorded for Phase 4 and inspected the text loaders. Both pass group 1 of `\{\+\s*(.*?)\}` directly to case-insensitive lookup. Replaying those regexes in Mono with one key confirmed the outcomes below. The check covers the installed text loaders. It does not establish live gameplay, compiled exports or third-party overrides.

With only ID defined, `{+ id}` resolves. `{+ id }` formerly expanded too. It now produces `[XXX]` with an unresolved-insert note and a command warning on the source span. Glyph analysis does not follow it to ID. Rename leaves it untouched. Applying an unchanged picker preserves the authored text. An explicit replacement edits the complete key. The header-line rename test still compares the entire UTF-16BE file, including the unchanged continuation comment.

## Interactions

| Action | Observed before | Checkpoint C |
| --- | --- | --- |
| Select **wif** backwards in **swift**, remove speed | All five characters lost speed and the selection became forward | Only **wif** loses speed. The selection remains backward and one undo restores it. |
| Edit an attribute with a caret and no range | Control operates on its run | Same. The toolbar's existing insertion behavior is also preserved. |
| Start a selection on a command or hidden syntax | A preceding run could supply the bar | The first intersecting text run supplies the controls. A command alone cannot change neighboring text. |
| Click the first card footer and use **From cursor** | Preview moved to page 2 with the same backward caret at offset 63 | Preview stays at the end of page 1. Forward association at the same boundary maps to page 2. Source mode keeps the compiler mapping. |
| Edit, click a header and move the caret before layout finishes | The older header won in both directions | The latest navigation wins. The reverse order was checked too. |
| Leave during a pending page 2 jump, then return | Page 2 could replay on return | The abandoned request expires. |
| Click a wait command while composing in **swift** | Chromium opened the command editor and moved selection onto the wait | The chip leaves composition alone. Committing **中** yielded **sw中ift** with the wait intact. |

All eight effects use the same selection rule for adding, editing and removing through the attribute bar. Existing code still owns formatting transitions, nested color restoration, atomic commands and history. The review found no reason to change the grip threshold, drop snapping, hover geometry, wrapping, page insertion or scrolling model. Multi-page references still share an authored call site.

## Manual acceptance

Use disposable dialogue. A compact starting fixture follows.

```text
ID=OK
CHECK={.50}{~}{>> 2}swift{>>}{/~}{break}Second page
REF={+ ID} and {+ ID }
```

1. In Visual, drag backwards over **wif**. Change speed, then undo and redo. Check the neighboring letters, Wave and selection direction. Repeat with a caret alone to check the run.
2. Drag across a hidden tag and a command. Check attribute placement, click the wait, cancel its properties and confirm the original spelling in Source.
3. Click the first card footer, then **From cursor**. Compare with a forward caret on the second card. Type, jump pages and immediately move the caret or switch entries.
4. Use a physical CJK input method in a wrapped run. Exercise commit and cancel near a command. Check focus, scroll position, exact text and undo.
5. Confirm only the first reference expands. Apply the second unchanged, then explicitly select ID to repair it. Undo and check source, dirty state and the warning.

## Verification

- TypeScript, Rust formatting, test script syntax and diff checks passed. Portable tests passed 93 with three opt-in skips. ARM64 release-profile Rust passed 26 with two ignored opt-in cases. No real game corpus, mod library or downloads were used for regression tests.
- Three focused reference checks failed before the correction. The passing set includes leading and trailing whitespace, invalid keys left through rename, diagnostic spans, byte preservation and explicit replacement. The packaged test also checked unchanged Apply and dirty state on UTF-16LE data.
- Hidden Chromium smoke passed. It covered native pointer sequences within Chromium, simulated composition, bilingual and narrow layouts, wrapped text, command drag, controls, undo, selection direction, delayed layout in both orders and switching away during a pending jump. The temporary speed probe showed the backward selection retaining the same three characters after removal. A first test attempt returned a DOM node through DevTools and failed serialization. The assertion now reads a boolean.
- The three background packaged cases passed. The approved batch passed all 17 Tauri scenarios including those three. WKWebView exercised all eight removal controls on a backward supplementary-character selection inside an overlapping effect, exact undo, From cursor at a shared page boundary, native shortcuts, cancellation, dirty and clean exits, diagnostics and restart isolation.

### Focus investigation

The hidden packaged app had a connected, current editor with its content element active after focus. The document lacked focus, so CodeMirror reported false. A first attempt to exercise the measured attribute layer in that environment timed out waiting for Wave. These controls now run in the visible font scenario. The foreground Unicode test recorded document focus, active content, connected DOM, current view and CodeMirror focus all true. The actual caret, page and glyph assertions then passed. No focus requirement, timeout or production activation behavior was relaxed.

This demonstrates a test environment condition that produces the same focus symptom independently of Unicode handling. The historical run has no equivalent observations. Its root cause remains unknown. The test now records these values on failure before attempting any recovery. Physical IME, trackpad gestures, clipboard, native timing, Windows and Linux remain unverified.

### Performance

Same visible Chromium workload as [v0.1.5](checkpoint-a.md), alternating 2,000 and 10,000 generated IDs twice. Each pair shows run medians in ms except for retained JS heap in MiB after collection. Each typing stage measures ten insertions including two paint callbacks.

| IDs | Editor switch | Preview switch | Source typing | Visual typing | Dual Visual typing | Heap |
| --- | --- | --- | --- | --- | --- | --- |
| 2,000 | 33.8 / 27.9 | 34.7 / 28.9 | 16.7 / 16.7 | 24.9 / 24.9 | 16.9 / 16.9 | 8.3 / 8.3 |
| 10,000 | 34.4 / 33.5 | 35.3 / 34.1 | 16.8 / 31.0 | 24.8 / 24.9 | 24.9 / 25.0 | 13.6 / 13.6 |

The 10,000-ID Source results are mixed. The second median was 31.0 ms with a 53.6 ms p95, above the v0.1.5 medians of 16.8 and 16.7 ms. Switching at that size was slightly slower than both baseline runs. Both Source runs recorded one Explorer row mutation. Whole-run script time was 795 / 807 ms against Phase 4's 751 / 761 ms. These totals cannot isolate a typing cost. All runs reached the final ID with 16 Explorer and 19 picker rows mounted. Heap and Visual typing remained close to baseline. Keep the Source and switching results open for another controlled visible comparison. Hidden timings cannot resolve them.

### Review application

The unopened `tauri-artifacts/Celeste Dialogue Editor - Checkpoint C.app` is a separate ARM64 Tauri build, version 0.1.5. Profiling was off and the functional-test feature was omitted. Renderer JS and CSS SHA-256 values matched the packaged functional build inputs. Strict ad hoc signature verification, notice comparison, architecture, identifier, version and AppKit termination selector checks passed. The checked test markers were absent. The bundle is not notarized.
