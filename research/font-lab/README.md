# Offline bitmap font research

The lab is a standalone prototype for generating Celeste XML FNT and PNG resources. It uses an explicitly supplied fontbm binary and writes a separate, newly created directory per run. The application and its installers have no dependency on these scripts or tools.

## Reproduce

Use Python 3.10+, fontTools, and Pillow. The experiment ran with fontTools 4.66.1, Pillow 11.2.1, Homebrew CMake, fontbm at the commit below, and FreeType 2.14.3 statically linked into a native ARM64 executable. The source fixture generates original outlines under the repository license. It includes TrueType, CFF OpenType, TTC and OTC forms, signed bearings, descenders, accents, three kerning pairs, two supplementary glyphs, and a deliberate missing scalar. It reads no installed fonts.

```sh
lab=$(mktemp -d)
python3 -B research/font-lab/fixture.py "$lab/outline"
python3 -B research/font-lab/fontlab.py \
  --fontbm /absolute/path/to/fontbm \
  --outline "$lab/outline/fixture.otc" --face-index 1 \
  --codepoints U+0041,U+1F642,U+20000,U+10FFFD \
  --out "$lab/custom-otc"
```

Set `--virtual` to the target's actual virtual path under `Dialog/`. For supplements, pass the existing positive-size XML FNT as `--target` and each mounted supplement descriptor as a separate `--covered` argument. The prototype preserves the target face, positive logical size, virtual filename, line height and baseline. It adjusts the new glyphs' vertical offsets and subtracts covered IDs before rendering. `--raster-size` can set a separate trial ppem. `run.json` lists requested, previously covered, generated and unsupported scalars. It preserves page IDs and uses content-derived page names. Repeated requests with identical effective outputs reuse those names and require a fresh result directory.

The full comparison takes a locally supplied AngelCode executable and the Maddie480 preset. On systems using Wine, pass the Wine executable and a dedicated, initialized prefix under the research directory. Run this outside a production game or editor profile. The scripts accept local inputs and perform no network access.

```sh
python3 -B research/font-lab/compare.py --out "$lab/results" \
  --fontbm /absolute/path/to/fontbm \
  --bmfont /absolute/path/to/bmfont.exe \
  --preset /absolute/path/to/renogare.bmfc \
  --wine /absolute/path/to/wine --wine-prefix "$lab/wine-prefix"

CELESTE_FONT_LAB_RESULTS="$lab/results" npm run test:tauri
```

On Windows, omit the Wine flags. The reference was generated with Wine 11.21 on macOS ARM64. The executable used for the experiment has SHA-256 `628c898d666e3f9fd787315c6e3a6fdf11aae429e401219e70ef32585fc81c4b`. Its UTF-8 BOM and UTF-16 BOM inputs produced the same 14 glyph IDs and byte-identical AA4 PNGs in a cross-check. The optional WKWebView stage reads only explicitly selected research outputs and copies FNTs and PNGs into the harness's disposable project. No vanilla outlines or personal mod files are required. For optional vanilla work, use a locally supplied and appropriately licensed outline and explicitly supplied FNT and PNG resources. Keep the source files read-only and use a dedicated output directory.

