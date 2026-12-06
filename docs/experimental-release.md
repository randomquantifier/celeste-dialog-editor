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
