# Celeste Dialogue Editor · 蔚蓝对话编辑器

A desktop editor for Celeste mod dialogue. This repository builds the experimental desktop edition with a Rust and Tauri 2 host. It shares the React, TypeScript, CodeMirror 6, and Canvas 2D editor with the independently maintained Electron edition.

Use **Source** mode to edit raw dialogue or **Visual** mode to edit by preview page. The editor supports command chips, portrait and emoji previews, dialogue references, localization side by side, rename and reorder with undo, and English and Simplified Chinese interface text. Rust indexes game assets, resolves Everest dependencies and reads selected ZIP entries on demand. Saves preserve source encoding, line endings and unrelated bytes, and reject conflicting disk changes.

## Install the experimental beta

Use the matching package from this repository's Releases page once a beta is published. Compare the download against the accompanying `SHA256SUMS.txt`. Install Celeste separately. The app uses the operating system's WebView and can be run without Node.js or Rust.

| System | Package | Installation and runtime |
| --- | --- | --- |
| macOS 14 or later | `Celeste-Dialogue-Editor-0.1.2-mac-arm64.dmg` for Apple Silicon or `-mac-x64.dmg` for Intel | Open the DMG and copy **Celeste Dialogue Editor** to your chosen location. macOS supplies WKWebView. |
| Windows x64 | `Celeste-Dialogue-Editor-0.1.2-windows-x64.exe` | Run the NSIS installer. It can download the Evergreen WebView2 Runtime if missing, which requires internet access. |
| Linux x64 | `Celeste-Dialogue-Editor-0.1.2-linux-x64.deb` or `-linux-x64.AppImage` | The Debian package installs with `sudo apt install ./<package>.deb` and uses WebKitGTK 4.1. Make the AppImage executable and launch it. It may require FUSE 2. Builds target Ubuntu 24.04, so older distributions may lack compatible system libraries. |

