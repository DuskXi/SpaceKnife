//! A plugin's view on Linux: a WebKitGTK view with a session of its own, in a layer over the
//! window's own view.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use gtk::prelude::*;
use sk_server::app::Server;
use sk_server::plugins::End;
use tauri::WebviewWindow;
use webkit2gtk::{
    FileChooserRequestExt as _, PermissionRequestExt as _, SettingsExt as _,
    WebProcessTerminationReason, WebViewExt,
};
use wry::{WebViewBuilderExtUnix as _, WebViewExtUnix as _};

use super::{Place, Shown};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

thread_local! {
    /// The layer over the window's own view, made with the first plugin.
    static LAYER: RefCell<Option<gtk::Fixed>> = const { RefCell::new(None) };
    /// WebKit's processes as they were before the open view, with their memory.
    static BEFORE: RefCell<HashMap<i32, u64>> = RefCell::new(HashMap::new());
}

pub fn can_isolate() -> bool {
    true
}

/// The window's view moves from the window's box into an overlay, under a [`gtk::Fixed`] that lets
/// clicks beside the plugin's view through.
fn layer(window: &WebviewWindow) -> Result<gtk::Fixed> {
    if let Some(l) = LAYER.with(|l| l.borrow().clone()) {
        return Ok(l);
    }
    let vbox = window.default_vbox()?;
    let main = vbox
        .children()
        .into_iter()
        .next_back()
        .ok_or("the window has no view")?;
    vbox.remove(&main);
    let overlay = gtk::Overlay::new();
    overlay.add(&main);
    let fixed = gtk::Fixed::new();
    overlay.add_overlay(&fixed);
    overlay.set_overlay_pass_through(&fixed, true);
    vbox.pack_start(&overlay, true, true, 0);
    overlay.show_all();
    LAYER.with(|l| *l.borrow_mut() = Some(fixed.clone()));
    Ok(fixed)
}

pub fn build(
    window: &WebviewWindow,
    builder: wry::WebViewBuilder<'_>,
    server: &Arc<Server>,
    id: &str,
) -> Result<wry::WebView> {
    let layer = layer(window)?;
    BEFORE.with(|b| {
        *b.borrow_mut() = processes()
            .into_iter()
            .map(|p| (p.0, private(p.0)))
            .collect()
    });
    // what slips past the policy goes to a proxy where nobody listens
    let nowhere = wry::ProxyConfig::Http(wry::ProxyEndpoint {
        host: "127.0.0.1".into(),
        port: "1".into(),
    });
    let builder = if super::leaky() {
        builder
    } else {
        builder.with_proxy_config(nowhere)
    };
    let view = builder.build_gtk(&layer)?;
    let web = view.webview();
    if let Some(s) = WebViewExt::settings(&web) {
        // some distributions build it in
        s.set_enable_webrtc(false);
        s.set_enable_media_stream(false);
        s.set_enable_fullscreen(false);
    }
    web.connect_enter_fullscreen(|_| true);
    web.connect_permission_request(|_, r| {
        r.deny();
        true
    });
    // a plugin doesn't read files
    web.connect_run_file_chooser(|_, r| {
        r.cancel();
        true
    });
    web.connect_context_menu(|_, _, _, _| true);
    let (s, id) = (server.clone(), id.to_owned());
    web.connect_web_process_terminated(move |_, why| {
        // ended from here (end_process): whoever did it says why
        if why != WebProcessTerminationReason::TerminatedByApi {
            super::ended(&s, &id, End::Crashed);
        }
    });
    Ok(view)
}

pub fn load(_server: &Arc<Server>, id: &str, url: String) -> Result<()> {
    super::load_now(id, &url)
}

/// The library in this process: the same until the program ends.
pub fn version(_shown: &Shown) -> String {
    String::new()
}

pub fn place(view: &wry::WebView, place: Place) {
    let web = view.webview();
    web.set_size_request(place.width.max(1.0) as i32, place.height.max(1.0) as i32);
    LAYER.with(|l| {
        if let Some(l) = l.borrow().as_ref() {
            l.move_(&web, place.x as i32, place.y as i32);
        }
    });
}

pub fn focus_main(main: tauri::webview::PlatformWebview) {
    main.inner().grab_focus();
}

pub fn end_process(shown: &Shown) {
    shown.view.webview().terminate_web_process();
}

/// The processes WebKit runs for this one: their ids, and whether one shows pages (else it is the
/// one for the network, which keeps the pages' blobs too).
fn processes() -> Vec<(i32, bool)> {
    let me = std::process::id().to_string();
    let Ok(all) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    all.flatten()
        .filter_map(|e| {
            let pid = e.file_name().to_str()?.parse::<i32>().ok()?;
            // "pid (name) state ppid …": the name may hold spaces and brackets
            let s = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            let (head, tail) = s.rsplit_once(") ")?;
            let web = head.contains("WebKitWebPro");
            let ours = tail.split(' ').nth(1) == Some(me.as_str());
            (ours && (web || head.contains("WebKitNetwork"))).then_some((pid, web))
        })
        .collect()
}

/// Resident memory that isn't shared with other processes.
fn private(pid: i32) -> u64 {
    let read = || {
        let s = std::fs::read_to_string(format!("/proc/{pid}/statm")).ok()?;
        let mut f = s.split(' ').skip(1).map(|n| n.parse::<u64>().unwrap_or(0));
        let (resident, shared) = (f.next()?, f.next()?);
        // SAFETY: a plain query
        let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) }.max(4096) as u64;
        Some(resident.saturating_sub(shared) * page)
    };
    read().unwrap_or(0)
}

/// Of the web process that came with the open view, and what the network's grew by since.
pub fn memory(_shown: &Shown) -> u64 {
    let before = BEFORE.with(|b| b.borrow().clone());
    processes()
        .into_iter()
        .filter(|(pid, web)| !web || !before.contains_key(pid))
        .map(|(pid, _)| private(pid).saturating_sub(before.get(&pid).copied().unwrap_or(0)))
        .sum()
}

#[cfg(feature = "probe")]
pub fn click(_shown: &Shown) {}
