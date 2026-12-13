mod everest;
mod font_commands;
mod font_generation;
mod font_install;
#[cfg(feature = "functional-test")]
mod functional_test;
#[cfg(target_os = "macos")]
mod mac_quit;
mod packs;
mod project;

use celeste_dialog_tauri::{filesystem, font_sources::FontSources};
use project::{Paths, Project, ProjectInfo, SAVE_LIMIT};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

type Result<T> = std::result::Result<T, String>;
const DEFAULT_UI_SCALE: u64 = 100;
const UI_SCALES: [u64; 8] = [75, 90, 100, 110, 125, 150, 175, 200];
#[cfg(target_os = "macos")]
const FILE_MENU_ID: &str = "editor-file";

fn valid_ui_scale(value: &Value) -> Option<u64> {
    value.as_u64().filter(|scale| UI_SCALES.contains(scale))
}

fn load_ui_scale<'de, D: Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<u64>, D::Error> {
    Value::deserialize(input).map(|value| valid_ui_scale(&value))
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Preferences {
    recent: Vec<Paths>,
    content_path: Option<PathBuf>,
    context: Value,
    shortcuts: Option<Value>,
    shortcut_version: Option<u32>,
    appearance: Option<Value>,
    appearance_version: Option<u32>,
    ui_language: Option<String>,
    #[serde(
        deserialize_with = "load_ui_scale",
        skip_serializing_if = "Option::is_none"
    )]
    ui_scale: Option<u64>,
}

struct Editor {
    file: PathBuf,
    prefs: Preferences,
    content_grants: HashSet<PathBuf>,
    mod_grants: HashSet<PathBuf>,
    resource_grants: HashSet<PathBuf>,
    project: Option<Arc<Project>>,
    open_request: u64,
    confirming: bool,
}

type EditorState<'a> = State<'a, Mutex<Editor>>;

fn names(value: &Value) -> Value {
    let mut result = serde_json::Map::new();
    for key in ["playerName", "theoSisterName", "theoSisterAlternateName"] {
        if let Some(name) = value[key]
            .as_str()
            .filter(|name| name.encode_utf16().count() <= 200)
        {
            result.insert(key.into(), json!(name));
        }
    }
    Value::Object(result)
}

impl Editor {
    fn load(file: PathBuf) -> Self {
        let mut prefs: Preferences = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        prefs.context = names(&prefs.context);
        prefs.recent.truncate(8);
        let content_grants = prefs
            .recent
            .iter()
            .map(|item| item.content.clone())
            .chain(prefs.content_path.clone())
            .collect();
        let mod_grants = prefs
            .recent
            .iter()
            .map(|item| item.editable.clone())
            .collect();
        let resource_grants = prefs
            .recent
            .iter()
            .flat_map(|p| p.extras.iter().cloned())
            .collect();
        Self {
            file,
            prefs,
            content_grants,
            mod_grants,
            resource_grants,
            project: None,
            open_request: 0,
            confirming: false,
        }
    }

    fn update(&mut self, edit: impl FnOnce(&mut Preferences)) -> Result<()> {
        let mut next = self.prefs.clone();
        edit(&mut next);
        let parent = self.file.parent().unwrap();
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|err| err.to_string())?;
        serde_json::to_writer_pretty(&mut temp, &next).map_err(|err| err.to_string())?;
        temp.flush()
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|err| err.to_string())?;
        temp.persist(&self.file).map_err(|err| err.to_string())?;
        self.prefs = next;
        Ok(())
    }

    fn active(&self, id: &str) -> Result<Arc<Project>> {
        self.project
            .clone()
            .filter(|p| p.info.id == id)
            .ok_or_else(|| "The active project has changed.".into())
    }

    fn chinese(&self) -> bool {
        self.prefs.ui_language.as_deref() == Some("zh-CN")
    }
}

#[tauri::command]
fn preferences(state: EditorState<'_>) -> Preferences {
    state.lock().unwrap().prefs.clone()
}

