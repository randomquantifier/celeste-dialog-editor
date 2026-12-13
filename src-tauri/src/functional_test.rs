// Compiled only for the repository's disposable functional-test bundle.
use crate::{Paths, Result};
use std::path::{Path, PathBuf};
use tauri::{utils::config::AppDirectoriesOverride, Context, Manager, WebviewWindow, Wry};

const ID: &str = "io.github.randomquantifier.celeste-dialog-functional-test";
const SCRIPT: &str = concat!(
    include_str!("../../tests/tauri/exit.js"),
    "\n",
    include_str!("../../tests/tauri/checks.js")
);

pub fn foreground() -> bool {
    std::env::var("CELESTE_TEST_FOREGROUND").as_deref() == Ok("1")
}

pub fn configure(context: &mut Context<Wry>) {
    assert_eq!(
        context.config().identifier,
        ID,
        "the functional test feature requires the dedicated test bundle config"
    );
    let root = std::env::var_os("CELESTE_FUNCTIONAL_TEST_ROOT")
        .expect("the functional test runner must provide a disposable directory");
    let root = PathBuf::from(root)
        .canonicalize()
        .expect("resolve test root");
    assert!(
        root.file_name().is_some_and(|name| name
            .to_string_lossy()
            .starts_with("celeste-tauri-functional-"))
            && root.join(".celeste-test-owned").is_file(),
        "missing disposable test root marker"
    );
    let profile = root.join("Profile");
    assert_eq!(
        profile.canonicalize().expect("resolve test profile"),
        profile
    );
    context.config_mut().app.app_directories_override = Some(AppDirectoriesOverride::Root(profile));
}

pub fn check_paths(preference_file: &Path, paths: &Paths) -> Result<()> {
    let root = preference_file
        .parent()
        .and_then(Path::parent)
        .expect("configured disposable test root");
    fn matches(path: &Path, expected: &Path) -> bool {
        path.canonicalize().is_ok_and(|path| path == expected)
    }
    if matches(&paths.content, &root.join("Fixture Game/Content"))
        && (matches(&paths.editable, &root.join("Review Mod"))
            || (std::env::var_os("CELESTE_TEST_PROBE").is_some()
                && matches(&paths.editable, &root.join("Alternate"))))
        && paths.extras.is_empty()
    {
        Ok(())
    } else {
        Err("The functional test only opens its generated project".into())
    }
}

pub fn script() -> String {
    let probe = if std::env::var_os("CELESTE_TEST_PROBE").is_some() {
        include_str!("../../tests/support/background-probe.js")
    } else {
        ""
    };
    let exit = serde_json::json!(std::env::var("CELESTE_TEST_EXIT").ok());
    let fidelity = std::env::var_os("CELESTE_TEST_FIDELITY").is_some();
    let restart = std::env::var_os("CELESTE_FUNCTIONAL_TEST_RESTART").is_some();
    let empty = std::env::var_os("CELESTE_FUNCTIONAL_TEST_EMPTY").is_some();
    let fonts = std::env::var_os("CELESTE_FUNCTIONAL_TEST_FONTS").is_some();
    let font_lab = std::env::var_os("CELESTE_FUNCTIONAL_TEST_FONT_LAB").is_some();
    let font_sources = std::env::var_os("CELESTE_FUNCTIONAL_TEST_FONT_SOURCES").is_some();
    let font_generator = std::env::var_os("CELESTE_FUNCTIONAL_TEST_FONT_GENERATOR").is_some();
    format!(
        "window.__celesteTestFidelity = {fidelity}; window.__celesteTestExit = {exit}; window.__celesteTestRestart = {restart}; window.__celesteTestEmpty = {empty}; window.__celesteTestFonts = {fonts}; window.__celesteTestFontLab = {font_lab}; window.__celesteTestFontSources = {font_sources}; window.__celesteTestFontGenerator = {font_generator};\n{probe}\n{SCRIPT}"
    )
}

