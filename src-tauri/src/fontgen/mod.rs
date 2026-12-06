//! Offline outline rasterization and in-memory Celeste bitmap staging.
mod bitmap;
mod native;
#[cfg(test)]
mod tests;

pub use bitmap::{stage_bitmap, BitmapOptions, BitmapPage, BitmapTarget, StagedBitmap};

use native::{Face, Mask};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    ops::ControlFlow,
};

pub const MAX_OUTLINE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_SCALARS: usize = 4096;
pub const MAX_PAIRS: usize = 8192;
const MAX_FACES: u32 = 256;
const MAX_MASK_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug)]
pub enum Error {
    Cancelled,
    UnsupportedOutline,
    Invalid(&'static str),
    Limit(&'static str),
    Native { operation: &'static str, code: i32 },
    Png(png::EncodingError),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cancelled => f.write_str("Font generation cancelled"),
            Self::UnsupportedOutline => {
                f.write_str("Expected a scalable TrueType or CFF face with a Unicode character map")
            }
            Self::Invalid(what) => write!(f, "Invalid font input: {what}"),
            Self::Limit(what) => write!(f, "Font generation limit exceeded: {what}"),
            Self::Native { operation, code } => {
                write!(f, "FreeType could not {operation} (error {code})")
            }
            Self::Png(error) => write!(f, "Cannot encode font page: {error}"),
        }
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OutlineFormat {
    TrueType,
    Cff,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct FaceInfo {
    pub index: u16,
    pub family: String,
    pub style: String,
    pub format: OutlineFormat,
    pub version: Option<String>,
}

pub fn inspect_faces(outline: &[u8]) -> Result<Vec<FaceInfo>, Error> {
    let count = Face::count(outline)?;
    if count > MAX_FACES {
        return Err(Error::Limit("collection face count"));
    }
    let mut faces = Vec::new();
    for index in 0..count as u16 {
        match Face::selected(outline, index).and_then(|face| face.description(index)) {
            Ok(info) => faces.push(info),
            Err(Error::UnsupportedOutline) => {}
            Err(error) => return Err(error),
        }
    }
    if faces.is_empty() {
        return Err(Error::UnsupportedOutline);
    }
    Ok(faces)
}

#[derive(Clone, Copy, Debug)]
#[repr(u8)]
pub enum Hinting {
    None = 0,
    Native = 1,
    Auto = 2,
    Light = 3,
}

#[derive(Clone, Copy, Debug)]
pub enum AdvanceSource {
    Linear,
    Grid,
}

#[derive(Clone, Copy, Debug)]
pub enum Kerning {
    None,
    Unfitted,
    Grid,
}

#[derive(Clone, Copy, Debug)]
pub enum Rounding {
    Nearest,
    Floor,
    Ceil,
    Truncate,
}

impl Rounding {
    fn quantize(self, value: i32, divisor: i32) -> i32 {
        match self {
            Self::Nearest => {
                let magnitude =
                    (i64::from(value).abs() + i64::from(divisor / 2)) / i64::from(divisor);
                value.signum() * magnitude as i32
            }
            Self::Floor => value.div_euclid(divisor),
            Self::Ceil => value.div_euclid(divisor) + i32::from(value.rem_euclid(divisor) != 0),
            Self::Truncate => value / divisor,
        }
    }
}

/// Dimensions in 26.6 fixed-point pixels, matching the FreeType sizing calls.
#[derive(Clone, Copy, Debug)]
pub struct RasterSettings {
    pub raster_x_26_6: i32,
    pub raster_y_26_6: i32,
    pub metric_x_26_6: i32,
    pub samples: u8,
    pub hinting: Hinting,
    pub weight_26_6: i32,
    pub baseline_shift: i32,
    pub advance_source: AdvanceSource,
    pub advance_rounding: Rounding,
    pub kerning: Kerning,
    pub kerning_rounding: Rounding,
}

impl RasterSettings {
    fn validate(self) -> Result<(), Error> {
        if ![self.raster_x_26_6, self.raster_y_26_6, self.metric_x_26_6]
            .into_iter()
            .all(|size| (64..=256 * 64).contains(&size))
            || !matches!(self.samples, 1 | 2 | 4)
            || !(-128..=128).contains(&self.weight_26_6)
            || !(-256..=256).contains(&self.baseline_shift)
        {
            return Err(Error::Invalid("raster settings"));
        }
        Ok(())
    }
}

pub struct RasterRequest<'a> {
    pub face_index: u16,
    pub settings: RasterSettings,
    pub scalars: &'a [char],
    pub covered: &'a BTreeSet<char>,
    pub kerning_pairs: &'a [(char, char)],
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Glyph {
    pub width: u32,
    pub height: u32,
    pub left: i32,
    /// Vertical bearing expressed as the offset of the top edge from the baseline.
    pub top: i32,
    pub advance: i32,
    pub linear_advance_16_16: i32,
    pub grid_advance_26_6: i32,
    pub alpha: Vec<u8>,
}

#[derive(Debug)]
pub struct GlyphBatch {
    glyphs: BTreeMap<char, Glyph>,
    kerning: BTreeMap<(char, char), i32>,
    unsupported: Vec<char>,
    already_covered: Vec<char>,
    samples: u8,
    pub baseline: i32,
    pub line_height: i32,
}

impl GlyphBatch {
    pub fn glyphs(&self) -> &BTreeMap<char, Glyph> {
        &self.glyphs
    }

    pub fn kerning(&self) -> &BTreeMap<(char, char), i32> {
        &self.kerning
    }

    pub fn unsupported(&self) -> &[char] {
        &self.unsupported
    }

    pub fn already_covered(&self) -> &[char] {
        &self.already_covered
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Measure,
    Kerning,
    Rasterize,
    Pack,
    Encode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Progress {
    pub phase: Phase,
    pub completed: usize,
    pub total: usize,
}

fn report(
    update: &mut impl FnMut(Progress) -> ControlFlow<()>,
    phase: Phase,
    completed: usize,
    total: usize,
) -> Result<(), Error> {
    match update(Progress {
        phase,
        completed,
        total,
    }) {
        ControlFlow::Continue(()) => Ok(()),
        ControlFlow::Break(()) => Err(Error::Cancelled),
    }
}

/// Rasterize the Unicode scalars absent from the caller's effective coverage.
/// The caller owns worker scheduling. Return `ControlFlow::Break(())` from a progress
/// callback to cancel before the next unit of work.
pub fn rasterize(
    outline: &[u8],
    request: RasterRequest<'_>,
    mut update: impl FnMut(Progress) -> ControlFlow<()>,
) -> Result<GlyphBatch, Error> {
    let RasterRequest {
        face_index,
        settings,
        scalars,
        covered,
        kerning_pairs,
    } = request;
    settings.validate()?;
    if scalars.len() > MAX_SCALARS {
        return Err(Error::Limit("requested scalars"));
    }
    if kerning_pairs.len() > MAX_PAIRS {
        return Err(Error::Limit("requested kerning pairs"));
    }
    if u32::from(face_index) >= MAX_FACES {
        return Err(Error::Limit("collection face index"));
    }
    let scalars: BTreeSet<_> = scalars.iter().copied().collect();
    let scalar_count = scalars.len();
    report(&mut update, Phase::Measure, 0, scalar_count)?;
    let mut face = Face::selected(outline, face_index)?;
    let (baseline, height) = face.size(settings.metric_x_26_6, settings.raster_y_26_6)?;
    let mut batch = GlyphBatch {
        glyphs: BTreeMap::new(),
        kerning: BTreeMap::new(),
        unsupported: Vec::new(),
        already_covered: Vec::new(),
        samples: settings.samples,
        baseline: settings.advance_rounding.quantize(baseline, 64),
        line_height: settings.advance_rounding.quantize(height, 64),
    };

    let mut metrics = BTreeMap::new();
    for (index, scalar) in scalars.into_iter().enumerate() {
        if covered.contains(&scalar) {
            batch.already_covered.push(scalar);
        } else {
            let glyph = face.index(scalar);
            if glyph == 0 {
                batch.unsupported.push(scalar);
            } else {
                metrics.insert(scalar, (glyph, face.advance(glyph, settings.hinting)?));
            }
        }
        report(&mut update, Phase::Measure, index + 1, scalar_count)?;
    }

    if !matches!(settings.kerning, Kerning::None) {
        let pairs: BTreeSet<_> = kerning_pairs.iter().copied().collect();
        let pair_count = pairs.len();
        for (index, (left, right)) in pairs.into_iter().enumerate() {
            report(&mut update, Phase::Kerning, index, pair_count)?;
            let Some(&(left_index, _)) = metrics.get(&left) else {
                continue;
            };
            let right_index = if let Some((index, _)) = metrics.get(&right) {
                *index
            } else if covered.contains(&right) {
                face.index(right)
            } else {
                continue;
            };
            if right_index == 0 {
                continue;
            }
            let raw = face.kerning(
                left_index,
                right_index,
                matches!(settings.kerning, Kerning::Grid),
            )?;
            let amount = settings.kerning_rounding.quantize(raw, 64);
            if amount != 0 {
                batch.kerning.insert((left, right), amount);
            }
        }
        report(&mut update, Phase::Kerning, pair_count, pair_count)?;
    }

    let samples = i32::from(settings.samples);
    let glyph_count = metrics.len();
    report(&mut update, Phase::Rasterize, 0, glyph_count)?;
    face.size(
        settings.raster_x_26_6 * samples,
        settings.raster_y_26_6 * samples,
    )?;
    let mut mask_bytes = 0;
    for (completed, (scalar, (index, advance))) in metrics.into_iter().enumerate() {
        let mask = face.render(index, settings.hinting, settings.weight_26_6 * samples)?;
        let mut glyph = downsample(mask, samples);
        mask_bytes += glyph.alpha.len();
        if mask_bytes > MAX_MASK_BYTES {
            return Err(Error::Limit("glyph alpha bytes"));
        }
        glyph.top += settings.baseline_shift;
        let (value, divisor) = match settings.advance_source {
            AdvanceSource::Linear => (advance.linear, 65_536),
            AdvanceSource::Grid => (advance.horizontal, 64),
        };
        glyph.advance = settings.advance_rounding.quantize(value, divisor);
        glyph.linear_advance_16_16 = advance.linear;
        glyph.grid_advance_26_6 = advance.horizontal;
        batch.glyphs.insert(scalar, glyph);
        report(&mut update, Phase::Rasterize, completed + 1, glyph_count)?;
    }
    Ok(batch)
}

/// Place the mask on the baseline-aligned sample grid before filtering.
/// Integer box filtering uses two rounded passes, as in the calibrated lab path.
fn downsample(mask: Mask<'_>, samples: i32) -> Glyph {
    if mask.pixels.is_empty() {
        return Glyph::default();
    }
    let left = mask.left.div_euclid(samples);
    let top = mask.top.div_euclid(samples);
    let right = Rounding::Ceil.quantize(mask.left + mask.width, samples);
    let bottom = Rounding::Ceil.quantize(mask.top + mask.height, samples);
    let width = (right - left) as usize;
    let height = (bottom - top) as usize;
    let x_padding = mask.left - left * samples;
    let y_padding = mask.top - top * samples;
    let rounded = |sum| Rounding::Nearest.quantize(sum, samples);
    let mut pixels = Vec::with_capacity(width * height);
    let (mut x_min, mut y_min, mut x_max, mut y_max) = (width, height, 0, 0);
    for y in 0..height {
        for x in 0..width {
            let mut vertical = 0;
            for dy in 0..samples {
                let source_y = y as i32 * samples + dy - y_padding;
                if !(0..mask.height).contains(&source_y) {
                    continue;
                }
                let mut horizontal = 0;
                for dx in 0..samples {
                    let source_x = x as i32 * samples + dx - x_padding;
                    if (0..mask.width).contains(&source_x) {
                        horizontal += i32::from(
                            mask.pixels[source_y as usize * mask.stride + source_x as usize],
                        );
                    }
                }
                vertical += rounded(horizontal);
            }
            let alpha = rounded(vertical) as u8;
            pixels.push(alpha);
            if alpha != 0 {
                x_min = x_min.min(x);
                y_min = y_min.min(y);
                x_max = x_max.max(x + 1);
                y_max = y_max.max(y + 1);
            }
        }
    }
    if x_min == width {
        return Glyph::default();
    }
    let mut alpha = Vec::with_capacity((x_max - x_min) * (y_max - y_min));
    for y in y_min..y_max {
        alpha.extend_from_slice(&pixels[y * width + x_min..y * width + x_max]);
    }
    Glyph {
        alpha,
        left: left + x_min as i32,
        top: top + y_min as i32,
        width: (x_max - x_min) as u32,
        height: (y_max - y_min) as u32,
        ..Glyph::default()
    }
}
