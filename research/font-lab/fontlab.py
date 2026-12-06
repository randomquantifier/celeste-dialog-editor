"""Run an explicitly supplied fontbm and stage a new Celeste font resource tree."""

import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath

from fontTools.ttLib import TTFont
from PIL import Image


def codepoints(value):
    points = set()
    for token in value.split(","):
        token = token.strip()
        point = int(token[2:], 16) if token.upper().startswith("U+") else int(token)
        if not 0 <= point <= 0x10FFFF or 0xD800 <= point <= 0xDFFF:
            raise ValueError(f"Invalid Unicode scalar: {token}")
        points.add(point)
    return points


def labels(points):
    return [f"U+{point:04X}" for point in sorted(points)]


def read_descriptor(path):
    font = ET.parse(path).getroot()
    info, common = font.find("info"), font.find("common")
    if font.tag != "font" or info is None or common is None:
        raise ValueError(f"Expected BMFont XML with info and common: {path}")
    return font, info, common


def glyphs(font):
    records = font.findall("chars/char")
    result = {int(char.attrib["id"]): char for char in records}
    if len(result) != len(records):
        raise ValueError("Duplicate glyph IDs")
    return result


def atlas_pages(font, directory):
    pages = {}
    for expected, page in enumerate(font.findall("pages/page")):
        name = page.attrib["file"]
        if (int(page.attrib["id"]) != expected or Path(name).name != name or
                "\\" in name or ":" in name or not name.lower().endswith(".png")):
            raise ValueError(f"Unexpected PNG page reference: {page.attrib}")
        with Image.open(directory / name) as image:
            if image.format != "PNG" or image.mode != "RGBA":
                raise ValueError(f"Expected an RGBA PNG atlas: {name}")
            image.load()
            pages[expected] = image.size
    for char in glyphs(font).values():
        width, height = pages[int(char.get("page", "0"))]
        x, y, w, h = [int(char.attrib[key]) for key in ("x", "y", "width", "height")]
        if min(x, y, w, h) < 0 or x + w > width or y + h > height:
            raise ValueError(f"Glyph outside its atlas page: {char.attrib}")
    return pages


