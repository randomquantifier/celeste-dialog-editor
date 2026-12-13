# Celeste textbox commands

These observations come from the locally installed vanilla Celeste assembly and the Everest-patched assembly. The relevant methods have the same behavior in both for these cases.

## Authored source

A leading `#` after the entry delimiter belongs to the dialogue. A continuation line whose trimmed text starts with `#` is a comment. For example, renaming OLD updates the reference in `CALL=# literal {+OLD}` and leaves the same reference in a continuation comment untouched. Recognition and expansion do not authorize rewriting a file. No-op property changes preserve the source, dirty state and undo history.

Visual hides syntax in the same source document. A nonempty selection sets the scope for all eight attribute controls. Without a selection, the attribute bar edits the relevant run. The first intersecting text supplies the controls. A command alone cannot reformat adjacent text. At a shared page boundary a backward Visual caret belongs to the preceding page and a forward caret to the next. Source retains compiler positioning. See [interaction examples](checkpoint-c.md#interactions).

## Inserted dialogue and padding

Use `{+ID}` for portability. The installed vanilla and Everest text loaders both accept leading whitespace after the plus. Trailing whitespace is part of the lookup key. With only `ID` defined, `{+ id}` resolves and `{+ ID }` normally produces `[XXX]`. A space before the plus prevents the insert match.

I checked the IL of `Celeste.Language.FromTxt` in the original executable and the patched assembly including its generated regex and replacement callback. Both use `\{\+\s*(.*?)\}` and pass group 1 to a case-insensitive dictionary without trimming. Replaying the patterns in Mono against a synthetic dictionary confirmed the examples, including tab padding. This checks text loading in these builds only. Live gameplay, compiled exports, other versions and third-party overrides were not tested.

Checkpoint B and Phase 4 trimmed trailing padding during lookup. Checkpoint C follows the game's text loader. Preview reports the unresolved reference and command validation points to the trailing padding. Rename leaves invalid references untouched. Opening and applying the picker without a selection change preserves every byte. Explicitly choosing a replacement changes the lookup key, including trailing whitespace.

## Anchor

`Celeste.FancyText.Parse` recognizes `anchor` and parses the first argument against `FancyText.Anchors` with case-insensitive matching. The named values are `Top`, `Middle`, and `Bottom`. `Celeste.Textbox.RunRoutine` applies the anchor and closes an already open box before changing its position. `Textbox.Render` chooses the vertical offset when there is no explicit render offset. The editor authors the three named values and keeps its preview cropped to the textbox.

## Missing portrait ID

1. `Celeste.Language.FromTxt` rewrites a square-bracket expression such as `[unknown_portrait]` into a portrait command. It does this before parsing the contents as dialogue. [Everest language parser](https://github.com/EverestAPI/Everest/blob/dev/Celeste.Mod.mm/Patches/Language.cs#L24-L30)
2. `Celeste.FancyText.Parse` reads the portrait name. `FancyText.Portrait.SpriteId` prefixes it with `portrait_`. The parser checks the sprite bank before reading portrait-specific metadata.
3. When the node plays, `Celeste.Textbox.RunRoutine` resets the textbox texture to `textbox/default`, drops the overlay and checks `GFX.PortraitsSpriteBank.Has`. On a miss it clears the current portrait and opens the default textbox. It neither looks up a fallback portrait nor treats the expression as printable text. The missing sprite ID itself does not throw.
4. `Textbox.Render` draws the portrait only when it exists. With the portrait cleared, it positions the text using the full-width no-portrait area and applies no portrait-side offset. The constructor still wraps the dialogue using the usual narrower width reserved at parse time for potential portraits, including dialogue with no portrait commands at all.

The editor likewise shows the default textbox with no portrait or portrait-side offset, and uses the normal narrower compile width. The editor additionally reports an unknown-portrait diagnostic when portrait assets are loaded. Its preview skips the game's close/reopen transition. A sprite that exists but has a missing expression or texture is a separate case.

## Supplementary Unicode in the preview

Preview measures whole Unicode scalars. A supplementary character has one layout position and a two-unit UTF-16 source range for navigation and editing.

## Bits & Bolts size

`{^ X}` assigns the FancyText scale. Omitting X resets it to 1, and malformed numbers produce 0. `{/^}`, `{big}`, and `{/big}` assign 1, 1.5, and 1 respectively. Scale carries across lines and pages. Word widths, advances, and the tallest glyph on a line determine layout. Explicit spacing keeps its original width. Pages still break by line count. Impact can select a different bitmap bucket during reveal. [Bits & Bolts 1.5.1](https://codeberg.org/micycle/libbitsbolts/src/commit/be88c3af33d99c8a2f2c8e8482116358b080ec21/Code/src/lib/FancyTextExt.cs)

Select **Large** or add it in the Visual attribute bar, then edit the multiplier on the run. The preview applies signed and zero multipliers. Visual Mode keeps the editable text legible. Numbers that exceed preview precision produce a warning and use scale 1.

## Femto Helper substitutions

`{femto_caseshift}` starts on the authored glyph. At a 50 ms raw animation boundary, each visible affected glyph independently chooses lower or upper case. `{femto_obfuscated X}` chooses a glyph of equal bitmap width on every draw. X controls the chance to **include** the original in that draw’s pool. At 0 it must change when possible. At 100 all candidates are eligible. Omitted or malformed X defaults to 50. The optional second argument `full` uses every glyph ID below U+E000 from the current bitmap bucket. The controls write portable decimal values. Game parsing and single-character casing can vary with the process culture. [Femto parsing and drawing](https://github.com/SunsetQuasar/FemtoHelper/blob/1a58c6df86d9278444c20743ba0c965cc5f6a516/Source/CustomFancyText/ObfuscatedFancyText.cs)

Both effects persist across breaks. Each slash closer clears its own effect. Obfuscation takes precedence where both apply. The preview centers substitutes by half the advance difference and preserves authored wrapping and source spans. Femto narrows IDs to 16 bits for casing and measuring this shift. If the chosen case is missing or the glyph pool is empty, Preview draws the authored glyph. Problems reports the potential failure at its source. Static preview freezes animation. Visual Mode keeps the original characters editable and exposes **Case shift**, **Obfuscate**, its numeric value and **Full** in the attribute bar.

## Missing characters in Problems

The Missing glyphs rule checks the selected bitmap face and size after applying the existing font layers. It reports whole Unicode code points, groups repeats in each entry, and copies the unique characters in the current Problems view. An unavailable bitmap font shows a coverage status instead of a list of presumed missing characters. For text reached through an insert, Problems can reveal the authored insertion point in the current entry.

## Command, duplicate ID, and translation checks

Command validation is on by default. It checks authored commands with clear requirements, including line and page breaks, simple formatting tags, named anchors, spacing, and commands that need an argument. The new size and obfuscation number warnings select the authored command. Triggers and unsupported Helper commands retain their existing handling.

Duplicate ID detection is on by default. It compares case-insensitive IDs within each active mod language file. The parser keeps every definition, and the last definition remains active. Use **Go to definition** to inspect an earlier definition’s original source and file line in a read-only dialog, or to open the active definition in the editor.

Translation coverage is off by default. In Settings, enable **Check authored translation entries**, choose the reference language, and select the target files for this mod. Every authored reference ID is checked against the active mod’s target file. An inherited string leaves a gap, while an empty authored entry satisfies coverage. Identical translations are accepted. Current Entry compares the selected ID. Current Language compares a selected target, or all selected targets when scanning the reference language. Entire Mod compares all selected targets. **Create entry** adds an empty entry to the target draft when the ID follows the editor’s new-entry rules.

## Dialogue ID selection and deletion

Click an ID to edit it. Cmd/Ctrl-click toggles IDs in the selection, and Shift-click selects a range in the filtered list. Modified clicks keep the current entry in the editor. Changing the search, language, or project clears the explicit selection. Dragging moves the individual row.

The context menu deletes authored definitions from the active language. The confirmation identifies the file and reports selected IDs that have no authored entry there. Resolve duplicate definitions before deleting an ID with more than one definition. A batch is one explorer undo step. Save writes the result to disk and dialogue references stay as authored.
