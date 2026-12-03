# Third-party software and assets

Celeste Dialogue Editor is an independent modding tool. Celeste game and mod dialogue, fonts, sprites, portraits, maps, and other game assets belong to their respective owners. Install Celeste separately. The editor reads resources from the game and mods you select, and release packages contain no Celeste game or mod assets. The brace-mountain application icon is editor artwork.

## Software included in desktop builds

| Component | License and source |
| --- | --- |
| Electron | [MIT](https://github.com/electron/electron/blob/main/LICENSE). Its distribution includes the Electron and Chromium third-party license files. |
| React and React DOM | [MIT](https://github.com/facebook/react/blob/main/LICENSE) |
| CodeMirror and Lezer packages | [MIT](https://github.com/codemirror/view/blob/main/LICENSE) and [Lezer's license](https://github.com/lezer/common/blob/main/LICENSE) |
| yaml | [ISC](https://github.com/eemeli/yaml/blob/main/LICENSE) |
| yauzl | [MIT](https://github.com/thejoshwolfe/yauzl/blob/master/LICENSE) |

Exact versions and transitive dependencies are recorded in `package-lock.json`. Desktop builds retain the included npm dependencies’ license files and Electron’s runtime notices. The build uses [TypeScript](https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt), [esbuild](https://github.com/evanw/esbuild/blob/main/LICENSE.md), and [electron-builder](https://github.com/electron-userland/electron-builder/blob/master/LICENSE).

The editor uses the formats and resource precedence documented and implemented by [Everest](https://github.com/EverestAPI/Everest). It reads the selected files directly and does not bundle or load the Everest runtime.
