"""Measure controlled FreeType against synthetic AA4 or explicitly supplied bitmap references."""

import argparse
import csv
import hashlib
import itertools
import json
import shutil
import statistics
from dataclasses import asdict, replace
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

from compare import (Bitmap, HOLDOUT, TRAIN, VIRTUAL, alpha_metrics, angelcode, distance, subset,
                     summarize, verify_synthetic_reference)
from controlled import Settings, quantize, rasterize, write_bitmap
from fixture import ABSENT, FACE, LETTERS, SECOND_SUPPLEMENTARY, SUPPLEMENTARY, create_fixture
from fontlab import labels


REAL_SETS = {
    "simplified-chinese": ("的一是在不了有和人中大为", "我来同要会地出时学成国"),
    "japanese": ("あいかきさしのを日月人", "えおくすてなにほ明子山"),
    "korean": ("가나다라마바사아자한국", "차카타파하글정중게임"),
    "renogare": ("AVTojgrsHIMNO", "BYWQfmbéÁnkxyz"),
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def score(reference, raster, text):
    return summarize(reference, raster.glyphs, text)


def shape_cost(stats):
    return (stats["alpha_distance"] * 5 + stats["width_mae_px"] + stats["height_mae_px"] * .65 +
            (stats["xoffset_mae_px"] + stats["baseline_y_mae_px"]) * .35)


def calibrate(exe, data, face, reference, train, holdout, logical):
    # Training shapes and metric advances are fitted separately. The held-out
    # glyphs are absent from every raster call used to select these settings.
    points = set(map(ord, train))
    feature_profiles = [(1, "native", "box", 0), (1, "auto", "box", 0),
                        (4, "none", "box", 0), (4, "none", "lanczos", 0), (4, "light", "box", 0)]
    spans = range(round(logical * .75), round(logical * 1.03) + 1, 2)
    shape_results = []
    for x, y, (sample, hint, kernel, weight) in itertools.product(spans, spans, feature_profiles):
        settings = Settings(x, y, sample=sample, hint=hint, filter=kernel, weight=weight)
        result = rasterize(exe, data, face, points, settings)
        measured = score(reference, result, train)
        shape_results.append((shape_cost(measured), settings))
    _, provisional = min(shape_results, key=lambda trial: trial[0])
    refinements = []
    for width, height, weight in itertools.product((-1, 0, 1), (-1, 0, 1), (-.5, 0, .5)):
        candidate = replace(provisional, ppem_x=provisional.ppem_x + width,
                            ppem_y=provisional.ppem_y + height, weight=weight)
        result = rasterize(exe, data, face, points, candidate)
        refinements.append((shape_cost(score(reference, result, train)), candidate))
    _, shape = min(refinements, key=lambda trial: trial[0])
    offsets = [replace(shape, baseline_shift=shift) for shift in (0, -1, 1, -2, 2)]
    shape = min(offsets, key=lambda config: shape_cost(score(reference, rasterize(exe, data, face, points, config), train)))
    metric_results = []
    for metric_x in range(round(logical * .66), round(logical * 1.11) + 1):
        settings = replace(shape, metric_x=metric_x)
        result = rasterize(exe, data, face, points, settings)
        for mode, rounding in itertools.product(("linear", "grid"), ("nearest", "floor", "ceil")):
            error = statistics.mean(abs(reference.glyphs[p].advance - quantize(getattr(result.glyphs[p], mode), rounding))
                                    for p in points)
            metric_results.append((error, abs(metric_x - shape.ppem_x), replace(settings, advance=mode, rounding=rounding)))
    best = min(metric_results, key=lambda trial: trial[:2])[2]
    if any(a in points and b in points for a, b in reference.kern):
        trials = []
        for mode, rounding in itertools.product(("unfitted", "grid"), ("nearest", "truncate", "floor", "ceil")):
            config = replace(best, kerning=mode, kerning_rounding=rounding)
            run = rasterize(exe, data, face, points, config)
            pairs = {pair for pair in reference.kern if set(pair) <= points} | run.kern.keys()
            error = sum(abs(reference.kern.get(pair, 0) - run.kern.get(pair, 0)) for pair in pairs)
            trials.append((error, config))
        best = min(trials, key=lambda trial: trial[0])[1]
    tied = [Settings(logical, logical, sample=1, hint="auto"), replace(shape, metric_x=None), best]
    configs = dict(zip(("nominal", "shape_only", "controlled"), tied))
    samples = {name: rasterize(exe, data, face, set(map(ord, train + holdout)), settings) for name, settings in configs.items()}
    return configs, samples


def sheet(path, reference, rasters, text, suppl, title):
    font = ImageFont.load_default(17)
    heading = ImageFont.load_default(27)
    rows = [("Original bitmap", reference.glyphs), ("FreeType nominal", rasters["nominal"].glyphs),
            ("FreeType controlled", rasters["controlled"].glyphs),
            ("Existing + held-out", {point: (glyph if point not in suppl else rasters["controlled"].glyphs[point])
                                     for point, glyph in reference.glyphs.items() if point in set(map(ord, text))})]
    mixed_kern = {pair: amount for pair, amount in reference.kern.items() if pair[0] not in suppl}
    mixed_kern.update({pair: amount for pair, amount in rasters["controlled"].kern.items() if pair[0] in suppl})
    kerning = [reference.kern, rasters["nominal"].kern, rasters["controlled"].kern, mixed_kern]
    width = max(sum(glyphs.get(ord(char), reference.glyphs[ord(char)]).advance for char in text) for _, glyphs in rows)
    columns = (218, 248 + width)
    right_edge = columns[1] + round(width * 1.5) + 42
    image = Image.new("RGB", (right_edge, 714), "#151c26")
    draw = ImageDraw.Draw(image)
    draw.text((24, 19), title, fill="#f6f1e7", font=heading)
    draw.text((24, 59), "Amber = generated held-out glyphs. Dashed = common baseline.", fill="#bac7d9", font=font)
    for x, label in zip(columns, ("Ordinary 1x", "Effect scale 1.5x")):
        draw.text((x, 99), label, fill="#f6f1e7", font=font)
    for row, (label, glyphs) in enumerate(rows):
        baseline = 222 + row * 143
        draw.text((24, baseline - 25), label, fill="#f6f1e7", font=font)
        for x, scale, right in zip(columns, (1, 1.5), (columns[1] - 12, right_edge - 16)):
            draw.rounded_rectangle((x - 8, baseline - 99, right, baseline + 34), 8, fill="#222e3e")
            for mark in range(x, right - 6, 10):
                draw.line((mark, baseline, mark + 5, baseline), fill="#596b80")
            pen = x
            for index, char in enumerate(text):
                point = ord(char)
                glyph = glyphs.get(point, reference.glyphs[point])
                if glyph.mask.width and glyph.mask.height:
                    mask = glyph.mask if scale == 1 else glyph.mask.resize(
                        (round(glyph.mask.width * scale), round(glyph.mask.height * scale)), Image.Resampling.BILINEAR)
                    left, top = round(pen + glyph.x * scale), round(baseline + glyph.y * scale)
                    tint = "#ffcb80" if row == 3 and point in suppl else "#f6f1e7"
                    image.paste(tint, (left, top, left + mask.width, top + mask.height), mask)
                pen += glyph.advance * scale
                if index + 1 < len(text):
                    pen += kerning[row].get((point, ord(text[index + 1])), 0) * scale
    image.save(path)


def glyph_sheet(path, reference, raster, chars):
    pairs = [(reference.glyphs[ord(char)], raster.glyphs[ord(char)]) for char in chars]
    left = min(g.x for pair in pairs for g in pair)
    right = max(g.x + g.mask.width for pair in pairs for g in pair)
    top = min(g.y for pair in pairs for g in pair)
    bottom = max(g.y + g.mask.height for pair in pairs for g in pair)
    scale = 2
    cell_width = max(72, (right - left) * scale + 24)
    cell_height = (bottom - top) * scale + 22
    font = ImageFont.load_default(14)
    margin, columns = 110, min(7, len(chars))
    group_height = cell_height * 2 + 32
    image = Image.new("RGB", (margin + columns * cell_width + 12,
                             44 + ((len(chars) + columns - 1) // columns) * group_height), "#151c26")
    draw = ImageDraw.Draw(image)
    draw.text((12, 11), "Held-out glyphs at 2x zoom. Each pair shares an origin and baseline.", fill="#f6f1e7", font=font)
    for index, (char, pair) in enumerate(zip(chars, pairs)):
        column, group = index % columns, index // columns
        x = margin + column * cell_width
        y = 46 + group * group_height
        draw.text((x + 8, y), f"U+{ord(char):04X}", fill="#bac7d9", font=font)
        for row, (label, glyph) in enumerate(zip(("Original", "FreeType"), pair)):
            row_top = y + 20 + row * cell_height
            if not column:
                draw.text((12, row_top + 14), label, fill="#f6f1e7", font=font)
            draw.rectangle((x + 2, row_top, x + cell_width - 4, row_top + cell_height - 4), fill="#222e3e")
            baseline = row_top + 8 - top * scale
            draw.line((x + 4, baseline, x + cell_width - 6, baseline), fill="#596b80")
            if glyph.mask.width and glyph.mask.height:
                mask = glyph.mask.resize((glyph.mask.width * scale, glyph.mask.height * scale), Image.Resampling.NEAREST)
                image.paste("#f6f1e7", (x + 8 + (glyph.x - left) * scale, baseline + glyph.y * scale), mask)
    image.save(path)


def evaluate(exe, outline, face, fnt, pages, train, holdout, out, provenance):
    reference = Bitmap(fnt, pages)
    logical = int(reference.info["size"])
    data = outline.read_bytes()
    with TTFont(outline, fontNumber=face, lazy=True) as source:
        cmap = set(source.getBestCmap() or {})
        metadata = {key: source["name"].getDebugName(identifier) for key, identifier in
                    (("family", 1), ("full_name", 4), ("version", 5), ("license", 13))}
    if set(train) & set(holdout):
        raise ValueError("Calibration and held-out sets must be disjoint")
    eligible = cmap & reference.glyphs.keys()
    absent = (set(map(ord, train + holdout))) - eligible
    train, holdout = ("".join(dict.fromkeys(c for c in chars if ord(c) in eligible)) for chars in (train, holdout))
    if min(len(train), len(holdout)) < 4:
        return {"status": "skip", "reason": "Need at least four common glyphs per set", "excluded": labels(absent)}
    out.mkdir(parents=True, exist_ok=False)
    configs, samples = calibrate(exe, data, face, reference, train, holdout, logical)
    with (out / "glyph-metrics.csv").open("w", newline="", encoding="utf-8") as output:
        fields = ["group", "variant", "glyph", "scalar", "width", "height", "xoffset", "baseline_y", "advance",
                  "partial_alpha", "solid_alpha", "alpha_mass", "linear_advance", "grid_advance", "alpha_distance"]
        writer = csv.DictWriter(output, fieldnames=fields)
        writer.writeheader()
        for group, chars in [("calibration", train), ("held out", holdout)]:
            for char in chars:
                point = ord(char)
                original = reference.glyphs[point]
                for name, glyph in [("reference", original), *((name, run.glyphs[point]) for name, run in samples.items())]:
                    writer.writerow(dict(group=group, variant=name, glyph=char, scalar=labels({point})[0],
                                         **alpha_metrics(glyph), alpha_mass=sum(glyph.mask.getdata()),
                                         linear_advance=getattr(glyph, "linear", None), grid_advance=getattr(glyph, "grid", None),
                                         alpha_distance=round(distance(original, glyph), 4)))
    sample = provenance.get("mixed_sample") or "".join(a + b for a, b in zip(train[:5], holdout[:5]))
    sheet(out / "mixed-comparison.png", reference, samples, sample, set(map(ord, holdout)),
          provenance["label"] + " | Bitmap raster evaluation")
    glyph_sheet(out / "heldout-glyphs.png", reference, samples["controlled"], holdout)
    for label, run in samples.items():
        write_bitmap(out / label, VIRTUAL, data, reference.info["face"], logical, run, configs[label],
                     baseline=reference.base, line_height=reference.line_height, texture=128)
    compared = set(map(ord, train + holdout))
    pairs = {pair for pair in reference.kern if set(pair) <= compared}
    for run in samples.values():
        pairs.update(run.kern)
    report = dict(status="pass", provenance=provenance, outline=metadata, outline_sha256=sha(outline),
                  reference_sha256=sha(fnt), reference_bitmap={**reference.info, **reference.common},
                  face_index=face, calibration=labels(set(map(ord, train))), heldout=labels(set(map(ord, holdout))),
                  excluded=labels(absent), settings={key: asdict(value) for key, value in configs.items()},
                  quality={key: {"calibration": score(reference, run, train), "heldout": score(reference, run, holdout)}
                           for key, run in samples.items()},
                  native_vertical_metrics={key: {"baseline": run.baseline, "lineHeight": run.line_height}
                                           for key, run in samples.items()},
                  kerning={f"U+{a:04X}/U+{b:04X}": {"reference": reference.kern.get((a, b), 0),
                           **{key: run.kern.get((a, b), 0) for key, run in samples.items()}} for a, b in sorted(pairs)})
    (out / "evaluation.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return report


def verification(exe, outline_dir, reference_dir, out, settings):
    out.mkdir()
    ttf = (outline_dir / "fixture.ttf").read_bytes()
    ref = reference_dir / "reference-aa4" / "font-lab.fnt"
    bitmap = Bitmap(ref)
    all_points = set(map(ord, " " + LETTERS)) | {SUPPLEMENTARY, SECOND_SUPPLEMENTARY, ABSENT}
    formats = {}
    for ext, index in [("ttf", 0), ("otf", 0), ("ttc", 0), ("otc", 0), ("ttc", 1), ("otc", 1)]:
        data = (outline_dir / f"fixture.{ext}").read_bytes()
        run = rasterize(exe, data, index, all_points, settings)
        assert run.missing == ({ABSENT, SUPPLEMENTARY} if index else {ABSENT})
        assert run.faces == (2 if ext in ("ttc", "otc") else 1)
        formats[f"{ext}-{index}"] = write_bitmap(out / f"{ext}-face-{index}", VIRTUAL, data,
                                                 FACE + (" Alternate" if index else ""), 64, run, settings, texture=96)
        assert len(formats[f"{ext}-{index}"]["pages"]) > 1
    shutil.copytree(reference_dir / "base", out / "base")
    for name, points in [("round1", set(map(ord, "Áé")) | {SUPPLEMENTARY, ABSENT}),
                         ("round2", set(map(ord, "QWbfm")) | {SECOND_SUPPLEMENTARY, ABSENT}),
                         ("repeat", set(map(ord, "QWbfm")) | {SECOND_SUPPLEMENTARY, ABSENT})]:
        run = rasterize(exe, ttf, 0, points, settings)
        write_bitmap(out / name, VIRTUAL, ttf, FACE, 64, run, settings, baseline=bitmap.base,
                     line_height=bitmap.line_height, texture=96)
    first, second = [out / name / VIRTUAL for name in ("round2", "repeat")]
    assert {p.name: sha(p) for p in first.parent.iterdir()} == {p.name: sha(p) for p in second.parent.iterdir()}
    return formats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("raster", "synthetic", "real-manifest", "out"):
        parser.add_argument("--" + flag, type=lambda path: Path(path).resolve(), required=flag != "real-manifest")
    for flag in ("bmfont", "preset", "wine", "wine-prefix"):
        parser.add_argument("--" + flag, type=lambda path: Path(path).resolve())
    args = parser.parse_args()
    source = args.synthetic
    if bool(args.bmfont) != bool(args.preset) or bool(args.wine) != bool(args.wine_prefix):
        parser.error("Provide --bmfont and --preset together, plus --wine and --wine-prefix together when using Wine")
    if args.bmfont:
        source.mkdir(parents=True, exist_ok=False)
        create_fixture(source / "outline")
        points = set(map(ord, " " + TRAIN + HOLDOUT)) | {SUPPLEMENTARY, SECOND_SUPPLEMENTARY}
        fnt = angelcode(args.bmfont, args.wine, args.wine_prefix, args.preset, source / "outline" / "fixture.ttf",
                        points, source / "reference-aa4", 4)
        subset(fnt, source / "base" / VIRTUAL, set(map(ord, " " + TRAIN)))
        (source / "provenance.json").write_text(json.dumps({"bmfont_sha256": sha(args.bmfont),
                                                          "preset_sha256": sha(args.preset)}) + "\n")
    fnt = source / "reference-aa4" / "font-lab.fnt"
    verify_synthetic_reference(Bitmap(fnt))
    metadata = source / "provenance.json"
    hashes = json.loads(metadata.read_text()) if metadata.is_file() else {}
    args.out.mkdir(parents=True, exist_ok=False)
    synthetic = evaluate(args.raster, source / "outline" / "fixture.ttf", 0,
                         fnt, None, TRAIN, HOLDOUT, args.out / "synthetic",
                         {"label": "Synthetic outline | AngelCode BMFont AA4", "mixed_sample": "AVÁ Toé WQbfm",
                          "outline_sentinel": "W has two separated ink spans", **hashes})
    if synthetic["status"] != "pass":
        raise ValueError("Synthetic reference must contain the original training and held-out glyphs")
    formats = verification(args.raster, source / "outline", source, args.out / "wkwebview-fixture",
                           Settings(**synthetic["settings"]["controlled"]))
    manifest = json.loads(args.real_manifest.read_text()) if args.real_manifest else {}
    real = {}
    for language, (default_train, default_holdout) in REAL_SETS.items():
        item = manifest.get(language, {})
        if not all(item.get(key) for key in ("outline", "reference", "license", "reference_provenance")):
            real[language] = {"status": "skip", "reason": "Supply a read-only outline, license, and vanilla reference FNT/pages with provenance"}
            continue
        folder = args.real_manifest.parent
        locate = lambda key: (folder / item[key]).resolve()
        outline, fnt = locate("outline"), locate("reference")
        pages = locate("atlas_dir") if item.get("atlas_dir") else None
        try:
            real[language] = evaluate(args.raster, outline, item.get("face_index", 0), fnt, pages,
                                      item.get("calibration", default_train), item.get("heldout", default_holdout),
                                      args.out / language, {"label": language, "license": item["license"],
                                                            "reference": item["reference_provenance"],
                                                            "outline_notes": item.get("outline_notes", "")})
        except FileNotFoundError as error:
            real[language] = {"status": "skip", "reason": "Provided font input is unavailable: " + str(error.filename)}
    (args.out / "summary.json").write_text(json.dumps({"synthetic": synthetic, "formats": formats, "real": real}, indent=2) + "\n")
    print(json.dumps({"synthetic": synthetic["quality"], "settings": synthetic["settings"], "real": real}, indent=2))


if __name__ == "__main__":
    main()