[Pinned fontbm source](https://github.com/vladimirgamalyan/fontbm/tree/7677b908523e909679f67cd5c170396bb9def1aa) · [Pinned AngelCode binary and preset used by Maddie480](https://github.com/maddie480/RandomBackendStuff/tree/5ac22e02e4f2c4e0928a31d8e67a04298d12ad65/static/font-generator-data) · [AngelCode BMFont](https://www.angelcode.com/products/bmfont/)

## Experimental results

The original Milestone 3 AngelCode run requested the ANSI charset and Wine selected Arial. The historical measurements below compare different outlines. Its coverage, layering, and collection results still describe the recorded run. The corrected same-outline measurements and reference setup are in [Milestone 4A](FREETYPE-4A.md).

- The stock CLI generated TTF, CFF OTF, TTC face 0 and OTC face 0. Its raw XML uses a negative `info.size` for match-character-height sizing. The prototype rewrites it to a positive Celeste size. For TTC and OTC face 1, the lab extracted a standalone font with fontTools and verified the alternate face name, distinct outline, and absence of U+20000. Stock fontbm opens face 0 and exposes no face selector.
- fontbm rendered U+20000 and U+1F642 from the first face. The pinned AngelCode run emitted all 14 expected BMP IDs and omitted both supplementary IDs. The dedicated missing U+10FFFD was reported for both supplementation runs. The 64 ppem test used three 128×128 PNG pages. All checked rects fit their pages.
- The first supplement emitted Á, é, and U+20000 while skipping A from the AngelCode base. The overlapping second supplement skipped Á and U+20000 and added Q, W, b, f, m, and U+1F642 across two 96×96 pages. Both supplements kept `Dialog/Fonts/font-lab.fnt`. Their texture names were disjoint. Re-running the second request produced a byte-identical descriptor and PNGs. In packaged WKWebView the first run mounted as a dependency ZIP, the second as the active folder, and both merged with the synthetic base. Preview drew the second-round supplementary glyph at effect size and selected its full source span. Preview and Problems reported U+10FFFD and the standalone OTC face also rendered.
- The Maddie480 256×256 preset used AA4, ClearType, hinting, zero padding, and 1 px spacing. The reference emitted line height 64 and baseline 52. Stock fontbm at 64 ppem produced line height 78 and baseline 57. At the selected 56 ppem it produced 68 and 50. The supplement uses the target's 64 and 52 and adds 2 px to generated `yoffset` at 56 ppem. All raw fontbm atlases used AA1 metadata, zero padding and 1 px measured minimum rectangle clearance.

The calibration searched 52–60 and 64 ppem on six glyphs. Seven different glyphs were held out. Alpha distance is the sum of absolute alpha differences divided by the sum of per-pixel maximum alpha, at matching glyph origins and aligned baselines. Zero means identical masks. The last column is a FreeType-backed Pillow 4× raster and box downsample at the calibrated size. It is an experiment in raster control.

| Held-out metric | fontbm 64 ppem | fontbm calibrated to 56 ppem | FreeType 4× |
| --- | ---: | ---: | ---: |
| Mean width difference | 6.29 px | 6.14 px | 6.29 px |
| Mean height difference | 8.71 px | 3.71 px | 3.86 px |
| Mean horizontal bearing difference | 1.14 px | 1.29 px | 1.29 px |
| Mean vertical bearing difference from the baseline | 4.29 px | 1.86 px | 1.86 px |
| Mean advance difference | 6.57 px | 6.00 px | 6.14 px |
| Mean alpha distance | 0.708 | 0.625 | 0.620 |
| Fraction of ink pixels with partial alpha | 27.2% | 31.7% | 37.5% |

Reference partial alpha was 41.8%. AngelCode AA1 versus AA4 on all 13 shared non-space glyphs had alpha distance 0.294, so changing the AA setting alone changes the output. The `AV` and `To` pairs were −4 and −6 px in AngelCode, −9 and −9 at 64 ppem, and −7 and −8 after calibration. The generated layer carries kerning for pairs it emits. Existing glyph metrics still win in Everest, so a supplement cannot amend an existing glyph's first-side kernings through this merge.

The side-by-side PNG shows the same mixed text at 1× and 1.5×. It uses the tested single bitmap size and isolates raster scaling. Real textbox paint, effect scale and coverage were checked in WKWebView. The color marks generated glyphs. The historical PNG shows the mismatch between the generated outlines and the fallback font selected by Wine.

## Backend recommendation and Milestone 4

Use a single directly controlled FreeType backend behind a Rust interface for the next production candidate. The prototype establishes that fontbm works for coverage and packing. Its fixed autohint/render path, face-0 CLI, and the held-out measurements make stock fontbm a poor default for appearance-sensitive supplementation. The direct 4× probe moved partial alpha closer to the reference, while its held-out alpha distance remained 0.620. Treat supersampling as one control alongside sizing, hinting, bearings, advance rounding and kerning. Keep AngelCode as a development reference.

| Approach | Control and formats | Packaging and maintenance |
| --- | --- | --- |
| External fontbm | Supports the tested TTF and CFF inputs and collection face 0. Nonzero collection faces need the extraction workaround or a fork. Existing CLI packs pages but couples metrics and rasterization to its FreeType path. | The tested static ARM64 sidecar was 1.20 MiB and linked only macOS system libraries dynamically. The host build declares macOS 26 as its minimum. Upstream supplies Linux and Windows artifacts. Shipping would require builds and verification per editor target, including the app's macOS 14 floor and signing, plus a normalizer and collection workaround. MIT and bundled dependency notices apply. |
| Direct FreeType in Rust | Native collection indexing, TrueType and CFF sizing and hinting controls, independently chosen rounding, alpha sampling, kern extraction, and packing. | Build the same pinned C library for macOS ARM64/x64, Windows MSVC and Linux x64. The experimental macOS static library was about 0.91 MiB before linking. Installer impact across those targets is unmeasured. Maintain one small wrapper and writer. Include the FreeType License and applicable dependency notices. |
| Rust-native such as Fontations | OpenType collection, outline and metric APIs. The rasterizer, sampling, hinting behavior, kerning policy and page packing would still need selection and validation. | Cargo-only builds could simplify native packaging. Fontations is MIT or Apache-2.0. This lab did not measure its raster output, package delta or cross-target behavior. |

Milestone 4 should prototype the controlled rasterizer on the same fixture before committing to a shipped dependency. Gate it on mixed-text acceptance with held-out glyphs, real glyphs at ordinary and effect sizes, TTC/OTC face selection, repeatable output, and a pinned target-specific sizing profile. Include read-only opt-in vanilla checks for licensed outlines and existing atlas references. After those checks, add a staging workflow that takes a completed Problems scan, shows unsupported characters and a mixed-text preview, and exports a separate supplement with collision checks. Automatic import and in-place resource edits can be evaluated separately.

[fontbm releases](https://github.com/vladimirgamalyan/fontbm/releases/tag/v0.7.1) · [FreeType indexed faces](https://freetype.org/freetype2/docs/reference/ft2-face_creation.html) · [FreeType licensing](https://freetype.org/license.html) · [Fontations](https://github.com/googlefonts/fontations) · [Tauri sidecars](https://v2.tauri.app/develop/sidecar/)
