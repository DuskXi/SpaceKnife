//! A plugin's view on Linux: a WebKitGTK view with a session of its own, in a layer over the
//! window's own view.
//!
//! WebKitGTK can keep its web processes in a sandbox of the system's (bubblewrap): no sight of the
//! user's files, processes of their own. It is off by default, has to be switched on before
//! anything is made with the session (later it ends the program), and where bubblewrap or what it
//! needs isn't there, WebKit ends the program too. So the session is made here and not by wry, and
//! whether it works is tried first in a process of its own ([`sandbox_check`]).

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, Instant};

use gtk::prelude::*;
use sk_server::app::Server;
use sk_server::plugins::End;
use tauri::WebviewWindow;
use webkit2gtk::{
    DownloadExt as _, FileChooserRequestExt as _, NetworkProxyMode, NetworkProxySettings,
    PermissionRequestExt as _, SecurityManagerExt as _, SettingsExt as _, SnapshotOptions,
    SnapshotRegion, URISchemeRequest, URISchemeRequestExt as _, URISchemeResponse,
    URISchemeResponseExt as _, WebContext, WebContextExt as _, WebProcessTerminationReason,
    WebView, WebViewExt, WebsiteDataManagerExt as _,
};
use wry::{WebViewBuilderExtUnix as _, WebViewExtUnix as _};

use sk_core::plugins::page::SCHEME;

use super::{Answer, Place, Shown};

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

/// `<this program> --plugin-sandbox-check`.
pub const SANDBOX_CHECK: &str = "--plugin-sandbox-check";
/// For that to answer.
const CHECK_WITHIN: Duration = Duration::from_secs(12);

/// Whether WebKit's sandbox works on this computer: a process of its own makes a page in one, and
/// says whether it really is in there.
pub fn has_sandbox() -> bool {
    let ended = std::fs::read_to_string(trying()).map_or(0, |mark| ended(&mark, &versions()));
    ENDED.store(ended, Ordering::Relaxed);
    if ended >= ENOUGH {
        // each time it was switched on the program was gone before the page was up: WebKit ends it
        // where the sandbox can't be had after all, however well it went when it was tried
        tracing::warn!("plugin view: the sandbox ended the program {ended} times; left out");
        return false;
    }
    let run = || -> std::io::Result<bool> {
        use std::process::{Command, Stdio};
        let mut child = Command::new(std::env::current_exe()?)
            .arg(SANDBOX_CHECK)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let begun = Instant::now();
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status.success());
            }
            if begun.elapsed() > CHECK_WITHIN {
                child.kill()?;
                child.wait()?;
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    let there = run().unwrap_or_else(|e| {
        tracing::warn!("plugin view: the sandbox can't be tried: {e}");
        false
    });
    tracing::info!("plugin view: the system's sandbox can be used: {there}");
    there
}

/// So often in a row the program has to be gone: once may have been a power cut.
const ENOUGH: u32 = 2;
/// How often it was, when this run began; none any more once a page was in the sandbox.
static ENDED: AtomicU32 = AtomicU32::new(0);
/// The mark below is of a view of this run.
static MARKED: AtomicBool = AtomicBool::new(false);

/// There from when a view is made with the sandbox until its page is seen to be in it, or the view
/// is closed: the program is still there then. A run that leaves the sandbox out leaves it as it is.
fn trying() -> std::path::PathBuf {
    sk_core::paths::config_dir().join("plugin-sandbox-trying")
}

/// In the mark: with another version of the program or of WebKit it is tried again.
fn versions() -> String {
    use webkit2gtk::ffi;
    // SAFETY: they only tell the library's version
    let v = unsafe {
        [
            ffi::webkit_get_major_version(),
            ffi::webkit_get_minor_version(),
            ffi::webkit_get_micro_version(),
        ]
    };
    format!("{} {}.{}.{}", env!("CARGO_PKG_VERSION"), v[0], v[1], v[2])
}

