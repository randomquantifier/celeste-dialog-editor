use super::*;
use sha2::{Digest, Sha256};
use std::{cell::Cell, io::Cursor};

fn keep_running(_: Progress) -> ControlFlow<()> {
    ControlFlow::Continue(())
}

const TTF: &[u8] = include_bytes!("../../tests/fixtures/fontgen/fixture.ttf");
const OTF: &[u8] = include_bytes!("../../tests/fixtures/fontgen/fixture.otf");
const TTC: &[u8] = include_bytes!("../../tests/fixtures/fontgen/fixture.ttc");
const OTC: &[u8] = include_bytes!("../../tests/fixtures/fontgen/fixture.otc");

fn settings() -> RasterSettings {
    RasterSettings {
        raster_x_26_6: 55 * 64,
        raster_y_26_6: 56 * 64,
        metric_x_26_6: 56 * 64,
        samples: 4,
        hinting: Hinting::Light,
        weight_26_6: 0,
        baseline_shift: 0,
        advance_source: AdvanceSource::Linear,
        advance_rounding: Rounding::Floor,
        kerning: Kerning::Unfitted,
        kerning_rounding: Rounding::Truncate,
    }
}

fn request<'a>(
    face_index: u16,
    scalars: &'a [char],
    covered: &'a BTreeSet<char>,
) -> RasterRequest<'a> {
    RasterRequest {
        face_index,
        settings: settings(),
        scalars,
        covered,
        kerning_pairs: &[('A', 'V'), ('V', 'A'), ('T', 'o')],
    }
}

fn target() -> BitmapTarget<'static> {
    BitmapTarget {
        virtual_path: "Dialog/Fonts/native-fixture.fnt",
        face: "Stage & \"Fixture\"",
        logical_size: 64.5,
        baseline: 51,
        line_height: 64,
    }
}

#[test]
fn inspects_and_renders_each_outline_and_collection_face() {
    let covered = BTreeSet::new();
    for (outline, format, count) in [
        (TTF, OutlineFormat::TrueType, 1),
        (OTF, OutlineFormat::Cff, 1),
        (TTC, OutlineFormat::TrueType, 2),
        (OTC, OutlineFormat::Cff, 2),
    ] {
        let faces = inspect_faces(outline).unwrap();
        assert_eq!(faces.len(), count);
        for (index, info) in faces.into_iter().enumerate() {
            assert_eq!(info.index as usize, index);
            assert_eq!(info.format, format);
            assert_eq!(
                info.family,
                if index == 0 {
                    "Celeste Lab"
                } else {
                    "Celeste Lab Alternate"
                }
            );
            assert_eq!(info.style, "Regular");
            assert_eq!(info.version.as_deref(), Some("Version 1.0"));
            let batch = rasterize(
                outline,
                request(info.index, &['𠀀', '🙂', '\u{10fffd}'], &covered),
                keep_running,
            )
            .unwrap();
            assert!(!batch.glyphs()[&'🙂'].alpha.is_empty());
            if index == 0 {
                assert!(!batch.glyphs()[&'𠀀'].alpha.is_empty());
                assert_eq!(batch.unsupported(), &['\u{10fffd}']);
            } else {
                assert_eq!(batch.unsupported(), &['𠀀', '\u{10fffd}']);
            }
        }
        assert!(rasterize(
            outline,
            request(count as u16, &['A'], &covered),
            keep_running
        )
        .is_err());
    }
}

#[test]
fn matches_lab_alpha_and_fixed_point_metrics() {
    let covered = BTreeSet::new();
    let scalars: Vec<_> = " AVTojgÁéWQbfm𠀀🙂\u{10fffd}".chars().collect();
    let batch = rasterize(TTF, request(0, &scalars, &covered), keep_running).unwrap();
    assert_eq!((batch.baseline, batch.line_height), (50, 68));
    assert_eq!(
        batch.kerning(),
        &BTreeMap::from([(('A', 'V'), -7), (('T', 'o'), -8), (('V', 'A'), -6)])
    );
    // Taken from the controlled 4A probe using the same pinned source and fixture.
    for (scalar, metrics, hash) in [
        (
            'A',
            (36, 41, 1, -41, 39, 2_561_671, 2496),
            "bf2a190b821419dbf467edb701a53b3ea579167afe94d6d415d50d57367557ff",
        ),
        (
            'j',
            (15, 56, -3, -41, 17, 1_119_355, 1088),
            "69f3791111f4603182734ad37cfafda7f2bab5bd8c2be95120f0a0f7fb7884e0",
        ),
        (
            'W',
            (41, 41, 1, -41, 44, 2_899_312, 2816),
            "24775669330530b0b4b59d5d0b27e299311c07383c6c4822c8e472b1b3fdfecb",
        ),
        (
            '𠀀',
            (39, 38, 2, -40, 45, 2_972_713, 2880),
            "a2f1efeea72952e4631fdba6730706b4fc5568055daa6d251324900d98d9811b",
        ),
    ] {
        let g = &batch.glyphs()[&scalar];
        assert_eq!(
            (
                g.width,
                g.height,
                g.left,
                g.top,
                g.advance,
                g.linear_advance_16_16,
                g.grid_advance_26_6
            ),
            metrics,
            "{scalar}"
        );
        assert_eq!(format!("{:x}", Sha256::digest(&g.alpha)), hash, "{scalar}");
    }
    let space = &batch.glyphs()[&' '];
    assert!(space.alpha.is_empty());
    assert_eq!(space.advance, 19);
}

