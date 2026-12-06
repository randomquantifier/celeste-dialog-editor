"""Research-only BMFont exporter backed by the ft-raster FreeType probe."""

import argparse
import hashlib
import io
import json
import math
import subprocess
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass
from pathlib import Path, PurePosixPath

from fontTools.ttLib import TTFont
from PIL import Image

from fontlab import atlas_pages, codepoints, glyphs, labels, read_descriptor


HINTS = ("none", "native", "auto", "light")
KERNING = ("none", "unfitted", "grid")
ROUNDING = ("nearest", "floor", "ceil", "truncate")


@dataclass(frozen=True)
class Settings:
    ppem_x: float = 56
    ppem_y: float = 56
    metric_x: float | None = None
    sample: int = 4
    hint: str = "none"
    filter: str = "box"
    weight: float = 0
    baseline_shift: int = 0
    advance: str = "linear"
    rounding: str = "nearest"
    kerning: str = "unfitted"
    kerning_rounding: str = "nearest"


@dataclass
class RasterGlyph:
    mask: Image.Image
    x: int
    y: int
    advance: int
    linear: float
    grid: float


@dataclass
class Raster:
    glyphs: dict
    kern: dict
    missing: set
    baseline: int
    line_height: int
    version: str
    faces: int
    upem: int


def quantize(value, rule):
    if rule == "floor":
        return math.floor(value)
    if rule == "ceil":
        return math.ceil(value)
    if rule == "truncate":
        return math.trunc(value)
    return (-1 if value < 0 else 1) * math.floor(abs(value) + .5)