/// Whether no view may be made here that the user didn't ask for; what to tell them then. A view with
/// the sandbox can end the program ([`trying`]), and it must not end while nobody does anything: here
/// the user's click is waited for, and they are told when it went wrong the last time.
pub fn unasked() -> Option<&'static str> {
    let left = std::fs::read_to_string(trying()).map_or(0, |mark| ended(&mark, &versions()));
    Some(if (1..ENOUGH).contains(&left) {
        "ended"
    } else {
        ""
    })
}

/// How often in a row the program was gone with the sandbox, by the mark that was left.
fn ended(mark: &str, versions: &str) -> u32 {
    let of = mark.rsplit_once(' ').filter(|m| m.0 == versions);
    of.and_then(|m| m.1.parse().ok()).unwrap_or(0)
}

/// A view is about to be made with the sandbox.
fn mark() {
    let n = ENDED.load(Ordering::Relaxed) + 1;
    if let Err(e) = std::fs::write(trying(), format!("{} {n}", versions())) {
        tracing::warn!("plugin view: {}: {e}", trying().display());
    }
    MARKED.store(true, Ordering::Relaxed);
}

/// And the program is still there.
fn unmark() {
    if MARKED.swap(false, Ordering::Relaxed) {
        ENDED.store(0, Ordering::Relaxed);
        let _ = std::fs::remove_file(trying());
    }
}

/// The other side of [`has_sandbox`]: the exit code. No window comes up.
pub fn sandbox_check() -> i32 {
    extern "C" fn out(_: libc::c_int) {
        // SAFETY: all a signal handler may do here
        unsafe { libc::_exit(1) }
    }
    // WebKit ends the program where it can't: an answer, not a crash to be reported
    for signal in [libc::SIGTRAP, libc::SIGABRT] {
        // SAFETY: a handler that only ends the process
        unsafe {
            libc::signal(
                signal,
                out as extern "C" fn(libc::c_int) as libc::sighandler_t,
            )
        };
    }
    if gtk::init().is_err() {
        return 1;
    }
    let context = WebContext::new_ephemeral();
    context.set_sandbox_enabled(true);
    let view = WebView::with_context(&context);
    view.load_html("<p>", None);
    let begun = Instant::now();
    while begun.elapsed() < CHECK_WITHIN - Duration::from_secs(2) {
        while gtk::events_pending() {
            gtk::main_iteration_do(false);
        }
        let page = processes().into_iter().find(|p| p.1);
        if !view.is_loading()
            && let Some(kept_in) = page.and_then(|(pid, _)| apart(pid))
        {
            return i32::from(!kept_in);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    1
}

/// Whether a process has files and processes of its own to see, not those of this program; None
/// when that can't be read.
fn apart(pid: i32) -> Option<bool> {
    let other = |what: &str| {
        let theirs = std::fs::read_link(format!("/proc/{pid}/ns/{what}")).ok()?;
        let ours = std::fs::read_link(format!("/proc/self/ns/{what}")).ok()?;
        Some(theirs != ours)
    };
    Some(other("mnt")? && other("pid")?)
}

/// The same of the open view's page.
pub fn kept_in(_shown: &Shown) -> Option<bool> {
    page_apart()
}

fn page_apart() -> Option<bool> {
    let before = BEFORE.with(|b| b.borrow().clone());
    let mut new = processes()
        .into_iter()
        .filter(|p| !before.contains_key(&p.0));
    let kept_in = apart(new.find(|p| p.1)?.0);
    if kept_in.is_some() {
        unmark();
    }
    kept_in
}

/// Answers a request for one of the plugin's files.
fn answer(request: &URISchemeRequest, serve: &impl Fn(&str, &http::Uri) -> Answer) {
    let uri = request.uri().and_then(|u| u.parse::<http::Uri>().ok());
    let method = request.http_method();
    let r = match uri {
        Some(uri) => serve(method.as_deref().unwrap_or("GET"), &uri),
        None => http::Response::builder()
            .status(400)
            .body(Vec::new().into())
            .unwrap_or_default(),
    };
    let (head, body) = r.into_parts();
    let bytes = gtk::glib::Bytes::from_owned(body.into_owned());
    let stream = gtk::gio::MemoryInputStream::from_bytes(&bytes);
    let response = URISchemeResponse::new(&stream, bytes.len() as i64);
    response.set_status(u32::from(head.status.as_u16()), None);
    let headers = soup::MessageHeaders::new(soup::MessageHeadersType::Response);
    for (name, value) in &head.headers {
        let Ok(value) = value.to_str() else { continue };
        headers.append(name.as_str(), value);
        if name == http::header::CONTENT_TYPE {
            response.set_content_type(value);
        }
    }
    response.set_http_headers(headers);
    request.finish_with_response(&response);
}

/// A session for one view, that keeps nothing: the plugin's files, no way out, no downloads.
fn session(
    serve: impl Fn(&str, &http::Uri) -> Answer + 'static,
    sandbox: bool,
) -> Result<WebContext> {
    let own = WebContext::new_ephemeral();
    own.set_sandbox_enabled(sandbox);
    own.set_automation_allowed(false);
    if !super::leaks(super::Wall::Requests) {
        // what slips past the policy goes to a proxy where nobody listens
        let mut nowhere = NetworkProxySettings::new(Some("http://127.0.0.1:1"), &[]);
        own.website_data_manager()
            .ok_or("the session has no data manager")?
            .set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut nowhere));
    }
    own.security_manager()
        .ok_or("the session has no security manager")?
        .register_uri_scheme_as_secure(SCHEME);
    own.register_uri_scheme(SCHEME, move |request| answer(request, &serve));
    own.connect_download_started(|_, download| {
        tracing::warn!("plugin view: a download refused");
        download.cancel();
    });
    Ok(own)
}

