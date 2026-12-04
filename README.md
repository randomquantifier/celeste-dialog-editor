# Celeste Dialogue Editor

A local Electron editor for Celeste dialogue, with a page-based Visual Mode, a raw Source Mode, Canvas playback, and two-language authoring.

## Install and open a mod

When a release is published, download the package for your system from [GitHub Releases](https://github.com/randomquantifier/celeste-dialog-gui/releases). The desktop packages include Electron, so you can run them without installing Node.js or npm.

| Platform | Package | Install |
| --- | --- | --- |
| macOS Apple Silicon or Intel | `.dmg` | Open the disk image and drag **Celeste Dialogue Editor** into Applications. Choose arm64 for Apple Silicon and x64 for Intel. |
| Windows x64 | `.exe` | Run the NSIS installer and open the editor from the Start menu. |
| Linux x64 | `.AppImage` | Mark the file executable in your file manager or with `chmod +x Celeste-Dialogue-Editor-*.AppImage`, then launch it. Some distributions require FUSE 2 support for AppImages. |

Use **File → Open** to choose an unpacked mod folder containing `Dialog/*.txt`, then select a dialogue language and ID. Set your Celeste installation under **File → Settings** or when opening a project for the first time. Use **File → Open Recent** to switch back to a remembered project. The app remembers project paths, extra resource packs, theme and interface language, preview names, and formatting shortcuts locally.

## Develop from a fresh clone

Use Node.js 24 or later and npm.

```sh
npm ci
npm start
```

Run `npm run package` on the target OS to create packages in `release/`. You can choose one architecture with `npm run package -- --mac --arm64` on macOS, `npm run package -- --win --x64` on Windows, or `npm run package -- --linux --x64` on Linux. The packaging command always uses `--publish never`.

## Interface language

Choose **English** or **简体中文** under **File → Settings → App language**. The choice applies immediately and is saved locally. Dialogue files, IDs, command syntax, and preview languages retain their own values.

## Desktop icon

The double-ridge brace-mountain mark lives in `assets/app-icon.svg`. The build copies the PNG for the Electron window and the macOS Dock. The packaging assets in `build-resources/` use the same artwork for macOS and Windows. Linux uses the PNG.

## Rename a dialogue ID

Double-click an ID, choose **Rename** from its context menu, or press **Enter** while the ID row is focused. **Enter** submits the inline form and **Escape** cancels it. In the two-language view, you can rename matching entries in all languages of the active mod. If the scan finds dialogue references, review the count and choose whether to update references in languages whose entry is being renamed.

Undo or redo the rename from the explorer with the normal undo/redo shortcuts, or choose **Undo rename** or **Redo rename** from the File menu. The rename and any included reference updates are one operation. Undo later edits to affected files before undoing the rename. Save the resulting changes with the normal Save or Save All command.

Use **Locate Current Dialogue** to scroll back to the open ID. If a search hides it, the editor clears the search. **New ID** inserts after the current ID in that language file, or appends when that file has no selected entry. Drag IDs to reorder the saved file in the unfiltered, single-language explorer. Comments between entries stay in their existing gaps, and comments within a multiline entry move with it. Ambiguous duplicate IDs cannot be dragged. Use **Undo reorder** and **Redo reorder** in File or the usual undo/redo shortcuts while focused on the explorer.

## Appearance

Open **File → Settings → Appearance** to try Xtra Dark or Xtra Light. Color pickers, six-digit hex values, native light or dark controls, font sizes, and card styling apply immediately. Appearance changes are stored locally with the other editor preferences. The first launch with these presets resets the old theme list and backs it up as `retired-appearance.json` in the app’s user-data directory. Reset a field or the whole draft to the selected preset.

**Save as custom preset** keeps the current values when you switch themes. Custom presets can be saved, renamed, duplicated, or deleted. Uncommitted values reopen on app restart. Switching presets starts with that preset’s saved values. **Export JSON** exports the theme currently on screen, including any edits to its colors or sizes, and **Import JSON** creates a custom preset. Import also accepts flat palettes with a name and window background (`bg`), using defaults for omitted fields.

The palette styles the application around the Canvas preview. Dialogue colors, portrait textures, and bitmap fonts come from the dialogue and game resources.

## Edit by page

- **Visual** groups the compiler’s pages into cards. Use the page number or play icon to navigate the preview. The highlighted card follows preview navigation and the editor cursor. The page tooltip describes the boundary. Hover over the gap between cards or tab to its **+** button to insert an authored page break. Automatic pagination leaves the source unchanged.
- Click a command’s label to select its raw syntax. Drag the label and drop at the blue insertion caret to move it. Use the arrow on the chip or double-click the label to edit it. Selected chips support copy, cut, and deletion through CodeMirror. An explicit line break displays a return arrow and starts a new visual line. Select the return arrow or page-break marker to copy, move, or delete that command. A source-line break can be removed by joining its source lines.
- Use portrait thumbnails to select the character, expression, side, flip, upside-down and pop options. Waits offer presets and a custom duration. References, triggers, anchors and other supported commands expose their relevant fields. Unknown commands stay visible.
- **Wave**, **Shake**, **Impact**, **Large**, **Color**, and **Text speed** work on a selection or on subsequent typing at the caret. Visual Mode groups adjacent text with equal active attributes into runs. Hover over styled text to see its attributes. Place the caret in a run to show its controls. Use **×** to remove an attribute from that run, **+** to add one, or edit the color or multiplier directly. Apply formatting to any partial selection with the toolbar or **+**. Attribute controls leave text selection and wrapping intact.
- **Source** shows conventional line numbers, syntax, and whitespace. Both modes use the same CodeMirror document, source mapping, clipboard text, and undo history.

The default shortcuts are Command+B for Impact and Command+I for Wave on macOS, with Ctrl equivalents on Windows and Linux. The toolbar shows current shortcuts. Settings accepts CodeMirror key notation and rejects duplicates, standard editing and window combinations, and common Developer Tools accelerators. File shortcuts include **Save** with Command/Ctrl+S, **Save All** with Shift+Command/Ctrl+S, **Reload** with F5, and **Settings** with Command+, or Ctrl+,. Windows reserves Win+I on some systems, so use the File menu or Ctrl+, when Windows intercepts it.

## Preview, localize, and save

Choose a primary language and optionally a second language. Both editors follow the selected ID. The preview follows the active pane. The explorer flags missing translations and the empty pane offers **Create**. Drafts and undo history are independent per language. In single-language mode, switching files tries the current ID before falling back to the first ID.

**Reference** opens a searchable list of the effective dialogue IDs for the active language. Filter by resource pack or base game and hover or focus a result to see its first page with playback paused. If several resources define the same ID, the list shows the winning definition and its source. The same picker opens when editing a reference widget.

**Anchor** inserts or edits `{anchor top}`, `{anchor middle}`, or `{anchor bottom}`. These commands position the textbox in-game. The editor preview remains cropped to the box. See [Celeste textbox behavior](docs/dialogue-behavior.md) for the original parsing and rendering details for anchors and missing portraits.

Preview diagnostics cover missing glyphs, unresolved references, and differing gameplay trigger sequences. Click a rendered glyph to navigate to the authored source or the current entry’s reference call site. **From cursor** starts playback at the editor cursor. **Disable text animation** displays a static page. Preview names default to Madeline, Alex, and Maddy and can be changed in Settings.

**Save All** saves each dirty file independently. Each file’s content revision is checked before replacement. Only the active unpacked mod’s indexed dialogue files can be saved. Unrelated source bytes, BOM, encoding and untouched line endings are preserved.

## Everest assets

The editor indexes installed ZIPs and directories in the installation’s `Mods` folder by the module names in `everest.yaml`. It recurses through required dependencies and adds compatible installed optional dependencies. Settings shows project dependency warnings for missing required modules, version mismatches, duplicate candidates, cycles and failures to index selected assets. Editing and preview continue with the resources available. Settings also keeps a separate installed-mod discovery log with the archive reader’s error messages. Among duplicate compatible installations it picks the newest version with a stable path tie-break. **Settings → Extra read-only resource packs** also accepts explicit folders and ZIPs. Changing those packs retains open drafts. Preview renders inline `:name:` emoji from the GUI atlas, including pack PNGs under `Graphics/Atlases/Gui/emoji`. Oversized emoji are fitted to a text line. Nested `Graphics/**/Portraits.xml` banks supply additional portrait IDs. When banks reuse an ID, the editor uses the global definition if available and otherwise the first nested definition in path order within the highest-priority layer. Map-specific bank switching and Crystal Heart screen transitions are outside the textbox preview.

The preview builds an asset stack from vanilla, resolved dependencies, manually selected packs in listed order, and the active mod. Later layers win for dialogue IDs and matching portrait texture or animation names. Established language metadata stays in place, and matching bitmap font sizes are augmented with missing glyphs. Discovery reads only module metadata. After resolving the project’s dependency graph, the editor indexes supported assets from the active mod, resolved dependencies and selected packs. ZIP assets are decompressed on demand, and Windows-style separators are normalized before path validation. The resolver follows the relevant compatibility checks and asset handling in Everest while using a deterministic order for the standalone preview. [Everest dependency loader](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Mod/Everest/Everest.Loader.cs), [asset registry](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Mod/Everest/Everest.Content.cs), [dialogue merge patch](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Patches/Dialog.cs)

## Structure and verification

- `src/main/packs.ts` implements resource discovery, dependency resolution and lazy ZIP reads. `src/main/project.ts` keeps resource reads and active-mod saves separate through the scoped preload bridge.
- `src/core/` owns compilation, layout, source origins, asset loading and Canvas preview. `session.ts` keeps editable language snapshots and translates editor offsets without rewriting raw line endings.
- `visual.ts` renders compiler-derived card boundaries and atomic command widgets in the existing editor. `runs.ts` derives effective text runs and `attributes.ts` positions their controls above the text. Formatting goes through CodeMirror’s existing transaction path. `widget-editor.tsx` provides command properties.

```sh
npm run check
npm test
CELESTE_CONTENT_DIR="/path/to/Celeste/Content" npm run smoke
```

Set `CELESTE_DIALOG_DIR` and `CELESTE_CONTENT_DIR` on `npm test` to include the original ten-language archive and installed atlas. The macOS ARM64 Electron smoke test drives pointer and keyboard events, including character hit testing, double-click, shift-click, drag selection across formatting runs, page navigation, explicit line breaks, command moves and property edits, attribute controls, undo/redo, shortcuts, CJK composition, and byte-preserving two-file save/reopen. Set `CELESTE_REAL_MOD_ZIP` to the local `SecretSantaCollab2026.zip` to run the extra check against a disposable copy of its dialogue and its installed `corkr900GraphicsPack` dependency. Set `CELESTE_REAL_MODS_DIR` to the installed Mods folder containing `vividabyss_II (3)` and `stroll_111` to verify the heart emoji, Celia’s portrait and textbox, and Open Recent with those projects.

See [Editor performance](docs/performance.md) for reproducible real-mod and synthetic benchmarks.

## Releases, signing, and verification

GitHub Actions checks types, runs tests, and builds macOS arm64 and x64 disk images, a Windows x64 installer, and a Linux x64 AppImage. Builds from `main` are workflow artifacts. Pushing a version tag that matches `package.json` creates a **draft** GitHub Release after all four builds pass. Check the artifacts and publish the draft manually. Release notes for 0.1.0 are in [docs/releases/0.1.0.md](docs/releases/0.1.0.md).

- **macOS** builds without a Developer ID use an ad-hoc signature and are not notarized. Gatekeeper may block downloads, particularly when launched on a different Mac. For signed and notarized tag builds, supply the `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` repository secrets. [electron-builder macOS signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/).
- **Windows** builds are unsigned unless the tag build has `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD` configured. SmartScreen may warn about unsigned or unfamiliar installers. [electron-builder Windows signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/).
- **Linux** builds use unsigned AppImages. AppImage support varies by distribution. For local troubleshooting on systems without FUSE, the AppImage runtime supports running with `--appimage-extract-and-run`. [AppImage FUSE documentation](https://docs.appimage.org/user-guide/troubleshooting/fuse.html).

The packaged macOS ARM64 app is covered by the local Electron smoke test. Building an installer only verifies the packaging step. Intel macOS, Windows x64, and Linux x64 have no runtime verification from the current test machine.

To run the smoke test against an existing packaged executable and your local game installation:

```sh
CELESTE_CONTENT_DIR="/path/to/Celeste/Content" \
  CELESTE_EDITOR_EXECUTABLE="/path/to/the/packaged/executable" \
  node tests/electron-smoke.mjs
```

See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for dependencies and asset ownership. Packaged applications obtain their game and mod assets from your installation at runtime.

## Limits

Runtime-defined sprite banks, mod DLLs, Everest runtime hooks and the enabled-mod blacklist are outside the standalone asset model. The resolver supports standard root-level portrait definitions, PNG textures and XML BMFont files. Multiple pages originating within one reference share its authored call-site position. Chromium’s CJK composition path was exercised in Electron on macOS ARM64. Native Pinyin candidate selection and Windows/Linux runtime behavior remain unverified.