#[tauri::command]
async fn pick_directory(
    app: AppHandle,
    state: EditorState<'_>,
    kind: String,
) -> Result<Option<String>> {
    let (title, directory) = {
        let editor = state.lock().unwrap();
        match kind.as_str() {
            "content" => (
                if editor.chinese() {
                    "选择 Celeste 安装目录或 Content"
                } else {
                    "Choose Celeste installation or Content"
                },
                editor
                    .prefs
                    .content_path
                    .clone()
                    .or_else(|| editor.prefs.recent.first().map(|p| p.content.clone())),
            ),
            "mod" => (
                if editor.chinese() {
                    "选择解压后的模组目录"
                } else {
                    "Choose unpacked mod folder"
                },
                editor.prefs.recent.first().map(|p| p.editable.clone()),
            ),
            _ => return Err("Unknown folder role.".into()),
        }
    };
    let path = blocking(move || {
        let mut picker = app.dialog().file().set_title(title);
        if let Some(directory) = directory {
            picker = picker.set_directory(directory);
        }
        let Some(path) = picker.blocking_pick_folder() else {
            return Ok(None);
        };
        let path = path.into_path().map_err(|err| err.to_string())?;
        // Return Content itself so .app bundles selected by the picker resolve consistently.
        let path = if kind == "content" {
            project::find_content(&path)?
        } else {
            path.canonicalize().map_err(|err| err.to_string())?
        };
        Ok(Some((kind, path)))
    })
    .await?;
    let Some((kind, path)) = path else {
        return Ok(None);
    };
    let display = path
        .to_str()
        .ok_or("The selected path is not valid UTF-8.")?
        .to_owned();
    let mut editor = state.lock().unwrap();
    if kind == "content" {
        editor.content_grants.insert(path);
    } else {
        editor.mod_grants.insert(path);
    }
    Ok(Some(display))
}

#[tauri::command]
async fn pick_resource(
    app: AppHandle,
    state: EditorState<'_>,
    kind: String,
) -> Result<Option<String>> {
    let chinese = state.lock().unwrap().chinese();
    let path = blocking(move || {
        let dialog = app.dialog().file();
        let path = match kind.as_str() {
            "zip" => dialog
                .set_title(if chinese {
                    "选择只读 ZIP 资源包"
                } else {
                    "Choose a read-only ZIP resource pack"
                })
                .add_filter("ZIP mods", &["zip"])
                .blocking_pick_file(),
            "folder" => dialog
                .set_title(if chinese {
                    "选择只读资源目录"
                } else {
                    "Choose a read-only resource directory"
                })
                .blocking_pick_folder(),
            _ => return Err("Unknown resource pack kind.".into()),
        };
        path.map(|path| {
            path.into_path()
                .map_err(|err| err.to_string())?
                .canonicalize()
                .map_err(|err| err.to_string())
        })
        .transpose()
    })
    .await?;
    let Some(path) = path else { return Ok(None) };
    let display = path
        .to_str()
        .ok_or("The selected path is not valid UTF-8.")?
        .to_owned();
    state.lock().unwrap().resource_grants.insert(path);
    Ok(Some(display))
}

struct ResourceJobs {
    discover: tokio::sync::Semaphore,
    read: tokio::sync::Semaphore,
    save: tokio::sync::Semaphore,
}

