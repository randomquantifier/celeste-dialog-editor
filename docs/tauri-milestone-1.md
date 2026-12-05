# Tauri milestone 1 · macOS ARM64

The experimental app opens unpacked mods and reads the selected Celeste installation. It uses the existing Source and Visual editors, Canvas renderer, localization and themes. Rust supplies the project manifest, on-demand dialogue and asset bytes, and revision-checked saves. The app keeps its preferences and recent projects under the independent identifier `io.github.randomquantifier.celeste-dialog-editor-tauri`.

## Build and run

Use Node 24 or later, Rust, and the Xcode command-line tools on Apple Silicon. The manifest declares macOS 14.0 as the deployment floor. Packaged runtime verification covered macOS 26.6.2. [Tauri macOS prerequisites](https://v2.tauri.app/start/prerequisites/#macos)

```sh
npm ci
APPLE_SIGNING_IDENTITY=- npm run tauri -- build --target aarch64-apple-darwin --bundles app
```

Open `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Celeste Dialogue Editor.app`. The command produces an ad-hoc signed local build.

Use **File → Open** in the editor to select an unpacked mod with `Dialog/*.txt`. Select your Celeste installation or its Content directory when prompted. Choose an entry, edit in Source or Visual mode, then use **File → Save All** or the save shortcut. Only the selected mod's indexed dialogue file is writable. If a save reports a disk conflict, keep the draft open and copy your edits before reopening.

## Implementation and verification

- The desktop host registers commands for the local editor window, uses native directory pickers, supplies the platform menu and handles close/quit confirmation. Project grants originate from a picker or the app's own recents. The editor keeps its existing in-app File menu and persists settings independently of Electron.
- The Rust project module discovers vanilla and active-mod resources. It reads bitmap font files, vanilla atlas data, and active-mod portraits, emojis and portrait definitions. It allows indexed-path reads and validates canonical containment. Saves use SHA-256 revisions, a flushed sibling temp file and a final revision recheck before replacement.
- Dialogue reads use a length-prefixed JSON header with raw mod and vanilla bytes. Asset reads distinguish missing files from empty files. Saves send bytes as the request body and pass the project, indexed language name and revision in request headers. The TypeScript document model still owns encoding, UTF-16 coordinates, undo and source maps.
- The release Rust tests passed 3 cases covering binary language framing, optional assets, indexed reads, byte preservation, no-op saves, conflicts and revalidation after symlink replacement. TypeScript type checking passed. The existing Node suite passed 44 cases with installed Content and Mods. The shipped-dialogue corpus case was skipped because `CELESTE_DIALOG_DIR` was unset.
- A temporary instrumented ARM64 release bundle ran in native WKWebView. The probe opened a disposable recent project, waited for the selected entry and a ready Canvas, and checked the portrait preview. It dispatched a real CodeMirror transaction, used the existing Save All action and compared the entire saved file. The expected UTF-16LE BOM, emoji, CRLF and LF bytes matched exactly. The WebView supported `findLast`, `createImageBitmap` and `color-mix()`. The instrumentation was removed from the delivered bundle.

## Current limits

- ZIP loading, Everest dependency resolution, and explicit extra resource packs are deferred. A mod that relies on those layers can display missing or different preview resources. The app reports that limitation when relevant.
- Native menu labels use the platform defaults. The renderer and the app's own dialog text retain interface localization. macOS picker navigation into an installation package, native menu shortcuts, close/quit dialog interaction, IME behavior and minimum-OS support still require manual coverage. Native UI automation was unavailable in this session.
- Verification covers Apple Silicon with installed Celeste assets. Intel macOS, Windows and Linux packaged apps, cross-WebView screenshot parity, and paired memory or input-to-paint measurements remain unverified. Persistent resource caching and a Rust dialogue compiler remain future work.

## Preliminary performance

The pinned upstream is `randomquantifier/celeste-dialog-gui@562365c8b0116e9343427c66e5793314385db49b`. A temporary checkout built the Electron renderer in production mode and packaged Electron 45.6.0 for ARM64. The source repository was read-only throughout.

Both startup workloads used the existing synthetic 2,000-ID English/French fixture and the same installed Content on the same ARM64 Mac. Each launch used a fresh preferences file. OS file caches were not flushed. The Electron harness used CDP to observe the selected entry and visible preview. The packaged Tauri probe waited for the preview to be ready and for two animation frames, then reported over IPC. The workflows share the fixture and outcome, with different readiness instrumentation. Electron also scanned the installed Mods library, while this Tauri milestone omits that stage. The times therefore reflect the delivered scopes and cannot isolate the effect of Rust or the WebView.

| Measurement | Electron baseline | Tauri milestone |
| --- | ---: | ---: |
| Installed app bundle, allocated size | 269.1 MiB | 10.84 MiB |
| Launch to first preview, 2,000 IDs | 3.152 s median of 3 packaged runs (3.108–8.013 s) | 0.973 s median of 3 packaged runs (0.955–0.975 s) |
| Unfiltered short Source typing, 10 samples | 16.7 ms median per run, 16.9–17.4 ms p95 | Pending equivalent native-input harness |

Bundle size uses `du -sk` on `.app` bundles and excludes the operating system's WebView and installer compression. Retest startup with dependency scanning in both builds when that work lands. Retain the existing [Electron benchmark protocol](performance.md) for input and large-mod comparisons.
