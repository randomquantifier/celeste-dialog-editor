/* Keep FreeType handles, FT_Long, and borrowed bitmap layouts inside this bridge. */
#include <limits.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_FONT_FORMATS_H
#include FT_MODULE_H
#include FT_OUTLINE_H
#include FT_SFNT_NAMES_H
#include FT_SYSTEM_H

enum { CD_UNSUPPORTED_FACE = -1, CD_INVALID_BITMAP = -2, CD_LIMIT = -3 };
enum { NATIVE_MEMORY_LIMIT = 64 * 1024 * 1024, MASK_SIDE_LIMIT = 4096 };

typedef union {
#if defined(_MSC_VER)
    /* Keep the payload aligned to the 16-byte Windows x64 CRT allocation boundary. */
    __declspec(align(16)) size_t alignment;
#else
    max_align_t alignment;
#endif
    size_t size;
} Allocation;

typedef struct {
    struct FT_MemoryRec_ memory;
    size_t used;
    FT_Library library;
    FT_Face face;
} Font;

typedef struct {
    const char *family;
    const char *style;
    const char *format;
    const uint8_t *version;
    uint32_t version_len;
    uint32_t face_count;
} FaceInfo;

typedef struct {
    int32_t horizontal;
    int32_t linear;
} Advance;

typedef struct {
    const uint8_t *pixels;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    int32_t left;
    int32_t top;
} Mask;

static void *allocate(FT_Memory memory, long size)
{
    Font *font = memory->user;
    if (size <= 0) return NULL;
    size_t cost = sizeof(Allocation) + (size_t)size;
    if (cost > NATIVE_MEMORY_LIMIT - font->used) return NULL;
    Allocation *block = malloc(cost);
    if (!block) return NULL;
    block->size = cost;
    font->used += block->size;
    return block + 1;
}

static void release(FT_Memory memory, void *pointer)
{
    if (!pointer) return;
    Font *font = memory->user;
    Allocation *block = (Allocation *)pointer - 1;
    font->used -= block->size;
    free(block);
}

static void *resize(FT_Memory memory, long current, long size, void *pointer)
{
    (void)current;
    if (!pointer) return allocate(memory, size);
    if (size <= 0) {
        release(memory, pointer);
        return NULL;
    }
    Font *font = memory->user;
    Allocation *block = (Allocation *)pointer - 1;
    size_t remaining = font->used - block->size;
    size_t cost = sizeof(Allocation) + (size_t)size;
    if (cost > NATIVE_MEMORY_LIMIT - remaining) return NULL;
    block = realloc(block, cost);
    if (!block) return NULL;
    block->size = cost;
    font->used = remaining + block->size;
    return block + 1;
}

void cde_ft_close(Font *font)
{
    if (font->face) FT_Done_Face(font->face);
    if (font->library) FT_Done_Library(font->library);
    free(font);
}

int32_t cde_ft_open(const uint8_t *data, uint32_t length, int32_t index, Font **result)
{
    Font *font = calloc(1, sizeof(*font));
    if (!font) return FT_Err_Out_Of_Memory;
    font->memory.user = font;
    font->memory.alloc = allocate;
    font->memory.free = release;
    font->memory.realloc = resize;
    FT_Error error = FT_New_Library(&font->memory, &font->library);
    if (!error) {
        FT_Add_Default_Modules(font->library);
        error = FT_New_Memory_Face(font->library, data, length, index, &font->face);
    }
    if (!error && index >= 0 && (!FT_IS_SFNT(font->face) || !FT_IS_SCALABLE(font->face) ||
                                 FT_Select_Charmap(font->face, FT_ENCODING_UNICODE))) {
        error = CD_UNSUPPORTED_FACE;
    }
    if (error) {
        cde_ft_close(font);
        return error;
    }
    *result = font;
    return 0;
}

void cde_ft_info(const Font *font, FaceInfo *out)
{
    FT_Face face = font->face;
    *out = (FaceInfo){0};
    out->face_count = (uint32_t)face->num_faces;
    if (face->face_index < 0) return;
    out->family = face->family_name;
    out->style = face->style_name;
    out->format = FT_Get_Font_Format(face);

    /* Version name ID 5. Prefer Windows English, then a Unicode record. */
    FT_UInt count = FT_Get_Sfnt_Name_Count(face);
    for (FT_UInt i = 0; i < count; i++) {
        FT_SfntName name;
        if (FT_Get_Sfnt_Name(face, i, &name) || name.name_id != 5 ||
            !name.string || name.string_len == 0 || name.string_len > 4096) continue;
        int windows = name.platform_id == 3 && (name.encoding_id == 1 || name.encoding_id == 10);
        int preferred = windows && name.language_id == 0x0409;
        if (preferred || (!out->version && (windows || name.platform_id == 0))) {
            out->version = name.string;
            out->version_len = name.string_len;
            if (preferred) break;
        }
    }
}

