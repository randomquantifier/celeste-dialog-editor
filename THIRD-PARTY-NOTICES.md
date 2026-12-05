# Third-party software and assets

Celeste Dialogue Editor is an independent modding tool. Celeste game and mod dialogue, fonts, sprites, portraits, maps, and other game assets belong to their respective owners. Install Celeste separately. The editor reads resources from the game and mods you select, and release packages contain no Celeste game or mod assets. The brace-mountain application icon is editor artwork.

## Electron baseline and shared editor

| Component | License and source |
| --- | --- |
| Electron | [MIT](https://github.com/electron/electron/blob/main/LICENSE). Its distribution includes the Electron and Chromium third-party license files. |
| React and React DOM | [MIT](https://github.com/facebook/react/blob/main/LICENSE) |
| CodeMirror and Lezer packages | [MIT](https://github.com/codemirror/view/blob/main/LICENSE) and [Lezer's license](https://github.com/lezer/common/blob/main/LICENSE) |
| yaml | [ISC](https://github.com/eemeli/yaml/blob/main/LICENSE) |
| yauzl | [MIT](https://github.com/thejoshwolfe/yauzl/blob/master/LICENSE) |

Exact versions and transitive dependencies are recorded in `package-lock.json`. Electron builds retain the included npm dependencies’ license files and Electron’s runtime notices. The build uses [TypeScript](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt), [esbuild](https://github.com/evanw/esbuild/blob/main/LICENSE.md), and [electron-builder](https://github.com/electron-userland/electron-builder/blob/master/LICENSE).

The editor uses the formats and resource precedence documented and implemented by [Everest](https://github.com/EverestAPI/Everest). It reads the selected files directly and does not bundle or load the Everest runtime.


## Tauri experimental builds

The experimental packages include the shared React and CodeMirror editor, the Tauri JavaScript bridge, and a native Rust application. The frontend uses the platform WebView.

| Component | License and source |
| --- | --- |
| Tauri and its dialog plugin | Apache-2.0 or MIT. [Tauri](https://github.com/tauri-apps/tauri) and [dialog plugin](https://github.com/tauri-apps/plugins-workspace) |
| rawzip | MIT. [Source](https://github.com/nickbabcock/rawzip) |
| flate2, crc32fast and yaml-rust2 | MIT or Apache-2.0. [flate2](https://github.com/rust-lang/flate2-rs), [crc32fast](https://github.com/srijs/rust-crc32fast) and [yaml-rust2](https://github.com/Ethiraric/yaml-rust2) |
| ICU4X collation and locale | Unicode-3.0. [Source](https://github.com/unicode-org/icu4x) |
| rustix and windows-sys | rustix is Apache-2.0 with LLVM exception, Apache-2.0, or MIT. windows-sys is MIT or Apache-2.0. [rustix](https://github.com/bytecodealliance/rustix) and [windows-sys](https://github.com/microsoft/windows-rs) |

Exact dependency versions are recorded in `src-tauri/Cargo.lock` and `package-lock.json`. The bundle includes a `licenses/` directory with a target-specific inventory of the Rust dependency graph and the JavaScript packages present in the renderer build, plus notice and license files supplied in those packages. Crates without a license file in their published archive are listed by version, license identifier and source. The [release checklist](docs/experimental-release.md) tracks upstream notices, source availability and the separate Linux AppImage review.
