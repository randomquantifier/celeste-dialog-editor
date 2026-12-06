# Celeste textbox commands

These observations come from the locally installed vanilla Celeste assembly and the Everest-patched assembly. The relevant methods have the same behavior in both for these cases.

## Anchor

`Celeste.FancyText.Parse` recognizes `anchor` and parses the first argument against `FancyText.Anchors` with case-insensitive matching. The named values are `Top`, `Middle`, and `Bottom`. `Celeste.Textbox.RunRoutine` applies the anchor and closes an already open box before changing its position. `Textbox.Render` chooses the vertical offset when there is no explicit render offset. The editor authors the three named values and keeps its preview cropped to the textbox.

## Missing portrait ID

1. `Celeste.Language.FromTxt` rewrites a square-bracket expression such as `[unknown_portrait]` into a portrait command. It does this before parsing the contents as dialogue. [Everest language parser](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Patches/Language.cs#L24-L30)
2. `Celeste.FancyText.Parse` reads the portrait name. `FancyText.Portrait.SpriteId` prefixes it with `portrait_`. The parser checks the sprite bank before reading portrait-specific metadata.
3. When the node plays, `Celeste.Textbox.RunRoutine` resets the textbox texture to `textbox/default`, drops the overlay and checks `GFX.PortraitsSpriteBank.Has`. On a miss it clears the current portrait and opens the default textbox. It neither looks up a fallback portrait nor treats the expression as printable text. The missing sprite ID itself does not throw.
4. `Textbox.Render` draws the portrait only when it exists. With the portrait cleared, it positions the text using the full-width no-portrait area and applies no portrait-side offset. The constructor still wraps the dialogue using the usual narrower width reserved at parse time for potential portraits, including dialogue with no portrait commands at all.

The editor likewise shows the default textbox with no portrait or portrait-side offset, and uses the normal narrower compile width. The editor additionally reports an unknown-portrait diagnostic when portrait assets are loaded. Its preview skips the game's close/reopen transition. A sprite that exists but has a missing expression or texture is a separate case.

## Supplementary Unicode in the preview

The current bitmap preview looks up glyphs by UTF-16 code unit. A supplementary character therefore reaches lookup as two surrogate halves. Preview output and its missing-glyph notes can differ from a whole-code-point coverage check. Milestone 1 leaves this rendering behavior unchanged.


## Missing characters in Problems

The Missing glyphs rule checks the selected bitmap face and size after applying the existing font layers. It reports whole Unicode code points, groups repeats in each entry, and copies the unique characters in the current Problems view. An unavailable bitmap font shows a coverage status instead of a list of presumed missing characters. For text reached through an insert, Problems can reveal the authored insertion point in the current entry. Bitmap preview rendering still uses the UTF-16 lookup described above.

## Command, duplicate ID, and translation checks

Command validation is on by default. It checks authored commands with clear requirements, including line and page breaks, simple formatting tags, named anchors, spacing, and commands that need an argument. Triggers, the allowlisted Bits & Bolts and Femto Helper commands, and other unsupported commands are excluded. Problems selects the original command in the editor. The preview retains its existing command handling.

Duplicate ID detection is on by default. It compares case-insensitive IDs within each active mod language file. The parser keeps every definition, and the last definition remains active. Use **Go to definition** to inspect an earlier definition’s original source and file line in a read-only dialog, or to open the active definition in the editor.

Translation coverage is off by default. In Settings, enable **Check authored translation entries**, choose the reference language, and select the target files for this mod. Every authored reference ID is checked against the active mod’s target file. An inherited string leaves a gap, while an empty authored entry satisfies coverage. Identical translations are accepted. Current Entry compares the selected ID. Current Language compares a selected target, or all selected targets when scanning the reference language. Entire Mod compares all selected targets. **Create entry** adds an empty entry to the target draft when the ID follows the editor’s new-entry rules.

## Dialogue ID selection and deletion

Click an ID to edit it. Cmd/Ctrl-click toggles IDs in the selection, and Shift-click selects a range in the filtered list. Modified clicks keep the current entry in the editor. Changing the search, language, or project clears the explicit selection. Dragging moves the individual row.

The context menu deletes authored definitions from the active language. The confirmation identifies the file and reports selected IDs that have no authored entry there. Resolve duplicate definitions before deleting an ID with more than one definition. A batch is one explorer undo step. Save writes the result to disk and dialogue references stay as authored.
