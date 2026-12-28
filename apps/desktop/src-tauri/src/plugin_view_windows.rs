//! A plugin's view on Windows: WebView2 with a user data folder and a browser process of its own,
//! whose arguments cut the network (a content policy doesn't cover name lookups, preconnects,
//! WebRTC, or the page navigating itself away: the request of a cancelled navigation has already
//! gone out).

use std::sync::Arc;

use sk_server::app::Server;
use sk_server::plugins::End;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC, COREWEBVIEW2_PROCESS_KIND_RENDERER,
    ICoreWebView2Environment, ICoreWebView2Environment8,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, ProcessFailedEventHandler};
use windows_core::{HSTRING, Interface as _};
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, PROCESS_VM_READ,
    TerminateProcess,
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
        .with_additional_browser_args(ARGUMENTS)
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
        // a plugin doesn't read files: no file dialog, whatever the page asks for
        core.CallDevToolsProtocolMethod(
            &HSTRING::from("Page.setInterceptFileChooserDialog"),
            &HSTRING::from(r#"{"enabled":true}"#),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|r, _| {
                if let Err(e) = r {
                    tracing::warn!("plugin view: file dialogs can't be kept off: {e}");
                }
                Ok(())
            })),
        )?;
    }
    Ok(view)
}

pub fn load(_server: &Arc<Server>, id: &str, url: String) -> Result<()> {
    super::load_now(id, &url)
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

/// The web processes of the plugins' browser process: the open view's (one view at a time), and at
/// most a spare one.
fn renderers(environment: &ICoreWebView2Environment) -> Vec<u32> {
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
                && kind == COREWEBVIEW2_PROCESS_KIND_RENDERER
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
    for pid in renderers(&shown.view.environment()) {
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
    renderers(&shown.view.environment())
        .into_iter()
        .map(of)
        .max()
        .unwrap_or(0)
}

#[cfg(feature = "probe")]
pub fn click(shown: &Shown) {
    let core = shown.view.webview();
    for kind in ["mousePressed", "mouseReleased"] {
        let at = serde_json::json!({"type": kind, "x": 60, "y": 60, "button": "left", "buttons": 1, "clickCount": 1});
        // SAFETY: a COM call on the open view, on its thread
        let _ = unsafe {
            core.CallDevToolsProtocolMethod(
                &HSTRING::from("Input.dispatchMouseEvent"),
                &HSTRING::from(at.to_string()),
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
            )
        };
    }
}