#[test]
fn stages_only_new_glyphs_and_packs_deterministic_rgba_pages() {
    let covered = BTreeSet::from(['V']);
    let scalars: Vec<_> = "AVTojgÁéWQbfm𠀀🙂 A\u{10fffd}".chars().collect();
    let batch = rasterize(TTF, request(0, &scalars, &covered), keep_running).unwrap();
    assert_eq!(batch.kerning().get(&('A', 'V')), Some(&-7));
    assert!(!batch.kerning().contains_key(&('V', 'A')));
    let options = BitmapOptions {
        page_size: 96,
        padding: 1,
        spacing: 1,
    };
    let mut progress = Vec::new();
    let staged = stage_bitmap(target(), &batch, options, |status| {
        progress.push(status);
        ControlFlow::Continue(())
    })
    .unwrap();
    assert_eq!(progress.first().unwrap().phase, Phase::Pack);
    assert_eq!(
        progress.last().unwrap(),
        &Progress {
            phase: Phase::Encode,
            completed: staged.pages.len(),
            total: staged.pages.len()
        }
    );
    let reordered: Vec<_> = scalars.iter().rev().copied().collect();
    let repeated = rasterize(TTF, request(0, &reordered, &covered), keep_running).unwrap();
    assert_eq!(
        staged,
        stage_bitmap(target(), &repeated, options, keep_running).unwrap()
    );
    let descriptor = staged.descriptor.as_deref().unwrap();
    assert_eq!(staged.virtual_path, target().virtual_path);
    assert!(descriptor.contains("face=\"Stage &amp; &quot;Fixture&quot;\" size=\"64.5\""));
    assert!(descriptor.contains("lineHeight=\"64\" base=\"51\""));
    assert!(descriptor.contains("<char id=\"131072\""));
    assert!(!descriptor.contains("<char id=\"86\""));
    assert!(!descriptor.contains("<char id=\"1114109\""));
    assert_eq!(staged.already_covered, ['V']);
    assert_eq!(staged.unsupported, ['\u{10fffd}']);
    assert!(staged.pages.len() > 1);
    assert_eq!(
        staged.pages[0].name,
        "cde-font-92492952800525a6bbab0e57_00.png"
    );

    for page in &staged.pages {
        assert!(descriptor.contains(&page.name));
        let mut png = png::Decoder::new(Cursor::new(&page.png))
            .read_info()
            .unwrap();
        let mut bytes = vec![0; png.output_buffer_size().unwrap()];
        let info = png.next_frame(&mut bytes).unwrap();
        assert_eq!(
            (info.width, info.height, info.color_type),
            (96, 96, png::ColorType::Rgba)
        );
        assert!(bytes.chunks_exact(4).all(|pixel| pixel[..3] == [255; 3]));
        assert!(bytes.chunks_exact(4).any(|pixel| pixel[3] != 0));
    }
    let other = rasterize(TTF, request(0, &['🙂'], &covered), keep_running).unwrap();
    let other = stage_bitmap(target(), &other, options, keep_running).unwrap();
    assert!(staged
        .pages
        .iter()
        .all(|a| other.pages.iter().all(|b| a.name != b.name)));
}

#[test]
fn validates_limits_and_leaves_cancelled_or_empty_results_unpublished() {
    let covered = BTreeSet::from(['A']);
    let empty = rasterize(
        TTF,
        request(0, &['A', '\u{10fffd}'], &covered),
        keep_running,
    )
    .unwrap();
    let staged = stage_bitmap(target(), &empty, BitmapOptions::default(), keep_running).unwrap();
    assert!(staged.descriptor.is_none());
    assert!(staged.pages.is_empty());
    assert_eq!(staged.already_covered, ['A']);
    assert_eq!(staged.unsupported, ['\u{10fffd}']);
    assert!(inspect_faces(b"broken outline").is_err());
    assert!(matches!(
        rasterize(
            TTF,
            request(0, &vec!['A'; MAX_SCALARS + 1], &covered),
            keep_running
        ),
        Err(Error::Limit(_))
    ));
    let mut over_pairs = request(0, &['A'], &covered);
    let pairs = vec![('A', 'V'); MAX_PAIRS + 1];
    over_pairs.kerning_pairs = &pairs;
    assert!(matches!(
        rasterize(TTF, over_pairs, keep_running),
        Err(Error::Limit(_))
    ));
    let checks = Cell::new(0);
    let cancelled = |_| {
        checks.set(checks.get() + 1);
        if checks.get() > 2 {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
    };
    assert!(matches!(
        rasterize(TTF, request(0, &['A', 'V', 'T'], &covered), cancelled),
        Err(Error::Cancelled)
    ));

    let batch = rasterize(TTF, request(0, &['V', '🙂'], &covered), keep_running).unwrap();
    assert!(matches!(
        stage_bitmap(
            target(),
            &batch,
            BitmapOptions {
                page_size: 16,
                ..BitmapOptions::default()
            },
            keep_running
        ),
        Err(Error::Limit(_))
    ));
    checks.set(0);
    assert!(matches!(
        stage_bitmap(target(), &batch, BitmapOptions::default(), cancelled),
        Err(Error::Cancelled)
    ));
    for path in [
        "../font.fnt",
        "Dialog/../font.fnt",
        "Dialog/Fonts\\font.fnt",
        "Dialog/Fonts/font.png",
    ] {
        let bad = BitmapTarget {
            virtual_path: path,
            ..target()
        };
        assert!(matches!(
            stage_bitmap(bad, &batch, BitmapOptions::default(), keep_running),
            Err(Error::Invalid(_))
        ));
    }
}
