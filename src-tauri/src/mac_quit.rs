// AppKit's terminate: (including the Dock and Cmd+Q) bypasses Tauri's ExitRequested.
// Keep Tao's existing delegate and add only its missing termination decision.
use objc2::{
    ffi,
    runtime::{AnyObject, Imp, Sel},
    sel, MainThreadMarker,
};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    let app = APP.get().unwrap();
    let Some(window) = app.get_webview_window("main") else {
        return Reply::TerminateNow;
    };
    // Stay in the normal event loop while the WebView answers and any sheet runs.
    // Destroying the single window after approval exits through Tauri.
    crate::confirm_exit(window);
    Reply::TerminateCancel
}

pub fn install(app: &AppHandle) -> Result<(), &'static str> {
    let native = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
    let delegate = native.delegate().ok_or("Missing application delegate")?;
    APP.set(app.clone())
        .map_err(|_| "Already installed quit handler")?;
    let selector = sel!(applicationShouldTerminate:);
    // SAFETY: the retained delegate is live on the main thread. The method returns
    // NSUInteger and accepts self, _cmd and NSApplication on both 64-bit Mac targets.
    unsafe {
        let class = ffi::object_getClass(&*delegate as *const _ as *const AnyObject).cast_mut();
        let method = std::mem::transmute::<*const (), Imp>(should_terminate as *const ());
        if !ffi::class_addMethod(class, selector, method, c"Q@:@".as_ptr()).as_bool() {
            return Err("Unable to install macOS quit handler");
        }
    }
    Ok(())
}
