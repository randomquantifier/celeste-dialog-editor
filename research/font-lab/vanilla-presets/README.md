# Vanilla preset calibration

The profiles below were checked with the production FreeType backend. Alpha distance measures differences between masks aligned at the same origin and baseline. A value of zero means identical masks.

| Preset | Accepted outline | Held-out glyphs | Mean alpha distance |
| --- | --- | ---: | ---: |
| Simplified Chinese | Noto Sans CJK SC Medium 1.004 | 34 | 0.1850 |
| Japanese | Noto Sans CJK JP Medium 2.004 | 34 | 0.1293 |
| Korean | Noto Sans CJK KR Medium 2.004 | 34 | 0.1237 |
| Russian | Noto Sans Medium 2.000 (2017) | 33 | 0.1549 |

SC 1.004 was closer than 2.004 on 861 of 1,356 shared visible glyphs, with eight ties. JP and KR 2.004 reduced mean held-out alpha distance against 1.004. Russian 2.000 improved the Cyrillic-focused fit over 2.015. The shipped FreeType build does not emit the outlines' GPOS kerning. Existing kerning stays with existing glyphs during supplementation. Renogare was evaluated privately at sizes 64 and 192 and has no downloadable preset.

## Reproduce

Copy the scripts and `sets.json` from this directory into a new directory outside the checkout. Use the [4A lab setup](../FREETYPE-4A.md) for the FreeType probe and Python dependencies, and install `fontTools`. Keep outlines, extracted game assets, and generated comparisons in the external directory.

1. Run `node extract-reference.mjs <Celeste Content> <external-directory> <editor-checkout>` to resolve the reference pages from your game installation.
2. Put the reference outlines in the external directory according to `CASES` in `evaluate.py`. The production filenames, versions, hashes and applicable licenses are in the [preset registry](../../../src-tauri/src/font_sources/registry.rs).
3. Set `CELESTE_FONT_LAB` and `PYTHONPATH` to the checkout's `research/font-lab`. Run `python3 -B evaluate.py <ft-raster> <case> ...`, then `python3 -B confirm.py <ft-raster> <case> ...`. Omit Renogare cases unless you already have a licensed local outline. The overview script uses the complete set of local results.
4. For the production check, build the Rust library with Cargo. Compile `verify-production.rs` with `rustc --edition 2021`, `-L dependency=<target>/debug/deps`, and `--extern celeste_dialog_tauri=<target>/debug/libceleste_dialog_tauri.rlib`. Name the executable `verify-production` in the external directory. Run `confirm.py` again with the probe and chosen cases. Set `VERIFY_REGISTRY=1` to verify accepted cached presets in a disposable cache.

The SC comparison used the 4A evaluator with a 38–52 ppem coarse sweep at 2 ppem intervals, followed by the same fine search and independent advance fitting. The production regression can separately verify the pinned SC download and reference masks without needing the game. [Testing guide](../../../docs/testing.md)