def alpha_mask(pixels, width, height, x, y, sample, kernel):
    if not width or not height:
        return Image.new("L", (0, 0)), 0, 0
    radius = 3 if kernel == "lanczos" and sample != 1 else 0
    left, top = x // sample - radius, y // sample - radius
    right, bottom = -(-(x + width) // sample) + radius, -(-(y + height) // sample) + radius
    mask = Image.new("L", ((right - left) * sample, (bottom - top) * sample))
    mask.paste(Image.frombytes("L", (width, height), pixels), (x - left * sample, y - top * sample))
    if sample != 1:
        mask = mask.resize((right - left, bottom - top),
                           Image.Resampling.LANCZOS if kernel == "lanczos" else Image.Resampling.BOX)
    box = mask.getbbox()
    if box is None:
        return Image.new("L", (0, 0)), 0, 0
    return mask.crop(box), left + box[0], top + box[1]


def rasterize(exe, data, face_index, points, settings, prefix=()):
    if not data or len(data) > 64 * 1024 * 1024 or not 1 <= len(points) <= 512:
        raise ValueError("Use a font of at most 64 MiB and 1–512 explicit scalars per probe")
    if (settings.sample not in (1, 2, 4) or settings.filter not in ("box", "lanczos") or
            settings.advance not in ("linear", "grid") or settings.rounding not in ROUNDING or
            settings.kerning_rounding not in ROUNDING):
        raise ValueError("Invalid sampling, filter, advance or rounding")
    fixed = lambda value: quantize(value * 64, "nearest")
    arguments = (len(data), face_index, fixed(settings.ppem_x), fixed(settings.ppem_y),
                 fixed(settings.metric_x if settings.metric_x is not None else settings.ppem_x),
                 settings.sample, HINTS.index(settings.hint), fixed(settings.weight), KERNING.index(settings.kerning))
    proc = subprocess.run([*map(str, prefix), str(exe), *map(str, arguments), *map(str, sorted(points))],
                          input=data, capture_output=True, timeout=60)
    if proc.returncode:
        raise ValueError(proc.stderr.decode(errors="replace").strip() or "FreeType probe failed")
    stream = io.BytesIO(proc.stdout)
    kind, version, faces, upem, baseline, height = stream.readline().decode().split()
    if kind != "F":
        raise ValueError("Invalid raster stream header")
    grid = lambda value: quantize(value / 64, settings.rounding)
    out = Raster({}, {}, set(), grid(int(baseline)), grid(int(height)), version, int(faces), int(upem))
    for line in stream:
        kind, *values = line.decode().split()
        if kind == "E":
            if set(out.glyphs) | out.missing != points or out.missing & out.glyphs.keys():
                raise ValueError("Incomplete glyph coverage from FreeType")
            return out
        if kind == "M":
            out.missing.add(int(values[0]))
        elif kind == "K":
            left, right, amount = map(int, values)
            rounded = quantize(amount / 64, settings.kerning_rounding)
            if rounded:
                out.kern[left, right] = rounded
        elif kind == "G":
            point, x, y, w, h, advance, linear = map(int, values)
            image, x, y = alpha_mask(stream.read(w * h), w, h, x, y, settings.sample, settings.filter)
            amount = linear / 65536 if settings.advance == "linear" else advance / 64
            out.glyphs[point] = RasterGlyph(image, x, y + settings.baseline_shift,
                                           quantize(amount, settings.rounding), linear / 65536, advance / 64)
        else:
            raise ValueError("Unknown raster stream record")
    raise ValueError("Truncated raster stream")


def shelf_pack(glyphs, size, spacing, padding):
    layouts = []
    placements = {}
    for point, glyph in sorted(glyphs.items(), key=lambda item: (-item[1].mask.height, -item[1].mask.width, item[0])):
        if not glyph.mask.width or not glyph.mask.height:
            placements[point] = (0, 0, 0, 0, 0)
            continue
        width, height = glyph.mask.width + 2 * padding, glyph.mask.height + 2 * padding
        if width > size or height > size:
            raise ValueError(f"Glyph U+{point:04X} exceeds the texture size")
        for page_number, shelves in enumerate(layouts):
            for shelf in shelves:
                x, y, row_height = shelf
                if height <= row_height and x + width <= size:
                    placements[point] = (page_number, x, y, width, height)
                    shelf[0] += width + spacing
                    break
            else:
                y = shelves[-1][1] + shelves[-1][2] + spacing
                if y + height > size:
                    continue
                shelves.append([width + spacing, y, height])
                placements[point] = (page_number, 0, y, width, height)
            break
        else:
            if (len(layouts) + 1) * size * size > 16 * 1024 * 1024 or len(layouts) >= 64:
                raise ValueError("Atlas exceeds the research allocation limit")
            placements[point] = (len(layouts), 0, 0, width, height)
            layouts.append([[width + spacing, 0, height]])
    return placements, max(len(layouts), 1)


def write_bitmap(out, virtual, data, face, logical_size, raster, settings, *, texture=256,
                 spacing=1, padding=0, baseline=None, line_height=None):
    path = PurePosixPath(virtual)
    if (len(path.parts) < 2 or path.parts[0] != "Dialog" or path.suffix != ".fnt"
            or ".." in path.parts or "\\" in virtual or ":" in virtual):
        raise ValueError("Use a virtual font path under Dialog/")
    base = raster.baseline if baseline is None else baseline
    height = raster.line_height if line_height is None else line_height
    if not (1 <= logical_size <= 1024 and 1 < height <= 4096 and 0 <= base <= height and
            16 <= texture <= 2048 and 0 <= padding <= 16 and 0 <= spacing <= 16):
        raise ValueError("Invalid bitmap size, baseline or atlas geometry")
    report = {"virtual": str(path), "face": face, "size": logical_size, "base": base,
              "lineHeight": height, "settings": asdict(settings), "FreeType": raster.version,
              "faces": raster.faces, "upem": raster.upem, "generated": labels(raster.glyphs),
              "unsupported": labels(raster.missing), "pages": []}
    out.mkdir(parents=True, exist_ok=False)
    if raster.glyphs:
        placements, count = shelf_pack(raster.glyphs, texture, spacing, padding)
        alpha = [Image.new("L", (texture, texture)) for _ in range(count)]
        root = ET.Element("font")
        ET.SubElement(root, "info", face=face, size=str(logical_size), unicode="1", smooth="1", aa=str(settings.sample),
                      padding=",".join([str(padding)] * 4), spacing=f"{spacing},{spacing}")
        ET.SubElement(root, "common", lineHeight=str(height), base=str(base), scaleW=str(texture), scaleH=str(texture),
                      pages=str(count), packed="0", alphaChnl="0", redChnl="4", greenChnl="4", blueChnl="4")
        pages = ET.SubElement(root, "pages")
        chars = ET.SubElement(root, "chars", count=str(len(placements)))
        for point, glyph in sorted(raster.glyphs.items()):
            page, x, y, w, h = placements[point]
            if w and h:
                alpha[page].paste(glyph.mask, (x + padding, y + padding))
            ET.SubElement(chars, "char", id=str(point), x=str(x), y=str(y), page=str(page),
                          xoffset=str(glyph.x - padding if w else 0), yoffset=str(base + glyph.y - padding if h else 0),
                          width=str(w), height=str(h), xadvance=str(glyph.advance), chnl="15")
        kern = [(pair, amount) for pair, amount in sorted(raster.kern.items()) if pair[0] in placements]
        pairs = ET.SubElement(root, "kernings", count=str(len(kern)))
        for (first, second), amount in kern:
            ET.SubElement(pairs, "kerning", first=str(first), second=str(second), amount=str(amount))
        digest = hashlib.sha256(data)
        digest.update(virtual.encode())
        digest.update(ET.tostring(root))
        for page in alpha:
            digest.update(page.tobytes())
        stem = "fontlab-" + digest.hexdigest()[:24]
        dest = out.joinpath(*path.parts)
        dest.parent.mkdir(parents=True)
        for index, channel in enumerate(alpha):
            name = f"{stem}_{index:02}.png"
            image = Image.new("RGBA", channel.size, (255, 255, 255, 0))
            image.putalpha(channel)
            image.save(dest.parent / name)
            ET.SubElement(pages, "page", id=str(index), file=name)
            report["pages"].append(name)
        ET.indent(root, space="  ")
        ET.ElementTree(root).write(dest, encoding="utf-8", xml_declaration=True)
        atlas_pages(root, dest.parent)
    (out / "run.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("raster", "outline", "out"):
        cli.add_argument("--" + name, type=Path, required=True)
    cli.add_argument("--codepoints", required=True, type=codepoints)
    cli.add_argument("--face-index", type=int, default=0)
    cli.add_argument("--virtual", default="Dialog/Fonts/font-lab.fnt")
    cli.add_argument("--face")
    cli.add_argument("--size", type=int, default=64)
    cli.add_argument("--target", type=Path, help="Existing XML blueprint; preserve face, logical metrics and virtual filename")
    cli.add_argument("--covered", type=Path, action="append", default=[])
    cli.add_argument("--kern-with", type=codepoints, default=set(), help="Measure new-to-existing pairs and emit only new first-side glyphs")
    for key in ("texture", "padding", "spacing", "baseline", "line-height"):
        cli.add_argument("--" + key, type=int, default={"texture": 256, "padding": 0, "spacing": 1}.get(key))
    cli.add_argument("--sample", type=int, choices=(1, 2, 4), default=4)
    cli.add_argument("--hint", choices=HINTS, default="none")
    cli.add_argument("--filter", choices=("box", "lanczos"), default="box")
    cli.add_argument("--advance", choices=("linear", "grid"), default="linear")
    cli.add_argument("--rounding", choices=ROUNDING, default="nearest")
    cli.add_argument("--kerning", choices=KERNING, default="unfitted")
    cli.add_argument("--kerning-rounding", choices=ROUNDING, default="nearest")
    cli.add_argument("--baseline-shift", type=int, default=0, help="Move pixels down relative to the target baseline")
    for key in ("ppem-x", "ppem-y", "metric-x", "weight"):
        cli.add_argument("--" + key, type=float, default={"ppem-x": 56, "ppem-y": 56, "weight": 0}.get(key))
    args = cli.parse_args()
    try:
        settings = Settings(**{key: getattr(args, key) for key in Settings.__dataclass_fields__})
        data = args.outline.read_bytes()
        with TTFont(args.outline, fontNumber=args.face_index, lazy=True) as font:
            outline_name = font["name"].getDebugName(4) or font["name"].getDebugName(1) or "Research Font"
        face, size = args.face or outline_name, args.size
        base, height = args.baseline, args.line_height
        points = args.codepoints.copy()
        if args.target:
            if args.target.name != PurePosixPath(args.virtual).name:
                raise ValueError("Target filename must match the virtual font filename")
            font, info, common = read_descriptor(args.target)
            face, size = info.attrib["face"], int(info.attrib["size"])
            base, height = int(common.attrib["base"]), int(common.attrib["lineHeight"])
            points -= glyphs(font).keys()
            for descriptor in args.covered:
                font, layer, _ = read_descriptor(descriptor)
                if descriptor.name != args.target.name or (face, str(size)) != (layer.get("face"), layer.get("size")):
                    raise ValueError(f"Coverage descriptor must match the target: {descriptor}")
                points -= glyphs(font).keys()
        elif args.covered:
            raise ValueError("--covered requires --target")
        raster = rasterize(args.raster.resolve(strict=True), data, args.face_index, points | args.kern_with or {32}, settings)
        raster.glyphs = {point: glyph for point, glyph in raster.glyphs.items() if point in points}
        raster.missing &= points
        result = write_bitmap(args.out.resolve(), args.virtual, data, face, size, raster, settings, texture=args.texture,
                              spacing=args.spacing, padding=args.padding, baseline=base, line_height=height)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, ET.ParseError, subprocess.SubprocessError) as error:
        cli.exit(1, f"controlled font lab: {error}\n")


if __name__ == "__main__":
    main()