#[tauri::command]
async fn open_project(
    state: EditorState<'_>,
    jobs: State<'_, ResourceJobs>,
    paths: Paths,
    context: Value,
) -> Result<ProjectInfo> {
    let token = {
        let mut editor = state.lock().unwrap();
        #[cfg(feature = "functional-test")]
        functional_test::check_paths(&editor.file, &paths)?;
        if !editor.content_grants.contains(&paths.content)
            || !editor.mod_grants.contains(&paths.editable)
            || paths
                .extras
                .iter()
                .any(|path| !editor.resource_grants.contains(path))
        {
            return Err(
                "Choose Celeste in Settings and open an unpacked mod from the File menu.".into(),
            );
        }
        editor.open_request += 1;
        editor.open_request
    };
    let _scan = jobs
        .discover
        .acquire()
        .await
        .map_err(|err| err.to_string())?;
    if state.lock().unwrap().open_request != token {
        return Err("The active project has changed.".into());
    }
    let project = Arc::new(blocking(move || Project::open_selected(paths)).await?);
    let info = project.info.clone();
    let mut editor = state.lock().unwrap();
    if editor.open_request != token {
        return Err("The active project has changed.".into());
    }
    editor.update(|prefs| {
        prefs.content_path = Some(info.paths.content.clone());
        prefs.context = names(&context);
        prefs.recent.retain(|item| {
            item.content != info.paths.content || item.editable != info.paths.editable
        });
        prefs.recent.insert(0, info.paths.clone());
        prefs.recent.truncate(8);
    })?;
    editor.project = Some(project);
    Ok(info)
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn read_language(
    state: EditorState<'_>,
    jobs: State<'_, ResourceJobs>,
    project: String,
    filename: String,
) -> Result<Response> {
    let _read = jobs.read.acquire().await.map_err(|err| err.to_string())?;
    let active = state.lock().unwrap().active(&project)?;
    let frame = blocking(move || active.language(&filename)).await?;
    state.lock().unwrap().active(&project)?;
    Ok(Response::new(frame))
}

#[tauri::command]
async fn read_asset(
    state: EditorState<'_>,
    jobs: State<'_, ResourceJobs>,
    project: String,
    path: String,
) -> Result<Response> {
    let _read = jobs.read.acquire().await.map_err(|err| err.to_string())?;
    let active = state.lock().unwrap().active(&project)?;
    let asset = blocking(move || active.asset(&path)).await?;
    state.lock().unwrap().active(&project)?;
    // The empty frame denotes a missing asset. An existing empty asset still has the marker.
    let Some(bytes) = asset else {
        return Ok(Response::new(Vec::new()));
    };
    let mut frame = Vec::with_capacity(1 + bytes.len());
    frame.push(1);
    frame.extend(bytes);
    Ok(Response::new(frame))
}

fn save_header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= 4096)
        .ok_or_else(|| "Invalid save request.".into())
}

#[tauri::command]
async fn save_language(
    app: AppHandle,
    jobs: State<'_, ResourceJobs>,
    request: Request<'_>,
) -> Result<Value> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Invalid dialogue data.".into());
    };
    if bytes.len() > SAVE_LIMIT {
        return Err("Invalid dialogue data.".into());
    }
    let project = save_header(&request, "x-editor-project")?.to_owned();
    let expected = save_header(&request, "x-editor-revision")?.to_owned();
    let filename =
        percent_encoding::percent_decode_str(save_header(&request, "x-editor-filename")?)
            .decode_utf8()
            .map_err(|err| err.to_string())?
            .into_owned();
    let _save = jobs.save.acquire().await.map_err(|err| err.to_string())?;
    let bytes = bytes.clone();
    blocking(move || {
        let state = app.state::<Mutex<Editor>>();
        // Serialize the revision check and replacement with project publication.
        let revision = state
            .lock()
            .unwrap()
            .active(&project)?
            .save(&filename, &expected, &bytes)?;
        Ok(json!({ "revision": revision }))
    })
    .await
}

#[tauri::command]
fn set_preferences(
    window: tauri::WebviewWindow,
    state: EditorState<'_>,
    patch: Value,
) -> Result<()> {
    let ui_scale = patch
        .get("uiScale")
        .map(|value| valid_ui_scale(value).ok_or("Unsupported UI scale."))
        .transpose()?;
    let mut editor = state.lock().unwrap();
    let content = patch["contentPath"].as_str().map(Path::new);
    if content.is_some_and(|path| !editor.content_grants.contains(path)) {
        return Err("Choose the Celeste folder in Settings.".into());
    }
    editor.update(|prefs| {
        if let Some(context) = patch.get("context") {
            prefs.context = names(context);
        }
        if let Some(shortcuts) = patch.get("shortcuts") {
            prefs.shortcut_version = Some(2);
            prefs.shortcuts = Some(shortcuts.clone());
        }
        if let Some(path) = content {
            prefs.content_path = Some(path.into());
        }
        if let Some(appearance) = patch.get("appearance") {
            prefs.appearance_version = Some(2);
            prefs.appearance = Some(appearance.clone());
        }
        if let Some(language) = patch["uiLanguage"].as_str() {
            prefs.ui_language = Some(if language == "zh-CN" { "zh-CN" } else { "en" }.into());
        }
        if let Some(scale) = ui_scale {
            prefs.ui_scale = Some(scale);
        }
    })?;
    let chinese = editor.chinese();
    drop(editor);
    if patch.get("uiLanguage").is_some() {
        apply_branding(window.app_handle(), chinese).map_err(|err| err.to_string())?;
    }
    if let Some(scale) = ui_scale {
        window
            .set_zoom(scale as f64 / 100.0)
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

fn discard_dialog(
    app: &AppHandle,
    chinese: bool,
    file: bool,
) -> tauri_plugin_dialog::MessageDialogBuilder<tauri::Wry> {
    let (title, keep, discard, detail) = match (chinese, file) {
        (true, true) => (
            "放弃未保存的对话修改？",
            "继续编辑",
            "放弃修改",
            "此语言文件中未保存的修改将丢失。",
        ),
        (true, false) => (
            "放弃未保存的对话修改？",
            "继续编辑",
            "放弃修改",
            "所有打开的语言文件中未保存的修改将丢失。",
        ),
        (false, true) => (
            "Discard unsaved dialogue edits?",
            "Keep editing",
            "Discard changes",
            "Unsaved changes in this language file will be lost.",
        ),
        (false, false) => (
            "Discard unsaved dialogue edits?",
            "Keep editing",
            "Discard changes",
            "Unsaved changes in all open languages will be lost.",
        ),
    };
    app.dialog()
        .message(detail)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            keep.into(),
            discard.into(),
            if chinese { "取消" } else { "Cancel" }.into(),
        ))
}