static FT_Int32 load_flags(uint8_t hint)
{
    const FT_Int32 flags[] = {
        FT_LOAD_NO_HINTING | FT_LOAD_NO_AUTOHINT,
        FT_LOAD_TARGET_NORMAL,
        FT_LOAD_FORCE_AUTOHINT | FT_LOAD_TARGET_NORMAL,
        FT_LOAD_FORCE_AUTOHINT | FT_LOAD_TARGET_LIGHT
    };
    return FT_LOAD_NO_BITMAP | flags[hint];
}

static int fit_i32(FT_Pos value) { return value >= INT32_MIN && value <= INT32_MAX; }

int32_t cde_ft_size(Font *font, int32_t x, int32_t y, int32_t *ascent, int32_t *height)
{
    FT_Error error = FT_Set_Char_Size(font->face, x, y, 72, 72);
    if (error) return error;
    FT_Size_Metrics metrics = font->face->size->metrics;
    if (!fit_i32(metrics.ascender) || !fit_i32(metrics.height)) return CD_LIMIT;
    *ascent = (int32_t)metrics.ascender;
    *height = (int32_t)metrics.height;
    return 0;
}

uint32_t cde_ft_index(const Font *font, uint32_t scalar)
{
    return FT_Get_Char_Index(font->face, scalar);
}

int32_t cde_ft_advance(Font *font, uint32_t glyph, uint8_t hint, Advance *out)
{
    FT_Error error = FT_Load_Glyph(font->face, glyph, load_flags(hint));
    if (error) return error;
    FT_GlyphSlot slot = font->face->glyph;
    if (!fit_i32(slot->advance.x) || !fit_i32(slot->linearHoriAdvance)) return CD_LIMIT;
    out->horizontal = (int32_t)slot->advance.x;
    out->linear = (int32_t)slot->linearHoriAdvance;
    return 0;
}

int32_t cde_ft_kerning(Font *font, uint32_t left, uint32_t right, uint8_t grid, int32_t *out)
{
    FT_Vector delta = {0};
    if (FT_HAS_KERNING(font->face)) {
        FT_Error error = FT_Get_Kerning(font->face, left, right,
                                      grid ? FT_KERNING_DEFAULT : FT_KERNING_UNFITTED, &delta);
        if (error) return error;
    }
    if (!fit_i32(delta.x)) return CD_LIMIT;
    *out = (int32_t)delta.x;
    return 0;
}

int32_t cde_ft_render(Font *font, uint32_t glyph, uint8_t hint, int32_t weight, Mask *out)
{
    FT_Error error = FT_Load_Glyph(font->face, glyph, load_flags(hint));
    if (error) return error;
    FT_GlyphSlot slot = font->face->glyph;
    if (slot->format != FT_GLYPH_FORMAT_OUTLINE) return CD_INVALID_BITMAP;
    if (weight && (error = FT_Outline_EmboldenXY(&slot->outline, weight, weight))) return error;
    FT_BBox bounds;
    FT_Outline_Get_CBox(&slot->outline, &bounds);
    long edge = MASK_SIDE_LIMIT * 64 / 2;
    if (bounds.xMin < -edge || bounds.yMin < -edge ||
        bounds.xMax > edge || bounds.yMax > edge) return CD_LIMIT;
    error = FT_Render_Glyph(slot, FT_RENDER_MODE_NORMAL);
    if (error) return error;

    const FT_Bitmap *bitmap = &slot->bitmap;
    *out = (Mask){0};
    if (!bitmap->width || !bitmap->rows) return 0;
    if (bitmap->width > MASK_SIDE_LIMIT || bitmap->rows > MASK_SIDE_LIMIT ||
        bitmap->pitch < 0 || bitmap->pitch > MASK_SIDE_LIMIT) return CD_LIMIT;
    if ((unsigned)bitmap->pitch < bitmap->width || !bitmap->buffer ||
        bitmap->pixel_mode != FT_PIXEL_MODE_GRAY || bitmap->num_grays != 256) return CD_INVALID_BITMAP;
    out->pixels = bitmap->buffer;
    out->width = bitmap->width;
    out->height = bitmap->rows;
    out->stride = (uint32_t)bitmap->pitch;
    out->left = slot->bitmap_left;
    out->top = -slot->bitmap_top;
    return 0;
}
