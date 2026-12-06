use super::{Error, FaceInfo, Hinting, OutlineFormat, MAX_OUTLINE_BYTES};
use std::{
    ffi::{c_char, c_void, CStr},
    marker::PhantomData,
    ptr, slice,
};

#[repr(C)]
#[derive(Default)]
struct RawFaceInfo {
    family: *const c_char,
    style: *const c_char,
    format: *const c_char,
    version: *const u8,
    version_len: u32,
    face_count: u32,
}

#[repr(C)]
#[derive(Default)]
pub(super) struct Advance {
    pub horizontal: i32,
    pub linear: i32,
}

#[repr(C)]
#[derive(Default)]
struct RawMask {
    pixels: *const u8,
    width: u32,
    height: u32,
    stride: u32,
    left: i32,
    top: i32,
}

extern "C" {
    fn cde_ft_open(data: *const u8, len: u32, index: i32, font: *mut *mut c_void) -> i32;
    fn cde_ft_close(font: *mut c_void);
    fn cde_ft_info(font: *const c_void, info: *mut RawFaceInfo);
    fn cde_ft_size(font: *mut c_void, x: i32, y: i32, ascent: *mut i32, height: *mut i32) -> i32;
    fn cde_ft_index(font: *const c_void, scalar: u32) -> u32;
    fn cde_ft_advance(font: *mut c_void, glyph: u32, hint: u8, advance: *mut Advance) -> i32;
    fn cde_ft_kerning(font: *mut c_void, left: u32, right: u32, grid: u8, amount: *mut i32) -> i32;
    fn cde_ft_render(
        font: *mut c_void,
        glyph: u32,
        hint: u8,
        weight: i32,
        mask: *mut RawMask,
    ) -> i32;
}

fn check(code: i32, operation: &'static str) -> Result<(), Error> {
    match code {
        0 => Ok(()),
        -1 => Err(Error::UnsupportedOutline),
        -2 => Err(Error::Invalid("unsupported FreeType bitmap")),
        -3 => Err(Error::Limit("native glyph dimensions or metrics")),
        _ => Err(Error::Native { operation, code }),
    }
}

/// Owns one FreeType library and face. The outline stays alive until the native face is closed.
/// The raw handle also keeps this type from being shared or moved between workers.
pub(super) struct Face<'a> {
    handle: *mut c_void,
    outline: PhantomData<&'a [u8]>,
}

pub(super) struct Mask<'a> {
    pub pixels: &'a [u8],
    pub width: i32,
    pub height: i32,
    pub stride: usize,
    pub left: i32,
    pub top: i32,
}

impl<'a> Face<'a> {
    fn open(data: &'a [u8], index: i32) -> Result<Self, Error> {
        if data.is_empty() {
            return Err(Error::Invalid("empty outline"));
        }
        if data.len() > MAX_OUTLINE_BYTES {
            return Err(Error::Limit("outline bytes"));
        }
        if !matches!(
            data.get(..4),
            Some(b"\0\x01\0\0" | b"OTTO" | b"ttcf" | b"true")
        ) {
            return Err(Error::UnsupportedOutline);
        }
        let mut handle = ptr::null_mut();
        // The bridge keeps a borrowed reference to the outline. The Face lifetime enforces it.
        check(
            unsafe { cde_ft_open(data.as_ptr(), data.len() as u32, index, &mut handle) },
            "open face",
        )?;
        Ok(Self {
            handle,
            outline: PhantomData,
        })
    }

    pub fn count(data: &'a [u8]) -> Result<u32, Error> {
        Ok(Self::open(data, -1)?.info().face_count)
    }

    pub fn selected(data: &'a [u8], index: u16) -> Result<Self, Error> {
        Self::open(data, index.into())
    }

    fn info(&self) -> RawFaceInfo {
        let mut info = RawFaceInfo::default();
        // All pointers returned in info remain valid for the lifetime of this native face.
        unsafe { cde_ft_info(self.handle, &mut info) };
        info
    }

    pub fn description(&self, index: u16) -> Result<FaceInfo, Error> {
        fn string(value: *const c_char) -> String {
            if value.is_null() {
                String::new()
            } else {
                // FreeType supplies a NUL-terminated name owned by the face.
                unsafe { CStr::from_ptr(value) }
                    .to_string_lossy()
                    .into_owned()
            }
        }

        let raw = self.info();
        let format = match string(raw.format).as_str() {
            "TrueType" => OutlineFormat::TrueType,
            "CFF" => OutlineFormat::Cff,
            _ => return Err(Error::UnsupportedOutline),
        };
        let version = if raw.version.is_null() || !raw.version_len.is_multiple_of(2) {
            None
        } else {
            // The bridge selects a bounded, big-endian UTF-16 SFNT name record.
            let bytes = unsafe { slice::from_raw_parts(raw.version, raw.version_len as usize) };
            let units: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|b| u16::from_be_bytes([b[0], b[1]]))
                .collect();
            Some(String::from_utf16_lossy(&units))
        };
        Ok(FaceInfo {
            index,
            family: string(raw.family),
            style: string(raw.style),
            format,
            version,
        })
    }

    pub fn size(&mut self, x: i32, y: i32) -> Result<(i32, i32), Error> {
        let (mut ascent, mut height) = (0, 0);
        check(
            unsafe { cde_ft_size(self.handle, x, y, &mut ascent, &mut height) },
            "set size",
        )?;
        Ok((ascent, height))
    }

    pub fn index(&self, scalar: char) -> u32 {
        unsafe { cde_ft_index(self.handle, scalar as u32) }
    }

    pub fn advance(&mut self, glyph: u32, hint: Hinting) -> Result<Advance, Error> {
        let mut advance = Advance::default();
        check(
            unsafe { cde_ft_advance(self.handle, glyph, hint as u8, &mut advance) },
            "load advance",
        )?;
        Ok(advance)
    }

    pub fn kerning(&mut self, left: u32, right: u32, grid: bool) -> Result<i32, Error> {
        let mut amount = 0;
        check(
            unsafe { cde_ft_kerning(self.handle, left, right, u8::from(grid), &mut amount) },
            "load kerning",
        )?;
        Ok(amount)
    }

    pub fn render(&mut self, glyph: u32, hint: Hinting, weight: i32) -> Result<Mask<'_>, Error> {
        let mut raw = RawMask::default();
        check(
            unsafe { cde_ft_render(self.handle, glyph, hint as u8, weight, &mut raw) },
            "render glyph",
        )?;
        let pixels = if raw.pixels.is_null() {
            &[]
        } else {
            // The bridge verifies a bounded, top-down grayscale bitmap with adequate stride.
            // Its bytes are invalidated by the next mutable access to this face.
            let bytes = raw.stride as usize * (raw.height as usize - 1) + raw.width as usize;
            unsafe { slice::from_raw_parts(raw.pixels, bytes) }
        };
        Ok(Mask {
            pixels,
            width: raw.width as i32,
            height: raw.height as i32,
            stride: raw.stride as usize,
            left: raw.left,
            top: raw.top,
        })
    }
}

impl Drop for Face<'_> {
    fn drop(&mut self) {
        unsafe { cde_ft_close(self.handle) };
    }
}
