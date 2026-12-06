"""Build original, geometric outline fixtures. No downloaded font assets."""

import argparse
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.reverseContourPen import ReverseContourPen
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTCollection, TTFont, newTable
from fontTools.ttLib.tables._k_e_r_n import KernTable_format_0


FACE = "Celeste Lab"
SUPPLEMENTARY = 0x20000
SECOND_SUPPLEMENTARY = 0x1F642
ABSENT = 0x10FFFD
LETTERS = "AVTojgÁéWQbfm"


def polygon(pen, *points):
    pen.moveTo(points[0])
    for point in points[1:]:
        pen.lineTo(point)
    pen.closePath()


def box(pen, x1, y1, x2, y2):
    polygon(pen, (x1, y1), (x2, y1), (x2, y2), (x1, y2))


def ellipse(pen, x, y, a, b):
    dx, dy = a * 0.5523, b * 0.5523
    pen.moveTo((x + a, y))
    pen.curveTo((x + a, y + dy), (x + dx, y + b), (x, y + b))
    pen.curveTo((x - dx, y + b), (x - a, y + dy), (x - a, y))
    pen.curveTo((x - a, y - dy), (x - dx, y - b), (x, y - b))
    pen.curveTo((x + dx, y - b), (x + a, y - dy), (x + a, y))
    pen.closePath()


def ring(pen, x=305, y=260, a=253, b=269):
    ellipse(pen, x, y, a, b)
    ellipse(ReverseContourPen(pen), x, y, a - 84, b - 84)


def draw(pen, char):
    if char in ("A", "Á"):
        polygon(pen, (30, 0), (300, 714), (397, 714), (664, 0), (551, 0), (486, 181),
                (204, 181), (139, 0))
        polygon(pen, (241, 275), (451, 275), (346, 574))
        if char == "Á":
            polygon(pen, (300, 750), (424, 888), (518, 888), (381, 750))
    elif char in ("V", "W"):
        polygon(pen, (19, 714), (137, 714), (342, 141), (544, 714), (655, 714), (389, 0), (285, 0))
        if char == "W":
            box(pen, 690, 13, 752, 708)
    elif char == "T":
        polygon(pen, (28, 714), (618, 714), (618, 615), (375, 615), (375, 0), (267, 0), (267, 615), (28, 615))
    elif char in ("o", "g", "é", "Q", "b"):
        ring(pen, y=345, b=355) if char == "Q" else ring(pen)
        if char in ("g", "Q"):
            polygon(pen, (392, 124), (489, 150), (596, -182), (507, -203))
        if char == "é":
            polygon(pen, (251, 575), (359, 722), (463, 722), (339, 575))
        if char == "b":
            box(pen, 35, 70, 117, 745)
    elif char in ("j", "f"):
        polygon(pen, (-46, -173), (73, -173), (104, -121), (104, 520), (201, 520), (201, -126),
                (142, -253), (-46, -253))
        ellipse(pen, 153, 665, 61, 61)
        if char == "f":
            box(pen, 217, 347, 318, 434)
    elif char == "m":
        for x in (40, 242, 444):
            box(pen, x, 0, x + 80, 492)
        box(pen, 45, 525, 525, 608)
    elif ord(char) == SUPPLEMENTARY:
        for y in (50, 330, 610):
            box(pen, 50, y, 735, y + 100)
        box(pen, 310, 175, 410, 305)
        box(pen, 310, 455, 410, 585)
    elif ord(char) == SECOND_SUPPLEMENTARY:
        ring(pen, x=382, y=358, a=318, b=326)
        ellipse(pen, 284, 437, 32, 36)
        ellipse(pen, 479, 437, 32, 36)
        polygon(pen, (244, 271), (293, 331), (376, 279), (462, 331), (511, 271), (376, 190))


def build_font(path, cff=False, second=False):
    chars = " " + LETTERS + chr(SUPPLEMENTARY if not second else SECOND_SUPPLEMENTARY)
    if not second:
        chars += chr(SECOND_SUPPLEMENTARY)
    cmap = {ord(char): f"uni{ord(char):X}" for char in chars}
    order = [".notdef", *cmap.values()]
    family = FACE + (" Alternate" if second else "")
    postscript = family.replace(" ", "") + "-Regular"
    builder = FontBuilder(1000, isTTF=not cff)
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap(cmap)
    metrics, outlines = {".notdef": (600, 0)}, {}
    advances = {" ": 340, "A": 698, "Á": 698, "V": 680, "W": 790,
                "j": 305, "f": 360, "𠀀": 810, "🙂": 803}
    for char in "\0" + chars:
        name = cmap.get(ord(char), ".notdef")
        advance = advances.get(char, 655)
        pen = T2CharStringPen(advance, None) if cff else TTGlyphPen(None)
        curve_pen = pen if cff else Cu2QuPen(pen, max_err=0.5)
        if second:
            curve_pen = TransformPen(curve_pen, (0.8, 0, 0, 1, 0, 0))
        if char == "\0":
            box(curve_pen, 50, 50, 520, 650)
        else:
            draw(curve_pen, char)
        if cff:
            outlines[name] = pen.getCharString()
        else:
            outlines[name] = pen.glyph()
        # LSB is deliberately negative for a descender, so the rasterizers
        # exercise signed bearings. Other glyphs use their outline bounds.
        metrics[name] = (advance, 0)
    if cff:
        builder.setupCFF(postscript, {"FullName": family, "FamilyName": family}, outlines, {})
        from fontTools.pens.boundsPen import BoundsPen
        for name, char in zip(order, "\0" + chars):
            pen = BoundsPen(None)
            outlines[name].draw(pen)
            metrics[name] = (metrics[name][0], round(pen.bounds[0]) if pen.bounds else 0)
    else:
        builder.setupGlyf(outlines)
        for name in order:
            metrics[name] = (metrics[name][0], getattr(outlines[name], "xMin", 0))
    builder.setupHorizontalMetrics(metrics)
    builder.setupHorizontalHeader(ascent=890, descent=-255, lineGap=70)
    builder.setupNameTable({
        "familyName": family, "styleName": "Regular", "uniqueFontIdentifier": postscript,
        "fullName": family + " Regular", "psName": postscript, "version": "Version 1.0",
        "copyright": "Original geometric fixture created for Celeste Dialogue Editor tests",
    })
    builder.setupOS2(sTypoAscender=890, sTypoDescender=-255, sTypoLineGap=70, usWinAscent=890, usWinDescent=255)
    builder.setupPost()
    kern = newTable("kern")
    kern.version = 0
    pairs = KernTable_format_0()
    pairs.version, pairs.coverage = 0, 1
    pairs.kernTable = {(cmap[ord(a)], cmap[ord(b)]): amount for a, b, amount in
                       [("A", "V", -135), ("V", "A", -110), ("T", "o", -145)]}
    kern.kernTables = [pairs]
    builder.font["kern"] = kern
    builder.font.recalcTimestamp = False
    builder.font["head"].created = builder.font["head"].modified = 3760000000
    builder.save(path)


def create_fixture(directory):
    directory.mkdir(parents=True, exist_ok=False)
    for extension, cff in (("ttf", False), ("otf", True)):
        first = directory / ("fixture." + extension)
        second = directory / ("alternate." + extension)
        build_font(first, cff)
        build_font(second, cff, second=True)
        collection = TTCollection()
        with TTFont(first, recalcTimestamp=False) as front, TTFont(second, recalcTimestamp=False) as back:
            collection.fonts = [front, back]
            collection.save(directory / ("fixture.otc" if cff else "fixture.ttc"))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    create_fixture(cli.parse_args().directory)
