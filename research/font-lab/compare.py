"""Reproduce the reference, test supplements, and measure and draw comparisons."""

import argparse
import csv
import hashlib
import json
import math
import os
import shutil
import statistics
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from PIL import Image, ImageChops, ImageDraw, ImageFont, features

from fixture import ABSENT, FACE, LETTERS, SECOND_SUPPLEMENTARY, SUPPLEMENTARY, create_fixture
from fontlab import atlas_pages, fontbm_render, generate, glyphs, labels, read_descriptor


VIRTUAL = "Dialog/Fonts/font-lab.fnt"
TEXT = "AVÁ Toé jg 𠀀🙂"
TRAIN = "AVTojg"
HOLDOUT = "ÁéWQbfm"


@dataclass
class Glyph:
    mask: Image.Image
    x: int
    y: int
    advance: int


class Bitmap:
    def __init__(self, descriptor, page_directory=None):
        font, info, common = read_descriptor(descriptor)
        self.info, self.common = dict(info.attrib), dict(common.attrib)
        self.base, self.line_height = int(common.attrib["base"]), int(common.attrib["lineHeight"])
        self.images = {}
        self.glyphs = {}
        raw_glyphs = glyphs(font)
        directory = descriptor.parent if page_directory is None else page_directory
        sizes = atlas_pages(font, directory)
        self.kern = {(int(pair.attrib["first"]), int(pair.attrib["second"])): int(pair.attrib["amount"])
                     for pair in font.findall("kernings/kerning")}
        self.rectangles = []
        for page in font.findall("pages/page"):
            with Image.open(directory / page.attrib["file"]) as image:
                self.images[int(page.attrib["id"])] = image.getchannel("A")
        for point, node in raw_glyphs.items():
            x, y, width, height, dx, dy, advance, page = (
                int(node.attrib[key]) for key in ("x", "y", "width", "height", "xoffset", "yoffset", "xadvance", "page")
            )
            self.glyphs[point] = Glyph(self.images[page].crop((x, y, x + width, y + height)), dx, dy - self.base, advance)
            if width and height:
                self.rectangles.append((page, x, y, x + width, y + height))
        self.spacing = min((max(b[1] - a[3], a[1] - b[3], b[2] - a[4], a[2] - b[4])
                            for i, a in enumerate(self.rectangles)
                            for b in self.rectangles[i + 1:] if a[0] == b[0]), default=None)
        self.atlas_sizes = list(sizes.values())


def angelcode(exe, command, prefix, preset, outline, points, out, aa):
    out.mkdir(parents=True, exist_ok=False)
    filename = ("Z:" + str(outline).replace("/", "\\")) if command else str(outline)
    # The geometric fixture has a Unicode cmap but no ANSI code page flag.
    # Request the default Windows charset so Wine selects the named outline.
    overrides = dict(fontName=FACE, fontFile=filename, charSet=1, aa=aa)
    config = "\n".join(f"{line.split('=', 1)[0]}={overrides[line.split('=', 1)[0]]}"
                       if line.split("=", 1)[0] in overrides else line for line in preset.read_text().splitlines())
    (out / "fixture.bmfc").write_text(config + "\n", encoding="utf-8")
    (out / "characters.txt").write_text("".join(map(chr, sorted(points))), encoding="utf-8-sig")
    argv = ([str(command)] if command else []) + [str(exe), "-c", "fixture.bmfc", "-t", "characters.txt", "-o", "font-lab.fnt"]
    env = dict(os.environ)
    if command:
        env.update(WINEPREFIX=str(prefix), WINEDEBUG="-all", WINEDLLOVERRIDES="mscoree,mshtml=", MVK_CONFIG_LOG_LEVEL="0")
    with (out / "tool.log").open("wb") as log:
        subprocess.run(argv, cwd=out, check=True, stdout=log, stderr=subprocess.STDOUT, timeout=120, env=env)
    return out / "font-lab.fnt"


