//! A plugin's view on Windows: WebView2 with a user data folder and a browser process of its own,
//! whose arguments cut the network (a content policy doesn't cover name lookups, preconnects,
//! WebRTC, or the page navigating itself away: the request of a cancelled navigation has already
//! gone out).

use std::sync::Arc;

use sk_server::app::Server;
use sk_server::plugins::End;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC, COREWEBVIEW2_PROCESS_KIND_RENDERER, ICoreWebView2,
    ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2Environment8,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, ProcessFailedEventHandler};
use windows_core::{HSTRING, Interface as _};
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, PROCESS_VM_READ,
    TerminateProcess,
};
use windows_sys::Win32::UI::Shell::{
    DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClientRect, SIZE_MINIMIZED, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos,
    WM_ENTERSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_SETFOCUS, WM_SIZE,
};
use wry::{WebViewBuilderExtWindows as _, WebViewExtWindows as _};

use super::{Place, Shown};

/// wry's own (giving any replaces them), then: every name but the page's own is not found, a proxy
/// where nobody listens, for this computer's addresses too, and no WebRTC past the proxy.
const ARGUMENTS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE *.localhost\" \
    --proxy-server=127.0.0.1:1 --proxy-bypass-list=<-loopback> \
    --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
    --webrtc-ip-handling-policy=disable_non_proxied_udp";

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// The system's web view runs its pages in a sandbox, whatever this program does.
pub fn has_sandbox() -> bool {
    true
}

/// Whether no view may be made here that the user didn't ask for; what to tell them then.
pub fn unasked() -> Option<&'static str> {
    None
}

/// Whether the open view's process is in one; None: not looked at here.
pub fn kept_in(_shown: &Shown) -> Option<bool> {
    None
}

pub fn can_isolate() -> bool {
    true
}

pub fn build(
    window: &WebviewWindow,
    builder: wry::WebViewBuilder<'_>,
    server: &Arc<Server>,
    id: &str,
) -> Result<wry::WebView> {
    let view = builder
        .with_additional_browser_args(if super::leaky() {
            ARGUMENTS.split(" --").next().unwrap_or("")
        } else {
            ARGUMENTS
        })
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_browser_extensions_enabled(false)
        .build_as_child(window)?;
    let core = view.webview();
    let (s, id) = (server.clone(), id.to_owned());
    let failed = ProcessFailedEventHandler::create(Box::new(move |_, _| {
        super::ended(&s, &id, End::Crashed);
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: a COM call on the view just made, on its thread
    unsafe { core.add_ProcessFailed(&failed, &mut token)? };
    Ok(view)
}

/// Runs a command of the devtools protocol; `then` hears its answer, or that it didn't work.
fn devtools(
    core: &ICoreWebView2,
    method: &str,
    params: &str,
    then: impl FnOnce(windows_core::Result<String>) + 'static,
) -> windows_core::Result<()> {
    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, answer| {
        then(r.map(|()| answer));
        Ok(())
    }));
    // SAFETY: a COM call on a live view, on its thread; the texts live through the call
    unsafe {
        core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &done)
    }
}

/// A plugin doesn't read files: file dialogs are taken from the page first (the command only works
/// with the domain switched on), and only then it is loaded.
pub fn load(server: &Arc<Server>, id: &str, url: String) -> Result<()> {
    let mut found = None;
    super::with(id, |v| found = Some(v.view.webview()));
    let core = found.ok_or("the view is gone")?;
    let (s, id) = (server.clone(), id.to_owned());
    let failed = move |s: &Arc<Server>, id: &str, why: String| {
        tracing::error!("plugin view: file dialogs can't be kept off: {why}");
        super::ended(s, id, End::Failed);
    };
    let next = core.clone();
    devtools(&core, "Page.enable", "{}", move |r| {
        let (s2, id2) = (s.clone(), id.clone());
        let r = r.and_then(|_| {
            let on = r#"{"enabled":true}"#;
            devtools(&next, "Page.setInterceptFileChooserDialog", on, move |r| {
                let loaded = r
                    .map_err(|e| e.to_string())
                    .and_then(|_| super::load_now(&id2, &url).map_err(|e| e.to_string()));
                if let Err(e) = loaded {
                    failed(&s2, &id2, e);
                }
            })
        });
        if let Err(e) = r {
            failed(&s, &id, e.to_string());
        }
    })?;
    Ok(())
}

/// The version of the engine that shows it: WebView2's is not this program's.
pub fn version(shown: &Shown) -> String {
    let mut text = windows_core::PWSTR::null();
    // SAFETY: an out pointer to a local; the text is freed by its owner below
    unsafe {
        let _ = shown.view.environment().BrowserVersionString(&mut text);
    }
    webview2_com::take_pwstr(text)
}

pub fn place(view: &wry::WebView, place: Place) {
    let _ = view.set_bounds(place.rect());
}

pub fn focus_main(main: tauri::webview::PlatformWebview) {
    // SAFETY: a COM call on the main web view's controller, on its thread
    unsafe {
        let _ = main
            .controller()
            .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    }
}

/// Our subclass of the main window, beside wry's.
const HOLD: usize = 2;

