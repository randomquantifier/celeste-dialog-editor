use crate::{
    blocking, font_install,
    project::{FontAssetStamp, Project},
    EditorState, Result,
};
use celeste_dialog_tauri::{
    font_sources::{preset_for_target, FontSources, PresetId},
    fontgen::{
        self, AdvanceSource, BitmapOptions, BitmapTarget, Hinting, Kerning, Progress,
        RasterRequest, RasterSettings, Rounding, StagedBitmap,
    },
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    io::Write,
    ops::ControlFlow,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Response, AppHandle, Manager, State};
#[cfg(not(feature = "functional-test"))]
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;
use uuid::Uuid;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    virtual_path: String,
    face: String,
    logical_size: f32,
    baseline: i32,
    line_height: i32,
}

impl Target {
    fn bitmap(&self) -> BitmapTarget<'_> {
        BitmapTarget {
            virtual_path: &self.virtual_path,
            face: &self.face,
            logical_size: self.logical_size,
            baseline: self.baseline,
            line_height: self.line_height,
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Outline {
    Preset { id: PresetId },
    Local { id: String, face_index: u16 },
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Mode {
    Supplement { target: Target },
    Standalone { name: String, logical_size: f32 },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LanguageStamp {
    filename: String,
    revision: String,
    resource_revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationRequest {
    project: String,
    language: Option<LanguageStamp>,
    assets: Vec<FontAssetStamp>,
    outline: Outline,
    mode: Mode,
    characters: Vec<char>,
    covered: Vec<char>,
    kerning_pairs: Vec<(char, char)>,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GenerationStatus {
    Generating {
        progress: Option<Progress>,
    },
    Completed {
        virtual_path: String,
        pages: Vec<String>,
        generated: usize,
        glyphs: Vec<char>,
        unsupported: Vec<char>,
    },
    Failed {
        message: String,
    },
}

struct Job {
    id: String,
    project: String,
    cancelled: AtomicBool,
    result: Mutex<(GenerationStatus, Option<Arc<CompletedStage>>)>,
    install: Mutex<Option<(String, font_install::Plan)>>,
}

struct CompletedStage {
    bitmap: StagedBitmap,
    assets: Vec<FontAssetStamp>,
    language: Option<LanguageStamp>,
    standalone: bool,
}

impl CompletedStage {
    fn verify(&self, project: &Project, job: &Job) -> Result<()> {
        self.verify_with_pages(project, job, &[])
    }

    fn verify_with_pages(&self, project: &Project, job: &Job, pages: &[String]) -> Result<()> {
        project.verify_font_snapshot(
            &self.assets,
            self.language.as_ref().map(|stamp| {
                (
                    stamp.filename.as_str(),
                    stamp.revision.as_str(),
                    stamp.resource_revision.as_str(),
                )
            }),
            pages,
            || job.cancelled.load(Ordering::Acquire),
        )
    }
}

pub struct GenerationJobs {
    active: Mutex<Option<Arc<Job>>>,
    worker: Arc<Semaphore>,
}

impl Default for GenerationJobs {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            worker: Arc::new(Semaphore::new(1)),
        }
    }
}

impl GenerationJobs {
    fn job(&self, id: &str) -> Option<Arc<Job>> {
        self.active
            .lock()
            .unwrap()
            .as_ref()
            .filter(|job| job.id == id)
            .cloned()
    }

    fn completed(&self, id: &str) -> Result<(Arc<Job>, Arc<CompletedStage>)> {
        let job = self.job(id).ok_or("Font stage expired.")?;
        let stage = job
            .result
            .lock()
            .unwrap()
            .1
            .clone()
            .ok_or("Font stage is unavailable.")?;
        Ok((job, stage))
    }
}

fn custom_settings(size: f32) -> Result<RasterSettings> {
    if !(1.0..=256.0).contains(&size) {
        return Err("Font size must be between 1 and 256.".into());
    }
    let ppem = (size * 64.0).round() as i32;
    Ok(RasterSettings {
        raster_x_26_6: ppem,
        raster_y_26_6: ppem,
        metric_x_26_6: ppem,
        samples: 4,
        hinting: Hinting::None,
        weight_26_6: 0,
        baseline_shift: 0,
        advance_source: AdvanceSource::Linear,
        advance_rounding: Rounding::Nearest,
        kerning: Kerning::Unfitted,
        kerning_rounding: Rounding::Nearest,
    })
}

fn standalone_path(name: &str) -> Result<String> {
    if name.trim() != name
        || name.is_empty()
        || name.len() > 100
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, ',' | '/' | '\\' | ':'))
    {
        return Err("Enter a font name without commas, slashes, or control characters.".into());
    }
    let digest = format!("{:x}", Sha256::digest(name.to_lowercase().as_bytes()));
    Ok(format!("Dialog/Fonts/cde-custom-{}.fnt", &digest[..20]))
}

fn generate(
    project: &Project,
    sources: &FontSources,
    request: GenerationRequest,
    job: &Job,
) -> Result<CompletedStage> {
    let update = |progress| {
        if job.cancelled.load(Ordering::Acquire) {
            return ControlFlow::Break(());
        }
        job.result.lock().unwrap().0 = GenerationStatus::Generating {
            progress: Some(progress),
        };
        ControlFlow::Continue(())
    };
    let size = match &request.mode {
        Mode::Supplement { target } => target.logical_size,
        Mode::Standalone { logical_size, .. } => *logical_size,
    };
    let (bytes, face_index, settings): (Arc<[u8]>, _, _) = match request.outline {
        Outline::Preset { id } => {
            let Mode::Supplement { target } = &request.mode else {
                return Err("Choose a local outline for a new font.".into());
            };
            let target = target.bitmap();
            if preset_for_target(&target) != Some(id) {
                return Err("The preset does not match this bitmap font.".into());
            }
            let (profile, bytes) = sources
                .cached_preset(&target)?
                .ok_or("Download this font before generating.")?;
            (bytes.into(), profile.outline.face.index, profile.raster)
        }
        Outline::Local { id, face_index } => {
            let bytes = sources
                .local_outline(&id)
                .ok_or("Choose the local outline again.")?;
            (bytes, face_index, custom_settings(size)?)
        }
    };
    let batch = fontgen::rasterize(
        &bytes,
        RasterRequest {
            face_index,
            settings,
            scalars: &request.characters,
            covered: &request.covered.into_iter().collect::<BTreeSet<_>>(),
            kerning_pairs: &request.kerning_pairs,
        },
        update,
    )
    .map_err(|error| error.to_string())?;
    let path;
    let target = match &request.mode {
        Mode::Supplement { target } => target.bitmap(),
        Mode::Standalone { name, logical_size } => {
            path = standalone_path(name)?;
            BitmapTarget {
                virtual_path: &path,
                face: name,
                logical_size: *logical_size,
                baseline: batch.baseline,
                line_height: batch.line_height,
            }
        }
    };
    let staged = fontgen::stage_bitmap(target, &batch, BitmapOptions::default(), update)
        .map_err(|error| error.to_string())?;
    job.result.lock().unwrap().0 = GenerationStatus::Generating { progress: None };
    let staged = CompletedStage {
        bitmap: staged,
        assets: request.assets,
        language: request.language,
        standalone: matches!(request.mode, Mode::Standalone { .. }),
    };
    staged.verify(project, job)?;
    Ok(staged)
}

#[tauri::command]
pub async fn read_font_asset(
    state: EditorState<'_>,
    project: String,
    path: String,
) -> Result<Response> {
    let active = state.lock().unwrap().active(&project)?;
    let bytes = blocking(move || active.font_asset(&path)).await?;
    state.lock().unwrap().active(&project)?;
    Ok(Response::new(if let Some(bytes) = bytes {
        let mut frame = format!("{:x}", Sha256::digest(&bytes)).into_bytes();
        frame.extend(bytes);
        frame
    } else {
        Vec::new()
    }))
}

#[tauri::command]
pub fn font_preset_for_target(target: Target) -> Option<PresetId> {
    preset_for_target(&target.bitmap())
}

#[tauri::command]
pub async fn start_font_generation(
    state: EditorState<'_>,
    jobs: State<'_, GenerationJobs>,
    sources: State<'_, Arc<FontSources>>,
    request: GenerationRequest,
) -> Result<String> {
    if request.characters.is_empty()
        || request.characters.len() > fontgen::MAX_SCALARS
        || request.covered.len() > fontgen::MAX_PAIRS
        || request.kerning_pairs.len() > fontgen::MAX_PAIRS
        || request.assets.len() > 4096
    {
        return Err("The font generation request exceeds the supported limits.".into());
    }
    let project = state.lock().unwrap().active(&request.project)?;
    if let Mode::Standalone { name, logical_size } = &request.mode {
        if project.has_font_path(&standalone_path(name)?) {
            return Err("A mounted bitmap font already uses this name.".into());
        }
        custom_settings(*logical_size)?;
    }
    let sources = Arc::clone(&sources);
    let worker = Arc::clone(&jobs.worker);
    let job = Arc::new(Job {
        id: Uuid::new_v4().to_string(),
        project: request.project.clone(),
        cancelled: AtomicBool::new(false),
        result: Mutex::new((GenerationStatus::Generating { progress: None }, None)),
        install: Mutex::new(None),
    });
    let id = job.id.clone();
    if let Some(prior) = jobs.active.lock().unwrap().replace(Arc::clone(&job)) {
        prior.cancelled.store(true, Ordering::Release);
    }
    tauri::async_runtime::spawn(async move {
        let Ok(_permit) = worker.acquire().await else {
            return;
        };
        if job.cancelled.load(Ordering::Acquire) {
            return;
        }
        let work = Arc::clone(&job);
        let result = blocking(move || generate(&project, &sources, request, &work)).await;
        let mut state = job.result.lock().unwrap();
        if job.cancelled.load(Ordering::Acquire) {
            return;
        }
        match result {
            Ok(stage) => {
                state.0 = GenerationStatus::Completed {
                    virtual_path: stage.bitmap.virtual_path.clone(),
                    pages: stage
                        .bitmap
                        .pages
                        .iter()
                        .map(|page| page.name.clone())
                        .collect(),
                    generated: stage.bitmap.generated.len(),
                    glyphs: stage.bitmap.generated.clone(),
                    unsupported: stage.bitmap.unsupported.clone(),
                };
                state.1 = Some(Arc::new(stage));
            }
            Err(message) => state.0 = GenerationStatus::Failed { message },
        }
    });
    Ok(id)
}

#[tauri::command]
pub fn font_generation_status(
    state: EditorState<'_>,
    jobs: State<'_, GenerationJobs>,
    id: String,
) -> Result<Option<GenerationStatus>> {
    let Some(job) = jobs.job(&id) else {
        return Ok(None);
    };
    state.lock().unwrap().active(&job.project)?;
    let result = job.result.lock().unwrap().0.clone();
    Ok(Some(result))
}

#[tauri::command]
pub fn discard_font_generation(jobs: State<'_, GenerationJobs>, id: String) {
    let mut active = jobs.active.lock().unwrap();
    if active.as_ref().is_some_and(|job| job.id == id) {
        active
            .take()
            .unwrap()
            .cancelled
            .store(true, Ordering::Release);
    }
}

#[tauri::command]
pub fn read_staged_font_asset(
    state: EditorState<'_>,
    jobs: State<'_, GenerationJobs>,
    id: String,
    path: String,
) -> Result<Response> {
    let (job, stage) = jobs.completed(&id)?;
    state.lock().unwrap().active(&job.project)?;
    let stage = &stage.bitmap;
    let data = if path == stage.virtual_path {
        stage.descriptor.as_ref().map(|text| text.as_bytes())
    } else {
        let (directory, _) = stage
            .virtual_path
            .rsplit_once('/')
            .ok_or("Invalid staged font path.")?;
        path.rsplit_once('/')
            .filter(|(parent, _)| *parent == directory)
            .and_then(|(_, name)| stage.pages.iter().find(|page| page.name == name))
            .map(|page| page.png.as_slice())
    };
    Ok(Response::new(
        data.ok_or("No such staged font asset.")?.to_vec(),
    ))
}

fn zip_file(
    path: &Path,
    bitmap: &StagedBitmap,
    recheck: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let io_error = |error: std::io::Error| error.to_string();
    let descriptor = bitmap
        .descriptor
        .as_ref()
        .ok_or("Font stage is unavailable.")?;
    let (directory, _) = bitmap
        .virtual_path
        .rsplit_once('/')
        .ok_or("Invalid staged font path.")?;
    let parent = path
        .parent()
        .ok_or("Choose a .zip filename.")?
        .canonicalize()
        .map_err(io_error)?;
    let name = path.file_name().ok_or("Choose a .zip filename.")?;
    let path = parent.join(name);
    if !crate::project::has_extension(name.to_str().unwrap_or_default(), &["zip"]) {
        return Err("Choose a .zip filename.".into());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(io_error)?;
    let mut zip = rawzip::ZipArchiveWriter::new(temporary.as_file_mut());
    let entries = std::iter::once((bitmap.virtual_path.clone(), descriptor.as_bytes())).chain(
        bitmap
            .pages
            .iter()
            .map(|page| (format!("{directory}/{}", page.name), page.png.as_slice())),
    );
    let zip_error = |error: rawzip::Error| error.to_string();
    for (name, bytes) in entries {
        let (mut entry, config) = zip.new_file(name.as_str()).start().map_err(zip_error)?;
        let mut data = config.wrap(&mut entry);
        data.write_all(bytes).map_err(io_error)?;
        let (_, descriptor) = data.finish().map_err(zip_error)?;
        entry.finish(descriptor).map_err(zip_error)?;
    }
    zip.finish().map_err(zip_error)?;
    temporary.as_file().sync_all().map_err(io_error)?;
    recheck()?;
    temporary.persist_noclobber(path).map_err(|failure| {
        if failure.error.kind() == std::io::ErrorKind::AlreadyExists {
            "A file already exists at the ZIP destination. Choose a new filename.".into()
        } else {
            failure.error.to_string()
        }
    })?;
    Ok(())
}

#[tauri::command]
pub async fn export_staged_font_zip(
    app: AppHandle,
    state: EditorState<'_>,
    jobs: State<'_, GenerationJobs>,
    id: String,
) -> Result<bool> {
    let (job, stage) = jobs.completed(&id)?;
    let (project, chinese) = {
        let editor = state.lock().unwrap();
        (editor.active(&job.project)?, editor.chinese())
    };
    blocking(move || {
        let file = zip_destination(&app, chinese)?;
        let Some(file) = file else { return Ok(false) };
        zip_file(&file, &stage.bitmap, || {
            stage.verify(&project, &job)?;
            app.state::<Mutex<crate::Editor>>()
                .lock()
                .unwrap()
                .active(&job.project)?;
            Ok(())
        })?;
        Ok(true)
    })
    .await
}

fn zip_destination(app: &AppHandle, chinese: bool) -> Result<Option<std::path::PathBuf>> {
    #[cfg(feature = "functional-test")]
    {
        let _ = chinese;
        if std::env::var_os("CELESTE_FUNCTIONAL_TEST_FONT_GENERATOR").is_some() {
            return app
                .path()
                .app_local_data_dir()
                .map(|path| Some(path.join("generated-font.zip")))
                .map_err(|err| err.to_string());
        }
        return Ok(None);
    }
    #[cfg(not(feature = "functional-test"))]
    app.dialog()
        .file()
        .set_title(if chinese {
            "导出字体 ZIP"
        } else {
            "Export font ZIP"
        })
        .add_filter("ZIP", &["zip"])
        .set_file_name("celeste-font.zip")
        .blocking_save_file()
        .map(|path| path.into_path().map_err(|error| error.to_string()))
        .transpose()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontInstallReview {
    token: String,
    virtual_path: String,
    extends_existing: bool,
    pages: usize,
}

#[tauri::command]
pub async fn review_font_install(
    state: EditorState<'_>,
    jobs: State<'_, GenerationJobs>,
    id: String,
) -> Result<FontInstallReview> {
    let (job, stage) = jobs.completed(&id)?;
    let project = state.lock().unwrap().active(&job.project)?;
    blocking(move || {
        stage.verify(&project, &job)?;
        let plan = font_install::Plan::prepare(&project, &stage.bitmap, stage.standalone)?;
        let token = Uuid::new_v4().to_string();
        let review = FontInstallReview {
            token: token.clone(),
            virtual_path: stage.bitmap.virtual_path.clone(),
            extends_existing: plan.extends_existing(),
            pages: stage.bitmap.pages.len(),
        };
        *job.install.lock().unwrap() = Some((token, plan));
        Ok(review)
    })
    .await
}

#[tauri::command]
pub async fn install_staged_font(
    app: AppHandle,
    state: EditorState<'_>,
    jobs: State<'_, GenerationJobs>,
    id: String,
    token: String,
) -> Result<()> {
    let (job, stage) = jobs.completed(&id)?;
    let project = state.lock().unwrap().active(&job.project)?;
    let plan = {
        let mut pending = job.install.lock().unwrap();
        if !pending.as_ref().is_some_and(|(issued, _)| *issued == token) {
            return Err("Review the font changes before adding them.".into());
        }
        pending.take().unwrap().1
    };
    let _permit = jobs
        .worker
        .acquire()
        .await
        .map_err(|error| error.to_string())?;
    blocking(move || {
        plan.install(&project, &stage.bitmap, |new_pages| {
            stage.verify_with_pages(&project, &job, new_pages)?;
            app.state::<Mutex<crate::Editor>>()
                .lock()
                .unwrap()
                .active(&job.project)?;
            Ok(())
        })
    })
    .await
}