def verify_synthetic_reference(reference):
    # The fixture's W is a V and a detached bar. A fallback font can have the
    # correct face label in XML but cannot pass this alpha projection check.
    mask = reference.glyphs[ord("W")].mask
    columns = [max(mask.getpixel((x, y)) for y in range(mask.height)) >= 128 for x in range(mask.width)]
    runs = sum(active and (i == 0 or not columns[i - 1]) for i, active in enumerate(columns))
    if runs != 2:
        raise ValueError("AngelCode used a different outline: synthetic W must have two separated ink spans")


def subset(source, out, keep):
    font, _, _ = read_descriptor(source)
    for name, accept in [("chars", lambda node: int(node.attrib["id"]) in keep),
                         ("kernings", lambda node: int(node.attrib["first"]) in keep and int(node.attrib["second"]) in keep)]:
        group = font.find(name)
        if group is not None:
            for node in list(group):
                if not accept(node):
                    group.remove(node)
            group.set("count", str(len(group)))
    out.parent.mkdir(parents=True, exist_ok=False)
    ET.ElementTree(font).write(out, encoding="utf-8", xml_declaration=True)
    for page in font.findall("pages/page"):
        name = page.attrib["file"]
        shutil.copyfile(source.parent / name, out.parent / name)


def alpha_metrics(glyph):
    hist = glyph.mask.histogram()
    return dict(width=glyph.mask.width, height=glyph.mask.height, xoffset=glyph.x, baseline_y=glyph.y,
                advance=glyph.advance, partial_alpha=sum(hist[1:-1]), solid_alpha=hist[-1])


def distance(left, right):
    """Sum of absolute alpha differences divided by max-union alpha."""
    x, y = min(left.x, right.x), min(left.y, right.y)
    extent = (max(left.x + left.mask.width, right.x + right.mask.width) - x,
              max(left.y + left.mask.height, right.y + right.mask.height) - y)
    canvas = [Image.new("L", extent), Image.new("L", extent)]
    for image, glyph in zip(canvas, (left, right)):
        image.paste(glyph.mask, (glyph.x - x, glyph.y - y))
    diff, union = ImageChops.difference(*canvas), ImageChops.lighter(*canvas)
    mass = lambda image: sum(value * count for value, count in enumerate(image.histogram()))
    return mass(diff) / (mass(union) or 1)


def summarize(reference, candidate, text):
    left, right = reference.glyphs, candidate
    pairs = [(left[ord(char)], right[ord(char)]) for char in text if ord(char) in left and ord(char) in right]
    result = {"count": len(pairs)}
    result["alpha_distance"] = round(statistics.mean(distance(a, b) for a, b in pairs), 4)
    for name in ("width", "height", "xoffset", "baseline_y", "advance"):
        result[name + "_mae_px"] = round(statistics.mean(abs(alpha_metrics(a)[name] - alpha_metrics(b)[name])
                                                        for a, b in pairs), 3)
    result["partial_alpha_fraction"] = [
        round(sum(alpha_metrics(pair[i])["partial_alpha"] for pair in pairs) /
              sum(sum(pair[i].mask.histogram()[1:]) for pair in pairs), 4) for i in (0, 1)
    ]
    return result


def supersampled(outline, text, size, factor=4):
    """A FreeType-backed Pillow probe, without an alternate font exporter."""
    font = ImageFont.truetype(outline, size * factor)
    result = {}
    for char in set(text):
        buf, (x, y) = font.getmask2(char, mode="L", anchor="ls")
        left, top = math.floor(x / factor), math.floor(y / factor)
        width = math.ceil((x + buf.size[0]) / factor) - left
        height = math.ceil((y + buf.size[1]) / factor) - top
        canvas = Image.new("L", (width * factor, height * factor))
        canvas.paste(Image.frombytes("L", buf.size, bytes(buf)), (x - left * factor, y - top * factor))
        # Match the integer bitmap origin before measuring distance.
        mask = canvas.resize((width, height), Image.Resampling.BOX)
        box = mask.getbbox()
        if box:
            left, top = left + box[0], top + box[1]
            mask = mask.crop(box)
        result[ord(char)] = Glyph(mask, left, top, round(font.getlength(char) / factor))
    return result


