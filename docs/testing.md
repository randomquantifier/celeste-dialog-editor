# Testing the desktop editor

Install Node.js 24 or later and run `npm ci`. The routine suites generate their own game-format dialogue, bitmap metrics, atlas pages, a geometric portrait, an emoji, and a sibling Mods library with a test dependency. No installed game files or third-party mod assets are needed. The generated shapes test decoding, rendering, and hit testing. Visual fidelity against vanilla art is covered by the optional checks.

| Command | Coverage and prerequisites |
| --- | --- |
| `npm run check` and `npm test` | TypeScript and portable Node tests. Optional real-resource tests skip by default. |
| `npm run smoke` | Hidden Electron/Chromium regression suite. Requires a desktop session and loopback DevTools. Uses target-local input and focus emulation. |
| `npm run test:tauri` | Hidden packaged WKWebView checks for unchanged property edits, undo/redo, font sources and generation. Requires macOS 14+, Rust, Xcode command-line tools and a logged-in desktop session. |
| `npm run test:tauri -- --foreground` | Full packaged suite. Adds AppKit shortcuts and menus, cancellation and discard, project editing, restart, Problems, bilingual navigation, Unicode focus and optional font lab checks. |
| `npm run test:tauri -- --background-probe` and `npm run bench -- --background-probe` | Separate generated workloads for hidden Source dispatch, switch readiness and resource lifetimes. Run the regular suites as well. |
| `npm run bench -- --foreground` | Visible Chromium benchmark. Comparing presentation latency requires foreground scheduling. |
| `npm run build:tauri` then `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Native unit tests. Use the platform Rust dependencies in the [desktop workflow](../.github/workflows/desktop.yml). On a clean checkout, generate notice resources with `node scripts/bundle-notices.mjs <rust-target>` when required by the Tauri build configuration. |

Native builds also require CMake 3.16 or newer and the target C compiler. `npm run build:tauri` prepares the pinned FreeType source archive before compiling the renderer. To prepare from an existing copy, set `CELESTE_FREETYPE_ARCHIVE` to the archive path and run `npm run prepare:freetype`. The cached archive is verified by SHA-256 and Cargo builds it without fetching source. Native font tests use the [geometric outlines](../src-tauri/tests/fixtures/fontgen/README.md) checked into the repository. They do not need the Python lab environment, a font download, or an installed game.

## Foreground work

Run builds, unit tests and compatible desktop tests in the background. For stabilization work, ask for approval once before a batch of visible tests. The foreground Tauri command keeps compatible cases hidden. Native key equivalents, window exit sheets and focused Visual caret checks need an active app. The project scenario mixes these with edits that its restart check depends on, so they run together. AppKit events are posted to the disposable application’s queue. Physical gestures, IME and system clipboard behavior remain manual checks.

The Electron smoke suite uses a hidden window by default. For an approved visible reproduction use `npm run smoke -- --foreground`. The visible benchmark requires `--foreground`. The [hidden probe](performance.md#background-measurements) measures separate work without activation. Never substitute hidden timings for the visible baseline. Leave review bundles unopened for manual acceptance.

## Profiles and cleanup

On Windows, use a short absolute `CARGO_TARGET_DIR` if MSBuild reports a FileTracker error in FreeType's CMake compiler probe. The desktop workflow uses a short Windows build directory for that reason.

Electron tests pass a fresh `--user-data-dir`. The fixture includes a controlled `Mods` directory next to `Content`, so production discovery follows its normal rules without reaching a personal library. The smoke test uses a single disposable profile for its save and restart checks, and directs downloads into that profile's temporary directory tree.

The Tauri runner builds a bundle with a separate identifier and the `functional-test` Cargo feature. It refuses to configure a production identifier and requires a marked disposable directory. All Tauri app directory APIs point to the temporary profile. WKWebView uses a nonpersistent store, and the test checks that a storage sentinel disappears on restart while generated preferences and dialogue saves persist. The native test build also rejects project paths outside its fixed generated fixture. The hidden probe additionally permits its own second generated project for repeated switches. Production builds omit the test feature and use the normal `npm run package` or Tauri release command.

The runner uses `src-tauri/target/functional-test` by default. Set `CELESTE_TAURI_TEST_TARGET_DIR` to reuse a different dedicated QA Cargo cache. The runner removes the test bundle it created and leaves Cargo cache outputs for future runs. It refuses to replace a test bundle already present at that location.

Desktop runners wait for the app process to exit before removing their temporary projects and profiles. Standard build outputs such as `dist` and `dist-tauri` remain reusable. A forced process termination or host shutdown can interrupt test cleanup. Tests do not clear shared OS filesystem caches, Cargo caches, or existing release packages.

## Everest bitmap fonts

The packaged Tauri suite generates an authored custom face in an active folder and a dependency ZIP. It checks multipage rendering, glyph precedence at a shared FNT path, a separate FNT path declaring the same face and size, GUI atlas and loose-page collisions, and the agreement between Preview and Problems for missing, corrupt, and out-of-bounds pages.

The editor discovers XML `.fnt` files recursively under `Dialog`. During registration, mod paths are visited in mounted order, followed by vanilla-only paths. At a shared FNT path, vanilla glyphs win, followed by the first mounted layer to supply each glyph. For page images, the effective GUI atlas key wins first. A loose PNG is resolved by its path relative to the FNT, with the last mounted layer winning over earlier layers and vanilla. Preview and Problems share page validation, and an unreadable page leaves that face's coverage unknown.

The editor uses its resolved dependencies, explicit packs, and active mod. Everest uses the complete running game's content and load order, so an extra mod or a different order can change the registered face, the winning glyphs, or the selected texture. Folder enumeration is deterministic in the editor and can differ from the game for equally sized files at different paths. The editor resolves packed vanilla GUI regions and mounted PNG overrides. Optional Everest atlas texture metadata and game code that alters fonts or atlases at runtime remain outside this lookup.

The font fixture also tests supplementary code points, UTF-16 selection and page synchronization in Visual Mode, and authored and inherited fractional `FONT` values. For text resources, an established vanilla header with a language label or icon wins. Otherwise, dependency headers and the authored file apply in mounted order, and a later `LANGUAGE` declaration clears the preceding font selection. The editor resolves headers from text. Everest can additionally inherit metadata from compiled `.txt.export` files. [Everest language parsing](https://github.com/EverestAPI/Everest/blob/2f3e19460c0b38a38b4e231ab82fe139d2d1ed3f/Celeste.Mod.mm/Patches/Language.cs) · [Everest language merge](https://github.com/EverestAPI/Everest/blob/2f3e19460c0b38a38b4e231ab82fe139d2d1ed3f/Celeste.Mod.mm/Patches/Dialog.cs)

FancyText measures and wraps in the selected bitmap bucket's units, including its line height. For drawing, the requested size and the active scale select the effect bucket. Its bitmap and offsets are scaled by the requested size divided by that bucket's size. Preview keeps the layout glyph as a fallback when the draw bucket lacks it. Problems reports coverage for the layout bucket. [FancyText reference](https://github.com/TheCyndaquilDecompilers/Celeste_Decompiled/blob/e9f9661dc1bff4398c0bcd9519ea5cffe3c6eaca/Celeste/FancyText.cs)

The optional font lab check uses `CELESTE_FONT_LAB_RESULTS` to load generated research output in packaged WKWebView. The runner stages a copy in its existing test-owned project and uses the same disposable profile. It reports missing input descriptors as skips. The default suite requires neither a generator nor external font files. [Font lab setup and measurements](../research/font-lab/README.md)

Preset cache tests use the geometric outline fixture and in-process download streams. They cover progress, cancellation, retry, invalid responses, concurrent requests, offline reuse, and local selection. The packaged WKWebView check reads the native preset registry against its empty disposable cache. External preset downloads are disabled in the functional-test bundle. Run `CELESTE_TAURI_FONT_SOURCES_ONLY=1 npm run test:tauri` to run just the packaged font-source check.

The packaged Font Generator check opens the generator from Problems and exercises the default scope, effective preset selection, unsaved dialogue, mounted coverage, dialogue inserts, and character filtering. It drives transfers through a controlled UI bridge and generation through the native backend with a test-owned font collection. It also checks cancellation, stale results, standalone face selection, and staged FNT and PNG data. Run `CELESTE_TAURI_FONT_GENERATOR_ONLY=1 npm run test:tauri` to run this check and the packaged font-source check with disposable profiles.

The same check inspects the pixels of the staged bitmap preview, opens the resource ZIP, and verifies that a second export to the same destination is refused. It cancels an Add to Current Mod review, confirms a first addition, and then confirms a merge into the existing descriptor. Both commits refresh Preview and Problems while the unsaved dialogue draft and on-disk dialogue bytes are preserved.

Direct installation rechecks the resource snapshot and destination when the user confirms. A merge retains existing glyph records, kerning, and page IDs. New pages publish with exclusive creation, and the descriptor publishes last through exclusive creation or an atomic replacement of the reviewed descriptor. A failed commit rolls back pages created by that attempt when their identities and bytes still match. An interrupted process may leave unreferenced pages. Retrying the same output can reuse byte-identical pages. Conflicting files require a different output. Native fixture tests exercise recovery, collisions, and preservation of an existing descriptor. ZIP export is a separate resource archive with the original virtual FNT path and generated pages.

Font calibration is separate from regression testing. Its scripts, inputs to the comparisons, and accepted results are documented in the [preset calibration guide](../research/font-lab/vanilla-presets/README.md). Store real outlines and extracted assets outside the checkout. For package-size checks, compare matching architectures and formats by byte length against the signed or unsigned installer of the same kind from the baseline release. CI packaging verifies that native code compiles and tests pass on the matrix runners. Launch and installer checks on clean machines are separate.

To check the production Simplified Chinese download explicitly, run the opt-in Rust test below with HTTPS access to the pinned upstream source. It uses a disposable cache, checks the outline identity and SHA-256, and compares the production glyph masks and metrics for the 62 glyphs from the 4A evaluation. No installed game or production profile is used.

```sh
CELESTE_TEST_REAL=1 CELESTE_TEST_PINNED_CHINESE=1 \
  cargo test --locked --manifest-path src-tauri/Cargo.toml --lib pinned_chinese_outline -- --ignored --nocapture