The macOS packages are ad-hoc signed and lack Apple notarization. If Gatekeeper blocks a verified download, use the per-app **Open Anyway** option in **System Settings → Privacy & Security** where available. Windows beta installers are unsigned and may trigger SmartScreen or be blocked by organizational policy. Keep those protections enabled. [Apple installation guidance](https://support.apple.com/en-us/102445) · [Windows installer and WebView2](https://v2.tauri.app/distribute/windows-installer/) · [Linux AppImage requirements](https://v2.tauri.app/distribute/appimage/) · [AppImage FUSE troubleshooting](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)

The two desktop editions use independent identifiers and storage. They share a display name, so keep their app bundles or installation directories separate if installing both. The experimental edition keeps the identifier `io.github.randomquantifier.celeste-dialog-editor-tauri` used by earlier experimental builds.

## Open a mod

Use **File → Open** (Command+O on macOS, Ctrl+O on Windows and Linux) to select an unpacked mod. Select your Celeste installation or its `Content` directory if prompted. Choose a language and an entry. Game resources and dependency packs are read-only. **File → Refresh resources** rebuilds the project resource indexes while retaining open drafts and undo history.

On macOS, the native and in-app **File** menus share the same actions, enabled states, and recent projects. On Windows and Linux, use the in-app **File** menu.

## Development

Install Node.js 24 or later, Rust 1.95, and the platform build prerequisites. Use Xcode Command Line Tools on macOS, Visual Studio C++ Build Tools on Windows, and WebKitGTK 4.1 development libraries on Linux. [Desktop build prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
npm ci
npm run tauri -- dev
npm run check
npm test
npm run build:tauri
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Run `npm run build:tauri` before the Rust tests so the frontend exists for the app context. Use `npm run tauri -- build -- --locked` on the platform being packaged. On macOS, set `APPLE_SIGNING_IDENTITY=-` and pass `--bundles app,dmg` before the Cargo arguments to retain both local outputs.

## Interface language

Choose **English** or **简体中文** under **File → Settings → App language**. The choice applies immediately and is saved locally. Dialogue files, IDs, command syntax, and preview languages retain their own values.

## Desktop icon

The double-ridge brace-mountain mark lives in `assets/app-icon.svg`. The build copies the PNG for the Electron window and the macOS Dock. The packaging assets in `build-resources/` use the same artwork for macOS and Windows. Linux uses the PNG.

## Rename a dialogue ID

Double-click an ID, choose **Rename** from its context menu, or press **Enter** while the ID row is focused. **Enter** submits the inline form and **Escape** cancels it. In the two-language view, you can rename matching entries in all languages of the active mod. If the scan finds dialogue references, review the count and choose whether to update references in languages whose entry is being renamed.

Undo or redo the rename from the explorer with the normal undo/redo shortcuts, or choose **Undo rename** or **Redo rename** from the File menu. The rename and any included reference updates are one operation. Undo later edits to affected files before undoing the rename. Save the resulting changes with the normal Save or Save All command.

Use **Locate Current Dialogue** to scroll back to the open ID. If a search hides it, the editor clears the search. **New ID** inserts after the current ID in that language file, or appends when that file has no selected entry. Drag IDs to reorder the saved file in the unfiltered, single-language explorer. Comments between entries stay in their existing gaps, and comments within a multiline entry move with it. Ambiguous duplicate IDs cannot be dragged. Use **Undo reorder** and **Redo reorder** in File or the usual undo/redo shortcuts while focused on the explorer.

## Appearance

Open **File → Settings → Appearance** to try Xtra Dark or Xtra Light. Theme color changes apply immediately when confirmed in the picker or entered as a valid six-digit hex value. Native light or dark controls, font sizes, and card styling also apply immediately. Appearance changes are stored locally with the other editor preferences. The first launch with these presets resets the old theme list and backs it up as `retired-appearance.json` in the app’s user-data directory. Reset a field or the whole draft to the selected preset.

**UI scale** in Appearance changes the size of the editor interface from 75% to 200% and remembers your choice. Use Command/Ctrl+Plus or Command/Ctrl+Minus to step through the available sizes. Use **Reset UI scale** or Command/Ctrl+0 to return to 100%. In-game dialogue font and size settings are independent of UI scale.

Open a theme color swatch or the editor’s **Color** control to use the in-app picker. Choose a swatch, adjust hue, saturation, and value on gradient tracks, or enter a color in HEX, RGB, or HSL. The live text sample updates as you edit. Use **Copy HEX** to copy the selected color, or **Apply** to commit it. In the editor, **Clear** removes the color attribute.

**Save as custom preset** keeps the current values when you switch themes. Custom presets can be saved, renamed, duplicated, or deleted. Uncommitted values reopen on app restart. Switching presets starts with that preset’s saved values. **Export JSON** exports the theme currently on screen, including any edits to its colors or sizes, and **Import JSON** creates a custom preset. Import also accepts flat palettes with a name and window background (`bg`), using defaults for omitted fields.

The palette styles the application around the Canvas preview. Dialogue colors, portrait textures, and bitmap fonts come from the dialogue and game resources.

## Edit by page

- **Visual** groups the compiler’s pages into cards. Use the page number or play icon to navigate the preview. The highlighted card follows preview navigation and the editor cursor. The page tooltip describes the boundary. Hover over the gap between cards or tab to its **+** button to insert an authored page break. Automatic pagination leaves the source unchanged.
- Compact command chips follow the text baseline. Click a command’s label to select its raw syntax. Drag the label and drop at the blue insertion caret to move it. Use the arrow on the chip or double-click the label to edit it. Selected chips support copy, cut, and deletion through CodeMirror. An explicit line break displays a return arrow and starts a new visual line. Select the return arrow or page-break marker to copy, move, or delete that command. A source-line break can be removed by joining its source lines.
- Use portrait thumbnails to select the character, expression, side, flip, upside-down and pop options. Waits offer presets and a custom duration. References, triggers, anchors and other supported commands expose their relevant fields. Unknown commands stay visible.
- **Wave**, **Shake**, **Impact**, **Large**, **Color**, and **Text speed** work on a selection or on subsequent typing at the caret. Visual Mode groups adjacent text with equal active attributes into runs. Hover over styled text to see its attributes. Place the caret in a run to show its controls. Use **×** to remove an attribute from that run, **+** to add one, or edit the color or multiplier directly. Apply formatting to any partial selection with the toolbar or **+**. Attribute controls leave text selection and wrapping intact.
- **Source** shows conventional line numbers, syntax, and whitespace. Both modes use the same CodeMirror document, source mapping, clipboard text, and undo history.

The default shortcuts are Command+B for Impact and Command+I for Wave on macOS, with Ctrl equivalents on Windows and Linux. The toolbar shows current shortcuts. Settings accepts CodeMirror key notation and rejects duplicates, standard editing and window combinations, and common Developer Tools accelerators. File shortcuts include **Open** with Command/Ctrl+O, **Save** with Command/Ctrl+S, **Save All** with Shift+Command/Ctrl+S, **Reload** with F5, and **Settings** with Command+Comma on macOS or Ctrl+Comma on Windows and Linux.

## Preview, localize, and save

Choose a primary language and optionally a second language. Both editors follow the selected ID. The preview follows the active pane. The explorer flags missing translations and the empty pane offers **Create**. Drafts and undo history are independent per language. In single-language mode, switching files tries the current ID before falling back to the first ID.

**Reference** opens a searchable list of the effective dialogue IDs for the active language. Filter by resource pack or base game and hover or focus a result to see its first page with playback paused. If several resources define the same ID, the list shows the winning definition and its source. The same picker opens when editing a reference widget.

**Anchor** inserts or edits `{anchor top}`, `{anchor middle}`, or `{anchor bottom}`. These commands position the textbox in-game. The editor preview remains cropped to the box. See [Celeste textbox behavior](docs/dialogue-behavior.md) for the original parsing and rendering details for anchors and missing portraits.

Preview diagnostics cover missing glyphs, unresolved references, and differing gameplay trigger sequences. Click a rendered glyph to navigate to the authored source or the current entry’s reference call site. **From cursor** starts playback at the editor cursor. **Disable text animation** displays a static page. Preview names default to Madeline, Alex, and Maddy and can be changed in Settings.

**Save All** saves each dirty file independently. Each file’s content revision is checked before replacement. Only the active unpacked mod’s indexed dialogue files can be saved. Unrelated source bytes, BOM, encoding and untouched line endings are preserved.

## Everest assets

The editor indexes installed ZIPs and directories in the installation’s `Mods` folder by the module names in `everest.yaml`. It recurses through required dependencies and adds compatible installed optional dependencies. Settings shows project dependency warnings for missing required modules, version mismatches, duplicate candidates, cycles and failures to index selected assets. Editing and preview continue with the resources available. Settings also keeps a separate installed-mod discovery log with the archive reader’s error messages. Among duplicate compatible installations it picks the newest version with a stable path tie-break. **Settings → Extra read-only resource packs** also accepts explicit folders and ZIPs. Changing those packs retains open drafts. Preview renders inline `:name:` emoji from the GUI atlas, including pack PNGs under `Graphics/Atlases/Gui/emoji`. Oversized emoji are fitted to a text line. Nested `Graphics/**/Portraits.xml` banks supply additional portrait IDs. When banks reuse an ID, the editor uses the global definition if available and otherwise the first nested definition in path order within the highest-priority layer. Map-specific bank switching and Crystal Heart screen transitions are outside the textbox preview.

The preview builds an asset stack from vanilla, resolved dependencies, manually selected packs in listed order, and the active mod. Later layers win for dialogue IDs and matching portrait texture or animation names. Established language metadata stays in place, and matching bitmap font sizes are augmented with missing glyphs. Discovery starts with module metadata. After resolving the project’s dependency graph, the editor indexes supported assets from the active mod, resolved dependencies and selected packs. ZIP assets are decompressed on demand, and Windows-style separators are normalized before path validation. The resolver follows the relevant compatibility checks and asset handling in Everest while using a deterministic order for the standalone preview. [Everest dependency loader](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Mod/Everest/Everest.Loader.cs), [asset registry](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Mod/Everest/Everest.Content.cs), [dialogue merge patch](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Patches/Dialog.cs)

## Architecture and verification

- `src-tauri/src/` owns native project authorization, filesystem access, dependency resolution, archive indexing, binary IPC and revision-safe saves.
- `src/renderer/tauri-entry.ts` implements the typed desktop bridge. `src/renderer/` and `src/core/` keep editor state, UTF-16 source maps, dialogue compilation, and Canvas rendering.
- `src/main/` and `tests/electron-smoke.mjs` provide the pinned Electron behavior baseline and shared renderer regression coverage. Run the Electron harness with local fixtures using `CELESTE_CONTENT_DIR=/path/to/Content npm run smoke`.
- Use `node tests/resource-parity.mjs /path/to/Content /path/to/Mods/UnpackedMod` to compare ordered resource layers, warnings and bytes against the pinned Electron checkout. `CELESTE_ELECTRON_BASELINE` overrides the default sibling checkout path.

The [architecture proposal](docs/tauri-architecture.md), [paired performance results](docs/tauri-milestone-3.md#repeated-macos-performance-comparison) and [release checklist](docs/experimental-release.md) describe the implementation and verification. In 12 alternating macOS ARM64 launches, median first preview was 6.13 s in Electron and 1.22 s in the experimental edition. Total observed app-and-helper RSS was 853 MiB and 633 MiB respectively. The run used warmed filesystem caches, and RSS counts shared pages in more than one process. Two animation frames also span different amounts of wall time in the two engines.

## Current limitations

The active mod must be unpacked. Mod DLLs, runtime-defined sprite banks, Everest hooks and the enabled-mod blacklist are outside the standalone asset model. The preview models textbox behavior. Runtime cutscenes and map-specific state can add behavior the editor cannot reproduce. Resource indexes are rebuilt on refresh.

Instrumented ARM64 macOS packages verified UI scaling, restart persistence, editing and preview interactions, and the Open flow with simulated input and dialog responses. Intel Rust tests ran under Rosetta. A Windows WebView2 tester confirmed the Visual Mode fix for clicks near page ends. Broader installer and clean-machine runtime checks remain for Windows, Linux, native Intel macOS, and macOS 14. Physical shortcut delivery, native picker and discard confirmation, real WKWebView CJK composition, and physical dragging at increased scale still need direct testing. See the [platform status](docs/tauri-milestone-3.md#packaging-and-platform-status).

For caret and preview troubleshooting, enable **File → Settings → Visual click diagnostics**. Capture is off by default.

See [third-party notices](THIRD-PARTY-NOTICES.md) and the [v0.1.2 experimental beta notes](docs/releases/0.1.2.md).

## License

Licensed under the MIT License. See [LICENSE](LICENSE).

Third-party components retain their respective licenses.
See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
