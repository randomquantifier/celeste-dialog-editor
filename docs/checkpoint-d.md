# Checkpoint D · stabilization review

Please review the macOS ARM64 candidate before any release action. Metadata remains at 0.1.5. The [stable control](checkpoint-a.md) is tag `v0.1.5` at `de229aa`. The two local commits `48a0d2c` and `929393e` together match the accepted Checkpoint C tree `e125202` exactly. The original combined commit remains available on the local branch `codex/checkpoint-c-original`.

## Engineering assessment

The application keeps its source-first design. The largest improvement is that fewer independent decisions can disagree about a draft, a lookup or a user action. [App](architecture.md) still coordinates the workspace. It has real complexity around asynchronous replacement, two-pane editing and nested references. Those boundaries have focused checks. Splitting App further would need evidence of an ownership problem.

| Area | Cumulative change since v0.1.5 |
| --- | --- |
| [Packaging and tests](checkpoint-a.md) | Retired Electron distribution and obsolete overrides. Moved the Electron-only YAML and ZIP readers to development. Non-root npm lock entries fell from 359 to 98. Moved regression cases from retired formatting helpers to the live planner. |
| [Reliability](phase-2.md) | One live renderer check protects Quit, close and app exit. Removed Tauri’s dirty mirror and notification retries. Preserve history and newer drafts during failed or overlapping reads. Publish parsed resources with their revision. |
| [Fidelity](checkpoint-b.md) | Shared recognition for authored lines and inserts. Preserve comments, unknown syntax, encoding and formatting on untouched ranges. A no-op leaves history and dirty state alone. |
| [State](phase-4.md) | Combined duplicate activation and settings paths. Removed redundant drag identity, picker state, redraws, playback mirrors and listener churn. Kept stale-result guards, snapshots, CodeMirror compartments and separate structural history. |
| [Compatibility](dialogue-behavior.md#inserted-dialogue-and-padding) | Corrected the interim padding rule. Leading whitespace after `+` is skipped. Trailing whitespace stays in the key. Unresolved keys remain visible to diagnostics and untouched by rename. |
| [Visual](checkpoint-c.md#interactions) | Selection scope across eight effects, overlap and direction preservation, caret affinity, latest navigation and composition-safe chip handling. |
| Phases 6 and 7 | Shared generated dialogue, hidden measurement logic and standalone font staging steps. Consolidated test flag setup and linked current maintenance docs from the README. Kept the existing suites and historical records. No production code, cache policy or dependency changes after Checkpoint C. |

## Performance investigation

macOS 26.6.2 ARM64, Node 26.12.0, Electron 45.6.0 and Rust 1.95.0. Generated profiles and resources only. No foreground approval for D. The [visible control](checkpoint-a.md#measurements) and [Checkpoint C](checkpoint-c.md#performance) are the last comparable presentation results. At 10,000 IDs Source typing rose from 16.8/16.7 ms to 16.8/31.0 ms in those pairs, and editor switching from 31.9/30.0 to 34.4/33.5 ms. That benchmark includes input delivery, display callbacks and, for switching, filtering and focus.

The [hidden probe](performance.md#background-measurements) separates synchronous editing from click-to-heading and click-to-ready-Preview. Each launch uses 60 Source insertions and 36 switches. The same generated short and long entries alternate in a visible portion of the unfiltered list. Times below are pooled median / nearest-rank p95 in ms. They exclude physical input and paint.

### Packaged Tauri

One disposable release-profile WKWebView launch per size, three rounds per launch. A preliminary polling implementation exceeded its 120-second watchdog. Switching now observes DOM mutations. Only the separate resource probe has a five-minute watchdog. The regular native cases retain their existing limits.

| IDs | Source dispatch | Editor heading | Preview ready | Same-turn zero-delay timer |
| --- | --- | --- | --- | --- |
| 2,000 | 2 / 6 | 3 / 28 | 7 / 1,006 | 3 / 989 |
| 10,000 | 3 / 13 | 5 / 47 | 9 / 1,009 | 5 / 988 |

Three switches per size took more than a second to reach Preview. The independent timer took 966–990 ms on those six clicks. Preview schedules compilation on a zero-delay timer when changing entries. This supports a background scheduling explanation for these native tails. It cannot explain the earlier foreground Chromium result. A prior eight-cycle rehearsal also saw about one second at p95.

### Native resource lifetimes

Each launch performed 32 project switches, 16 resource refreshes, 16 reference previews and 16 standalone font generations using the fixture OTC. All 32 staged previews rendered and closing the dialog removed every corresponding job from the native registry. The generated English files matched their inputs. One 1,800 × 400 canvas remained mounted at every sample.

| IDs | Host RSS first → last, MiB | Range, MiB | Canvas and bitmap wrappers created | Live first → last | Final logical pixels |
| --- | --- | --- | --- | --- | --- |
| 2,000 | 113.58 → 104.12 | 104.12–113.72 | 1,055 | 39 → 279 | 16.26 M |
| 10,000 | 114.95 → 112.95 | 112.81–115.22 | 1,061 | 51 → 344 | 21.37 M |

RSS covers the Tauri host process only. The live counts are weak references to newly created surfaces after timing, including offscreen canvases. WebKit controls collection. Logical area can include shared storage and excludes unobserved native allocations. Neither measure gives WebContent heap, GPU residency or peak bytes.

### Why older surfaces survived

Both WebViews retained some cycle-one images at cycle 16. In a separate hidden WKWebView control for each size, I tagged weak references by operation and counted the callbacks requested by [closePicker](../src/renderer/authoring.tsx). The picker queues a focus check on the next animation frame. The first eight checks never ran during the experiment. A pending callback holds the editor target across subsequent project switches.

For cycles 9–16 I suppressed only that focus callback in the disposable test. At cycles 12, 14 and 16 each run had exactly 120 surfaces older than two cycles, all created during refresh. That is 15 per originally queued callback, including one 16 × 16 bitmap, two atlas-sized canvases, one textbox surface and eleven glyph tiles. None of the older surfaces were created by font generation or the picker's own rendering. The temporary interception was removed after the control. The normal tests and production bundle retain the focus behavior.

This establishes retention when repeatedly driving a suspended window. It leaves open whether any of those resources survive a regular frame after resuming. Keep this separate from native stage disposal, and check minimize, restore and focus return during manual review. A cache eviction change would miss the observed cause.

### Chromium control

I rebuilt the tagged renderer with its original TypeScript settings and verified its JS and CSS SHA-256 hashes against Checkpoint A. Both versions used the current hidden Electron host and preload. A first series overlapped compilation during the last pair and showed elevated Preview tails in both renderers. The final series ran separately with the timer control. Each size had three paired launches with the candidate first in the middle pair.

| Chromium renderer · IDs | Source dispatch | Editor heading | Preview ready | Post-GC JS heap at cycle 8, MiB |
| --- | --- | --- | --- | --- |
| v0.1.5 · 2,000 | 1.8 / 4.1 | 2.2 / 4.9 | 4.4 / 12.7 | 6.52–6.54 |
| D · 2,000 | 2.3 / 4.2 | 2.3 / 5.8 | 4.7 / 15.1 | 6.55–6.56 |
| v0.1.5 · 10,000 | 2.6 / 5.1 | 3.6 / 6.6 | 6.7 / 15.1 | 8.75 |
| D · 10,000 | 2.6 / 5.5 | 3.5 / 5.9 | 6.5 / 13.8 | 8.75–8.76 |

The 2,000-ID candidate medians were slightly higher. At 10,000 IDs the synchronous Source median matched and switches were close. No consistent shift explains the visible outlier. Keep the visible repeat open. These results support leaving the existing optimizations alone.

Each Chromium launch included 16 project changes, eight refreshes and eight picker previews. Heap rose about 0.4 MiB from the first collection to the eighth in both builds. All 96 collections found 28 live surfaces from the current cycle alone, out of 57 new ones per cycle. Their area was 1,643,120 pixels, about 6.27 MiB at four bytes per pixel. This fixture uses packed atlas canvases. An initial bitmap-only probe missed them. Chromium does not exercise the native font generator.

## Final verification

- TypeScript, the offline npm dependency tree, both renderer builds, Rust formatting, test script syntax, the foreground guard and diff checks passed. Portable tests passed 93 with three optional skips. Release-profile ARM64 Rust tests passed 26 with two ignored opt-in cases.
- Hidden Chromium smoke passed, covering source and Visual edits, command movement, simulated composition, preview navigation, project recovery, bilingual save, diagnostics and settings.
- All three standard hidden packaged WKWebView scenarios passed. They covered preset and cache isolation, source fidelity and history, staged pixels, ZIP export, font install and merge, draft retention and refreshed missing glyphs. The active editor element was connected while the hidden document and CodeMirror lacked focus. The separate measurement runs do not count as foreground interaction passes.
- The unopened `tauri-artifacts/Celeste Dialogue Editor - Checkpoint D.app` is a locked release-profile ARM64 Tauri build. Its separate identifier is `io.github.randomquantifier.celeste-dialog-editor-checkpoint-d`. Both version fields remain 0.1.5. Strict ad hoc signature verification passed. It is not notarized.
- The build omitted `functional-test`, profiling branches were disabled, the checked functional and measurement markers were absent from the executable and the AppKit termination selector was present. Renderer JS and CSS hashes matched the final packaged test inputs. The executable SHA-256 is `d653937a803178398842bbf1480656c11ac6be00f0ae38a711300360164d177f`.
- MIT license, notices and the generated license tree matched the build inputs. Inventory covers 288 Rust crates, 15 JS packages and FreeType. Fifteen Rust entries have no collected notice text. Follow up on the existing distribution review before publication.

## Verification limits and acceptance

- Checkpoint C passed all 17 packaged scenarios and manual acceptance before these test and documentation changes. At D the foreground batch was declined. Native focus, Unicode selection, menu shortcuts, exit sheets, restart, visible typing and switching, the long Chromium drag stress run and visible effects timing were not rerun. The original WKWebView Unicode focus timeout remains historically unexplained.
- Physical IME and clipboard, interaction after window restoration, production-profile migration and cold startup remain manual checks. Recovery if the original directory disappears during a cancelled switch remains unverified. A partial refresh can leave languages on different valid resource snapshots.
- No personal game files, mod libraries or network fonts were used. Corpus, real atlas, installed dependency resolution, resource parity, the pinned outline download and external font lab remain opt-in. Confirm runtime differences for compiled exports and third-party game overrides separately.
- Only the local ARM64 Mac was exercised. Intel macOS, the macOS 14 floor, Windows WebView2, Linux WebKitGTK, clean installations, hosted installers, distribution signatures, notarization and installer checksums require separate verification. Retain the [notice review](experimental-release.md) for missing upstream texts and the Linux AppImage.

### Suggested manual checks

Use disposable copies. Quit immediately after typing, cancel and continue editing. Save and quit cleanly. In a bilingual draft refresh resources and exercise a conflict or failed reload. Select part of an overlapping effect backwards, edit it and undo. Check both sides of a page seam with **From cursor** and try composing near a command. Open and dismiss the reference picker, minimize and restore the app, then switch projects and check focus. Generate a local font preview, close it without installing and reopen the generator.

## Proposed patch release

Recommend **0.1.6** for the existing feature set. No version, tag, push or publication change is part of this review.

### Draft release notes

- Fixed a macOS Quit path that could discard unsaved dialogue without asking. Cancelling leaves the draft editable.
- Made project switching, resource refresh, saving and failed reloads safer when editing continues.
- Preserved original spacing, comments and command spelling in untouched source. Applying unchanged properties leaves undo history alone.
- Aligned Preview, diagnostics and rename with the game's reference whitespace rules. Check trailing spaces in unresolved inserts.
- Made Visual formatting follow the selected text across effects. Improved page-boundary navigation, undo and command handling during composition.

### 简体中文

- 修复了 macOS 上退出时可能未提示保存就丢失修改的问题。取消退出后可继续编辑。
- 改进了切换项目、刷新资源、保存和重新加载失败时对草稿的保护。
- 保留未修改部分的空白、注释和指令写法。直接应用未更改的属性不会产生撤销记录。
- 预览、诊断和重命名现在遵循游戏的引用空白规则。若引用无法解析，请检查 ID 末尾是否有空格。
- 可视化编辑器中的格式操作统一以选区为准，并改进了分页边界导航、撤销和输入法组字期间的指令交互。
