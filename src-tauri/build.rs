#[path = "native/freetype/build.rs"]
mod freetype;

fn main() {
    freetype::build();
    let commands = &[
        "preferences",
        "pick_directory",
        "pick_resource",
        "font_presets",
        "start_font_download",
        "font_download_status",
        "cancel_font_download",
        "pick_font_outline",
        "read_font_asset",
        "font_preset_for_target",
        "start_font_generation",
        "font_generation_status",
        "discard_font_generation",
        "read_staged_font_asset",
        "export_staged_font_zip",
        "review_font_install",
        "install_staged_font",
        "open_project",
        "read_language",
        "read_asset",
        "save_language",
        "set_preferences",
        "set_dirty",
        "confirm_discard",
        "sync_file_menu",
    ];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("failed to configure Tauri build");
}
