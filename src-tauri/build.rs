fn main() {
    let commands = &[
        "preferences",
        "pick_directory",
        "pick_resource",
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
