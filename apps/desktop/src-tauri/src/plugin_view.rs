//! The view a plugin runs in (docs/plugins.md, section 2.1): a web view of its own over the right
//! column of the window, made with wry itself, so that nothing of Tauri's is in it (no scripts, no
//! IPC, no key). It loads what the backend answers with (`sk_core::plugins::page`), reaches no
//! network, goes nowhere else, and gets no permission.
//!
//! This decides nothing about what a plugin may do: it carries texts between the page and the
//! backend's plugin host (`sk_server::plugins`), places the view, and ends its web process. One
//! view at a time. Everything here that touches a view runs on the main thread.

use std::cell::RefCell;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Deserialize;
use sk_core::plugins::page::{Addresses, BRIDGE, CHECK, CHECK_HOST, CHECK_ID, Page};
use sk_server::app::Server;
use sk_server::plugins::End;
use sk_server::ports;
use tauri::{AppHandle, Manager, WebviewWindow};
use wry::dpi::{LogicalPosition, LogicalSize};

/// What a page may post in a second before its web process is ended: messages queue on the main
/// thread, and a page that posts faster than they are taken holds up the whole window.
const BYTES_PER_SECOND: usize = 16 << 20;
/// The same for short ones, which cost their time and not their length; the backend takes 50.
const MESSAGES_PER_SECOND: usize = 500;
/// How long what keeps a page in may take to be in place, before the page is given up.
const READY_WITHIN: Duration = Duration::from_secs(10);
/// What a plugin's processes may take together, and how often that is looked at.
const MEMORY: u64 = 1 << 30;
const LOOK_EVERY: Duration = Duration::from_secs(2);
/// Messages taken from the page and not yet looked at by the backend.
const WAITING: usize = 256;

/// The place of a view in the window, in CSS pixels.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Place {
    fn rect(self) -> wry::Rect {
        wry::Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width.max(1.0), self.height.max(1.0)).into(),
        }
    }
}

/// What a request of a view gets.
type Answer = http::Response<std::borrow::Cow<'static, [u8]>>;

struct Shown {
    id: String,
    view: wry::WebView,
    /// the page was let in: everything that keeps it from the rest is in place
    loaded: Arc<AtomicBool>,
    /// what the check listens on, and the page to load after it
    check: RefCell<Option<(Bait, String)>>,
    // after the view: it has to outlive it
    _context: wry::WebContext,
}

/// The web view the walls were tried with and held (its version: WebView2 updates itself).
static CHECKED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Two ports of this computer where nothing may arrive from a plugin's view. The system keeps what
/// arrives until it is looked for.
struct Bait {
    tcp: std::net::TcpListener,
    udp: std::net::UdpSocket,
}

/// How long what is sent within this computer takes at most.
const ARRIVES: Duration = Duration::from_secs(1);

impl Bait {
    /// Both at ports that the web view would connect to if it could: one that it refuses by itself would
    /// say nothing about the walls. And what is sent there arrives, which the program tries first.
    fn new() -> std::io::Result<Bait> {
        Bait::at(&ports::first())
    }

    /// `first`: [`ports::first`].
    fn at(first: &[u16]) -> std::io::Result<Bait> {
        use std::net::{TcpListener, UdpSocket};
        let (tcp, udp) = (
            |port| TcpListener::bind(("127.0.0.1", port)),
            |port| UdpSocket::bind(("127.0.0.1", port)),
        );
        let b = Bait {
            tcp: ports::picked(first, tcp, |l| Ok(l.local_addr()?.port()))?,
            udp: ports::picked(first, udp, |s| Ok(s.local_addr()?.port()))?,
        };
        b.tcp.set_nonblocking(true)?;
        b.udp.set_nonblocking(true)?;
        b.prove()?;
        Ok(b)
    }

