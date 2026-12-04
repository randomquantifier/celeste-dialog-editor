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