def fontbm_render(exe, outline, points, size, texture, output, kerning="regular"):
    command = [
        str(exe), "--font-file", str(outline), "--font-size", str(size),
        "--chars", ",".join(map(str, sorted(points))), "--output", str(output),
        "--data-format", "xml", "--texture-size", f"{texture}x{texture}",
        "--max-texture-count", "256", "--spacing-horiz", "1", "--spacing-vert", "1",
        "--kerning-pairs", kerning, "--verbose",
    ]
    result = subprocess.run(command, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise RuntimeError(f"fontbm exited with {result.returncode}: {result.stderr.strip()}")
    return output.with_suffix(".fnt"), result.stdout + result.stderr


def generate(exe, outline, points, out, virtual, *, size=64, texture=256, face_index=0,
             target=None, covered=(), raster_size=None, align=True):
    path = PurePosixPath(virtual)
    if (len(path.parts) < 2 or path.parts[0] != "Dialog" or path.suffix != ".fnt"
            or any(part == ".." for part in path.parts) or "\\" in virtual or ":" in virtual):
        raise ValueError("Use a virtual FNT path under Dialog/")
    if not 16 <= texture <= 4096 or not 1 <= (raster_size or size) <= 1024 or face_index < 0:
        raise ValueError("Invalid texture size, raster size, or collection face index")
    target_info = target_common = None
    already = set()
    if covered and target is None:
        raise ValueError("Coverage layers require a target descriptor")
    if target is not None:
        if target.name != path.name:
            raise ValueError("The virtual FNT filename must match the target descriptor")
        target_font, target_info, target_common = read_descriptor(target)
        size = int(target_info.attrib["size"])
        if not 1 <= size <= 1024:
            raise ValueError("Expected a positive integral target bitmap size")
        already.update(glyphs(target_font))
        for layer in covered:
            font, info, _ = read_descriptor(layer)
            if (layer.name != path.name or
                    (info.get("face"), info.get("size")) != (target_info.get("face"), target_info.get("size"))):
                raise ValueError(f"Coverage must match the target's filename, face and size: {layer}")
            already.update(glyphs(font))
    candidates = points - already
    report = {
        "virtual": path.as_posix(), "requested": labels(points), "covered": labels(points & already),
        "raster_size": raster_size or size, "face_index": face_index,
        "generated": [], "unsupported": [], "pages": [],
    }
    # Parse the cmap independently so an omitted glyph from the generator is
    # distinguishable from one the selected outline cannot supply.
    with outline.open("rb") as source:
        collection = source.read(4) == b"ttcf"
    if face_index and not collection:
        raise ValueError("A nonzero face index requires a TTC or OTC collection")
    out.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="fontbm-", dir=out) as scratch:
        work = Path(scratch)
        input_font = outline
        with TTFont(outline, fontNumber=face_index if collection else -1, recalcTimestamp=False) as selected:
            supported = {point for point, name in (selected.getBestCmap() or {}).items() if name != ".notdef"}
            report["outline_face"] = selected["name"].getDebugName(1)
            if collection and face_index:
                input_font = work / ("selected.otf" if selected.sfntVersion == "OTTO" else "selected.ttf")
                selected.save(input_font)
        report["unsupported"] = labels(candidates - supported)
        wanted = candidates & supported
        if wanted:
            descriptor, log = fontbm_render(exe, input_font, wanted, raster_size or size, texture, work / "raw")
            font, info, common = read_descriptor(descriptor)
            emitted = set(glyphs(font))
            if emitted != wanted:
                raise RuntimeError(f"fontbm coverage differs from the selected cmap. Missing {labels(wanted - emitted)}, extra {labels(emitted - wanted)}")
            atlas_pages(font, work)
            report["raw_metrics"] = {**info.attrib, **common.attrib}
            info.set("size", str(size))
            if target_info is not None:
                info.set("face", target_info.attrib["face"])
                if align:
                    shift = int(target_common.attrib["base"]) - int(common.attrib["base"])
                    for char in glyphs(font).values():
                        char.set("yoffset", str(int(char.attrib["yoffset"]) + shift))
                    for key in ("base", "lineHeight"):
                        common.set(key, target_common.attrib[key])
                    report["baseline_shift"] = shift
            digest = hashlib.sha256(virtual.encode() + ET.tostring(font))
            for page in font.findall("pages/page"):
                digest.update((work / page.attrib["file"]).read_bytes())
            stem = "fontlab-" + digest.hexdigest()[:24]
            dest = out.joinpath(*path.parts)
            dest.parent.mkdir(parents=True)
            for page in font.findall("pages/page"):
                name = f"{stem}_{int(page.attrib['id']):02}.png"
                shutil.copyfile(work / page.attrib["file"], dest.parent / name)
                page.set("file", name)
                report["pages"].append(name)
            ET.indent(font, space="  ")
            ET.ElementTree(font).write(dest, encoding="utf-8", xml_declaration=True)
            report["generated"] = labels(emitted)
            report["tool_log"] = log.strip()
    (out / "run.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fontbm", required=True, type=Path)
    parser.add_argument("--outline", required=True, type=Path)
    parser.add_argument("--codepoints", required=True, type=codepoints, help="Comma-separated U+hex or decimal Unicode scalars")
    parser.add_argument("--out", required=True, type=Path, help="New research result directory")
    parser.add_argument("--virtual", default="Dialog/Fonts/font-lab.fnt")
    parser.add_argument("--size", default=64, type=int)
    parser.add_argument("--raster-size", type=int)
    parser.add_argument("--texture", default=256, type=int)
    parser.add_argument("--face-index", default=0, type=int)
    parser.add_argument("--target", type=Path)
    parser.add_argument("--covered", type=Path, action="append", default=[])
    args = parser.parse_args()
    try:
        result = generate(args.fontbm.resolve(strict=True), args.outline.resolve(strict=True), args.codepoints,
                          args.out.resolve(), args.virtual, size=args.size, texture=args.texture,
                          face_index=args.face_index, target=args.target, covered=args.covered, raster_size=args.raster_size)
    except (OSError, ValueError, RuntimeError, KeyError, ET.ParseError, subprocess.SubprocessError) as error:
        parser.exit(1, f"font lab: {error}\n")
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