    /// Something from outside the walls arrives at both; else nothing could be told from what doesn't.
    fn prove(&self) -> std::io::Result<()> {
        use std::io::{ErrorKind, Read as _, Write as _};
        /// What `look` takes from the queue once it is from `me`.
        fn arrives<T>(
            me: std::net::SocketAddr,
            look: impl Fn() -> std::io::Result<(T, std::net::SocketAddr)>,
        ) -> std::io::Result<T> {
            let begun = Instant::now();
            loop {
                match look() {
                    Ok((got, from)) if from == me => return Ok(got),
                    Ok(_) => {} // (another program's: the page isn't there yet)
                    Err(e) if e.kind() == ErrorKind::WouldBlock && begun.elapsed() < ARRIVES => {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                    Err(e) => return Err(e),
                }
            }
        }
        let mut s = std::net::TcpStream::connect_timeout(&self.tcp.local_addr()?, ARRIVES)?;
        s.write_all(&[1])?;
        let mut c = arrives(s.local_addr()?, || self.tcp.accept())?;
        c.set_nonblocking(false)?;
        c.set_read_timeout(Some(ARRIVES))?;
        c.read_exact(&mut [0; 1])?;
        let s = std::net::UdpSocket::bind(("127.0.0.1", 0))?;
        s.send_to(&[1], self.udp.local_addr()?)?;
        arrives(s.local_addr()?, || self.udp.recv_from(&mut [0; 16]))?;
        Ok(())
    }

    /// `tcp-udp`, for the page that tries them.
    fn ports(&self) -> std::io::Result<String> {
        let (t, u) = (self.tcp.local_addr()?, self.udp.local_addr()?);
        Ok(format!("{}-{}", t.port(), u.port()))
    }

    /// (Also by a connection with nothing in it: a preconnect.)
    fn touched(&self) -> bool {
        self.tcp.accept().is_ok() || self.udp.recv_from(&mut [0; 16]).is_ok()
    }
}

/// What keeps a page off the network besides its content policy; the check tries both.
#[derive(Clone, Copy, PartialEq)]
enum Wall {
    Requests,
    /// (WebKitGTK has none)
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    WebRtc,
    /// macOS: what stops the connections that the rules for the requests don't see (part of the first)
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Hosts,
    /// macOS: that WebKit offers no button to paste (not the network: what the user copied elsewhere)
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Paste,
    /// and that a page can't ask for it (bridge.js)
    PasteScript,
}

/// A build for the tests can be told to leave one of the walls out (`requests`, `webrtc`), or all of
/// them, to see that the check says so; or what the first is made of but for [`Wall::Hosts`] (`rules`), to
/// see that this one alone holds, or that one alone (`hosts`). The same for the clipboard: `paste`,
/// `pastejs`, and `pastes` for both.
fn leaks(wall: Wall) -> bool {
    if !cfg!(feature = "probe") {
        return false;
    }
    match std::env::var("SPACEKNIFE_PROBE_LEAK").as_deref() {
        Ok("requests") => matches!(wall, Wall::Requests | Wall::Hosts),
        Ok("rules") => wall == Wall::Requests,
        Ok("hosts") => wall == Wall::Hosts,
        Ok("webrtc") => wall == Wall::WebRtc,
        Ok("paste") => wall == Wall::Paste,
        Ok("pastejs") => wall == Wall::PasteScript,
        Ok("pastes") => matches!(wall, Wall::Paste | Wall::PasteScript),
        Ok(_) => true,
        Err(_) => false,
    }
}

/// What runs in every frame before anything of the page's.
fn bridge() -> String {
    if !leaks(Wall::PasteScript) {
        return BRIDGE.to_owned();
    }
    let open = BRIDGE.replace(r#"["read", "readText"]"#, "[]");
    let open = open.replace(r#"["paste"]"#, r#"["(nothing)"]"#);
    assert_eq!(open.len(), BRIDGE.len() - 18 + 4, "bridge.js was changed");
    open
}

thread_local! {
    static SHOWN: RefCell<Option<Shown>> = const { RefCell::new(None) };
}

/// Why this system can't show plugins the way they have to be; None when it can.
pub fn unsupported() -> Option<sk_core::plugins::NoCode> {
    (!platform::can_isolate()).then_some(sk_core::plugins::NoCode::NotHere)
}

#[cfg(target_os = "linux")]
pub use platform::{SANDBOX_CHECK, sandbox_check};

/// Whether the system keeps a plugin's page in as well, below the web view's own walls: looked at
/// once in a run, and told to the backend, which tells the user where it doesn't.
async fn system_sandbox(server: &Arc<Server>) -> bool {
    static THERE: tokio::sync::OnceCell<bool> = tokio::sync::OnceCell::const_new();
    let look = || async {
        let looked = tauri::async_runtime::spawn_blocking(platform::has_sandbox);
        looked.await.unwrap_or(false)
    };
    let there = *THERE.get_or_init(look).await;
    server.plugin_host.set_sandbox(server, there);
    there
}

/// The view that only tries the walls, ahead of the first plugin's ([`plugin_warm`]). No plugin's view
/// is called so.
const TRIAL: &str = "trial";

/// Nobody is waiting: tries the walls in a view made as a plugin's is, so that the first plugin the
/// user opens doesn't have to wait for that. When it fails, or a plugin is opened meanwhile, nothing
/// is lost: it is looked at then, as if this had not been. `ended`: it wasn't tried, and the last time
/// a plugin was opened the program ended.
#[tauri::command]
pub async fn plugin_warm(app: AppHandle, window: WebviewWindow, place: Place) -> &'static str {
    if let Some(news) = platform::unasked() {
        return news;
    }
    let held = || CHECKED.lock().unwrap_or_else(|e| e.into_inner()).is_some();
    let Some(server) = app.state::<crate::backend::Backend>().server() else {
        return "";
    };
    if held() || unsupported().is_some() {
        return "";
    }
    let sandbox = system_sandbox(&server).await;
    let page = Page::new(TRIAL, "", Default::default(), Addresses::tauri());
    let whose = Whose {
        id: TRIAL.into(),
        plugin: TRIAL.into(),
        page,
    };
    let made = on_main(&app, move || {
        if SHOWN.with(|v| v.borrow().is_some()) {
            return Ok(());
        }
        make(&window, &server, &whose, place, "#ffffff", sandbox).map_err(|e| e.to_string())
    });
    if let Err(e) = made.await.and_then(|r| r) {
        tracing::warn!("plugin view: the check ahead: {e}");
        let _ = on_main(&app, end_trial).await;
    }
    ""
}

fn end_trial() {
    SHOWN.with(|v| {
        let mut v = v.borrow_mut();
        if v.as_ref().is_some_and(|v| v.id == TRIAL) {
            close(v.take());
        }
    });
}

/// The plugins page is open: what it says of this computer has to be known.
#[tauri::command]
pub async fn plugin_prepare(app: AppHandle) {
    if let Some(server) = app.state::<crate::backend::Backend>().server() {
        system_sandbox(&server).await;
    }
}

/// Runs `f` on the main thread and waits for what it returns.
async fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || drop(tx.send(f())))
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ commands (main window only)

/// Opens a plugin's view in `place`; its id. Refused with a text for the user.
#[tauri::command]
pub async fn plugin_open(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    place: Place,
    background: String,
) -> Result<String, String> {
    let server = app
        .state::<crate::backend::Backend>()
        .server()
        .ok_or("the backend is not running")?;
    let s = server.clone();
    let opened = tauri::async_runtime::spawn_blocking(move || {
        s.plugin_host.open(&s, &id, Addresses::tauri())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.message)?;
    let (plugin, mut inbox) = (opened.view, opened.inbox);
    let sandbox = system_sandbox(&server).await;
    let view = plugin.id.clone();
    let s = server.clone();
    let p = Whose {
        id: plugin.id.clone(),
        plugin: plugin.plugin.clone(),
        page: plugin.page.clone(),
    };
    let made = on_main(&app, move || {
        SHOWN.with(|v| close(v.borrow_mut().take()));
        make(&window, &s, &p, place, &background, sandbox).map_err(|e| e.to_string())
    })
    .await
    .and_then(|r| r);
    if let Err(e) = made {
        tracing::error!("plugin {}: its view could not be made: {e}", plugin.plugin);
        server.plugin_host.end(&server, &view, End::Failed);
        return Err(e);
    }
    // what the backend has for the page; when it closes the inbox, the view goes
    let (a, id) = (app.clone(), view.clone());
    tauri::async_runtime::spawn(async move {
        while let Some(text) = inbox.recv().await {
            let id = id.clone();
            let _ = a.run_on_main_thread(move || {
                with(&id, |v| {
                    // a JSON text as a string literal of the script
                    let quoted = serde_json::Value::from(text).to_string();
                    let script = format!("window.__skReceive?.({quoted})");
                    if let Err(e) = v.view.evaluate_script(&script) {
                        tracing::warn!("plugin view: a message did not get to the page: {e}");
                    }
                });
            });
        }
        let _ = a.run_on_main_thread(move || {
            SHOWN.with(|v| {
                let mut v = v.borrow_mut();
                if v.as_ref().is_some_and(|v| v.id == id) {
                    close(v.take());
                }
            });
        });
    });
    watch_memory(app, server, view.clone());
    Ok(view)
}

/// Closes a view; `hung`: the user stopped it because it did not answer.
#[tauri::command]
pub async fn plugin_close(app: AppHandle, view: String, hung: bool) {
    if let Some(server) = app.state::<crate::backend::Backend>().server() {
        let how = if hung { End::Hung } else { End::Closed };
        server.plugin_host.end(&server, &view, how);
    }
}

/// Moves the open view, and shows or hides it.
#[tauri::command]
#[cfg_attr(not(windows), allow(unused_variables))]
pub fn plugin_place(window: WebviewWindow, place: Place, visible: bool) {
    SHOWN.with(|v| {
        if let Some(v) = v.borrow().as_ref() {
            platform::place(&v.view, place);
            #[cfg(windows)]
            platform::show(&window, &v.view, visible);
            #[cfg(target_os = "linux")]
            platform::show(&v.view, visible);
            #[cfg(target_os = "macos")]
            let _ = v.view.set_visible(visible);
        }
    });
}

/// What the view shows now, as a JPEG in a `data:` address: the window's page puts it where the view
/// is while something lies over that. It isn't kept, and nobody else hears of it. "" for none.
#[tauri::command]
pub async fn plugin_picture(app: AppHandle) -> String {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let take = move || {
        SHOWN.with(|v| {
            if let Some(v) = v.borrow().as_ref() {
                platform::picture(&v.view, move |base64| drop(tx.send(base64)));
            }
        });
    };
    if app.run_on_main_thread(take).is_err() {
        return String::new();
    }
    // (a page that hangs draws nothing: the window's page has gone on by then)
    let done = tokio::time::timeout(std::time::Duration::from_secs(1), rx).await;
    match done {
        Ok(Ok(base64)) if !base64.is_empty() => format!("data:image/jpeg;base64,{base64}"),
        _ => String::new(),
    }
}

/// Gives the keyboard to the plugin's view, or back to the window's page: at once, or when the user
/// comes back to the window. Never brings the window to the front.
#[tauri::command]
pub fn plugin_focus(window: WebviewWindow, plugin: bool) {
    #[cfg(windows)]
    platform::focus(&window, plugin);
    #[cfg(not(windows))]
    if plugin {
        SHOWN.with(|v| {
            if let Some(v) = v.borrow().as_ref() {
                let _ = v.view.focus();
            }
        });
    } else {
        let _ = window.with_webview(platform::focus_main);
    }
}

/// Whether the window is the one the user works in, with the keyboard in whichever of its web views.
/// (Tauri's `is_focused` asks for the window's own on Windows, where a web view's child has it.)
#[tauri::command]
pub fn plugin_in_front(window: WebviewWindow) -> bool {
    #[cfg(windows)]
    let front = platform::active(&window);
    #[cfg(not(windows))]
    let front = window.is_focused().unwrap_or(false);
    front
}

/// What a script gives in the open view's page, or without one the page as it is drawn (tests, probe.rs).
#[cfg(all(feature = "probe", target_os = "macos"))]
pub fn look(js: Option<String>, said: impl Fn(String) + Send + 'static) {
    SHOWN.with(|v| match (js, v.borrow().as_ref()) {
        (Some(js), Some(v)) => drop(v.view.evaluate_script_with_callback(&js, said)),
        (None, Some(v)) => platform::picture(&v.view, said),
        (_, None) => said(String::new()),
    });
}
#[cfg(all(feature = "probe", target_os = "macos"))]
pub use platform::draw;

/// A click into the open view (tests, probe.rs).
#[cfg(feature = "probe")]
pub fn click() {
    SHOWN.with(|v| {
        if let Some(v) = v.borrow().as_ref() {
            let _ = v.view.focus(); // a click made up for the page doesn't bring the keyboard
            platform::click(v);
        }
    });
}

/// The app is about to end: no view may outlive its window.
pub fn close_all() {
    SHOWN.with(|v| close(v.borrow_mut().take()));
}

// ------------------------------------------------------------------ the view

fn with(id: &str, f: impl FnOnce(&Shown)) {
    SHOWN.with(|v| {
        if let Some(v) = v.borrow().as_ref().filter(|v| v.id == id) {
            f(v);
        }
    });
}

/// Ends its web process first: dropping the view alone leaves one in an endless loop running
/// (WebKitGTK).
fn close(shown: Option<Shown>) {
    if let Some(v) = shown {
        platform::end_process(&v);
        #[cfg(target_os = "linux")]
        platform::let_go(v);
        #[cfg(not(target_os = "linux"))]
        drop(v);
    }
}

/// From any thread, also from inside one of the view's own callbacks: the backend is told, closes
/// the inbox, and the view goes on the main thread afterwards.
fn ended(server: &Arc<Server>, view: &str, how: End) {
    let (server, view) = (server.clone(), view.to_owned());
    server
        .rt
        .clone()
        .spawn(async move { server.plugin_host.end(&server, &view, how) });
}

/// Whose view it is, and what it may load.
struct Whose {
    id: String,
    plugin: String,
    page: Page,
}

fn make(
    window: &WebviewWindow,
    server: &Arc<Server>,
    plugin: &Whose,
    place: Place,
    background: &str,
    sandbox: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut context = wry::WebContext::new(Some(
        crate::window::ui_dir(window.app_handle()).join("plugins"),
    ));
    let name = plugin.plugin.clone();
    let deny = move |what: &str| tracing::info!("plugin {name}: {what} refused");

    // what the page posts: counted here, looked at on another thread
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(WAITING);
    let (s, id) = (server.clone(), plugin.id.clone());
    server.rt.spawn(async move {
        while let Some(text) = rx.recv().await {
            s.plugin_host.receive(&s, &id, &text);
        }
    });
    let (s, id) = (server.clone(), plugin.id.clone());
    let flooded = AtomicBool::new(false);
    let second = RefCell::new((Instant::now(), 0usize, 0usize));
    let loaded = Arc::new(AtomicBool::new(false));
    let (let_in, app) = (loaded.clone(), window.app_handle().clone());
    let past = Arc::new(AtomicBool::new(false));
    let ipc = move |request: http::Request<String>| {
        if flooded.load(Ordering::Relaxed) {
            return;
        }
        let text = request.into_body();
        if !let_in.load(Ordering::Relaxed) {
            // (the program's own page, check.html)
            match text.as_str() {
                "webrtc" => past.store(true, Ordering::Relaxed),
                "checked" => after_check(&app, &s, &id, &past, true),
                "unsure" => after_check(&app, &s, &id, &past, false),
                _ => {}
            }
            return;
        }
        let over = {
            let mut w = second.borrow_mut();
            if w.0.elapsed() >= Duration::from_secs(1) {
                *w = (Instant::now(), 0, 0);
            }
            w.1 += text.len();
            w.2 += 1;
            w.1 > BYTES_PER_SECOND || w.2 > MESSAGES_PER_SECOND
        };
        if over {
            flooded.store(true, Ordering::Relaxed);
            // now, in this callback: taking the view apart waits behind the messages that are
            // already here
            with(&id, platform::end_process);
            ended(&s, &id, End::Flood);
            return;
        }
        let _ = tx.try_send(text);
    };

    let (page, other) = (plugin.page.clone(), plugin.page.clone());
    let own = Addresses::Scheme.base(&plugin.plugin);
    let (d1, d2, d3, d4) = (deny.clone(), deny.clone(), deny.clone(), deny);
    let check = Addresses::tauri().base(CHECK_ID);
    let check_own = Addresses::Scheme.base(CHECK_ID);
    let (in1, in2) = (loaded.clone(), loaded.clone());
    let (host, mine) = (server.clone(), plugin.id.clone());
    // the program's own page and the plugin's files
    let serve = move |method: &str, uri: &http::Uri| -> Answer {
        if uri.host() == Some(CHECK_HOST) {
            let there = !in1.load(Ordering::Relaxed);
            return http::Response::builder()
                .status(if there { 200 } else { 404 })
                .header("content-type", "text/html; charset=utf-8")
                .body(if there { CHECK } else { "" }.as_bytes().into())
                .unwrap_or_default();
        }
        let a = page.answer(method, uri.path());
        if a.status == 404 {
            host.plugin_host.missing(&host, &mine, uri.path());
        }
        let mut r = http::Response::builder().status(a.status);
        for (k, v) in a.headers {
            r = r.header(k, v);
        }
        r.body(a.body.to_vec().into()).unwrap_or_default()
    };
    let builder = wry::WebViewBuilder::new_with_web_context(&mut context)
        .with_ipc_handler(ipc)
        .with_navigation_handler(move |url| {
            let checks = !in2.load(Ordering::Relaxed)
                && (url.starts_with(&check) || url.starts_with(&check_own));
            let ok = other.owns(&url) || url.starts_with(&own) || checks;
            if !ok {
                d1("going somewhere else");
            }
            ok
        })
        .with_new_window_req_handler(move |_, _| {
            d2("a window");
            wry::NewWindowResponse::Deny
        })
        .with_download_started_handler(move |_, _| {
            d3("a download");
            false
        })
        .with_permission_handler(move |kind| {
            d4(&format!("a permission ({kind:?})"));
            wry::PermissionResponse::Deny
        })
        // files dropped on it would hand it their contents
        .with_drag_drop_handler(|_| true)
        .with_initialization_script_for_main_only(bridge(), false)
        .with_incognito(true)
        .with_devtools(false)
        .with_hotkeys_zoom(false)
        .with_focused(false)
        .with_clipboard(false)
        .with_bounds(place.rect());
    let builder = match crate::window::parse_hex(background) {
        Some(c) => builder.with_background_color((c.0, c.1, c.2, 255)),
        None => builder,
    };
    // (on Linux the view's session is made there, with this in it)
    #[cfg(target_os = "linux")]
    let view = platform::build(window, builder, server, &plugin.id, serve, sandbox)?;
    #[cfg(not(target_os = "linux"))]
    let view = {
        let _ = sandbox; // always there
        let builder = builder
            .with_custom_protocol(sk_core::plugins::page::SCHEME.into(), move |_, r| {
                serve(r.method().as_str(), r.uri())
            });
        // before there is a view that can go
        #[cfg(windows)]
        platform::hold_main(window);
        platform::build(window, builder, server, &plugin.id)?
    };
    let url = plugin.page.url();
    SHOWN.with(|v| {
        *v.borrow_mut() = Some(Shown {
            id: plugin.id.clone(),
            view,
            loaded,
            check: RefCell::new(None),
            _context: context,
        });
    });
    let (app, s, id) = (
        window.app_handle().clone(),
        server.clone(),
        plugin.id.clone(),
    );
    server.rt.spawn(async move {
        tokio::time::sleep(READY_WITHIN).await;
        let _ = app.run_on_main_thread(move || {
            if id == TRIAL {
                return end_trial(); // over long ago, if it went well
            }
            with(&id, |v| {
                if !v.loaded.load(Ordering::Relaxed) {
                    tracing::error!("plugin view: not closed off within {READY_WITHIN:?}");
                    ended(&s, &id, End::Failed);
                }
            });
        });
    });
    platform::load(server, &plugin.id, url)
}

/// Looks at the memory of the view's processes now and then, and ends it above [`MEMORY`].
fn watch_memory(app: AppHandle, server: Arc<Server>, view: String) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            let id = view.clone();
            let taken = on_main(&app, move || {
                let mut found = None;
                with(&id, |v| {
                    found = Some((platform::memory(v), platform::kept_in(v)))
                });
                found
            });
            match taken.await {
                // the page's own process, not what was asked for
                Ok(Some((bytes, Some(false)))) if bytes <= MEMORY => {
                    server.plugin_host.set_sandbox(&server, false);
                }
                Ok(Some((bytes, _))) if bytes > MEMORY => {
                    tracing::warn!("a plugin's processes take {} MB", bytes >> 20);
                    let id = view.clone();
                    let _ = on_main(&app, move || with(&id, platform::end_process)).await;
                    ended(&server, &view, End::Memory);
                    return;
                }
                Ok(Some(_)) => {}
                _ => return,
            }
        }
    });
}