fn discarded(result: MessageDialogResult) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if label == "Discard changes" || label == "放弃修改")
}

#[tauri::command]
async fn confirm_discard(
    app: AppHandle,
    state: EditorState<'_>,
    scope: Option<String>,
) -> Result<bool> {
    let chinese = state.lock().unwrap().chinese();
    blocking(move || {
        Ok(discarded(
            discard_dialog(&app, chinese, scope.as_deref() == Some("file"))
                .blocking_show_with_result(),
        ))
    })
    .await
}

// Neither a cached clean flag nor a missing WebView response authorizes discarding data.
fn finish_exit(window: &tauri::WebviewWindow, allow: bool) {
    window.state::<Mutex<Editor>>().lock().unwrap().confirming = false;
    if allow {
        if let Err(error) = window.destroy() {
            eprintln!("Could not close window: {error}");
            let _ = window.eval("document.body.inert = false");
        }
    }
}

fn confirm_exit(window: tauri::WebviewWindow) {
    let state = window.state::<Mutex<Editor>>();
    let mut editor = state.lock().unwrap();
    if editor.confirming {
        return;
    }
    editor.confirming = true;
    let chinese = editor.chinese();
    drop(editor);
    let owned = window.clone();
    let check = "(() => {
        const dirty = window.hasUnsavedChanges?.();
        if (dirty === false) document.body.inert = true;
        return dirty;
    })()";
    if let Err(error) = window.eval_with_callback(check, move |value| {
        #[cfg(feature = "functional-test")]
        eprintln!("exit check {value}");
        if value == "false" {
            finish_exit(&owned, true);
        } else {
            let dialog = discard_dialog(owned.app_handle(), chinese, false);
            #[cfg(target_os = "macos")]
            let dialog = dialog.parent(&owned);
            let target = owned.clone();
            dialog.show_with_result(move |result| finish_exit(&target, discarded(result)));
        }
    }) {
        eprintln!("Could not check for unsaved edits: {error}");
        finish_exit(&window, false);
    }
}

fn product_name(chinese: bool) -> &'static str {
    if chinese {
        "蔚蓝对话编辑器"
    } else {
        "Celeste Dialogue Editor"
    }
}

