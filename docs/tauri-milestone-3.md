# Tauri milestone 3 · Correctness and release readiness

The user verified explorer drag-and-drop reordering through actual pointer interaction in the packaged macOS app. That regression is resolved. The WebView's native file-drop handler remains disabled. No further editor or compiler migration was made.

## Resource pipeline audit

| Finding | Change or verified behavior |
| --- | --- |
| Filesystem authorization | Picker and recent-project grants remain role-specific. Opens reject a selected directory or extra that now canonicalizes to a different path. IPC remains scoped to the editor window. Navigation accepts only the bundled app origin and document. |
| Path replacement during reads | Unix reads walk the canonical path with no-follow directory and file opens. Windows verifies the final path of the opened handle. Resource reads check that the handle is a regular file. Unix uses nonblocking open for the final component so a replaced named pipe cannot hang a worker. |
| Archive replacement and safety | ZIP entry locations remain tied to size, modification time and file identity. Windows now checks volume and file IDs as well. Declared compressed and decoded sizes are bounded, and streamed reads still check decoded size and CRC. ZIP records are never extracted to the filesystem. |
| Resolution and indexing | Dependency traversal now uses an explicit work stack, preserving visitation and warning order while handling deep graphs. Recursive enumeration skips the separate graphics atlas subtree and retains font folders named `Atlases`. Native path joins work component-by-component for archive-style resource routes. |
| Concurrency and refresh | The app serializes project scans and saves and caps resource reads. A successful refresh publishes a fresh generation, layer plan and ZIP indexes. Reads check their generation before and after I/O. Superseded scans cannot publish, although work already underway can finish. |
| Safe saves | Dialogue revisions are still checked against current contents before replacement. Unix creates and renames the temporary file relative to a retained directory handle and checks that the parent still identifies the same directory. Windows retains the checked temporary-file replacement path. External writers can still race the final revision check. |

On the hardened implementation, the pinned oracle comparison matched 152 ordered layers, all dependency warnings, 412 asset hashes, and both dialogue languages on installed Secret Santa Collab 2026. Both implementations reported the malformed ZIP comment in `Soupeline64.zip`, with library-specific wording. The same comparison is reproducible with `CELESTE_TEST_REAL=1 CELESTE_PARITY_RUNS=5 node tests/resource-parity.mjs CONTENT UNPACKED_MOD`.

Type checking, formatter checks, 44 Node tests, and the Electron desktop smoke suite passed. The optional dialogue corpus test was skipped. Eleven Rust tests passed on ARM64 and eleven passed under Rosetta on the Intel target. The Rust oracle harness is opt-in and ran separately with installed assets.

The audit did not exercise Windows network shares, unusual filesystems that lack a stable file ID, or simultaneous external path changes on Windows. The Windows handle checks fail closed in that case. Scratch indexes live only in the current session and are rebuilt on refresh.

## Packaged interaction checks

| Check | Evidence |
| --- | --- |
| Explorer ID drag and reorder | **Passed by the user on packaged macOS.** Shared Chromium smoke also covers moving an entry across the virtual list, undo/redo and saved file ordering. |
| Command-chip dragging, undo/redo and formatting shortcuts | Shared Electron renderer smoke coverage. Native WKWebView pointer and shortcut routing still need a hands-on pass. |
| CJK IME | Electron composition regression coverage. A real macOS input source, candidate window and commit/cancel sequence remain to be checked in WKWebView. |
| Picker and close/quit dialogs | A packaged probe dispatched an edit and triggered the native close event. The dirty confirmation path intercepted it. Picker accept/cancel, physical Cmd+W and Cmd+Q, and dialog-button behavior remain pending because the local native interaction service was unavailable. |
| Preview, edits and resource refresh | Packaged macOS probes cover the installed Secret Santa cutscene, raw dialogue IPC, UTF-16LE round trip, draft retention, refreshed reference content and stale-generation rejection. |

Use a disposable unpacked mod for desktop acceptance. In Visual mode, move a command chip across a page boundary and undo and redo the edit. Compose and cancel text with a CJK input source in both Source and Visual mode. Check system menu and editor shortcuts, including Copy, Undo, Save and the configured formatting shortcut. Use native pickers to select or cancel Content, mod, folder pack and ZIP pack. Edit and immediately close the window, then exercise Keep editing and Discard changes. Repeat for Quit. Confirm that cancellation preserves the draft and that saving preserves unrelated bytes.

## Repeated macOS performance comparison

