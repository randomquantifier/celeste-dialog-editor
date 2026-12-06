# Testing the desktop editor

Install Node.js 24 or later and run `npm ci`. The routine suites generate their own game-format dialogue, bitmap metrics, atlas pages, a geometric portrait, an emoji, and a sibling Mods library with a test dependency. No installed game files or third-party mod assets are needed. The generated shapes test decoding, rendering, and hit testing. Visual fidelity against vanilla art is covered by the optional checks.

| Command | Coverage and prerequisites |
| --- | --- |
| `npm run check` and `npm test` | TypeScript and portable Node tests. Optional real-resource tests skip by default. |
| `npm run smoke` | Electron/Chromium regression tests. Requires an interactive desktop and loopback DevTools. Covers rendered preview, editing, CJK input, navigation, theme changes, and saves against generated mods. |
| `npm run bench` | Electron/Chromium synthetic typing and preview benchmarks. Same desktop prerequisites as smoke. |
| `npm run test:tauri` | Builds and runs an ad hoc-signed **test-only** Tauri app on macOS 14+. Requires Rust, the Xcode command-line tools, and a logged-in desktop session. Exercises packaged WKWebView rendering, Problems, bilingual navigation, quick fixes, history, save and reopen, and profile isolation. The shortcut checks post synthetic key events to the test application's AppKit queue and separately exercise the native File menu's key-equivalent lookup. Physical keyboard input, native mouse gestures, and the system clipboard remain manual acceptance checks. |
| `npm run build:tauri` then `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Native unit tests. Use the platform Rust dependencies in the [desktop workflow](../.github/workflows/desktop.yml). On a clean checkout, generate notice resources with `node scripts/bundle-notices.mjs <rust-target>` when required by the Tauri build configuration. |

## Profiles and cleanup

Electron tests pass a fresh `--user-data-dir`. The fixture includes a controlled `Mods` directory next to `Content`, so production discovery follows its normal rules without reaching a personal library. The smoke test uses a single disposable profile for its save and restart checks, and directs downloads into that profile's temporary directory tree.

The Tauri runner builds a bundle with a separate identifier and the `functional-test` Cargo feature. It refuses to configure a production identifier and requires a marked disposable directory. All Tauri app directory APIs point to the temporary profile. WKWebView uses a nonpersistent store, and the test checks that a storage sentinel disappears on restart while generated preferences and dialogue saves persist. The native test build also rejects project paths outside its fixed generated fixture. Production builds omit the test feature and use the normal `npm run package` or Tauri release command.

The runner uses `src-tauri/target/functional-test` by default. Set `CELESTE_TAURI_TEST_TARGET_DIR` to reuse a different dedicated QA Cargo cache. The runner removes the test bundle it created and leaves Cargo cache outputs for future runs. It refuses to replace a test bundle already present at that location.

Desktop runners wait for the app process to exit before removing their temporary projects and profiles. Standard build outputs such as `dist` and `dist-tauri` remain reusable. A forced process termination or host shutdown can interrupt test cleanup. Tests do not clear shared OS filesystem caches, Cargo caches, or existing release packages.

## Benchmark and artifact options

- `BENCH_IDS` controls the synthetic entry count, with 2,000 as the default. `BENCH_STRESS=1` adds the generated-project edit, save, and switch stress case. Use at least 100 entries.
- `BENCH_PROBLEMS=open` measures with Problems visible. `BENCH_PROBLEMS=scan` adds punctuation to the generated entries and exercises scanning, virtual rows, and cancellation. `BENCH_WARNING_FIXTURE=1` adds the same warnings without opening Problems.
- `CELESTE_PROFILE=1 npm run bench` uses the profiling Electron renderer. Run `npm run build` afterward to restore the standard development renderer.
- `CELESTE_EDITOR_SCREENSHOT`, `CELESTE_PROBLEMS_SCREENSHOT`, and `BENCH_CPU_PROFILE` retain output at the explicitly supplied paths. Benchmark JSON goes to stdout.

## Opt-in installed-game and real-mod checks

Set `CELESTE_TEST_REAL=1` to enable external resource checks. With it unset, routine commands ignore inherited game and mod paths. A missing opted-in prerequisite reports a skip. A readable fixture that violates an assertion fails the check. The optional checks read external files. Save and conflict tests run against generated data, and the ZIP smoke copies the dialogue and metadata it needs before opening them.

| Command | External inputs |
| --- | --- |
| `npm test` | `CELESTE_DIALOG_DIR` selects a corpus containing ten dialogue files, corresponding `.export` files, and `Fonts` definitions. `CELESTE_CONTENT_DIR` selects the game installation or Content for the vanilla atlases and the CanvasContest, LuckyHelper, and Soupeline64 checks in the adjacent Mods directory. Each check preflights its own inputs. |
| `npm run smoke` | Runs synthetic coverage first. For the real ZIP branch, set `CELESTE_CONTENT_DIR` and `CELESTE_REAL_MOD_ZIP` to the Secret Santa archive. This branch requires `unzip`, its expected English IDs, and installed dependencies for the portrait check. For the installed-mod branch, set `CELESTE_CONTENT_DIR` and `CELESTE_REAL_MODS_DIR` containing `vividabyss_II (3)` and `stroll_111`. |
| `npm run bench` | Set `BENCH_MOD_DIR` to an unpacked project and `CELESTE_CONTENT_DIR` to the game. `BENCH_SHORT_ID` defaults to the first entry and `BENCH_LONG_ID` to the documented Secret Santa cutscene. Override the latter for other projects. The real-project run types into unsaved buffers. Synthetic save stress stays disabled. |
| `node tests/resource-parity.mjs CONTENT UNPACKED_MOD [EXTRA ...]` | Requires Git, Cargo, and the pinned Electron checkout with dependencies installed. `CELESTE_ELECTRON_BASELINE` overrides `../celeste-dialog-gui`, and `CELESTE_PARITY_RUNS` controls the sample count. This compares read-only discovery, language frames, and asset hashes. |

For example, the following runs the optional compatibility tests with both asset inputs.

```sh
CELESTE_TEST_REAL=1 CELESTE_CONTENT_DIR=/path/to/Content \
  CELESTE_DIALOG_DIR=/path/to/exported-corpus npm test
```

Opted-in runs using a real Content directory can discover the adjoining real Mods folder. Results and timing can change as that library changes. Record Electron timing and smoke results as **Chromium harness** results and `test:tauri` as **packaged test-only WKWebView** results. Verifying an uninstrumented manual review bundle remains a separate check.