def comparison_image(path, reference, native, base, uncalibrated, calibrated):
    img = Image.new("RGB", (1690, 846), "#171d26")
    pen = ImageDraw.Draw(img)
    title, label, caption = [ImageFont.load_default(size) for size in (31, 19, 15)]
    pen.text((26, 18), "Celeste bitmap supplement comparison", fill="#f6f1e7", font=title)
    pen.text((27, 60), "Original test outline   |   Amber = generated in mixed rows   |   Dashed = baseline",
             fill="#aeb9c7", font=caption)
    pen.text((254, 96), "Ordinary bitmap (1x)", fill="#f6f1e7", font=label)
    pen.text((836, 96), "Same bitmap at effect scale (1.5x)", fill="#f6f1e7", font=label)
    for row, (name, layers) in enumerate([
        ("AngelCode AA4", [reference]), ("fontbm 64 ppem", [native]),
        ("Existing + 64 ppem", [base, uncalibrated]), ("Existing + calibrated", [base, calibrated]),
    ]):
        y = 214 + row * 160
        pen.text((26, y - 29), name, fill="#f6f1e7", font=label)
        for x, zoom in ((254, 1), (836, 1.5)):
            panel = 547 if zoom == 1 else 827
            pen.rounded_rectangle((x - 13, y - 79, x + panel, y + 47),
                                  8, fill="#222b38")
            for mark in range(x, x + panel - 10, 9):
                pen.line((mark, y, mark + 4, y), fill="#59687b")
            cursor = x
            for i, char in enumerate(TEXT):
                point = ord(char)
                layer = next((layer for layer in layers if point in layer.glyphs), None)
                if layer is None:
                    pen.rectangle((cursor, y - 30, cursor + 16, y - 2), outline="#8e6870")
                    cursor += round(23 * zoom)
                    continue
                glyph = layer.glyphs[point]
                if glyph.mask.width and glyph.mask.height:
                    mask = glyph.mask if zoom == 1 else glyph.mask.resize(
                        (round(glyph.mask.width * zoom), round(glyph.mask.height * zoom)), Image.Resampling.BILINEAR)
                    shade = "#ffca7f" if len(layers) > 1 and layer is layers[-1] else "#f6f1e7"
                    img.paste(shade, (round(cursor + glyph.x * zoom), round(y + glyph.y * zoom),
                                     round(cursor + glyph.x * zoom) + mask.width, round(y + glyph.y * zoom) + mask.height), mask)
                # Reproduce FancyText's position increments; the width
                # measurement uses the next character for kerning instead.
                cursor += (glyph.advance + (layer.kern.get((point, point), 0) if i + 1 < len(TEXT) else 0)) * zoom
    pen.text((28, 805), "Empty boxes are glyphs absent from this AngelCode run. The 1.5x column isolates raster scaling.",
             fill="#aeb9c7", font=caption)
    img.save(path)


