use super::{report, Error, Glyph, GlyphBatch, Phase, Progress};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fmt::Write, ops::ControlFlow};

const MAX_PAGES: usize = 64;
const MAX_ATLAS_PIXELS: u64 = 16 * 1024 * 1024;

pub struct BitmapTarget<'a> {
    pub virtual_path: &'a str,
    pub face: &'a str,
    pub logical_size: f32,
    pub baseline: i32,
    pub line_height: i32,
}

#[derive(Clone, Copy, Debug)]
pub struct BitmapOptions {
    pub page_size: u32,
    pub spacing: u32,
    pub padding: u32,
}

impl Default for BitmapOptions {
    fn default() -> Self {
        Self {
            page_size: 512,
            spacing: 1,
            padding: 0,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct BitmapPage {
    /// Filename relative to the descriptor.
    pub name: String,
    pub png: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct StagedBitmap {
    pub virtual_path: String,
    pub descriptor: Option<String>,
    pub pages: Vec<BitmapPage>,
    pub generated: Vec<char>,
    pub already_covered: Vec<char>,
    pub unsupported: Vec<char>,
}

#[derive(Clone, Copy, Default)]
struct Rect {
    page: usize,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

struct Shelf {
    next_x: u32,
    y: u32,
    height: u32,
}

#[derive(Default)]
struct PageLayout {
    shelves: Vec<Shelf>,
    glyphs: Vec<char>,
}

impl PageLayout {
    fn place(
        &mut self,
        point: char,
        width: u32,
        height: u32,
        options: BitmapOptions,
    ) -> Option<(u32, u32)> {
        for shelf in &mut self.shelves {
            if height <= shelf.height && shelf.next_x + width <= options.page_size {
                let x = shelf.next_x;
                shelf.next_x += width + options.spacing;
                self.glyphs.push(point);
                return Some((x, shelf.y));
            }
        }
        let y = self
            .shelves
            .last()
            .map_or(0, |shelf| shelf.y + shelf.height + options.spacing);
        if y + height > options.page_size {
            return None;
        }
        self.shelves.push(Shelf {
            next_x: width + options.spacing,
            y,
            height,
        });
        self.glyphs.push(point);
        Some((0, y))
    }
}

fn pack(
    batch: &GlyphBatch,
    options: BitmapOptions,
    update: &mut impl FnMut(Progress) -> ControlFlow<()>,
) -> Result<(BTreeMap<char, Rect>, Vec<PageLayout>), Error> {
    let mut glyphs: Vec<_> = batch.glyphs.iter().collect();
    glyphs.sort_by_key(|(&point, glyph)| {
        (
            std::cmp::Reverse(glyph.height),
            std::cmp::Reverse(glyph.width),
            point,
        )
    });
    let mut placements = BTreeMap::new();
    let mut pages: Vec<PageLayout> = vec![PageLayout::default()];
    let page_area = u64::from(options.page_size).pow(2);
    let glyph_count = glyphs.len();
    for (index, (&point, glyph)) in glyphs.into_iter().enumerate() {
        report(update, Phase::Pack, index, glyph_count)?;
        if glyph.alpha.is_empty() {
            placements.insert(point, Rect::default());
            continue;
        }
        let width = glyph.width + 2 * options.padding;
        let height = glyph.height + 2 * options.padding;
        if width > options.page_size || height > options.page_size {
            return Err(Error::Limit("glyph exceeds atlas page"));
        }
        let location = pages.iter_mut().enumerate().find_map(|(page, layout)| {
            layout
                .place(point, width, height, options)
                .map(|(x, y)| (page, x, y))
        });
        let (page, x, y) = match location {
            Some(location) => location,
            None => {
                if pages.len() >= MAX_PAGES
                    || (pages.len() as u64 + 1) * page_area > MAX_ATLAS_PIXELS
                {
                    return Err(Error::Limit("atlas pages or total area"));
                }
                let mut next = PageLayout::default();
                let (x, y) = next.place(point, width, height, options).unwrap();
                let index = pages.len();
                pages.push(next);
                (index, x, y)
            }
        };
        placements.insert(
            point,
            Rect {
                page,
                x,
                y,
                width,
                height,
            },
        );
    }
    report(update, Phase::Pack, glyph_count, glyph_count)?;
    Ok((placements, pages))
}

fn validate(target: &BitmapTarget<'_>, options: BitmapOptions) -> Result<(), Error> {
    let path = target.virtual_path;
    let relative = path
        .strip_prefix("Dialog/")
        .ok_or(Error::Invalid("target virtual FNT path"))?;
    if path.len() > 1024
        || !relative
            .rsplit_once('.')
            .is_some_and(|(_, extension)| extension.eq_ignore_ascii_case("fnt"))
        || relative.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || part.ends_with(['.', ' '])
                || part
                    .chars()
                    .any(|character| character.is_control() || r#"\:*?"<>|"#.contains(character))
        })
    {
        return Err(Error::Invalid("target virtual FNT path"));
    }
    if target.face.trim().is_empty()
        || target.face.len() > 512
        || target
            .face
            .chars()
            .any(|character| character.is_control() || matches!(character, '\u{fffe}' | '\u{ffff}'))
        || !(1.0..=1024.0).contains(&target.logical_size)
        || !(2..=4096).contains(&target.line_height)
        || !(0..=target.line_height).contains(&target.baseline)
    {
        return Err(Error::Invalid("target face or metrics"));
    }
    if !(16..=2048).contains(&options.page_size) || options.spacing > 16 || options.padding > 16 {
        return Err(Error::Invalid("atlas geometry"));
    }
    Ok(())
}

fn encode_page(
    layout: &PageLayout,
    placements: &BTreeMap<char, Rect>,
    glyphs: &BTreeMap<char, Glyph>,
    options: BitmapOptions,
) -> Result<Vec<u8>, Error> {
    let side = options.page_size as usize;
    let mut rgba = vec![255; side * side * 4];
    for alpha in rgba.iter_mut().skip(3).step_by(4) {
        *alpha = 0;
    }
    for point in &layout.glyphs {
        let glyph = &glyphs[point];
        let rect = placements[point];
        let x = (rect.x + options.padding) as usize;
        let y = (rect.y + options.padding) as usize;
        for (row, alpha) in glyph.alpha.chunks_exact(glyph.width as usize).enumerate() {
            let offset = ((y + row) * side + x) * 4 + 3;
            for (column, pixel) in alpha.iter().enumerate() {
                rgba[offset + column * 4] = *pixel;
            }
        }
    }
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, options.page_size, options.page_size);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(Error::Png)?;
    writer.write_image_data(&rgba).map_err(Error::Png)?;
    writer.finish().map_err(Error::Png)?;
    Ok(output)
}

fn escape_attribute(text: &str) -> String {
    let mut escaped = String::new();
    for character in text.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            _ => escaped.push(character),
        }
    }
    escaped
}

/// Stage validated BMFont XML and PNG bytes without writing to a mod or destination.
/// Page names are content-derived, so distinct staged outputs can share a virtual FNT path.
/// Return `ControlFlow::Break(())` from a progress callback to discard the staged output.
pub fn stage_bitmap(
    target: BitmapTarget<'_>,
    batch: &GlyphBatch,
    options: BitmapOptions,
    mut update: impl FnMut(Progress) -> ControlFlow<()>,
) -> Result<StagedBitmap, Error> {
    validate(&target, options)?;
    let mut staged = StagedBitmap {
        virtual_path: target.virtual_path.to_owned(),
        descriptor: None,
        pages: Vec::new(),
        generated: batch.glyphs.keys().copied().collect(),
        already_covered: batch.already_covered.clone(),
        unsupported: batch.unsupported.clone(),
    };
    if batch.glyphs.is_empty() {
        report(&mut update, Phase::Pack, 0, 0)?;
        return Ok(staged);
    }
    let (rects, layouts) = pack(batch, options, &mut update)?;
    let padding = options.padding;
    let spacing = options.spacing;
    let side = options.page_size;
    let padded = padding as i32;
    let mut header = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<font>\n");
    writeln!(header, "  <info face=\"{}\" size=\"{}\" unicode=\"1\" smooth=\"1\" aa=\"{}\" padding=\"{padding},{padding},{padding},{padding}\" spacing=\"{spacing},{spacing}\"/>",
        escape_attribute(target.face), target.logical_size, batch.samples).unwrap();
    writeln!(header, "  <common lineHeight=\"{}\" base=\"{}\" scaleW=\"{side}\" scaleH=\"{side}\" pages=\"{}\" packed=\"0\" alphaChnl=\"0\" redChnl=\"4\" greenChnl=\"4\" blueChnl=\"4\"/>",
        target.line_height, target.baseline, layouts.len()).unwrap();
    let mut body = String::new();
    writeln!(body, "  <chars count=\"{}\">", rects.len()).unwrap();
    for (point, rect) in rects.iter() {
        let glyph = &batch.glyphs[point];
        let (x_offset, y_offset) = if glyph.alpha.is_empty() {
            (0, 0)
        } else {
            (glyph.left - padded, target.baseline + glyph.top - padded)
        };
        writeln!(body, "    <char id=\"{}\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" xoffset=\"{x_offset}\" yoffset=\"{y_offset}\" xadvance=\"{}\" page=\"{}\" chnl=\"15\"/>",
            *point as u32, rect.x, rect.y, rect.width, rect.height, glyph.advance, rect.page).unwrap();
    }
    writeln!(
        body,
        "  </chars>\n  <kernings count=\"{}\">",
        batch.kerning.len()
    )
    .unwrap();
    for (&(left, right), amount) in &batch.kerning {
        writeln!(
            body,
            "    <kerning first=\"{}\" second=\"{}\" amount=\"{amount}\"/>",
            left as u32, right as u32
        )
        .unwrap();
    }
    body.push_str("  </kernings>\n</font>\n");

    let mut digest = Sha256::new();
    digest.update(target.virtual_path.as_bytes());
    digest.update([0]);
    digest.update(header.as_bytes());
    digest.update(body.as_bytes());
    let page_count = layouts.len();
    for (index, page) in layouts.iter().enumerate() {
        report(&mut update, Phase::Encode, index, page_count)?;
        let png = encode_page(page, &rects, &batch.glyphs, options)?;
        digest.update((png.len() as u64).to_le_bytes());
        digest.update(&png);
        staged.pages.push(BitmapPage {
            name: String::new(),
            png,
        });
    }
    let digest = format!("{:x}", digest.finalize());
    header.push_str("  <pages>\n");
    for (index, page) in staged.pages.iter_mut().enumerate() {
        page.name = format!("cde-font-{}_{index:02}.png", &digest[..24]);
        writeln!(header, "    <page id=\"{index}\" file=\"{}\"/>", page.name).unwrap();
    }
    header.push_str("  </pages>\n");
    header.push_str(&body);
    staged.descriptor = Some(header);
    report(&mut update, Phase::Encode, page_count, page_count)?;
    Ok(staged)
}