/// The main web view follows its window again after a plugin's view has gone. wry 0.57 takes its
/// subclass off the window with every view that was in it, not only with the window's own (0.58
/// does that right, but Tauri is still on 0.57): from then on the interface kept its size when the
/// window was made larger, and didn't get the keyboard when the window did. So ours does the same
/// from then on, for as long as the window is there. On the main thread.
pub fn hold_main(window: &WebviewWindow) {
    let Ok(at) = window.hwnd() else { return };
    let at = at.0 as isize;
    let _ = window.with_webview(move |main| {
        let (at, controller) = (at as HWND, main.controller());
        let mut had = 0;
        // SAFETY: the window of this process whose web view this is, on its thread; the box is the
        // subclass's, which frees it when the window goes
        unsafe {
            if GetWindowSubclass(at, Some(held), HOLD, &mut had) == 0 {
                let data = Box::into_raw(Box::new(controller.clone()));
                if SetWindowSubclass(at, Some(held), HOLD, data as usize) == 0 {
                    drop(Box::from_raw(data));
                    tracing::warn!("plugin view: the interface can't follow its window any more");
                }
            }
            fit(at, &controller); // the window may have changed meanwhile
        }
    });
}

/// The main web view, and the window wry has around it, as large as the window's inside.
///
/// # Safety
/// `at` is the live window the controller's web view is in, and this is its thread.
unsafe fn fit(at: HWND, controller: &ICoreWebView2Controller) {
    let mut r = RECT::default();
    // SAFETY: out pointers to locals; COM calls on the view's thread
    unsafe {
        if GetClientRect(at, &mut r) == 0 {
            return;
        }
        let (w, h) = (r.right - r.left, r.bottom - r.top);
        let mut bounds = Default::default();
        if controller.Bounds(&mut bounds).is_ok() {
            (bounds.left, bounds.top, bounds.right, bounds.bottom) = (0, 0, w, h);
            let _ = controller.SetBounds(bounds);
        }
        let mut around = Default::default();
        if controller.ParentWindow(&mut around).is_ok() {
            let how = SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOZORDER;
            SetWindowPos(around.0 as HWND, std::ptr::null_mut(), 0, 0, w, h, how);
        }
    }
}

/// What wry's own does (`parent_subclass_proc`).
unsafe extern "system" fn held(
    at: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    let data = data as *mut ICoreWebView2Controller;
    // SAFETY: the box of `hold_main`, there until WM_NCDESTROY, the last message a window gets
    unsafe {
        match message {
            WM_SIZE if w != SIZE_MINIMIZED as usize => fit(at, &*data),
            WM_SETFOCUS | WM_ENTERSIZEMOVE => {
                let _ = (*data).MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
            WM_MOVE | WM_MOVING => {
                let _ = (*data).NotifyParentWindowPositionChanged();
            }
            WM_NCDESTROY => {
                RemoveWindowSubclass(at, Some(held), HOLD);
                drop(Box::from_raw(data));
            }
            _ => {}
        }
        DefSubclassProc(at, message, w, l)
    }
}

/// The processes of the plugins' own browser (one view at a time): all of them, or only the web
/// processes, the open view's and at most a spare one.
fn processes(environment: &ICoreWebView2Environment, only_web: bool) -> Vec<u32> {
    let mut out = Vec::new();
    // SAFETY: COM calls with out pointers to locals
    unsafe {
        let Ok(infos) = environment
            .cast::<ICoreWebView2Environment8>()
            .and_then(|e| e.GetProcessInfos())
        else {
            return out;
        };
        let mut n = 0;
        let _ = infos.Count(&mut n);
        for i in 0..n {
            let Ok(p) = infos.GetValueAtIndex(i) else {
                continue;
            };
            let (mut kind, mut pid) = (Default::default(), 0);
            if p.Kind(&mut kind).is_ok()
                && (!only_web || kind == COREWEBVIEW2_PROCESS_KIND_RENDERER)
                && p.ProcessId(&mut pid).is_ok()
                && pid > 0
            {
                out.push(pid as u32);
            }
        }
    }
    out
}

pub fn end_process(shown: &Shown) {
    for pid in processes(&shown.view.environment(), true) {
        // SAFETY: a handle opened, used and closed here; the process is one of our browser's
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !h.is_null() {
                TerminateProcess(h, 1);
                CloseHandle(h);
            }
        }
    }
}

/// Of all of them together: what a page keeps in blobs is the browser process's, what it draws the
/// GPU process's.
pub fn memory(shown: &Shown) -> u64 {
    let of = |pid: u32| {
        // SAFETY: a handle opened, used and closed here; the counters are a local of the size given
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
            if h.is_null() {
                return 0;
            }
            let mut c: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
            c.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let ok = GetProcessMemoryInfo(h, (&raw mut c).cast::<PROCESS_MEMORY_COUNTERS>(), c.cb);
            CloseHandle(h);
            if ok == 0 { 0 } else { c.PrivateUsage as u64 }
        }
    };
    processes(&shown.view.environment(), false)
        .into_iter()
        .map(of)
        .sum()
}

/// The page as it is drawn, as a JPEG in base 64; "" for none.
pub fn picture(view: &wry::WebView, then: impl FnOnce(String) + 'static) {
    let how = r#"{"format":"jpeg","quality":85}"#;
    let _ = devtools(&view.webview(), "Page.captureScreenshot", how, |r| {
        let answer = r.ok().and_then(|a| serde_json::from_str(&a).ok());
        let answer: serde_json::Value = answer.unwrap_or_default();
        then(answer["data"].as_str().unwrap_or_default().to_owned());
    });
}

#[cfg(feature = "probe")]
pub fn click(shown: &Shown) {
    let core = shown.view.webview();
    for kind in ["mousePressed", "mouseReleased"] {
        let at = serde_json::json!({"type": kind, "x": 60, "y": 60, "button": "left", "buttons": 1, "clickCount": 1});
        let _ = devtools(&core, "Input.dispatchMouseEvent", &at.to_string(), |_| {});
    }
}
