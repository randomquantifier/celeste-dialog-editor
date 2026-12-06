use crate::{blocking, EditorState, Result};
use celeste_dialog_tauri::{
    filesystem,
    font_sources::{DownloadStatus, FontSources, LocalOutline, PresetId, PresetSummary},
};
use std::sync::Arc;
#[cfg(feature = "functional-test")]
use tauri::Manager;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub async fn font_presets(sources: State<'_, Arc<FontSources>>) -> Result<Vec<PresetSummary>> {
    let sources = Arc::clone(&sources);
    blocking(move || {
        Ok(sources
            .presets()?
            .into_iter()
            .filter(|preset| preset.id.profile().is_some())
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn start_font_download(
    sources: State<'_, Arc<FontSources>>,
    id: PresetId,
) -> Result<DownloadStatus> {
    if cfg!(feature = "functional-test") {
        return Err(
            "Preset downloads are disabled in the disposable functional-test profile.".into(),
        );
    }
    sources.start_download(id)
}

#[tauri::command]
pub fn font_download_status(
    sources: State<'_, Arc<FontSources>>,
    id: PresetId,
) -> Option<DownloadStatus> {
    sources.download_status(id)
}

#[tauri::command]
pub fn cancel_font_download(
    sources: State<'_, Arc<FontSources>>,
    id: PresetId,
) -> Option<DownloadStatus> {
    sources.cancel_download(id)
}

#[tauri::command]
pub async fn pick_font_outline(
    app: AppHandle,
    state: EditorState<'_>,
    sources: State<'_, Arc<FontSources>>,
) -> Result<Option<LocalOutline>> {
    let chinese = state.lock().unwrap().chinese();
    let sources = Arc::clone(&sources);
    #[cfg(feature = "functional-test")]
    let test_root = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    blocking(move || {
        #[cfg(feature = "functional-test")]
        if std::env::var_os("CELESTE_FUNCTIONAL_TEST_FONT_GENERATOR").is_some() {
            let path = test_root.join("font-generator.otc");
            let file = filesystem::open_file(&path).map_err(|error| error.to_string())?;
            return sources
                .select_local("font-generator.otc".into(), file)
                .map(Some);
        }
        let Some(picked) = app
            .dialog()
            .file()
            .set_title(if chinese {
                "选择本地字体"
            } else {
                "Choose a local outline font"
            })
            .add_filter("Outline fonts", &["ttf", "otf", "ttc", "otc"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let picked = picked.into_path().map_err(|error| error.to_string())?;
        let name = picked
            .file_name()
            .ok_or("The selected font has no filename.")?
            .to_string_lossy()
            .into_owned();
        let path = picked.canonicalize().map_err(|error| error.to_string())?;
        #[cfg(feature = "functional-test")]
        if !path.starts_with(&test_root) {
            return Err(
                "The functional test only opens outline files in its disposable profile.".into(),
            );
        }
        let file = filesystem::open_file(&path).map_err(|error| error.to_string())?;
        sources.select_local(name, file).map(Some)
    })
    .await
}