/// `load` once everything that keeps the page in is in place: the page, or first the program's own
/// that tries whether it holds ([`after_check`]).
fn load_now(id: &str, url: &str) -> Result<(), Box<dyn std::error::Error>> {
    let mut r = Ok(());
    with(id, |v| {
        let held = CHECKED.lock().unwrap_or_else(|e| e.into_inner()).clone();
        r = if held == Some(platform::version(v)) {
            v.loaded.store(true, Ordering::Relaxed);
            v.view.load_url(url).map_err(Into::into)
        } else {
            try_walls(v, url)
        };
    });
    r
}

fn try_walls(v: &Shown, url: &str) -> Result<(), Box<dyn std::error::Error>> {
    let bait = Bait::new()?;
    let at = format!("{}#{}", Addresses::tauri().base(CHECK_ID), bait.ports()?);
    *v.check.borrow_mut() = Some((bait, url.to_owned()));
    Ok(v.view.load_url(&at)?)
}

/// The program's page has tried everything: a moment later, for what is still on its way, either
/// the plugin's is loaded or, when anything arrived or WebRTC found a way out (`past`), the view goes.
/// Where the page couldn't try all (not `sure`), the next plugin has it tried again.
fn after_check(
    app: &AppHandle,
    server: &Arc<Server>,
    id: &str,
    past: &Arc<AtomicBool>,
    sure: bool,
) {
    let (app, server, id) = (app.clone(), server.clone(), id.to_owned());
    let past = past.clone();
    server.rt.clone().spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let _ = app.run_on_main_thread(move || {
            with(&id, |v| {
                let Some((bait, url)) = v.check.borrow_mut().take() else {
                    return;
                };
                let how = match (bait.touched(), past.load(Ordering::Relaxed)) {
                    (false, false) => None,
                    (true, _) => Some("reached this computer's ports"),
                    (_, true) => Some("could send by WebRTC"),
                };
                if let Some(how) = how {
                    tracing::error!("plugin view: a page {how}: not opened");
                    ended(&server, &id, End::Exposed);
                    return;
                }
                if sure {
                    let held = Some(platform::version(v));
                    *CHECKED.lock().unwrap_or_else(|e| e.into_inner()) = held;
                } else {
                    tracing::warn!("plugin view: WebRTC could not be tried without a network");
                }
                if id == TRIAL {
                    return;
                }
                v.loaded.store(true, Ordering::Relaxed);
                if let Err(e) = v.view.load_url(&url) {
                    tracing::error!("plugin view: {e}");
                    ended(&server, &id, End::Failed);
                }
            });
            if id == TRIAL {
                end_trial();
            }
        });
    });
}

