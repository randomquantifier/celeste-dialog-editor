# Editor performance

Use the [v0.1.5 control](checkpoint-a.md#measurements) and [Checkpoint C results](checkpoint-c.md#performance) for visible comparisons. The [Checkpoint D report](checkpoint-d.md) records separate hidden measurements. Earlier real-project and cache results below are historical.

## Background measurements

Run each command separately, with profiling off and generated fixtures. The packaged command runs both sizes. Each process reports JSON with three rounds of raw samples, then eight lifetime observations in Chromium or sixteen in WKWebView.

```sh
npm run build
BENCH_IDS=2000 node tests/performance-electron.mjs --background-probe
BENCH_IDS=10000 node tests/performance-electron.mjs --background-probe
npm run test:tauri -- --background-probe
```

The [shared probe](../tests/support/background-probe.js) measures synchronous CodeMirror Source dispatch. It restores the entry and checks cleanliness. It alternates short and long entries, observing the heading and a matching, ready Preview in the DOM. These intervals exclude physical key delivery and display presentation. A zero-delay timer posted after each click helps detect background scheduling delays. Timer precision and background load still matter.

Each cycle opens the alternate project, returns, refreshes resources and renders a reference before closing its picker. WKWebView also renders and discards a local standalone font stage and checks that its ID is gone. Chromium reports JS heap after explicit collection. Tauri samples the native host process RSS in KiB. Weak references count surviving bitmap and canvas wrappers created during the cycles. Summed pixel area estimates logical image size. It excludes initial allocations and cannot measure graphics memory. Mounted canvas area can overlap the tracked set. Never add these quantities together. A hidden WKWebView can suspend the picker’s deferred focus callback indefinitely. See the [isolation experiment](checkpoint-d.md#why-older-surfaces-survived) and the [v0.1.6 foreground follow-up](experimental-release.md#reference-picker-resumption) before interpreting old surfaces as a cache leak.

## Reproduce the visible measurements

The default benchmark generates Content and a controlled Mods library, matching English and French files, and a disposable Electron profile. An explicitly configured real-project run reads the supplied project and keeps edits in memory. See the [testing guide](testing.md) for inputs and cleanup.

```sh
npm ci
npm run build
BENCH_IDS=2000 node tests/performance-electron.mjs --foreground
BENCH_IDS=10000 node tests/performance-electron.mjs --foreground

CELESTE_TEST_REAL=1 CELESTE_CONTENT_DIR="/path/to/Celeste/Content" \
  BENCH_MOD_DIR="/path/to/unpacked/SecretSantaCollab2026" \
  BENCH_SHORT_ID="SSC2025_0_Lobbies_1_Easy" \
  BENCH_LONG_ID="SSC2025_corkr900_cs_pirateship" \
  BENCH_CPU_PROFILE="/tmp/celeste-editor.cpuprofile" \
  node tests/performance-electron.mjs --foreground
```

For the stable comparison use a normal build. To include React and internal profiling in a separate investigation, build with `CELESTE_PROFILE=1 npm run build`.

The Chrome DevTools Protocol sends native typing, caret, and Shift-selection input and waits for two animation frames. Those times include dispatch, renderer work, and the display refresh interval. The script also measures process launch to first preview, editor switching, switch to rendered preview, document editing, language preparation, layout compilation, React Profiler commits, DOM nodes, and heap usage before and after an explicit collection. Interactive cases use ten samples each and switching uses eight. The generated fixtures also verify that Locate reaches the last offscreen ID and that both lists keep a bounded number of mounted rows. Load the optional CPU profile in Chromium DevTools or another CPU profile viewer. Run a normal `npm run build` to restore the production renderer after profiling.

## Secret Santa comparison

Measured on macOS ARM64 using the same installed Secret Santa Collab English file and its installed dependencies in both runs. The file had 1,773 headers and 10,643 logical lines. The real two-pane run used the English cutscene with its translation absent in the mod. The synthetic runs exercised both languages with matching entries. Values below are medians unless indicated otherwise. These are paired observations from one machine. File caches and desktop scheduling will vary between runs.

| Metric | Before | After |
| --- | ---: | ---: |
| Launch to first preview | 17.59 s | 11.02 s |
| Open-project IPC, including installed pack discovery | 12.54 s | 9.02 s |
| Switch ID to editor paint | 968 ms | 41 ms |
| Switch ID to ready preview | 971 ms | 42 ms |
| Source caret/selection, unfiltered | 316 ms | 17 ms |
| Source typing, unfiltered | 617 ms | 17 ms |
| Source typing, filtered | 207 ms | 17 ms |
| Visual typing, long entry, unfiltered | 638 ms | 25 ms |
| Visual typing, long entry, filtered | 217 ms | 24 ms |
| Visual typing, two panes, unfiltered | 864 ms | 25 ms |
| Document edit, Source/unfiltered | 4.1 ms | 0.5 ms |
| Language preparation, Source/unfiltered | 131.5 ms | 0.1 ms |
| Compile/layout, long Visual/unfiltered | 0.7 ms | 0.8 ms |
| React Profiler commits in the Source/unfiltered stage | 42 | 33 |
| Total React render work in that stage | 9,850 ms | 3.6 ms |
| Mounted explorer rows in that stage | 1,769 | 17 |
| Renderer DOM nodes after initial preview | 7,451 | 444 |
| JS heap used after initial preview | 50.8 MB | 11.2 MB |
| JS heap retained after the test and an explicit collection | 11.8 MB | 17.4 MB |
| Garbage collector CPU time sampled during the profile | 1,671 ms | 47 ms |

The baseline CPU profile was dominated by `getEntry()` and its `findLast()` callback. Both ran during app-wide caret and text updates. Filtering cut row work even before virtualization, but ID enumeration still scanned the full file. Most preview delay came from rebuilding merged language data and origins. The core layout calculation was already sub-millisecond in the measured cases.

In the generated 2,000- and 10,000-ID runs, the explorer mounted 17 rows and the picker mounted 19 at the tested viewport. Source typing medians were 17.7 and 17.6 ms. Two-pane Visual typing was 26.0 and 25.3 ms. The 10,000-ID Source caret p95 reached 60.2 ms in the ten-sample unfiltered run. The median was 16.8 ms.

Initial opening is now dominated by disk discovery and indexing of installed resources. Cold resource discovery remains a future optimization opportunity. Editing keeps bounded caches for mapped entries and layouts. In this test the caches retained more heap after repeated use, while the profile spent less time collecting garbage. Text edits still adjust offsets for following entries when their positions move. Filesystem discovery remains asynchronous, and layout stays in the renderer because indexing, deferred parsing, and caching removed the measured interactive bottlenecks.

## Cache lifetime checks

The renderer keys mapped language data by its immutable source snapshot and rebuilds the resource chain when a project refresh changes dependencies. Mapped entries are capped at 96 per language, and preview layouts at 12 per snapshot. The layout key includes the dialogue ID and the runtime name overrides. Editing a referenced entry invalidates caller layouts with the previous snapshot. Revision and snapshot checks guard publication when asynchronous texture work finishes after a switch or an edit.

The preview releases the previous project’s renderer and page request when switching projects. It retains portrait textures for the current dialogue and bounds tinted glyph tiles by both entry count and estimated pixel bytes (4,096 tiles and 32 MiB). Revisiting a dialogue with different portraits may involve decoding them again. Font pages and GUI atlas images remain scoped to the current project or picker. Project-sized drafts and CodeMirror undo histories stay with their language sessions.

The opt-in stress run uses synthetic files. Run it with the production build to exclude React profiling samples from the heap measurement.

```sh
npm run build
BENCH_IDS=10000 BENCH_STRESS=1 node tests/performance-electron.mjs --foreground
```

It checks live nested-reference changes, virtual-window keyboard navigation, inline renaming, dragging across a virtual window, and Locate. It then performs 960 edits across twelve project switches and checks that the retained JavaScript heap stabilizes after explicit collections. The production run on macOS ARM64 retained 10.9–11.3 MB of JavaScript heap after collection. The asset limits and project-scope checks also cover decoded resources held outside that heap.
