# Phase 5A · Visual interaction investigation

Reviewed Checkpoint B before changing state ownership and repeated a footer interaction on the candidate. This is a walkthrough with generated fixtures and code tracing. It establishes reproducible behaviors and design questions. It does not measure how often people encounter them.

## What will change when I apply an attribute?

In hidden Chromium I selected **wif** inside `{>> 2}swift{>>}` with pointer input and entered 1.5 in the speed chip. The selection grew from offsets 48–51 to 49–54. All of **swift** changed speed. In the same harness, selecting **bravo** within a longer size run and applying Wave from the toolbar affected only **bravo**. Dragging from inside one run into the next also selected the invisible closing and opening markup.

The toolbar uses the selection. The attribute bar identifies a run near the selection start. Adding an attribute uses a nonempty selection. Changing or removing an existing attribute uses the run for speed, color, wave, shake and impact, but the selection for size, obfuscation and case shift. The active toolbar style is read at the head, which can be in a different run. Direction, action and effect can therefore all change the apparent target. Color also captures the toolbar selection when its dialog opens. Numeric inputs commit on blur or Enter and reset on Escape. Moving focus can itself commit an edit.

For 5B, compare a consistent selection-first policy with explicitly identified run controls. Include reversed selections, partial paired spans, multirun text, empty carets and click-away. A user should be able to predict the affected characters before committing. Verify exact undo and no-op behavior for each policy.

## Why does the preview sometimes seem to move independently?

The existing Visual page and authoring suites passed 21 tests. For a focused mapping probe I compiled `a{n}b{n}c{n}d{n}e{break}f` followed by a newline and `g` using the visual-pages fixture font. Page numbers below start at one. Offsets are zero-based in the editor projection.

| Header | Offset | Playback lookup | Backward caret | Neutral caret |
| --- | --- | --- | --- | --- |
| Automatic | 16 | 2 | 1 | 2 |
| Explicit | 24 | 3 | 2 | 3 |
| Source line | 26 | 4 | 3 | 4 |

Visual follows the displayed side of an empty caret. Ranges and reference expansions keep the compiler mapping. **From cursor** uses the source offset alone. A follow-up hidden Chromium probe confirmed the visible consequence. Open the second page of the smoke fixture, click the first card's footer, then click **From cursor**. Preview moved from page 1 to page 2 while the head stayed at offset 63 with association −1, just before **Second page**. This does not mean every line end jumps. On the three-card Chromium fixture, clicking after lines one and two then invoking **From cursor** kept offsets 21 and 46 on pages one and two respectively.

A header requests a page without moving the selection. A canvas glyph selects its source through the local reference site when possible. Several expanded pages may share a single call site. Problems navigation can wait for a matching layout while the same view, selection and focus survive. A recently edited entry can still be displaying the previous rendering during compilation. Treating the visible page, requested page and selection as interchangeable would lose intent.

For 5B, test explicit jumps followed by arrow keys, range extension, From cursor, inserted multi-page references, rapid edits and language switches. Decide when playback should honor affinity and when an explicit jump should take precedence. Keep the Windows offset fixtures and verify actual WKWebView behavior separately.

## What owns focus?

A single click on the command grip selects the underlying token. A double click or the adjacent menu opens its properties. The grip starts moving after five pixels and snaps around atomic syntax. Clicking near hidden markup, dragging across a page, dismissing a picker and returning from a numeric field each hand control back to the editor differently. A changed document or detached view can invalidate a captured target. Keep these guards. Check click versus drag, Escape, Enter and focus return with a physical trackpad and real IME before changing gestures.

The earlier intermittent WKWebView Unicode focus timeout remains unresolved. In the packaged font scenario a canvas click first selects both UTF-16 units. The test switches to Visual, focuses the view and waits for CodeMirror's hasFocus before dispatching the forward-associated caret. Mode changes reconfigure the existing editor. In this path CodeMirror checks both document focus and whether the active element is the editor content. The historical timeout did not distinguish loss of window activation from a changed element or detached view. It occurred before the caret mapping assertion. On recurrence, capture those three observations before attempting to restore focus. A passing run cannot exclude it. Chromium composition simulation cannot establish native IME behavior. The separate Explorer drag interception timeout seen in the pre-change hidden run is not evidence of a Visual drag defect.

## Ownership constraints for Phase 4

Keep source and history in the session and editor, selection and affinity in CodeMirror, and playback in the engine. Read current controls without restarting playback or compiling on a speed change. Preserve one-shot page requests, layout freshness checks and deferred navigation. No Phase 5B change to scope, gestures, caret mapping, playback policy or focus is included here.