#[cfg(windows)]
#[path = "plugin_view_windows.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "plugin_view_linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "plugin_view_macos.rs"]
mod platform;

#[cfg(test)]
mod tests {
    use super::*;

    /// What nobody could reach says nothing about the walls: then they were not tried.
    #[test]
    fn a_bait_is_only_one_when_something_arrives() {
        let b = Bait::at(&[]).unwrap();
        assert!(!b.touched(), "the program's own doesn't count");
        // (it hears one other socket only)
        let other = std::net::UdpSocket::bind(("127.0.0.1", 0)).unwrap();
        b.udp.connect(other.local_addr().unwrap()).unwrap();
        assert!(b.prove().is_err());
    }

    /// The web view refuses some ports by itself, with or without walls.
    #[test]
    fn a_bait_is_not_at_a_port_that_browsers_refuse() {
        // (for both: Windows keeps ranges of ports for itself, others for TCP than for UDP)
        let free = |port: &u16| {
            std::net::TcpListener::bind(("127.0.0.1", *port)).is_ok()
                && std::net::UdpSocket::bind(("127.0.0.1", *port)).is_ok()
        };
        let mut first: Vec<u16> = ports::REFUSED.into_iter().filter(free).take(2).collect();
        assert_eq!(first.len(), 2);
        let any = || Bait::at(&[]).unwrap().tcp.local_addr().unwrap().port();
        let good = (0..50).map(|_| any()).find(free).unwrap();
        first.push(good);
        let b = Bait::at(&first).unwrap();
        assert_eq!(b.ports().unwrap(), format!("{good}-{good}"));
        assert!(!b.touched());
    }

    /// What was there before the program tried it is another program's, what comes later a page's:
    /// each of the two is enough.
    #[test]
    fn a_page_is_told_from_the_program_that_tried_it() {
        let b = Bait::at(&[]).unwrap();
        let (tcp, udp) = (b.tcp.local_addr().unwrap(), b.udp.local_addr().unwrap());
        let s = std::net::UdpSocket::bind(("127.0.0.1", 0)).unwrap();
        let _before = std::net::TcpStream::connect(tcp).unwrap();
        s.send_to(&[1], udp).unwrap();
        b.prove().unwrap();
        assert!(!b.touched());
        let seen = || {
            let begun = Instant::now();
            while !b.touched() {
                assert!(begun.elapsed() < ARRIVES, "nothing was seen");
                std::thread::sleep(Duration::from_millis(2));
            }
        };
        s.send_to(&[1], udp).unwrap();
        seen();
        // (one without anything in it: a preconnect)
        let _page = std::net::TcpStream::connect(tcp).unwrap();
        seen();
    }
}
