# Experimental beta release checklist

## v0.1.0 repository and distribution audit

- The source tree and historical filename list were checked for Node dependencies, Rust targets, bundles, installer files, signing credentials, and local game or mod assets. Those outputs stay outside the tracked source set. A path and private-key marker scan found no hits in the publishable files. The only binary assets in that set are editor icons. The package reads local game assets at runtime.
- Use hosted workflow artifacts for public distribution. Local macOS review builds contain source path strings from the local precompiled Rust standard library. The workflow uses a clean hosted checkout and remaps paths for newly compiled Rust objects.
- Package manifests, release notes, and the bundle agree on version `0.1.0`. The display names are **Celeste Dialogue Editor** and **蔚蓝对话编辑器**. The application identifier and app-data resolution match earlier experimental builds. Keep side-by-side installs in separate installation locations.
- The Tauri bundle collects the license index and notices for the actual bundled JavaScript inputs and the target-filtered Rust dependency graph. Compiler and packaging tools are distinct from bundled code. The Linux AppImage can include system libraries with separate obligations.
- At the time of this audit, the repository had no project-level license. The current repository includes an MIT LICENSE. The maintainer should confirm the source and icon distribution terms before making the repository or a release public. Keep the draft private until the notice completeness and source-availability review is done, including crates whose published archives omit license text, the MPL-2.0 dependency `selectors`, and the libraries actually present in the Linux AppImage. [Mozilla Public License FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)
- Review signatures, the final five packages, their checksums, the README installation instructions, and the remaining runtime checks in the [platform matrix](tauri-milestone-3.md#packaging-and-platform-status).

## Draft workflow

Pull requests, `main` pushes and manual runs upload workflow artifacts. A pushed version tag such as `v0.1.3` runs the same four builders. After the package jobs pass, a separate job checks the Rust, npm and bundle versions against the tag, verifies the expected packages and notes, and creates a **draft pre-release** with the five installers and `SHA256SUMS.txt`. Package builders have read-only repository permissions. The draft job alone has permission to create the draft.

The release assets use `Celeste-Dialogue-Editor-<version>-<platform>.<extension>`. The platform fields are `mac-arm64`, `mac-x64`, `windows-x64`, and `linux-x64`. Linux supplies both Debian and AppImage packages. The GitHub draft needs a separate manual publication decision after review.

## v0.1.0 local verification

The complete Node suite passed all 45 tests with the installed ten-language dialogue exports. The shared Electron smoke suite passed with Secret Santa Collab, Vivid Abyss II, and Stroll fixtures. The pinned backend comparison matched 152 resource layers, 412 asset hashes, and both Secret Santa dialogue languages. Eleven Rust tests passed on ARM64 and under Rosetta for Intel. The local draft script was exercised with a mock GitHub CLI for a wrong tag, missing installer, and valid five-package set. Windows and Linux packaging remain unverified until their hosted jobs run.


## v0.1.2 distribution checks

- The application bundle includes the project MIT license, the third-party notices, and the generated target-specific inventory. Review the hosted packages and verify signatures, package contents, and checksums across the five installers.
- The macOS ARM64 inventory identifies 15 Rust crates with no notice files collected from their archives, including `selectors` 0.41.0. Reconcile them against the upstream versions, and verify that recipients can obtain corresponding source for the bundled MPL-2.0 components. Review the system libraries and notices in the packaged Linux AppImage. [MPL 2.0 license](https://www.mozilla.org/en-US/MPL/2.0/)

## v0.1.3 release review

- The tag gate was checked locally with a mock GitHub CLI. It accepted `v0.1.3` with five correctly named fixture packages and generated valid checksums. It rejected a wrong tag and a missing package. Hosted installers and their checksums still need review after the workflow runs.
- The local ARM64 macOS DMG passed read-only mount, package checksum, application signature, version, and production identifier checks. Its signed application embeds the production WKWebView renderer and excludes functional-test instrumentation. Runtime regression tests passed in the separate disposable Tauri package.
- The ARM64 macOS inventory lists 254 Rust crates and 15 renderer packages. The same 15 Rust crates as in the previous audit list license identifiers and source revisions without collected notice files. Upstream notice and source review, including `selectors` 0.41.0 and the other MPL-2.0 components, remains open. Review the Linux AppImage's system libraries and notices separately.

## v0.1.6 notice review

The [collector](../scripts/bundle-notices.mjs) walks the locked normal dependency graph for each target. Its inventory may include crates used in code generation. The checked targets listed 288 Rust entries on macOS ARM64, 289 on macOS x64, 287 on Windows x64 and 317 on Linux x64. All four also listed 15 JavaScript packages and FreeType. Every entry had a nonempty notice file in a local inventory check. A new unmatched Rust crate with no notice now stops collection for review.

[Supplemental files](../src-tauri/notices/) are local copies for offline packaging. The crate versions in the collector pin their use. Compare the published archive's `.cargo_vcs_info.json` with the upstream tree when upgrading. Text copies normalize line endings and trailing whitespace.

| Crates | Evidence and bundled material |
| --- | --- |
| alloc-stdlib 0.3.0 | The [Dropbox workspace license](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) supplies the BSD copyright, conditions and disclaimer. |
| objc2 family, block2 and dispatch2 | The [workspace terms](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md) matched across the five revisions in the inventory. Included the MIT option and [maintainer's explicit MIT text](https://github.com/madsmtm/objc2/blob/ee9a7ada2131f5944b8750428e265c15632f2a19/LICENSE-MIT.txt), added upstream after the pinned snapshots. Preserved the upstream Apple SDK qualification. This review cannot resolve that upstream licensing question. |
| selectors 0.41.0 and four other MPL crates | The [selectors source header](https://github.com/servo/stylo/blob/34d25f741765a0bdb894f8271852e633299352d8/selectors/lib.rs) identifies MPL 2.0. Bundled the [Mozilla text](https://www.mozilla.org/MPL/2.0/) for selectors. The four other archives already include it. In line with [section 3.2](https://www.mozilla.org/MPL/2.0/#distributing-executable-form), the [recipient notices](../THIRD-PARTY-NOTICES.md#mozilla-public-license-20-source) and inventory now link directly to each unmodified source archive. Downloaded all five and matched their SHA-256 values to `Cargo.lock`. |
| dlopen2 and dlopen2_derive | Both identify the same [MIT workspace license](https://github.com/OpenByteDev/dlopen2/blob/cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE). |
| libappindicator-sys | [MIT option](https://github.com/tauri-apps/libappindicator-rs/blob/d9cfa26a20f9f1f91869d0253acd7d5adeda9999/LICENSE-MIT) from the parent workspace, identical to the sibling crate's copy. |
| webview2-com, macros and sys | The [bindings](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) and [macro](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE) revisions supplied identical MIT texts. The x64 static loader in the sys crate matched the [Microsoft SDK 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) library byte for byte. Both SDK LICENSE and NOTICE are included. |

The collector also copies `security-framework/THIRD_PARTY` and the embedded Unicode and spin notices in regex-syntax and tracing-core. The Linux graph selects pkg-config for libdbus-sys. The AppImage's actual system library contents remain a separate review on the Linux builder. A target-filtered inventory does not prove a package built or ran.

## v0.1.6 local verification

### Reference picker resumption

The [Checkpoint D observation](checkpoint-d.md#why-older-surfaces-survived) was reproduced with a temporary diagnostic in the disposable ARM64 WKWebView functional bundle. Eight hidden cycles switched between generated projects, refreshed resources and opened, rendered and closed the picker. The diagnostic counted deferred toolbar focus requests and weakly tracked canvases and bitmaps. It let the original callbacks execute normally.

| Sample | Callbacks run / queued | Surviving surfaces created during the eight hidden cycles |
| --- | --- | --- |
| Hidden, after cycle eight | 0 / 8 | 157 |
| Shown and focused, after two frames and 300 ms | 8 / 8 | 31, all from cycle eight |
| After the next foreground cycle | 9 / 9 | 0 |
| After five foreground cycles | 13 / 13 | 0 |

The active editor regained focus. This demonstrates collection of the old wrappers in this run. It does not measure GPU memory, establish a collection deadline or cover every minimize and restore path.

The toolbar queues focus to run after the modal closes. It already checks whether the target is connected. A cleanup tied to picker unmount would cancel the intended focus restoration on normal close. Cancellation tied to editor replacement would require tracking the pending frame and its owner. With no persistent retention or incorrect focus reproduced after rendering resumed, production behavior stays unchanged. The temporary test hooks were removed before building the DMGs.

### Release evidence and boundaries

- macOS ARM64 passed all 17 standard packaged scenarios and the resumption check. The Unicode focus assertions passed here. The cause of the historical timeout remains unknown.
- TypeScript, Rust formatting, the hidden Chromium smoke suite and 93 portable tests passed. Three external checks skipped. Each macOS architecture passed 26 Rust tests with two opt-in checks ignored. Intel tests ran under Rosetta.
- Both local macOS DMGs passed image verification and read-only mounting. The enclosed applications matched the build outputs, including the target inventories. Checked ad hoc signatures, CPU architecture, production identifier, both version fields, AppKit termination selector, license files and absence of the checked QA markers. JS and CSS matched the functional renderer hashes. Neither enclosed app was launched. Neither app is notarized.
- The [visible timing findings](checkpoint-d.md#performance-investigation) remain open. No new throughput or interaction latency claim. No physical IME, clipboard, live game, external font lab, clean install, macOS 14, native Intel, Windows or Linux interaction verification.
- Local checksums cover only the two local disk images. The [desktop workflow](../.github/workflows/desktop.yml) builds distribution artifacts from a pushed revision. Before publication verify all five hosted installer files, the generated checksum list, the actual AppImage contents and the draft notes. A build or inventory on its own does not verify interaction behavior.
