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

Exact versions and transitive dependencies are recorded in `package-lock.json`. Electron is used for development and Chromium regression tests. The build uses [TypeScript](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt) and [esbuild](https://github.com/evanw/esbuild/blob/main/LICENSE).

The editor uses the formats and resource precedence documented and implemented by [Everest](https://github.com/EverestAPI/Everest). It reads the selected files directly and does not bundle or load the Everest runtime.


## Tauri experimental builds

The experimental packages include the shared React and CodeMirror editor, the Tauri JavaScript bridge, and a native Rust application. The frontend uses the platform WebView.

| Component | License and source |
| --- | --- |
| Tauri and its dialog plugin | Apache-2.0 or MIT. [Tauri](https://github.com/tauri-apps/tauri) and [dialog plugin](https://github.com/tauri-apps/plugins-workspace) |
| rawzip | MIT. [Source](https://github.com/nickbabcock/rawzip) |
| flate2, crc32fast and yaml-rust2 | MIT or Apache-2.0. [flate2](https://github.com/rust-lang/flate2-rs), [crc32fast](https://github.com/srijs/rust-crc32fast) and [yaml-rust2](https://github.com/Ethiraric/yaml-rust2) |
| ICU4X collation and locale | Unicode-3.0. [Source](https://github.com/unicode-org/icu4x) |
| FreeType | FreeType License (FTL). The native font generator is based in part on the work of the FreeType Team. [Source and checksum](src-tauri/native/freetype/source.json) · [FreeType License](src-tauri/native/freetype/FTL.TXT) |
| reqwest and native-tls | Apache-2.0 or MIT. Preset downloads use the platform TLS backend. [reqwest](https://github.com/seanmonstar/reqwest) · [native-tls](https://github.com/sfackler/rust-native-tls) |
| rustix and windows-sys | rustix is Apache-2.0 with LLVM exception, Apache-2.0, or MIT. windows-sys is MIT or Apache-2.0. [rustix](https://github.com/bytecodealliance/rustix) and [windows-sys](https://github.com/microsoft/windows-rs) |

Exact dependency versions are recorded in `src-tauri/Cargo.lock`, `package-lock.json`, and the FreeType source pin. Each package contains a target-specific `licenses/inventory.json` and the corresponding files under `licenses/rust`, `licenses/npm` and `licenses/native`. On macOS these are in `Contents/Resources` inside the application. The inventory includes upstream notices omitted from individual crate archives.

The macOS package uses the MIT option for the objc2 family. Its upstream licensing explanation accompanies the MIT text. The Linux Rust bindings for libappindicator use the MIT option. On Windows, the Microsoft WebView2 loader license and notices accompany the webview2-com-sys Rust binding. The WebView2 Runtime is distributed separately.

### Mozilla Public License 2.0 source

The following unmodified components are governed by the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/). The package includes the license text. Download the corresponding source archives directly from crates.io using these links or the `sourceArchive` fields in the inventory. Each `.crate` is a gzip-compressed tar archive.

- [cssparser 0.38.0](https://static.crates.io/crates/cssparser/cssparser-0.38.0.crate)
- [cssparser-macros 0.7.1](https://static.crates.io/crates/cssparser-macros/cssparser-macros-0.7.1.crate)
- [dtoa-short 0.3.5](https://static.crates.io/crates/dtoa-short/dtoa-short-0.3.5.crate)
- [option-ext 0.2.0](https://static.crates.io/crates/option-ext/option-ext-0.2.0.crate)
- [selectors 0.41.0](https://static.crates.io/crates/selectors/selectors-0.41.0.crate)

### FreeType

Portions of this software are copyright © 1996–2026 The FreeType Project (https://freetype.org). All rights reserved.

## On-demand fonts

Installers omit the Noto outlines. The application keeps each on-demand outline's copyright and SIL OFL 1.1 notice with the verified download.

- Noto Sans CJK SC Medium 1.004 is copyright © 2014, 2015 Adobe Systems Incorporated. [Pinned upstream license](https://raw.githubusercontent.com/notofonts/noto-cjk/f36eda03dfa5582a6d49abbfb5c83d0209584158/LICENSE)
- Noto Sans CJK JP and KR Medium 2.004 are copyright © 2014–2021 Adobe. [Pinned upstream license](https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/LICENSE)
- Noto Sans Medium 2.000 is copyright © 2015 Google Inc. [Pinned upstream license](https://raw.githubusercontent.com/notofonts/noto-fonts/8ef14e6c606a7a0ef3943b9ca01fd49445620d79/LICENSE)