pub fn collect(window: WebviewWindow) {
    const POLL: &str = "(() => {
        const key = window.__celesteFunctionalNativeKey;
        delete window.__celesteFunctionalNativeKey;
        return window.__celesteFunctionalResult ?? key ?? null;
    })()";
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(100));
        let app = window.app_handle().clone();
        #[cfg(target_os = "macos")]
        if let Ok(scenario) = std::env::var("CELESTE_TEST_EXIT") {
            let target = window.clone();
            let _ = app.run_on_main_thread(move || {
                let Ok(pointer) = target.ns_window() else {
                    return;
                };
                // SAFETY: the live test window is accessed on the AppKit thread.
                let parent = unsafe { &*pointer.cast::<objc2_app_kit::NSWindow>() };
                if let Some(sheet) = parent.attachedSheet() {
                    eprintln!("exit sheet visible");
                    // NSAlert second button discards, third cancels.
                    parent.endSheet_returnCode(
                        &sheet,
                        if scenario.ends_with("discard") {
                            1001
                        } else {
                            1002
                        },
                    );
                    let _ = target.eval("window.__exitSheet = true");
                }
            });
        }
        let confirming = app
            .state::<std::sync::Mutex<crate::Editor>>()
            .lock()
            .unwrap()
            .confirming;
        let poll = format!("window.__exitPending = {confirming}; {POLL}");
        if window
            .eval_with_callback(poll, move |result| {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&result) {
                    if value.is_object() {
                        println!("CELESTE_FUNCTIONAL_RESULT {value}");
                        app.exit(if value["ok"] == true { 0 } else { 1 });
                    }
                    #[cfg(target_os = "macos")]
                    if let Some(request) = value.as_str() {
                        if request == "host-rss" {
                            let output = std::process::Command::new("/bin/ps")
                                .args(["-o", "rss=", "-p", &std::process::id().to_string()])
                                .output()
                                .expect("sample test host RSS");
                            let rss: u64 = String::from_utf8_lossy(&output.stdout)
                                .trim().parse().expect("RSS in KiB");
                            eprintln!("Test host RSS {rss} KiB");
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.eval(format!("window.__hostKiB = {rss}"));
                            }
                            return;
                        }
                        if request == "exit" {
                            app.exit(87); // Distinct from the runner's own success/failure codes.
                            return;
                        }
                        let menu_only = request.starts_with("menu:");
                        if let Some(key) =
                            NativeKey::parse(request.strip_prefix("menu:").unwrap_or(request))
                        {
                            let request = request.to_owned();
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = app.run_on_main_thread(move || {
                                    if request == "quit" {
                                        let _ = window.eval("window.__editBeforeQuit?.(); delete window.__editBeforeQuit");
                                    }
                                    match key.post(&window, menu_only) {
                                        Ok(true) => {}
                                        Ok(false) => {
                                            // Activating a freshly launched app can take another AppKit run-loop turn.
                                            let request = serde_json::json!(request);
                                            let _ = window.eval(format!("window.__celesteFunctionalNativeKey ??= {request}"));
                                        }
                                        Err(error) => {
                                            let result = serde_json::json!({"ok": false, "error": format!("{request}: {error}")});
                                            println!("CELESTE_FUNCTIONAL_RESULT {result}");
                                            window.app_handle().exit(1);
                                        }
                                    }
                                });
                            }
                        }
                    }
                }
            })
            .is_err()
        {
            break;
        }
    });
}

#[cfg(target_os = "macos")]
struct NativeKey(
    u16,
    &'static str,
    &'static str,
    objc2_app_kit::NSEventModifierFlags,
);

#[cfg(target_os = "macos")]
impl NativeKey {
    fn parse(key: &str) -> Option<Self> {
        use objc2_app_kit::NSEventModifierFlags as Modifiers;
        let cmd = Modifiers::Command;
        Some(match key {
            "quit" => Self(12, "q", "q", cmd),
            "close" => Self(13, "w", "w", cmd),
            "open" => Self(31, "o", "o", cmd),
            "new-id" => Self(17, "t", "t", cmd),
            "settings" => Self(43, ",", ",", cmd),
            "save" => Self(1, "s", "s", cmd),
            "save-all" => Self(1, "S", "s", cmd | Modifiers::Shift),
            "reload" => Self(96, "\u{f708}", "\u{f708}", Modifiers::Function),
            "escape" => Self(53, "\u{1b}", "\u{1b}", Modifiers::empty()),
            "enter" => Self(36, "\r", "\r", Modifiers::empty()),
            _ => return None,
        })
    }

    fn post(self, window: &WebviewWindow, menu_only: bool) -> Result<bool> {
        use objc2_app_kit::{NSApplication, NSEvent, NSEventType};
        use objc2_foundation::{MainThreadMarker, NSPoint, NSString};
        if !foreground() {
            return Err("Native keys require --foreground".into());
        }
        let app = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
        let Some(key_window) = app.keyWindow() else {
            window.set_focus().map_err(|error| error.to_string())?;
            return Ok(false);
        };
        for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
            let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind, NSPoint::ZERO, self.3, 0., key_window.windowNumber(), None, &NSString::from_str(self.1),
                &NSString::from_str(self.2), false, self.0,
            ).ok_or("could not create native keyboard test event")?;
            if menu_only {
                return app
                    .mainMenu()
                    .filter(|menu| menu.performKeyEquivalent(&event))
                    .map(|_| true)
                    .ok_or_else(|| "native menu rejected its key equivalent".into());
            }
            app.postEvent_atStart(&event, false);
        }
        Ok(true)
    }
}
