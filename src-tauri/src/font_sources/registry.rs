use crate::fontgen::{
    AdvanceSource, BitmapTarget, Hinting, Kerning, OutlineFormat, RasterSettings, Rounding,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum PresetId {
    Japanese,
    Korean,
    SimplifiedChinese,
    Russian,
    Other,
}

pub struct FaceIdentity {
    pub index: u16,
    pub family: &'static str,
    pub style: &'static str,
    pub version_name: &'static str,
    pub format: OutlineFormat,
}

pub struct OutlinePin {
    pub version: &'static str,
    pub url: &'static str,
    pub filename: &'static str,
    pub bytes: usize,
    pub sha256: &'static str,
    pub face: FaceIdentity,
    pub license: &'static str,
    pub license_url: &'static str,
    pub license_notice: &'static str,
    pub copyright: &'static str,
}

pub struct Profile {
    pub outline: OutlinePin,
    pub target: BitmapTarget<'static>,
    pub raster: RasterSettings,
}

#[derive(Clone, Copy)]
pub enum Availability {
    Accepted(&'static Profile),
    Unverified,
    LicensingUnavailable,
}

pub struct Preset {
    pub id: PresetId,
    pub label: &'static str,
    pub family: &'static str,
    pub availability: Availability,
}

impl PresetId {
    pub fn profile(self) -> Option<&'static Profile> {
        PRESETS.iter().find_map(|preset| {
            let Availability::Accepted(profile) = preset.availability else {
                return None;
            };
            (preset.id == self).then_some(profile)
        })
    }
}

/// Match the effective layout bucket and its resolved virtual descriptor.
/// Language codes and arbitrary faces with a similar name cannot select a profile.
pub fn preset_for_target(target: &BitmapTarget<'_>) -> Option<PresetId> {
    PRESETS.iter().find_map(|preset| {
        let Availability::Accepted(profile) = preset.availability else {
            return None;
        };
        let accepted = &profile.target;
        (target.virtual_path == accepted.virtual_path
            && target.face == accepted.face
            && target.logical_size == accepted.logical_size
            && target.baseline == accepted.baseline
            && target.line_height == accepted.line_height)
            .then_some(preset.id)
    })
}

pub const PRESETS: [Preset; 5] = [
    Preset {
        id: PresetId::Japanese,
        label: "Japanese",
        family: "Noto Sans CJK JP Medium",
        availability: Availability::Accepted(&JAPANESE),
    },
    Preset {
        id: PresetId::Korean,
        label: "Korean",
        family: "Noto Sans CJK KR Medium",
        availability: Availability::Accepted(&KOREAN),
    },
    Preset {
        id: PresetId::SimplifiedChinese,
        label: "Simplified Chinese",
        family: "Noto Sans CJK SC Medium",
        availability: Availability::Accepted(&CHINESE),
    },
    Preset {
        id: PresetId::Russian,
        label: "Russian",
        family: "Noto Sans Medium",
        availability: Availability::Accepted(&RUSSIAN),
    },
    Preset {
        id: PresetId::Other,
        label: "Other",
        family: "Renogare",
        availability: Availability::LicensingUnavailable,
    },
];

// The accepted Noto releases supply byte-identical OFL text. The original
// copyright and immutable license URL are recorded separately for each outline.
const NOTO_OFL: &str = include_str!("Noto-CJK-1.004-OFL.txt");
const CJK_2_004_VERSION: &str = "Version 2.004;hotconv 1.0.118;makeotfexe 2.5.65603";
const CJK_2_004_LICENSE_URL: &str =
    "https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/LICENSE";
const CJK_2_004_COPYRIGHT: &str = "© 2014-2021 Adobe (http://www.adobe.com/).";

const JAPANESE: Profile = Profile {
    outline: OutlinePin {
        version: "2.004",
        url: "https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/OTF/Japanese/NotoSansCJKjp-Medium.otf",
        filename: "NotoSansCJKjp-Medium.otf",
        bytes: 16_554_004,
        sha256: "dd523e580e3413c480b2d701bf64e534c20f8419e3cfb6a44c2bdcd8d2a6c052",
        face: FaceIdentity {
            index: 0,
            family: "Noto Sans CJK JP",
            style: "Medium",
            version_name: CJK_2_004_VERSION,
            format: OutlineFormat::Cff,
        },
        license: "OFL-1.1",
        license_url: CJK_2_004_LICENSE_URL,
        license_notice: NOTO_OFL,
        copyright: CJK_2_004_COPYRIGHT,
    },
    target: BitmapTarget {
        virtual_path: "Dialog/Fonts/japanese.fnt",
        face: "Noto Sans CJK JP Medium",
        logical_size: 64.0,
        baseline: 51,
        line_height: 64,
    },
    raster: RasterSettings {
        raster_x_26_6: 42 * 64,
        raster_y_26_6: 43 * 64,
        metric_x_26_6: 42 * 64,
        samples: 4,
        hinting: Hinting::None,
        weight_26_6: 0,
        baseline_shift: -1,
        advance_source: AdvanceSource::Linear,
        advance_rounding: Rounding::Ceil,
        kerning: Kerning::None,
        kerning_rounding: Rounding::Nearest,
    },
};

const KOREAN: Profile = Profile {
    outline: OutlinePin {
        version: "2.004",
        url: "https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/OTF/Korean/NotoSansCJKkr-Medium.otf",
        filename: "NotoSansCJKkr-Medium.otf",
        bytes: 16_519_380,
        sha256: "15c12166634936c31307b91bd049d95b4ba30c248e8c389b5388f75ae8ba90d6",
        face: FaceIdentity {
            index: 0,
            family: "Noto Sans CJK KR",
            style: "Medium",
            version_name: CJK_2_004_VERSION,
            format: OutlineFormat::Cff,
        },
        license: "OFL-1.1",
        license_url: CJK_2_004_LICENSE_URL,
        license_notice: NOTO_OFL,
        copyright: CJK_2_004_COPYRIGHT,
    },
    target: BitmapTarget {
        virtual_path: "Dialog/Fonts/korean.fnt",
        face: "Noto Sans CJK KR Medium",
        logical_size: 64.0,
        baseline: 51,
        line_height: 64,
    },
    raster: RasterSettings {
        raster_x_26_6: 42 * 64,
        raster_y_26_6: 43 * 64,
        metric_x_26_6: 42 * 64,
        samples: 4,
        hinting: Hinting::Light,
        weight_26_6: 0,
        baseline_shift: -1,
        advance_source: AdvanceSource::Linear,
        advance_rounding: Rounding::Ceil,
        kerning: Kerning::None,
        kerning_rounding: Rounding::Nearest,
    },
};

const CHINESE: Profile = Profile {
    outline: OutlinePin {
        version: "1.004",
        url: "https://raw.githubusercontent.com/notofonts/noto-cjk/f36eda03dfa5582a6d49abbfb5c83d0209584158/NotoSansCJKsc-Medium.otf",
        filename: "NotoSansCJKsc-Medium.otf",
        bytes: 16_489_616,
        sha256: "0d01ee04b015315b457dfacdd3442e305d5bb183a9f355c0afda501f6fef39c6",
        face: FaceIdentity {
            index: 0,
            family: "Noto Sans CJK SC",
            style: "Medium",
            version_name: "Version 1.004;PS 1.004;hotconv 1.0.82;makeotf.lib2.5.63406",
            format: OutlineFormat::Cff,
        },
        license: "OFL-1.1",
        license_url: "https://raw.githubusercontent.com/notofonts/noto-cjk/f36eda03dfa5582a6d49abbfb5c83d0209584158/LICENSE",
        license_notice: NOTO_OFL,
        copyright: "Copyright © 2014, 2015 Adobe Systems Incorporated (http://www.adobe.com/).",
    },
    target: BitmapTarget {
        virtual_path: "Dialog/Fonts/chinese.fnt",
        face: "Noto Sans CJK SC Medium",
        logical_size: 64.0,
        baseline: 51,
        line_height: 64,
    },
    raster: RasterSettings {
        raster_x_26_6: 43 * 64,
        raster_y_26_6: 44 * 64,
        metric_x_26_6: 42 * 64,
        samples: 4,
        hinting: Hinting::None,
        weight_26_6: 0,
        baseline_shift: 0,
        advance_source: AdvanceSource::Linear,
        advance_rounding: Rounding::Ceil,
        kerning: Kerning::Unfitted,
        kerning_rounding: Rounding::Nearest,
    },
};

const RUSSIAN: Profile = Profile {
    outline: OutlinePin {
        version: "2.000",
        url: "https://raw.githubusercontent.com/notofonts/noto-fonts/8ef14e6c606a7a0ef3943b9ca01fd49445620d79/hinted/NotoSans-Medium.ttf",
        filename: "NotoSans-Medium.ttf",
        bytes: 452_608,
        sha256: "c801b8d2522fb554678f17f4597158b1af3f9be3abd6ce35d5a3112a81e2bf39",
        face: FaceIdentity {
            index: 0,
            family: "Noto Sans",
            style: "Medium",
            version_name: "Version 2.000;GOOG;noto-source:20170915:90ef993387c0; ttfautohint (v1.7)",
            format: OutlineFormat::TrueType,
        },
        license: "OFL-1.1",
        license_url: "https://raw.githubusercontent.com/notofonts/noto-fonts/8ef14e6c606a7a0ef3943b9ca01fd49445620d79/LICENSE",
        license_notice: NOTO_OFL,
        copyright: "Copyright 2015 Google Inc. All Rights Reserved.",
    },
    target: BitmapTarget {
        virtual_path: "Dialog/Fonts/russian.fnt",
        face: "Noto Sans Med",
        logical_size: 64.0,
        baseline: 51,
        line_height: 64,
    },
    raster: RasterSettings {
        raster_x_26_6: 46 * 64,
        raster_y_26_6: 49 * 64,
        metric_x_26_6: 47 * 64,
        samples: 1,
        hinting: Hinting::Native,
        weight_26_6: 0,
        baseline_shift: 0,
        advance_source: AdvanceSource::Linear,
        advance_rounding: Rounding::Floor,
        kerning: Kerning::Unfitted,
        kerning_rounding: Rounding::Nearest,
    },
};
