# Font Milestone 4A

The font lab now has one directly controlled FreeType 2.14.3 prototype. It reads original outline bytes, selects a collection face and Unicode cmap, and writes a new directory containing Celeste-compatible XML and grayscale-alpha PNG pages. The prototype leaves the application's dependency graph and runtime untouched.

## Synthetic evaluation

The original Milestone 3 AngelCode comparison selected Arial under Wine. The trace showed that the named synthetic face was available, but the ANSI charset request made GDI choose Arial. Requesting the default charset selected the geometric test outline. The corrected reference includes both supplementary glyphs. The lab now checks the alpha silhouette of the fixture's W, which contains a detached bar. The old bitmap fails this check even though its FNT claims the correct family. Milestone 3's measured appearance differences cannot rank the rasterizers. Its fontbm format, page, and layering results still describe the paths tested.

The AA4 reference uses AngelCode with Maddie480's 64-size preset, 256×256 RGBA pages, zero padding, 1 px spacing, hinting and ClearType enabled. Wine 11.21 reports that GDI converted the AA4 cell height of 256 to a raster ppem of 224. That gives a 56 ppem starting point for the 64 px logical bitmap. The fixture's Windows ascender plus descender is 1.145 em, which also predicts about 56 ppem. [AngelCode BMFont](https://www.angelcode.com/products/bmfont/) · [Maddie480's pinned preset and binary](https://github.com/maddie480/RandomBackendStuff/tree/5ac22e02e4f2c4e0928a31d8e67a04298d12ad65/static/font-generator-data)

The evaluator picked shape settings on `AVTojg`, then independently fitted advances and kerning on those characters. It measured the resulting settings on seven untouched BMP glyphs. Supplementary glyphs went through separate coverage and rendering checks. The nominal run used 64×64 ppem, 1× auto hinting, and nearest rounding. The shape-only run used the calibrated raster settings with advance ppem tied to raster X and nearest rounding.

| Held-out metric | Nominal | Shape only | Controlled |
| --- | ---: | ---: | ---: |
| Mean absolute width error | 4.14 px | 0.29 px | 0.29 px |
| Mean absolute height error | 5.71 px | 0.29 px | 0.29 px |
| Mean absolute horizontal bearing error | 0.71 px | 0.14 px | 0.14 px |
| Mean absolute vertical bearing error | 4.86 px | 0.14 px | 0.14 px |
| Mean absolute advance error | 5.71 px | 0.29 px | 0.00 px |
| Mean baseline-aligned alpha distance | 0.642 | 0.156 | 0.156 |
| Partial-alpha share of ink pixels | 27.2% | 39.1% | 39.1% |

The reference's partial-alpha share was 42.3%. Alpha distance is the sum of absolute alpha differences divided by the sum of the per-pixel maxima. The largest held-out distance was 0.276 for `f`, a narrow test glyph. Its controlled bitmap had the correct width and advance, was 1 px taller and started 1 px farther left. Its total alpha mass was 1.6% lower. At 1.5× the edge and bearing differences are easier to see. The comparison sheet scales one bitmap bucket. The packaged editor test separately exercises effect rendering and source selection.

The existing fontbm comparison was also rerun with the corrected reference. Calibrated at 56 ppem, fontbm measured 0.57 px mean held-out width error, 0.14 px advance error, and 0.191 alpha distance. The earlier 4× Pillow probe measured 0.14 px width error, 0.57 px advance error, and 0.168 alpha distance. Direct FreeType gives the lowest alpha and advance errors of these runs and provides the collection and metric controls needed by the editor.

**Recommended starting profile for this fixture.** Keep logical size 64, rasterize at 55×56 ppem with 4× light hinting, and box-downsample to grayscale alpha. Keep the outline weight and baseline shift at zero. Use 56 horizontal metric ppem, linear advances rounded down, and unfitted kerning truncated toward zero. The controlled advances fixed the 1 px errors on `Á` and `W` that remained after the shape fit. Because advances and kerning use separate quantization, the three calibration pairs `AV`, `VA`, and `To` matched −7, −6, and −8 px. The fixture has no held-out kerning pairs. The controlled native ascent gives baseline 50 and line height 68. The supplement writes the target's baseline 50 and line height 64.

**Compatibility.** TTF, CFF OTF, and faces 0 and 1 of both TTC and OTC passed. Face 0 covers U+20000 and U+1F642. Face 1 covers U+1F642 and reports U+20000 unsupported. All six cases produced three validated 96×96 PNG pages. The overlapping CLI runs retained the target face, size and virtual FNT path, skipped existing glyphs, produced disjoint atlas names, and reported U+10FFFD. Repeating the request produced identical FNTs and PNGs. The collection fixture's saved timestamps are fixed, so independent fixture builds also produce identical atlases and names. Packaged Tauri WKWebView loaded the base, the dependency ZIP, the active-folder supplement and the standalone OTC face. Preview drew the supplementary glyph at effect size and selected its complete source span. Preview and Problems agreed on the unresolved character. TypeScript passed, Node passed 76 tests with three real-resource skips, and Rust passed 12 tests with one opt-in oracle ignored.

## Reproduction

Use a research directory outside the game and Mods trees. The CMake build requires the pinned local source. The wrapper requires Python 3.10+, Pillow and fontTools in a lab environment. Measurements used Pillow 11.2.1 and fontTools 4.66.1. The [FreeType 2.14.3 tag's GitHub source archive](https://codeload.github.com/freetype/freetype/tar.gz/refs/tags/VER-2-14-3) has SHA-256 `dc49de6b01a266eef4876a4dd34d9842c475d3e28ff2eff63bd2fb760ab56261`. The executable and preset used for comparison are recorded by hash in the experiment results.

```sh
lab="$(mktemp -d "${TMPDIR:-/tmp}/celeste-freetype.XXXXXX")"
cmake -S research/font-lab -B "$lab/build" \
  -DFREETYPE_SOURCE_DIR=/path/to/freetype-VER-2-14-3 \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0
cmake --build "$lab/build" --config Release
python3 -B research/font-lab/evaluate-ft.py \
  --raster "$lab/build/ft-raster" --synthetic "$lab/reference" --out "$lab/results" \
  --bmfont /path/to/bmfont.exe --preset /path/to/renogare.bmfc \
  --wine /path/to/wine --wine-prefix /path/to/disposable-wine-prefix
CELESTE_FONT_LAB_RESULTS="$lab/results/wkwebview-fixture" npm run test:tauri
```

Use the deployment-target flag on macOS. On Windows, use the x64 MSVC generator, pass `build/Release/ft-raster.exe`, and omit the Wine flags. On Linux, omit the deployment-target flag. The evaluator can also reuse an existing verified `--synthetic` directory when run without the AngelCode flags. The offline generator is `python3 -B research/font-lab/controlled.py --help`. Supply explicit Unicode scalars, an outline, a face index and a new output directory. For supplementation, `--target` supplies the existing face, baseline and line height, and repeated `--covered` arguments supply descriptors already mounted at the same virtual path.

## Optional vanilla comparisons

Simplified Chinese, Japanese, Korean and Renogare all skipped. This run had no explicitly supplied licensed outline and vanilla FNT/PNG pair for any of them. The evaluator accepts `--real-manifest path/to/manifest.json`. It expects a JSON object keyed by `simplified-chinese`, `japanese`, `korean` or `renogare`. Each entry needs `outline`, `reference` (XML FNT), `license`, and `reference_provenance`. Use `atlas_dir` to point to explicitly supplied unpacked RGBA PNGs when they are stored separately. Optional fields are `face_index`, `outline_notes`, and disjoint strings `calibration` and `heldout`. Paths are relative to the manifest. Record outline release and weight, selected collection face, bitmap bucket, and any known source mismatch. Match licenses to the actual input and intended export. The lab does not search system fonts, game directories or Mods libraries.

For each font, first choose representative glyphs present in both inputs. Include narrow and wide forms, punctuation, joined strokes, accents or descenders where relevant, and common CJK stroke weights and density. Fit the raster axes, edge and weight settings, and vertical shift on the calibration set. Fit advance scale and rounding separately, then compare pair advances where the reference contains kerning. Keep the held-out set sealed until selection is final. Inspect signed residuals and mixed lines at ordinary and effect sizes. Where outline versions differ, shape and advance differences can persist across every raster setting. Review those differences as evidence about the source match.

The prototype renders monochrome outline glyphs. Color emoji, variation sequences, shaping and advanced OpenType positioning are out of scope. FreeType can read legacy kerning and some pairwise GPOS when built with that option. This lab verifies legacy pairs. When an existing glyph wins the Everest merge, it retains its kernings. A supplement can contribute kerning for a newly provided first glyph. PNG and XML reproducibility was checked with the pinned rasterizer and a fixed writer environment. [FreeType glyph and kerning API](https://freetype.org/freetype2/docs/reference/ft2-glyph_retrieval.html)

## Production fit and 4B decision

The existing Tauri matrix targets macOS ARM64, macOS x64, Windows x64 MSVC and Ubuntu 24.04 x64. The lab builds FreeType statically with zlib, bzip2, PNG, HarfBuzz and Brotli disabled. The proof of concept parses raw outline fonts, so those optional modules provide no required functionality. PNG encoding happens in the writer. [Desktop build matrix](../../.github/workflows/desktop.yml) · [FreeType 2.14.3 source](https://github.com/freetype/freetype/tree/VER-2-14-3)

| Target | Evidence and remaining work |
| --- | --- |
| macOS ARM64 and x64 | Both universal Mach-O slices declare macOS 14.0. ARM64 ran natively and x64 under Rosetta. Linked only to the macOS system library. Test the final Tauri builds on macOS 14 and Intel hardware before distribution. |
| Ubuntu 24.04 x64 | Built and ran the same prototype in a disposable digest-pinned Ubuntu 24.04 amd64 container. The resulting ELF uses glibc. Build and measure actual DEB and AppImage packages in Tauri CI. |
| Windows x64 MSVC | Build the static library with the existing Windows runner's x64 MSVC compiler and the application's CRT configuration. Test the glyph stream and NSIS artifact on that runner. No MSVC build or installer measurement was available in this experiment. |

The native streams from macOS ARM64, Rosetta x64, Ubuntu x64 and an additional Linux ARM64 check matched byte for byte on the same sample. Sizes are prototype measurements. The universal macOS probe is 1.46 MiB and the universal archive is 1.88 MiB. The Linux x64 probe is 0.87 MiB. The app's incremental linked size and compressed DMG, NSIS, DEB and AppImage deltas are unmeasured. Measure paired baseline and candidate packages on each target with the same compiler, flags and notices.

Use one audited Rust-owned API over a narrow FreeType FFI boundary. A small C ABI with fixed-width records can hide FreeType structs and avoid layout differences between MSVC and Unix. This also permits an exact FreeType source pin instead of inheriting a host library or the different FreeType revision documented by `freetype-sys` 0.23.0's bundled mode. Fetch and verify the pinned source once in a controlled build setup and build without network in the Cargo step. Keep FreeType source hash, configuration, compiler and target in CI logs. Include the FreeType License text and required attribution in the app notices. Outline licenses remain independent. [freetype-sys bundled-source documentation](https://docs.rs/crate/freetype-sys/0.23.0) · [FreeType License](https://freetype.org/license.html)

- `inspect_faces(outline_bytes) -> FaceInfo[]` exposes indexed family, style, outline format and version.
- `rasterize(face, settings, scalars, kerning_pairs) -> GlyphBatch` returns owned grayscale masks, signed bearings, fixed-point and quantized advances, pair metrics and unsupported scalars. Keep each face's mutable size and glyph slot inside one worker. Bound requests and avoid enumerating every pair in a large base font.
- `stage_bitmap(target, coverage_snapshot, batch) -> StagedBitmap` checks the target virtual path and metrics, packs sorted glyphs, encodes PNG and XML, and returns a manifest with unsupported and already covered scalars. Use the editor's effective coverage and verify the staged output through its existing font loader. Keep the prototype's explicit output boundary.

**Proceed with 4B for staged generation with user-selected outlines.** The corrected synthetic data supports FreeType for direct face selection, layout metrics and visual matching when the same outline is available. Keep the fixture settings as a calibration example. Delay shipping named vanilla profiles until representative licensed inputs pass held-out comparisons and Windows MSVC and installer deltas are verified. Milestone 4B can use completed Problems results, report unsupported scalars, and show mixed Preview output before exporting a separate staged supplement.
