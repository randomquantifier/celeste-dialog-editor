use celeste_dialog_tauri::font_sources::FontSources;
use celeste_dialog_tauri::fontgen::{
    inspect_faces, rasterize, stage_bitmap, AdvanceSource, BitmapOptions, BitmapTarget, Hinting,
    Kerning, RasterRequest, RasterSettings, Rounding,
};
use std::{collections::BTreeSet, env, fs, io::Write, ops::ControlFlow, path::Path};

fn rounding(rule: &str) -> Rounding {
    match rule {
        "nearest" => Rounding::Nearest,
        "floor" => Rounding::Floor,
        "ceil" => Rounding::Ceil,
        "truncate" => Rounding::Truncate,
        _ => panic!("unknown rounding rule"),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    let number = |index: usize| args[index].parse::<i32>().unwrap();
    let outline = fs::read(&args[0])?;
    let face = inspect_faces(&outline)?.into_iter().next().ok_or("no outline face")?;
    println!("{face:?}");
    let settings = RasterSettings {
        raster_x_26_6: number(2), raster_y_26_6: number(3), metric_x_26_6: number(4),
        samples: number(5) as u8, weight_26_6: number(7), baseline_shift: number(8),
        hinting: match args[6].as_str() {
            "none" => Hinting::None, "native" => Hinting::Native,
            "auto" => Hinting::Auto, "light" => Hinting::Light, _ => panic!("unknown hinting"),
        },
        advance_source: if args[9] == "linear" { AdvanceSource::Linear } else { AdvanceSource::Grid },
        advance_rounding: rounding(&args[10]),
        kerning: match args[11].as_str() {
            "none" => Kerning::None, "unfitted" => Kerning::Unfitted,
            "grid" => Kerning::Grid, _ => panic!("unknown kerning"),
        },
        kerning_rounding: rounding(&args[12]),
    };
    let target = BitmapTarget {virtual_path: &args[13], face: &args[14],
        logical_size: number(15) as f32, baseline: number(16), line_height: number(18)};
    let (outline, settings) = if let Some(cache) = args.get(19) {
        let (profile, cached) = FontSources::new(cache.into()).cached_preset(&target)?
            .ok_or("the registered font isn't available in the disposable cache")?;
        assert_eq!(cached, outline);
        println!("Verified registry and cached source: {} {}", profile.outline.version, profile.outline.sha256);
        (cached, profile.raster)
    } else {
        (outline, settings)
    };
    let points: Vec<_> = args[17].chars().collect();
    let pairs: Vec<_> = points.iter().flat_map(|left| points.iter().map(move |right| (*left,*right))).collect();
    let batch = rasterize(&outline, RasterRequest {
        face_index: face.index, settings, scalars: &points,
        covered: &BTreeSet::new(), kerning_pairs: &pairs,
    }, |_| ControlFlow::Continue(()))?;
    assert!(batch.unsupported().is_empty());
    assert_eq!(batch.glyphs().len(), points.len());
    let root = Path::new(&args[1]);
    fs::create_dir_all(root)?;
    let mut stream = fs::File::create(root.join("glyph-stream.bin"))?;
    for (&point, glyph) in batch.glyphs() {
        for number in [point as i32,glyph.width as i32,glyph.height as i32,glyph.left,glyph.top,
                       glyph.advance,glyph.linear_advance_16_16,glyph.grid_advance_26_6] {
            stream.write_all(&number.to_le_bytes())?;
        }
        stream.write_all(&glyph.alpha)?;
    }
    let stage = stage_bitmap(target, &batch, BitmapOptions::default(), |_| ControlFlow::Continue(()))?;
    let output = root.join(&stage.virtual_path);
    fs::create_dir_all(output.parent().unwrap())?;
    fs::write(&output, stage.descriptor.ok_or("empty stage")?)?;
    for page in &stage.pages { fs::write(output.with_file_name(&page.name), &page.png)?; }
    println!("Native baseline {}, line height {}, staged glyphs {}, pages {}, kerning pairs {}",
             batch.baseline,batch.line_height,stage.generated.len(),stage.pages.len(),batch.kerning().len());
    Ok(())
}