def experiment(args):
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    fixture = out / "outline"
    create_fixture(fixture)
    ttf = fixture / "fixture.ttf"
    points = set(map(ord, " " + LETTERS)) | {SUPPLEMENTARY, SECOND_SUPPLEMENTARY, ABSENT}
    ref_args = (args.bmfont, args.wine, args.wine_prefix, args.preset, ttf, points)
    reference = angelcode(*ref_args, out / "reference-aa4", 4)
    aa1 = angelcode(*ref_args, out / "reference-aa1", 1)
    ref = Bitmap(reference)
    verify_synthetic_reference(ref)
    aa1_bitmap = Bitmap(aa1)
    verify_synthetic_reference(aa1_bitmap)
    assert set(map(ord, TRAIN + HOLDOUT)).issubset(ref.glyphs), "AngelCode did not use the intended outline"
    base = out / "base" / VIRTUAL
    subset(reference, base, set(map(ord, " AVTojg")))
    winning_base = Bitmap(base)
    native_path = out / "custom" / VIRTUAL
    new = lambda outline, chars, folder, **kwargs: generate(args.fontbm, outline, chars, out / folder, VIRTUAL, **kwargs)
    formats = {"ttf": new(ttf, points, "custom", texture=128)}
    for ext in ("otf", "ttc", "otc"):
        formats[ext] = new(fixture / f"fixture.{ext}", points, ext, texture=128)
    for ext in ("ttc", "otc"):
        formats[ext + "_face_1"] = new(fixture / f"fixture.{ext}", {65, SUPPLEMENTARY, SECOND_SUPPLEMENTARY},
                                        ext + "-face-1", face_index=1)
        assert formats[ext + "_face_1"]["unsupported"] == labels({SUPPLEMENTARY})
        assert formats[ext + "_face_1"]["outline_face"].endswith(" Alternate")
        ordinary = Bitmap(out / ext / VIRTUAL).glyphs[65]
        alternate = Bitmap(out / (ext + "-face-1") / VIRTUAL).glyphs[65]
        assert alternate.mask.width < ordinary.mask.width
    for ext in ("ttf", "otf", "ttc", "otc"):
        assert formats[ext]["unsupported"] == labels({ABSENT}) and len(formats[ext]["pages"]) > 1
    # Test the raw CLI as well as the explicit extraction workaround.
    with tempfile.TemporaryDirectory(dir=out) as scratch:
        for ext in ("ttc", "otc"):
            raw, _ = fontbm_render(args.fontbm, fixture / f"fixture.{ext}", {SUPPLEMENTARY}, 64, 256,
                                   Path(scratch) / ext)
            assert SUPPLEMENTARY in glyphs(read_descriptor(raw)[0])
    native = Bitmap(native_path)
    comparison = {}
    for ppem in (*range(52, 61), 64):
        with tempfile.TemporaryDirectory(dir=out) as scratch:
            descriptor, _ = fontbm_render(args.fontbm, ttf, points - {ABSENT}, ppem, 256, Path(scratch) / "sweep")
            sample = Bitmap(descriptor)
            comparison[ppem] = {group: summarize(ref, sample.glyphs, text) for group, text in
                                [("training", TRAIN), ("holdout", HOLDOUT)]}
    best = min(comparison, key=lambda ppem: comparison[ppem]["training"]["alpha_distance"])
    calibrated_reading = new(ttf, points, "calibration", raster_size=best, texture=128)
    calibrated = Bitmap(out / "calibration" / VIRTUAL)
    round_one = set(map(ord, "AÁé")) | {SUPPLEMENTARY, ABSENT}
    round_two = set(map(ord, "ÁQWbfm")) | {SUPPLEMENTARY, SECOND_SUPPLEMENTARY, ABSENT}
    first = new(ttf, round_one, "round1", target=base, raster_size=best, texture=96)
    second = new(ttf, round_two, "round2", target=base, covered=(out / "round1" / VIRTUAL,),
                 raster_size=best, texture=96)
    repeat = new(ttf, round_two, "repeat", target=base, covered=(out / "round1" / VIRTUAL,),
                 raster_size=best, texture=96)
    assert first["covered"] == labels({65}) and first["unsupported"] == labels({ABSENT})
    assert second["covered"] == labels({ord("Á"), SUPPLEMENTARY}) and second["unsupported"] == labels({ABSENT})
    assert second["generated"] == labels(set(map(ord, "QWbfm")) | {SECOND_SUPPLEMENTARY})
    assert len(second["pages"]) > 1 and set(first["pages"]).isdisjoint(second["pages"])
    digest = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
    names = ["font-lab.fnt", *second["pages"]]
    assert [digest((out / "round2" / VIRTUAL).parent / name) for name in names] == [
        digest((out / "repeat" / VIRTUAL).parent / name) for name in names]
    direct = supersampled(ttf, TRAIN + HOLDOUT, best)
    overview = dict(fontbm=args.fontbm.name, fontbm_sha256=digest(args.fontbm),
                    fontbm_bytes=args.fontbm.stat().st_size, reference_sha256=digest(args.bmfont),
                    reference_preset_sha256=digest(args.preset), reference=ref.common, angelcode_aa1=aa1_bitmap.common,
                    reference_missing=labels(points - ref.glyphs.keys()), selected_raster_size=best, sweep=comparison,
                    formats=formats, round1=first, round2=second, byte_identical_repeat=True,
                    calibrated=calibrated_reading, pillow_freetype=features.version_module("freetype2"),
                    direct_4x={group: summarize(ref, direct, text) for group, text in [("training", TRAIN), ("holdout", HOLDOUT)]},
                    angelcode_aa1_vs_aa4=summarize(ref, aa1_bitmap.glyphs, TRAIN + HOLDOUT),
                    kerning=[{f"{chr(a)}{chr(b)}": count for (a, b), count in font.kern.items()}
                             for font in (ref, aa1_bitmap, native, calibrated)],
                    min_atlas_gap=[font.spacing for font in (ref, aa1_bitmap, native, calibrated)],
                    atlas_sizes=[font.atlas_sizes for font in (ref, aa1_bitmap, native, calibrated)])
    (out / "measurements.json").write_text(json.dumps(overview, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    with (out / "glyph-metrics.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=["backend", "codepoint", "width", "height", "xoffset", "yoffset", "baseline_y",
                                                 "advance", "line_height", "base", "partial_alpha", "solid_alpha", "alpha_distance"])
        writer.writeheader()
        for name, candidate, line_height, baseline in [
            ("AngelCode AA4", ref.glyphs, ref.line_height, ref.base), ("AngelCode AA1", aa1_bitmap.glyphs, aa1_bitmap.line_height, aa1_bitmap.base),
            ("fontbm 64", native.glyphs, native.line_height, native.base),
            (f"fontbm {best}", calibrated.glyphs, calibrated.line_height, calibrated.base), ("FreeType 4x BOX", direct, None, None),
        ]:
            for point, glyph in sorted(candidate.items()):
                writer.writerow(dict(backend=name, codepoint=labels({point})[0], **alpha_metrics(glyph),
                                     line_height=line_height, base=baseline, yoffset=None if baseline is None else baseline + glyph.y,
                                     alpha_distance=round(distance(ref.glyphs[point], glyph), 4) if point in ref.glyphs else None))
    # Both new-glyph sets in the mixed rows use the same selection so the
    # content and intentional holes stay comparable.
    all_new = set(map(ord, TEXT)) - winning_base.glyphs.keys()
    new(ttf, all_new, "mixed-native", target=base, raster_size=64)
    new(ttf, all_new, "mixed-calibrated", target=base, raster_size=best)
    comparison_image(out / "mixed-comparison.png", ref, native, winning_base,
                     Bitmap(out / "mixed-native" / VIRTUAL), Bitmap(out / "mixed-calibrated" / VIRTUAL))
    with ZipFile(out / "representative-font-resources.zip", "x") as archive:
        for folder in ("base", "round1", "round2", "custom", "otc-face-1"):
            for asset in sorted((out / folder).rglob("*")):
                if asset.is_file():
                    item = ZipInfo(asset.relative_to(out).as_posix())
                    archive.writestr(item, asset.read_bytes(), compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("out", "fontbm", "bmfont", "preset", "wine", "wine-prefix"):
        cli.add_argument("--" + name, type=lambda path: Path(path).resolve(), required=name not in ("wine", "wine-prefix"))
    args = cli.parse_args()
    if args.wine and not args.wine_prefix:
        cli.error("Wine requires a disposable --wine-prefix")
    experiment(args)
