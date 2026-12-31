//! A plugin's view on Windows: WebView2 with a user data folder and a browser process of its own,
//! whose arguments cut the network (a content policy doesn't cover name lookups, preconnects,
//! WebRTC, or the page navigating itself away: the request of a cancelled navigation has already
//! gone out).

use std::cell::Cell;
use std::sync::Arc;
use std::time::{Duration, Instant};

use sk_server::app::Server;
use sk_server::plugins::End;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC, COREWEBVIEW2_PROCESS_KIND_RENDERER, ICoreWebView2,
    ICoreWebView2Controller, ICoreWebView2Environment, ICoreWebView2Environment8,
};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, FocusChangedEventHandler, ProcessFailedEventHandler,
};
use windows_core::{HSTRING, Interface as _};
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, PROCESS_VM_READ,
    TerminateProcess,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetActiveWindow, GetFocus, SetFocus};
use windows_sys::Win32::UI::Shell::{
    DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetCursorPos, IsChild, IsWindowVisible, SIZE_MINIMIZED, SWP_ASYNCWINDOWPOS,
    SWP_NOACTIVATE, SWP_NOZORDER, SendMessageW, SetWindowPos, WA_CLICKACTIVE, WM_ACTIVATE,
    WM_ENTERSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_SETFOCUS, WM_SIZE, WM_USER,
    WindowFromPoint,
};
use wry::{WebViewBuilderExtWindows as _, WebViewExtWindows as _};

use super::{Place, Shown, Wall};

/// wry's own arguments: giving any replaces them.
const WRY: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
/// Every name but the page's own is not found, and a proxy where nobody listens, for this computer's
/// addresses too.
const REQUESTS: &str = "--host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE *.localhost\" \
    --proxy-server=127.0.0.1:1 --proxy-bypass-list=<-loopback>";
/// No WebRTC past the proxy.
const WEBRTC: &str = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp \
    --webrtc-ip-handling-policy=disable_non_proxied_udp";

/// What the web view is started with.
fn arguments() -> String {
    let walls = [(Wall::Requests, REQUESTS), (Wall::WebRtc, WEBRTC)];
    let up = walls.into_iter().filter(|(w, _)| !super::leaks(*w));
    let all: Vec<&str> = [WRY].into_iter().chain(up.map(|(_, a)| a)).collect();
    all.join(" ")
}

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
        .with_additional_browser_args(arguments())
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
    // SAFETY: COM calls on the view just made, on its thread
    unsafe {
        core.add_ProcessFailed(&failed, &mut token)?;
        note_keys(&view.controller(), true);
    }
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

/// Shows the view, or hides it. In sight again it gets the keyboard, when the user went there a moment
/// ago, while it wasn't yet (out of a password field, for which it is hidden). But where the interface
/// has the keyboard it keeps it: it had it already when that was used, so that nothing said so here.
pub fn show(window: &WebviewWindow, view: &wry::WebView, visible: bool) {
    // SAFETY: a plain question about a window
    let was = unsafe { around(&view.controller()).is_some_and(|w| IsWindowVisible(w) != 0) };
    let _ = view.set_visible(visible);
    if !visible || was {
        return;
    }
    let now = PROMISED.take().is_some_and(|t| t.elapsed() < PROMISE);
    let Ok(at) = window.hwnd() else { return };
    let at = at.0 as isize;
    if PLUGIN.get() && active(window) {
        let _ = window.with_webview(move |main| {
            let main = main.controller();
            if now || !has_keys(&main) {
                give_keys(at as HWND, main);
            } else {
                PLUGIN.set(false);
            }
        });
    }
}

/// Whether the keyboard is in a web view, of the window that is active here.
fn has_keys(controller: &ICoreWebView2Controller) -> bool {
    // SAFETY: on the view's thread; plain questions about windows
    unsafe { around(controller).is_some_and(|w| IsChild(w, GetFocus()) != 0) }
}

