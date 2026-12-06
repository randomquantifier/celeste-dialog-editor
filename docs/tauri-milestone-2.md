# Tauri milestone 2 · Resource pipeline

Milestone 2 adds ZIP and directory resource packs, Everest dependency resolution, and **File → Refresh resources** to the macOS ARM64 experiment. The active mod remains an unpacked, writable folder. Files in Celeste Content, installed dependencies, and explicit extras are read through native indexes. The TypeScript editor and Canvas preview still own document encoding, UTF-16 offsets, editing, undo, and rendering.

Build the local application with the [Milestone 1 build command](tauri-milestone-1.md#build-and-run). In File → Settings, use the resource pack controls to authorize a ZIP or folder. Explicit packs mount in picker-list order above discovered dependencies and below the active mod. After a pack changes, refresh to rebuild the project's indexes and update dependency-backed previews. Refresh preserves open drafts, save revisions, and editor history. Project switching and refresh publish a new generation. Completed reads from an earlier generation are discarded.

## Resource behavior

- Rust reads Everest manifests as failsafe YAML, retaining scalar spellings such as `1.2.0-beta`. Resolution preserves the pinned implementation's required and optional traversal, first selected module, numeric version compatibility, duplicate selection, cycle messages and layer precedence. Installed pack discovery errors stay separate from warnings for the active resource chain.
- Discovery processes up to 16 candidate packs concurrently and indexes up to six selected layers concurrently. The host serializes project scans and permits up to four concurrent read commands. ZIP reads use the indexed local-entry location and only decompress requested content. Stored and deflated entries are supported. Entry names use UTF-8, the validated Info-ZIP Unicode path field, or CP437 as appropriate. Windows separators are normalized before validation. Links and unsafe names are excluded. Decompressed entry length and CRC are verified.
- During ZIP metadata discovery, Rust saves relevant records encountered before the manifest and the central-directory cursor. Selected archives resume from that cursor. Lazy reads reopen the file and locate its end record and indexed local header without enumerating entries again. Archive fingerprints are checked around reads. All indexes are session-local, and refresh builds them afresh.
- The bridge carries raw mod, vanilla and dependency bytes with a small structured header. Pack metadata is limited to 1 MiB, each preview resource or dialogue source to 80 MiB, aggregate dialogue payloads to 160 MiB, and saves to 16 MiB. An oversize or unreadable dependency dialogue is reported and skipped. Save conflict handling still uses the SHA-256 revision check and temporary-file replacement.
- Differences at the edges include stricter ZIP checksum validation, explicit archive/manifest size and nesting limits, and English ICU collation for path tie-breaks. Electron uses the host's default locale. Low-level parser and filesystem error wording can differ. Neither backend offers an atomic compare-and-swap against another application's writer.

## Verification

The pinned oracle is Electron commit `562365c8b0116e9343427c66e5793314385db49b`. The [parity harness](../tests/resource-parity.mjs) checks that the oracle source files match that revision. It compares ordered layers and warnings, asset membership and SHA-256 hashes, language source IDs, and dependency payload order and hashes. Installed discovery logs are displayed separately so library-specific diagnostics can be reviewed.

```sh
CELESTE_TEST_REAL=1 node tests/resource-parity.mjs /path/to/Content /path/to/Mods/SecretSantaCollab2026
cargo test --release --locked --manifest-path src-tauri/Cargo.toml
```

On the installed Secret Santa Collab 2026 fixture, both backends returned **152 layers**, the same three warnings for missing installed dependencies, and matching hashes for **412 asset reads and both dialogue languages**. Both reported the malformed ZIP comment in `Soupeline64.zip` in the discovery log. The oracle's message contains a longer explanatory suffix. The packaged WKWebView probe rendered the initial `SSC2025` preview and `SSC2025_corkr900_cs_pirateship`, which uses a custom pirate portrait. Canvas image encoding differed between engines, so this was a render-completion check. The asset comparison provides the byte-level coverage.

TypeScript checking passed, and the Node suite passed 44 tests with one supplied-corpus skip. The Electron desktop smoke suite passed in the experimental checkout, including virtualized explorer drag, undo/redo, and saving the changed order. That exercises the shared renderer in Chromium. The Rust suite covers archive precedence, lazy decompression, malformed archive diagnostics, refresh fingerprints, encoding frames and save conflicts.

A separate packaged probe used disposable projects. It edited a reference-bearing dialogue, changed an explicit folder dependency on disk, and used **Refresh resources**. The dependency bytes changed and the draft and base revision survived. The old generation was rejected. Switching to a second project returned that project's dialogue bytes. The probe exercised the stale-generation rejection after refresh. It did not force an already-running read to finish after a project switch.

### Explorer drag

The pinned Tauri runtime registers a native drag callback on the WebView and returns `true` for the native drag events. On macOS, Wry calls WKWebView's original `draggingEntered:` and `performDragOperation:` handlers only when its callback declines the operation. Claiming the operation can suppress the HTML drop even though the element can start a drag. The editor window now disables the native file-drop handler. The frontend stores the active source ID synchronously during `dragstart` and keeps the existing `DataTransfer` move payload, midpoint drop indicator, virtual source pinning and edge scrolling. The existing reorder action updates file order and records undo/redo. Filtering and two-language comparison still disable reordering. [Tauri drag-drop configuration](https://v2.tauri.app/reference/config/#windowconfig)

**Resolved in packaged macOS.** The user verified dialogue ID reordering with a real drag in the packaged app. The native file-drop handler stays disabled and the explorer implementation is unchanged in Milestone 3.

## Preliminary performance

Both variants used the same installed Celeste Content, Mods library and unpacked Secret Santa project on macOS ARM64. Each packaged run used disposable preferences. The backend probe timed uncached project opens and independent discovery calls, three samples each. File-system caches were not flushed. The desktop probe used the same initial entry and cutscene and waited for a ready Canvas plus two animation frames for first preview. Electron used CDP for observation. Tauri reported through a command in an instrumented release bundle. The shipped experimental bundle excludes that command.

| Metric | Electron median | Tauri median |
| --- | ---: | ---: |
| Backend project open, 3 runs | 3,050 ms | 54 ms |
| Backend discovery only, 3 runs | 3,651 ms | 54 ms |
| Packaged launch to first preview, 3 runs | 6,255 ms | 1,139 ms |
| Host process RSS at first preview, 3 runs | 255 MiB | 147 MiB |
| CodeMirror transaction to two animation frames, 30 samples | 16.7 ms median, 17.6 ms p95 | 33.0 ms median, 34.0 ms p95 |

Backend timings exclude process launch and rendering. The two backend metrics came from separate calls and should not be subtracted. Tauri's measured project-open IPC took 67–75 ms in the packaged probe. RSS here measures the main application process only and excludes Electron renderer and WKWebView helper processes. It does not establish total desktop memory savings. The latency probe dispatched a CodeMirror transaction while displaying the same long entry. It measures update and frame scheduling and excludes native keyboard delivery. The longer WKWebView sample warrants real-input testing before accepting interaction parity.

The experimental app was built for local use. See the [Milestone 3 report](tauri-milestone-3.md) for repeated benchmarks and the platform acceptance matrix. There is no persistent resource cache or Rust dialogue compiler in this milestone.