pub fn build(
    window: &WebviewWindow,
    builder: wry::WebViewBuilder<'_>,
    server: &Arc<Server>,
    id: &str,
    serve: impl Fn(&str, &http::Uri) -> Answer + 'static,
    sandbox: bool,
) -> Result<wry::WebView> {
    let layer = layer(window)?;
    BEFORE.with(|b| {
        *b.borrow_mut() = processes()
            .into_iter()
            .map(|p| (p.0, private(p.0)))
            .collect()
    });
    if sandbox {
        mark();
    }
    // wry takes no session, but a view whose session the new one shares: an empty one
    let first = WebView::with_context(&session(serve, sandbox)?);
    let view = builder.with_related_view(first).build_gtk(&layer)?;
    let web = view.webview();
    if let Some(s) = WebViewExt::settings(&web) {
        // some distributions build it in
        s.set_enable_webrtc(false);
        s.set_enable_media_stream(false);
        s.set_enable_fullscreen(false);
    }
    // as soon as there is a page: a program that is ended a moment later wasn't ended by the sandbox
    web.connect_load_changed(|_, _| {
        if MARKED.load(Ordering::Relaxed) {
            page_apart();
        }
    });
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

/// Shows or hides it. A size it was given while it was hidden (from the menu that says where it goes, or
/// with the window) is forgotten by GTK when it is shown again: it has to be asked for once more.
pub fn show(view: &wry::WebView, visible: bool) {
    let _ = view.set_visible(visible);
    if visible {
        view.webview().queue_resize();
    }
}

pub fn focus_main(main: tauri::webview::PlatformWebview) {
    main.inner().grab_focus();
}

/// The page as it is drawn, as a JPEG in base 64; "" for none.
pub fn picture(view: &wry::WebView, then: impl FnOnce(String) + 'static) {
    let (region, options) = (SnapshotRegion::Visible, SnapshotOptions::NONE);
    let stop = None::<&gtk::gio::Cancellable>;
    view.webview().snapshot(region, options, stop, move |r| {
        let jpeg = r.ok().and_then(|s| {
            let s = gtk::cairo::ImageSurface::try_from(s).ok()?;
            let p = gtk::gdk::pixbuf_get_from_surface(&s, 0, 0, s.width(), s.height())?;
            p.save_to_bufferv("jpeg", &[("quality", "85")]).ok()
        });
        then(jpeg.map_or_else(String::new, |j| gtk::glib::base64_encode(&j).into()));
    });
}

pub fn end_process(shown: &Shown) {
    shown.view.webview().terminate_web_process();
}

/// Drops a view so that all of it goes. What hears the page's messages in wry holds the view and
/// hangs on something the view holds: neither would ever be freed, nor the session with the
/// sandbox's three processes, one more set with every view.
pub fn let_go(shown: Shown) {
    unmark();
    let hears = shown.view.webview().user_content_manager();
    drop(shown);
    if let Some(m) = hears {
        use gtk::glib::gobject_ffi as g;
        use gtk::glib::{object::ObjectType as _, translate::IntoGlib as _};
        let m: &gtk::glib::Object = m.upcast_ref();
        // SAFETY: plain queries and calls with an object that is alive; every handler of that one
        // signal goes, and nothing is left to send it
        unsafe {
            let name = c"script-message-received".as_ptr();
            let signal = g::g_signal_lookup(name, m.type_().into_glib());
            // One by one: there is a call for all of them, but GLib before 2.78 (Ubuntu 22.04, Debian 12,
            // RHEL 9) lets none go that is asked for by its signal alone, without a word
            loop {
                let one = g::g_signal_handler_find(
                    m.as_ptr(),
                    g::G_SIGNAL_MATCH_ID,
                    signal,
                    0,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                );
                if one == 0 {
                    break;
                }
                g::g_signal_handler_disconnect(m.as_ptr(), one);
            }
        }
    }
}

/// The processes WebKit runs for this one: their ids, and whether one shows pages (else it is the
/// one for the network, which keeps the pages' blobs too). In the sandbox a page's process is a
/// grandchild, with two of bubblewrap's between.
fn processes() -> Vec<(i32, bool)> {
    let me = std::process::id().cast_signed();
    let Ok(all) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    // id → its parent, its name
    let all: HashMap<i32, (i32, String)> = all
        .flatten()
        .filter_map(|e| {
            let pid = e.file_name().to_str()?.parse::<i32>().ok()?;
            // "pid (name) state ppid …": the name may hold spaces and brackets
            let s = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            let (head, tail) = s.rsplit_once(") ")?;
            let parent = tail.split(' ').nth(1)?.parse().ok()?;
            Some((pid, (parent, head.to_owned())))
        })
        .collect();
    let ours = |pid: i32| {
        let parent = |p: &i32| all.get(p).map(|p| p.0);
        std::iter::successors(Some(pid), parent)
            .skip(1)
            .take(5)
            .any(|p| p == me)
    };
    all.iter()
        .filter_map(|(pid, (_, name))| {
            let web = name.contains("WebKitWebPro");
            ((web || name.contains("WebKitNetwork")) && ours(*pid)).then_some((*pid, web))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sandbox_is_left_out_after_the_second_end_in_a_row() {
        for (mark, n) in [
            ("0.3.8 2.48.1 1", 1),
            ("0.3.8 2.48.1 2", 2),
            // another version of the program, of WebKit: from the beginning
            ("0.3.7 2.48.1 2", 0),
            ("0.3.8 2.48.0 2", 0),
            // as 0.3.8 wrote it while it was made, and nonsense
            ("0.3.8", 0),
            ("0.3.8 2.48.1", 0),
            ("0.3.8 2.48.1 x", 0),
            ("", 0),
        ] {
            assert_eq!(ended(mark, "0.3.8 2.48.1"), n, "{mark:?}");
        }
    }
}