thread_local! {
    /// Whose the keyboard is: the plugin's, or the interface's. Also while the user is in another
    /// window: that is where it goes when they come back.
    static PLUGIN: Cell<bool> = const { Cell::new(false) };
    /// When it was said that the plugin gets it, while its view wasn't in sight.
    static PROMISED: Cell<Option<Instant>> = const { Cell::new(None) };
    /// When the plugin's view was told last to take it. It does so a moment later, in a process of its
    /// own, whoever has it by then.
    static GIVEN: Cell<Option<Instant>> = const { Cell::new(None) };
    /// The interface got it since then: the user is back there.
    static BACK: Cell<bool> = const { Cell::new(false) };
}
/// How long it takes at most until a view that is no longer hidden is there.
const PROMISE: Duration = Duration::from_secs(1);

/// Notes when a web view gets the keyboard; `plugin`: it is the plugin's.
///
/// # Safety
/// On the view's thread.
unsafe fn note_keys(controller: &ICoreWebView2Controller, plugin: bool) {
    let mut token = 0;
    let got = FocusChangedEventHandler::create(Box::new(move |_, _| {
        if plugin && !PLUGIN.get() && late() {
            return Ok(());
        }
        PLUGIN.set(plugin);
        BACK.set(!plugin);
        Ok(())
    }));
    // (a view that said before that it has it takes it without saying so: the interface has lost it then)
    let lost = FocusChangedEventHandler::create(Box::new(move |_, _| {
        if BACK.get() && late() {
            PLUGIN.set(false);
        }
        Ok(())
    }));
    // SAFETY: COM calls on a live view, on its thread
    let noted = unsafe {
        match plugin {
            true => controller.add_GotFocus(&got, &mut token),
            false => controller
                .add_GotFocus(&got, &mut token)
                .and_then(|()| controller.add_LostFocus(&lost, &mut token)),
        }
    };
    if let Err(e) = noted {
        tracing::warn!("plugin view: it can't be told who has the keyboard: {e}");
    }
}

/// Whether the plugin's view takes the keyboard only now that it was given a moment ago, while the user is
/// in the interface again (they clicked there). Then it goes back there. Not when the pointer is over the
/// view: they came to it once more. (With Tab they do so through [`focus`], and it is the plugin's again
/// before the view has it.) Nothing here gives it to the plugin, so that it can't go to and fro.
fn late() -> bool {
    if GIVEN.get().is_none_or(|t| t.elapsed() > PROMISE) {
        return false;
    }
    // SAFETY: on the views' thread; plain questions about windows, and the keyboard for one of its own
    unsafe {
        let at = GetActiveWindow();
        // (another window of the program's can be the active one: that is left alone)
        let Some(plugin) = (!at.is_null()).then(|| plugin_in(at)).flatten() else {
            return false;
        };
        if over_plugin(at) {
            return false;
        }
        if has_keys(&plugin) {
            PLUGIN.set(false);
            SetFocus(at); // (`held` gives it to whom it belongs)
        }
    }
    true
}

/// Whether the user works in this window. As the thread that has it sees it: the same as whether it is
/// in front, but true on a desktop that isn't shown as well (tests). On the main thread.
pub fn active(window: &WebviewWindow) -> bool {
    // SAFETY: no arguments; it only answers which window that is
    let at = unsafe { GetActiveWindow() };
    window.hwnd().is_ok_and(|w| w.0 as isize == at as isize)
}

/// Gives the keyboard to the plugin's view or to the interface; when the user comes back, if they are
/// in another window now.
pub fn focus(window: &WebviewWindow, plugin: bool) {
    PLUGIN.set(plugin);
    let Ok(at) = window.hwnd() else { return };
    let at = at.0 as isize;
    // it isn't in sight yet: when it is (`show`)
    let later = plugin && plugin_in(at as HWND).is_none();
    PROMISED.set(later.then(Instant::now));
    if later || !active(window) {
        return;
    }
    let _ = window.with_webview(move |main| give_keys(at as HWND, main.controller()));
}

/// The keyboard to whom it belongs.
fn give_keys(at: HWND, main: ICoreWebView2Controller) {
    let plugin = if PLUGIN.get() { plugin_in(at) } else { None };
    if plugin.is_some() {
        GIVEN.set(Some(Instant::now()));
        BACK.set(false);
    }
    // SAFETY: a COM call on a live view, on its thread
    unsafe {
        let _ = plugin
            .unwrap_or(main)
            .MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    }
}

