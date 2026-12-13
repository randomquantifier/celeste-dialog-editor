# Checkpoint B · dialogue consistency and source fidelity

Phase 2B passed manual acceptance, including the unsaved changes prompt, and is isolated in `c307545`. Phase 3 keeps version 0.1.5 and adds no dependencies.

## Behavior

Five focused tests reproduced inconsistent recognition and unwanted rewriting before the fixes. In particular, Preview looked up `old ` in `{+ old }`, while rename matched `old`. Applying unmodified properties also rewrote waits, omitted defaults, whitespace and format tags.

- A reference starts with a literal `{+`. For a valid ID, leading and trailing padding is excluded from lookup and retained on disk. This is the intentional change to v0.1.5 expansion. Empty and malformed inserts retain unresolved diagnostics. `{ +ID}` remains an unsupported command. References are case-insensitive. Rename changes just the ID inside an eligible reference.
- A leading `#` after `ID=` is dialogue. A continuation comment stays untouched. The compiler, rename and diagnostics share the authored-line rules. Visual and Source also distinguish these cases.
- Wait syntax and portrait flags use the existing compiler rules. Applying unchanged widget properties or reapplying an effective attribute skips the edit. Picking the current reference retains author casing. Property edits retain surrounding text, extra arguments and delimiters. A simple paired attribute edit changes its parameter in place. Overlapping formatting still uses the existing range planner.
- The test workflow is documented in [Testing](testing.md). Hidden smoke runs use DevTools input. Only the functional-test build changes Tauri activation. Visible benchmarks and native interaction tests require explicit opt-in.

## Verification

TypeScript, Rust formatting, diff checks and hidden Chromium smoke passed. Node passed 92 tests with three opt-in skips. ARM64 release-profile Rust passed 26 with two opt-in tests ignored. All three background packaged WKWebView scenarios passed. The approved full batch passed all 17 packaged scenarios, including those three, native exit recovery and Unicode focus. The new case exercises the actual wait popover, reference picker, clean and dirty state, undo and redo in WKWebView. The runner compared the generated UTF-16LE file byte for byte. Portable fixtures also cover UTF-16BE, UTF-8, mixed line endings and supplementary characters.

### Visible Chromium benchmark

Same alternating standard-renderer workload as the [v0.1.5 baseline](checkpoint-a.md). Values are paired run medians in milliseconds, except retained heap in MiB after collection.

| IDs | Switch editor | Switch preview | Source typing | Visual typing | Dual Visual typing | Retained JS |
| --- | --- | --- | --- | --- | --- | --- |
| 2,000 | 35.2 / 31.0 | 35.9 / 31.8 | 16.7 / 16.8 | 24.8 / 24.9 | 16.8 / 17.5 | 8.3 / 8.3 |
| 10,000 | 30.8 / 42.3 | 31.7 / 43.3 | 16.7 / 16.7 | 24.2 / 24.8 | 23.7 / 25.0 | 13.6 / 13.6 |

All four runs reached the final ID with 16 Explorer and 19 picker rows mounted. Typing medians and heap remained close to baseline. The second 10,000-ID switch result exceeded both v0.1.5 runs (editor 31.9 / 30.0, preview 33.3 / 30.8). Retain this finding for repeat sampling. Two runs cannot establish a trend or a speedup.

## Review application

The separate ARM64 Tauri app uses the Checkpoint B identifier and version 0.1.5. It was built without the functional-test feature. Strict ad hoc signature verification and the bundled notice comparison passed. The executable contained the AppKit termination selector and none of the checked test markers. The app is not notarized and was left unopened.

## Acceptance checks

Open a disposable file containing `A={.50}{+ b }[BIRD flip right normal]` and `B=Hello`. Confirm the reference expands. Apply the existing wait and reference values, then change one portrait property. Check that one undo restores the exact source and clears the dirty indicator. Try renaming B with reference updates and verify the padding survives.

## Deferred

The [Phase 2 report](phase-2.md) retains the prior Chromium selection failures and timing outlier, the intermittent WKWebView Unicode focus timeout, inaccessible-project recovery and platform gaps. Real IME, physical gestures, external resources, native timing and other platforms remain unverified. Padded-ID lookup is covered by synthetic fixtures, without a live game comparison. Selection scope and page affinity remain for the Visual investigation. Complete Phase 5A before finalizing any Phase 4 ownership changes affecting Visual editing or preview navigation.