The baseline remained Electron `562365c8b0116e9343427c66e5793314385db49b`. Twelve paired runs alternated launch order on the same macOS 26.6.2 ARM64 host. Each app used the installed Content, the same Mods library, the unpacked Secret Santa Collab project and fresh editor preferences. Runs started new application processes. The setup warmed system file caches and did not flush them or reset WebKit's system caches. This is a warm-filesystem comparison. The packaged timing probe used the Milestone 2 resource implementation and the shared unchanged Milestone 3 editor code. Final pipeline timings are measured separately below.

| Metric | Electron | Tauri WKWebView |
| --- | ---: | ---: |
| Launch to ready first preview, median | 6,129 ms | 1,220 ms |
| Launch to ready first preview, observed range | 5,918–8,478 ms | 1,075–1,892 ms |
| Application and helper RSS at first preview, median | 853 MiB | 633 MiB |
| Idle interval between animation callbacks, median / p95 | 8.3 / 9.3 ms | 17 / 18 ms |
| Synchronous CodeMirror dispatch, median / p95 | 1.5 / 4.3 ms | 3 / 5 ms |
| Dispatch to first animation callback, median / p95 | 8.5 / 9.5 ms | 17 / 19 ms |
| Dispatch to second animation callback, median / p95 | 16.6 / 17.7 ms | 33 / 35 ms |

The interaction probe used the same long entry in Source mode. It recorded 480 idle frame intervals and 360 transactions per engine. Each transaction started just after a frame callback and recorded the synchronous return and next two callback times. Those callbacks are scheduling landmarks. They do not directly measure compositing or input-to-photon latency. The roughly 120 Hz versus 60 Hz callback cadence in these runs accounts for most of the earlier two-frame difference. The small synchronous gap remains, and WKWebView's 1 ms clock resolution limits finer comparison. No editor rewrite or change to WebView frame policy is justified by this measurement alone.

Electron's CDP text-insertion path measured 16.7 ms median and 21.1 ms p95 from command submission through two callbacks (120 samples). This includes automation and renderer input handling. A paired physical keyboard or IME latency result remains unavailable.

Memory uses the sum of per-process RSS at first preview. Each Electron sample included its main process and three descendants. Each Tauri sample included its host and the three new WebKit WebContent, Networking and GPU processes. On macOS those helpers are parented by launchd, so they were associated by process name and PID changes from an immediately pre-launch snapshot. Four processes were counted in every sample. RSS can double-count shared pages. This measures the observed app group, with attribution by launch timing for the WebKit helpers.

On the hardened backend, five warm-filesystem runs of the oracle harness measured median project opening of **2,489 ms in Electron and 97 ms in Rust**. The separately timed discovery step measured **2,523 ms and 93 ms**. These calls rebuilt the indexes on each run and exclude WebView launch, rendering, and picker interaction. Each engine's calls were grouped. This is an installed-fixture comparison on one host.

## Packaging and platform status

The workflow built artifacts only during this milestone. See the [experimental release checklist](experimental-release.md) for the current tag workflow. It runs the Rust tests on the matching hosted architecture before packaging. Node setup uses the existing pinned actions, with Rust 1.95.0 and the corresponding target. The workflow grants read-only repository access and uploads workflow artifacts. [Tauri CI and packaging guide](https://v2.tauri.app/distribute/pipelines/github/) · [GitHub-hosted runner architectures](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

| Target | Package and runtime | Local verification |
| --- | --- | --- |
| macOS ARM64 | Ad-hoc signed DMG and app, WKWebView | Signature, image checksum, runtime probes and Rust tests on macOS 26.6.2 |
| macOS Intel | Ad-hoc signed DMG and app, WKWebView | Signature and image checksum verified on Apple Silicon, with the Rust suite run under Rosetta. Native Intel interaction and the macOS 14 floor still need testing. |
| Windows x64 | NSIS installer with WebView2 download bootstrapper | CI configured. A missing runtime requires internet access during installation. Clean install with and without the runtime, large raw IPC, native menus and Windows save replacement unverified. |
| Linux x64 | Debian package and AppImage, WebKitGTK 4.1 | CI configured on Ubuntu 24.04. Installation and interaction on supported distros and desktop sessions unverified. |

Local matrix commands follow the workflow. Use `--bundles dmg` on macOS, `--bundles nsis` on Windows, and `--bundles deb,appimage` on Linux with the platform's matching `--target`. For macOS set `APPLE_SIGNING_IDENTITY=-` for a local ad-hoc signature and use `--bundles app,dmg` to retain both outputs. Developer ID signing, notarization, Windows signing, full third-party license inventory, and clean-machine install acceptance remain release gates.