```

## Benchmark and artifact options

- `BENCH_EFFECTS=1 npm run bench -- --foreground` adds a synthetic entry with size, Wave, case shift and full obfuscation. It records paint times, unique drawn canvas tiles, typing latency and editor mutations during animation.
- `BENCH_IDS` controls the synthetic entry count, with 2,000 as the default. It is the only benchmark option for the Chromium background probe. The remaining options require a visible run. `BENCH_STRESS=1` adds the generated-project edit, save, and switch stress case. Use at least 100 entries.
- `BENCH_PROBLEMS=open` measures with Problems visible. `BENCH_PROBLEMS=scan` adds punctuation to the generated entries and exercises scanning, virtual rows, and cancellation. `BENCH_WARNING_FIXTURE=1` adds the same warnings without opening Problems.
- `CELESTE_PROFILE=1 npm run bench -- --foreground` uses the profiling Electron renderer. Run `npm run build` afterward to restore the standard development renderer.
- `CELESTE_EDITOR_SCREENSHOT`, `CELESTE_PROBLEMS_SCREENSHOT`, and `BENCH_CPU_PROFILE` retain output at the explicitly supplied paths. Benchmark JSON goes to stdout.

## Opt-in installed-game and real-mod checks

Set `CELESTE_TEST_REAL=1` to enable external resource checks. With it unset, routine commands ignore inherited game and mod paths. A missing opted-in prerequisite reports a skip. A readable fixture that violates an assertion fails the check. The optional checks read external files. Save and conflict tests run against generated data, and the ZIP smoke copies the dialogue and metadata it needs before opening them.

| Command | External inputs |
| --- | --- |
| `npm test` | `CELESTE_DIALOG_DIR` selects a corpus containing ten dialogue files, corresponding `.export` files, and `Fonts` definitions. `CELESTE_CONTENT_DIR` selects the game installation or Content for the vanilla atlases and the CanvasContest, LuckyHelper, and Soupeline64 checks in the adjacent Mods directory. Each check preflights its own inputs. |
| `npm run smoke` | Runs synthetic coverage first. For the real ZIP branch, set `CELESTE_CONTENT_DIR` and `CELESTE_REAL_MOD_ZIP` to the Secret Santa archive. This branch requires `unzip`, its expected English IDs, and installed dependencies for the portrait check. For the installed-mod branch, set `CELESTE_CONTENT_DIR` and `CELESTE_REAL_MODS_DIR` containing `vividabyss_II (3)` and `stroll_111`. |
| `npm run bench -- --foreground` | Set `BENCH_MOD_DIR` to an unpacked project and `CELESTE_CONTENT_DIR` to the game. `BENCH_SHORT_ID` defaults to the first entry and `BENCH_LONG_ID` to the documented Secret Santa cutscene. Override the latter for other projects. The real-project run types into unsaved buffers. Synthetic save stress stays disabled. |
| `node tests/resource-parity.mjs CONTENT UNPACKED_MOD [EXTRA ...]` | Requires Git, Cargo, and the pinned Electron checkout with dependencies installed. `CELESTE_ELECTRON_BASELINE` overrides `../celeste-dialog-gui`, and `CELESTE_PARITY_RUNS` controls the sample count. This compares read-only discovery, language frames, and asset hashes. |

For example, the following runs the optional compatibility tests with both asset inputs.

```sh
CELESTE_TEST_REAL=1 CELESTE_CONTENT_DIR=/path/to/Content \
  CELESTE_DIALOG_DIR=/path/to/exported-corpus npm test
```

Opted-in runs using a real Content directory can discover the adjoining real Mods folder. Results and timing can change as that library changes. Record Electron timing and smoke results as **Chromium harness** results and `test:tauri` as **packaged test-only WKWebView** results. Verifying an uninstrumented manual review bundle remains a separate check.
