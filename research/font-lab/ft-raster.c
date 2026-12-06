/* Isolated FreeType probe. stdin is the font; stdout is a framed glyph stream. */
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_OUTLINE_H
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>

#if FREETYPE_MAJOR != 2 || FREETYPE_MINOR != 14 || FREETYPE_PATCH != 3
#error The comparison requires the pinned FreeType 2.14.3 headers
#endif

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

#define MAX_POINTS 512

typedef struct {
    unsigned long point;
    FT_UInt index;
    FT_Pos advance;
    FT_Fixed linear;
} Character;

static long number(const char *text, long low, long high)
{
    char *end;
    errno = 0;
    long value = strtol(text, &end, 10);
    if (errno || end == text || *end || value < low || value > high) {
        fprintf(stderr, "Invalid raster argument: %s\n", text);
        exit(2);
    }
    return value;
}

static int checked(FT_Error error, const char *operation)
{
    if (!error) return 1;
    fprintf(stderr, "%s failed (FreeType error %d)\n", operation, error);
    return 0;
}

static int emit_bitmap(const FT_Bitmap *bitmap)
{
    if (!bitmap->width || !bitmap->rows) return 1;
    if (bitmap->pixel_mode != FT_PIXEL_MODE_GRAY || bitmap->num_grays != 256 || bitmap->pitch < 0) {
        fputs("Expected a top-down 256-level FreeType grayscale bitmap\n", stderr);
        return 0;
    }
    for (unsigned row = 0; row < bitmap->rows; row++) {
        const unsigned char *source = bitmap->buffer + (size_t)row * (size_t)bitmap->pitch;
        if (fwrite(source, 1, bitmap->width, stdout) != bitmap->width) return 0;
    }
    return 1;
}

int main(int argc, char **argv)
{
    if (argc < 11 || argc - 10 > MAX_POINTS) {
        fputs("Usage: ft-raster bytes face x26.6 y26.6 metricX26.6 sample hint weight26.6 kern glyphId...\n", stderr);
        return 2;
    }
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 || _setmode(_fileno(stdout), _O_BINARY) == -1) return 2;
#endif
    const long bytes = number(argv[1], 1, 64L * 1024 * 1024);
    const long face_index = number(argv[2], 0, 65535);
    const long x = number(argv[3], 64, 64L * 256);
    const long y = number(argv[4], 64, 64L * 256);
    const long metric_x = number(argv[5], 64, 64L * 256);
    const long sample = number(argv[6], 1, 4);
    const long hint = number(argv[7], 0, 3);
    const long weight = number(argv[8], -128, 128);
    const long kerning = number(argv[9], 0, 2);
    const size_t count = (size_t)(argc - 10);
    const FT_Int32 hints[] = {FT_LOAD_NO_HINTING | FT_LOAD_NO_AUTOHINT,
                             FT_LOAD_TARGET_NORMAL, FT_LOAD_FORCE_AUTOHINT | FT_LOAD_TARGET_NORMAL,
                             FT_LOAD_FORCE_AUTOHINT | FT_LOAD_TARGET_LIGHT};
    const FT_Int32 flags = FT_LOAD_NO_BITMAP | hints[hint];
    Character characters[MAX_POINTS];
    for (size_t i = 0; i < count; i++) {
        characters[i].point = (unsigned long)number(argv[10 + i], 0, 0x10ffff);
        if ((i && characters[i - 1].point >= characters[i].point) ||
            (characters[i].point >= 0xd800 && characters[i].point <= 0xdfff)) {
            fputs("Expected sorted, unique Unicode scalars\n", stderr);
            return 2;
        }
    }
    unsigned char *data = malloc((size_t)bytes);
    FT_Library library = NULL;
    FT_Face face = NULL;
    int result = 1;
    if (!data || fread(data, 1, (size_t)bytes, stdin) != (size_t)bytes ||
        !checked(FT_Init_FreeType(&library), "Initialize") ||
        !checked(FT_New_Memory_Face(library, data, bytes, face_index, &face), "Open outline face") ||
        !FT_IS_SCALABLE(face) ||
        !checked(FT_Select_Charmap(face, FT_ENCODING_UNICODE), "Select Unicode cmap") ||
        !checked(FT_Set_Char_Size(face, metric_x, y, 72, 72), "Set metric size")) goto done;

    FT_Int major, minor, patch;
    FT_Library_Version(library, &major, &minor, &patch);
    printf("F %d.%d.%d %ld %hu %ld %ld\n", major, minor, patch,
           face->num_faces, face->units_per_EM, face->size->metrics.ascender, face->size->metrics.height);
    for (size_t i = 0; i < count; i++) {
        Character *c = &characters[i];
        c->index = FT_Get_Char_Index(face, c->point);
        if (!c->index) {
            printf("M %lu\n", c->point);
            continue;
        }
        if (!checked(FT_Load_Glyph(face, c->index, flags), "Load glyph metrics")) goto done;
        c->advance = face->glyph->advance.x;
        c->linear = face->glyph->linearHoriAdvance;
    }
    if (kerning && FT_HAS_KERNING(face)) {
        for (size_t i = 0; i < count; i++) {
            if (!characters[i].index) continue;
            for (size_t j = 0; j < count; j++) {
                if (!characters[j].index) continue;
                FT_Vector delta;
                if (!checked(FT_Get_Kerning(face, characters[i].index, characters[j].index,
                                             kerning == 1 ? FT_KERNING_UNFITTED : FT_KERNING_DEFAULT, &delta),
                             "Get kerning")) goto done;
                if (delta.x) printf("K %lu %lu %ld\n", characters[i].point, characters[j].point, delta.x);
            }
        }
    }
    if (!checked(FT_Set_Char_Size(face, x * sample, y * sample, 72, 72), "Set raster size")) goto done;
    for (size_t i = 0; i < count; i++) {
        const Character *c = &characters[i];
        if (!c->index) continue;
        if (!checked(FT_Load_Glyph(face, c->index, flags), "Load glyph outline")) goto done;
        FT_GlyphSlot slot = face->glyph;
        if (slot->format != FT_GLYPH_FORMAT_OUTLINE) {
            fputs("Expected a scalable outline glyph\n", stderr);
            goto done;
        }
        if (weight && !checked(FT_Outline_EmboldenXY(&slot->outline, weight * sample, weight * sample),
                               "Adjust outline weight")) goto done;
        if (!checked(FT_Render_Glyph(slot, FT_RENDER_MODE_NORMAL), "Rasterize glyph")) goto done;
        printf("G %lu %d %d %u %u %ld %ld\n", c->point, slot->bitmap_left, -slot->bitmap_top,
               slot->bitmap.width, slot->bitmap.rows, c->advance, c->linear);
        if (!emit_bitmap(&slot->bitmap)) goto done;
    }
    fputs("E\n", stdout);
    if (!fflush(stdout)) result = 0;
done:
    if (face) FT_Done_Face(face);
    if (library) FT_Done_FreeType(library);
    free(data);
    return result;
}