fn apply_branding(app: &AppHandle, chinese: bool) -> tauri::Result<()> {
    let name = product_name(chinese);
    #[cfg(target_os = "macos")]
    {
        use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
        let existing = app.menu();
        let menu = match &existing {
            Some(menu) => menu.clone(),
            None => Menu::default(app)?,
        };
        let items = menu.items()?;
        if let Some(container) = items.first().and_then(|item| item.as_submenu()) {
            let title = if chinese {
                format!("关于{name}")
            } else {
                format!("About {name}")
            };
            let about = PredefinedMenuItem::about(
                app,
                Some(&title),
                Some(AboutMetadata {
                    name: Some(name.into()),
                    version: Some(app.package_info().version.to_string()),
                    icon: app.default_window_icon().cloned(),
                    ..Default::default()
                }),
            )?;
            container.set_text(name)?;
            container.remove_at(0)?;
            container.insert(&about, 0)?;
            let hide = if chinese {
                format!("隐藏{name}")
            } else {
                format!("Hide {name}")
            };
            let quit = if chinese {
                format!("退出{name}")
            } else {
                format!("Quit {name}")
            };
            container.remove_at(4)?;
            container.insert(&PredefinedMenuItem::hide(app, Some(&hide))?, 4)?;
            container.remove_at(7)?;
            container.insert(&PredefinedMenuItem::quit(app, Some(&quit))?, 7)?;
        }
        if menu.get(FILE_MENU_ID).is_none() {
            if let Some(index) = items.iter().position(|item| {
                item.as_submenu()
                    .is_some_and(|submenu| submenu.text().is_ok_and(|title| title == "File"))
            }) {
                menu.remove_at(index)?;
            }
            let title = if chinese { "文件" } else { "File" };
            menu.insert(&Submenu::with_id(app, FILE_MENU_ID, title, true)?, 1)?;
            app.set_menu(menu)?;
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        window.set_title(name)?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct FileMenuItem {
    id: String,
    label: String,
    enabled: bool,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct FileMenu {
    title: String,
    items: Vec<FileMenuItem>,
    recent: Vec<FileMenuItem>,
}

#[cfg(target_os = "macos")]
fn file_accelerator(id: &str) -> Option<&'static str> {
    match id {
        "open" => Some("Cmd+O"),
        "new-id" => Some("Cmd+T"),
        "save" => Some("Cmd+S"),
        "save-all" => Some("Cmd+Shift+S"),
        "reload" => Some("F5"),
        "settings" => Some("Cmd+Comma"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn sync_file_menu(app: AppHandle, menu: FileMenu) -> Result<()> {
    use tauri::menu::{MenuItem, PredefinedMenuItem, Submenu};
    let root = app.menu().ok_or("Missing application menu.")?;
    let current = root.get(FILE_MENU_ID).ok_or("Missing File menu.")?;
    let file = current.as_submenu().ok_or("Invalid File menu.")?;
    let make_item = |item: FileMenuItem| {
        MenuItem::with_id(
            &app,
            format!("editor-file:{}", item.id),
            item.label,
            item.enabled,
            file_accelerator(&item.id),
        )
    };
    let run = || -> tauri::Result<()> {
        let mut recent = Some(menu.recent);
        file.set_text(&menu.title)?;
        for _ in file.items()? {
            file.remove_at(0)?;
        }
        for item in menu.items {
            if item.id == "recent" {
                let group = Submenu::new(&app, item.label, item.enabled)?;
                for entry in recent.take().unwrap_or_default() {
                    group.append(&make_item(entry)?)?;
                }
                file.append(&group)?;
            } else {
                file.append(&make_item(item)?)?;
            }
        }
        let close = if menu.title == "文件" {
            "关闭窗口"
        } else {
            "Close Window"
        };
        file.append(&PredefinedMenuItem::separator(&app)?)?;
        file.append(&PredefinedMenuItem::close_window(&app, Some(close))?)?;
        Ok(())
    };
    run().map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn sync_file_menu() {}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<Mutex<Editor>>();
    let (chinese, scale) = {
        let editor = state.lock().unwrap();
        (
            editor.chinese(),
            editor.prefs.ui_scale.unwrap_or(DEFAULT_UI_SCALE),
        )
    };
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .disable_drag_drop_handler()
        .zoom_hotkeys_enabled(false)
        .title(product_name(chinese))
        .inner_size(1380.0, 900.0)
        .min_inner_size(850.0, 570.0)
        .on_navigation(|url| {
            let expected = if cfg!(windows) {
                ("http", Some("tauri.localhost"))
            } else {
                ("tauri", Some("localhost"))
            };
            (url.scheme(), url.host_str()) == expected
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && matches!(url.path(), "/" | "/index.html")
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    #[cfg(feature = "functional-test")]
    let builder = builder
        .incognito(true)
        .initialization_script(functional_test::script());
    #[cfg(all(feature = "functional-test", target_os = "macos"))]
    let builder = if functional_test::foreground() {
        builder
    } else {
        builder
            .visible(false)
            .focused(false)
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    };
    let window = builder.build()?;
    window.set_zoom(scale as f64 / 100.0)?;
    #[cfg(feature = "functional-test")]
    functional_test::collect(window);
    Ok(())
}

fn main() {
    let context = tauri::generate_context!();
    #[cfg(feature = "functional-test")]
    let context = {
        let mut context = context;
        functional_test::configure(&mut context);
        context
    };
    let builder = tauri::Builder::default();
    #[cfg(all(feature = "functional-test", target_os = "macos"))]
    let builder = builder.activate_ignoring_other_apps(functional_test::foreground());
    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let file = app.path().app_data_dir()?.join("editor-preferences.json");
            let editor = Editor::load(file);
            apply_branding(app.handle(), editor.chinese())?;
            app.manage(Mutex::new(editor));
            app.manage(Arc::new(FontSources::new(
                app.path().app_local_data_dir()?.join("font-outlines"),
            )));
            app.manage(font_generation::GenerationJobs::default());
            app.manage(ResourceJobs {
                discover: tokio::sync::Semaphore::new(1),
                read: tokio::sync::Semaphore::new(4),
                save: tokio::sync::Semaphore::new(1),
            });
            #[cfg(target_os = "macos")]
            mac_quit::install(app.handle())?;
            create_window(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            preferences,
            pick_directory,
            pick_resource,
            font_commands::font_presets,
            font_commands::start_font_download,
            font_commands::font_download_status,
            font_commands::cancel_font_download,
            font_commands::pick_font_outline,
            font_generation::read_font_asset,
            font_generation::font_preset_for_target,
            font_generation::start_font_generation,
            font_generation::font_generation_status,
            font_generation::discard_font_generation,
            font_generation::read_staged_font_asset,
            font_generation::export_staged_font_zip,
            font_generation::review_font_install,
            font_generation::install_staged_font,
            open_project,
            read_language,
            read_asset,
            save_language,
            set_preferences,
            confirm_discard,
            sync_file_menu
        ])
        .on_menu_event(|app, event| {
            if let Some(id) = event.id().as_ref().strip_prefix("editor-file:") {
                if let Some(window) = app.get_webview_window("main") {
                    let detail = json!(id);
                    let _ = window.eval(format!(
                        "window.dispatchEvent(new CustomEvent('editor-file-action', {{detail: {detail}}}))"
                    ));
                }
            }
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if let Some(main) = window.get_webview_window("main") {
                    confirm_exit(main);
                }
            }
            tauri::WindowEvent::Destroyed => {
                let state = window.state::<Mutex<Editor>>();
                let mut editor = state.lock().unwrap();
                editor.project = None;
                editor.open_request += 1;
            }
            _ => {}
        })
        .build(context)
        .expect("Tauri startup failed")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { api, code: _code, .. } => {
                #[cfg(feature = "functional-test")]
                if matches!(_code, Some(0 | 1)) {
                    return;
                }
                if let Some(main) = app.get_webview_window("main") {
                    api.prevent_exit();
                    confirm_exit(main);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                let _ = create_window(app);
            }
            _ => {}
        });
}

#[cfg(test)]
mod preference_tests {
    use super::*;

    #[test]
    fn ui_scale_round_trips_and_ignores_invalid_saved_values() {
        for scale in UI_SCALES {
            let prefs: Preferences = serde_json::from_value(json!({ "uiScale": scale })).unwrap();
            assert_eq!(prefs.ui_scale, Some(scale));
            assert_eq!(serde_json::to_value(prefs).unwrap()["uiScale"], scale);
        }
        for saved in [
            json!({}),
            json!({"uiScale": null}),
            json!({"uiScale": 101}),
            json!({"uiScale": "125"}),
        ] {
            let mut saved = saved;
            saved["uiLanguage"] = json!("zh-CN");
            let prefs: Preferences = serde_json::from_value(saved).unwrap();
            assert_eq!(prefs.ui_scale.unwrap_or(DEFAULT_UI_SCALE), 100);
            assert_eq!(prefs.ui_language.as_deref(), Some("zh-CN"));
        }
    }
}