/// The window wry has around a web view.
///
/// # Safety
/// On the view's thread.
unsafe fn around(controller: &ICoreWebView2Controller) -> Option<HWND> {
    let mut at = Default::default();
    // SAFETY: a COM call on the view's thread, with an out pointer to a local
    unsafe { controller.ParentWindow(&mut at).ok()? };
    Some(at.0 as HWND)
}

/// The open plugin's view in the window `at`, when it isn't hidden. Not while it is being made or taken
/// away, which can bring messages here as well.
fn plugin_in(at: HWND) -> Option<ICoreWebView2Controller> {
    super::SHOWN.with(|v| {
        let v = v.try_borrow().ok()?;
        let controller = v.as_ref()?.view.controller();
        // SAFETY: on the views' thread; plain questions about windows
        unsafe {
            let around = around(&controller)?;
            (IsChild(at, around) != 0 && IsWindowVisible(around) != 0).then_some(controller)
        }
    })
}

/// Our subclass of the main window.
const HOLD: usize = 2;
/// With this wry takes its own off (`PARENT_DESTROY_MESSAGE`, what it sends when a view goes).
const WRY_LETS_GO: u32 = WM_USER + 0x65;

/// Keeps the main web view with its window whatever becomes of the plugins' views; before one of them
/// is made. wry does that itself, but 0.57 stops with the first view that goes, whichever it is (0.58
/// only with the window's own; Tauri has that from 2.13): the interface kept its size then when the
/// window was made larger, and nobody had the keyboard when the user came back to the window. And it
/// always gives the keyboard to the interface: whoever was typing in the plugin went on in the window's
/// shortcuts. So wry's is taken off here, and ours does what it did. On the main thread.
pub fn hold_main(window: &WebviewWindow) {
    PLUGIN.set(false); // the view before it had it; the new one hasn't yet
    let Ok(at) = window.hwnd() else { return };
    let at = at.0 as isize;
    let _ = window.with_webview(move |main| {
        let (at, main) = (at as HWND, main.controller());
        let mut had = 0;
        // SAFETY: the window of this process whose web view this is, on its thread; the box is the
        // subclass's, which frees it when the window goes
        unsafe {
            if GetWindowSubclass(at, Some(held), HOLD, &mut had) != 0 {
                return;
            }
            let data = Box::into_raw(Box::new(main.clone()));
            if SetWindowSubclass(at, Some(held), HOLD, data as usize) == 0 {
                drop(Box::from_raw(data));
                tracing::warn!("plugin view: the interface can't be kept with its window");
                return;
            }
            SendMessageW(at, WRY_LETS_GO, 0, 0);
            note_keys(&main, false);
        }
    });
}

/// The main web view, and the window around it, as large as the window's inside.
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
        if let Some(around) = around(controller) {
            let how = SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOZORDER;
            SetWindowPos(around, std::ptr::null_mut(), 0, 0, w, h, how);
        }
    }
}

/// Whether the pointer is over the open plugin's view.
fn over_plugin(at: HWND) -> bool {
    let Some(plugin) = plugin_in(at) else {
        return false;
    };
    let mut p = POINT::default();
    // SAFETY: on the views' thread; plain questions about windows, an out pointer to a local
    unsafe {
        let Some(around) = around(&plugin) else {
            return false;
        };
        let under = match GetCursorPos(&mut p) {
            0 => return false,
            _ => WindowFromPoint(p),
        };
        under == around || IsChild(around, under) != 0
    }
}

/// What wry's own does (`parent_subclass_proc`), but the keyboard goes to whom it belongs.
unsafe extern "system" fn held(
    at: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    let data = data as *mut ICoreWebView2Controller;
    // SAFETY: the box of `hold_main`, there until WM_NCDESTROY, the last message a window gets. That
    // may come while one of these calls runs, so each has the controller for itself.
    unsafe {
        let main = || (*data).clone();
        match message {
            WM_SIZE if w != SIZE_MINIMIZED as usize => fit(at, &main()),
            // back by a click: where that is gets the keyboard
            WM_ACTIVATE if w as u32 & 0xffff == WA_CLICKACTIVE => {
                PLUGIN.set(PLUGIN.get() && over_plugin(at));
            }
            WM_SETFOCUS | WM_ENTERSIZEMOVE => give_keys(at, main()),
            WM_MOVE | WM_MOVING => {
                let _ = main().NotifyParentWindowPositionChanged();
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
