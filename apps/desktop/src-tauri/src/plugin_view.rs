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
    /// the window it is in, which wry lets go of with it (`platform::hold_main`)
    #[cfg(windows)]
    main: WebviewWindow,
}

/// The web view the walls were tried with and held (its version: WebView2 updates itself).
static CHECKED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Two ports of this computer where nothing may arrive from a plugin's view. The system keeps what
/// arrives until it is looked for.
struct Bait {
    tcp: std::net::TcpListener,
    udp: std::net::UdpSocket,
}

impl Bait {
    fn new() -> std::io::Result<Bait> {
        let b = Bait {
            tcp: std::net::TcpListener::bind(("127.0.0.1", 0))?,
            udp: std::net::UdpSocket::bind(("127.0.0.1", 0))?,
        };
        b.tcp.set_nonblocking(true)?;
        b.udp.set_nonblocking(true)?;
        Ok(b)
    }

    /// `tcp-udp`, for the page that tries them.
    fn ports(&self) -> std::io::Result<String> {
        let (t, u) = (self.tcp.local_addr()?, self.udp.local_addr()?);
        Ok(format!("{}-{}", t.port(), u.port()))
    }

    fn touched(&self) -> bool {
        use std::io::Read as _;
        while let Ok((mut s, _)) = self.tcp.accept() {
            // WebKit's preconnects get through on macOS, with nothing in them (docs/plugins.md,
            // section 1)
            if cfg!(not(target_os = "macos")) {
                return true;
            }
            let _ = s.set_nonblocking(true);
            if matches!(s.read(&mut [0; 1]), Ok(n) if n > 0) {
                return true;
            }
        }
        self.udp.recv_from(&mut [0; 16]).is_ok()
    }
}

/// A build for the tests can be told to leave the walls out, to see that the check says so.
fn leaky() -> bool {
    cfg!(feature = "probe") && std::env::var_os("SPACEKNIFE_PROBE_LEAK").is_some()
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
                    let _ = v
                        .view
                        .evaluate_script(&format!("window.__skReceive?.({quoted})"));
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
pub fn plugin_place(place: Place, visible: bool) {
    SHOWN.with(|v| {
        if let Some(v) = v.borrow().as_ref() {
            platform::place(&v.view, place);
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

/// Gives the keyboard to the plugin's view, or back to the window's page.
#[tauri::command]
pub fn plugin_focus(window: WebviewWindow, plugin: bool) {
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
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        // SAFETY: no arguments; it only answers which window that is
        let front = unsafe { GetForegroundWindow() };
        window.hwnd().is_ok_and(|w| w.0 as isize == front as isize)
    }
    #[cfg(not(windows))]
    window.is_focused().unwrap_or(false)
}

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
        #[cfg(windows)]
        let main = v.main.clone();
        #[cfg(not(target_os = "linux"))]
        drop(v);
        #[cfg(windows)]
        platform::hold_main(&main);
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
    let ipc = move |request: http::Request<String>| {
        if flooded.load(Ordering::Relaxed) {
            return;
        }
        let text = request.into_body();
        if !let_in.load(Ordering::Relaxed) {
            if text == "checked" {
                after_check(&app, &s, &id);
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
        .with_initialization_script_for_main_only(BRIDGE, false)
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
        let view = platform::build(window, builder, server, &plugin.id);
        #[cfg(windows)]
        if view.is_err() {
            platform::hold_main(window); // it may have been there, and gone again
        }
        view?
    };
    let url = plugin.page.url();
    SHOWN.with(|v| {
        *v.borrow_mut() = Some(Shown {
            id: plugin.id.clone(),
            view,
            loaded,
            check: RefCell::new(None),
            _context: context,
            #[cfg(windows)]
            main: window.clone(),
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
/// the plugin's is loaded or, when anything arrived, the view goes.
fn after_check(app: &AppHandle, server: &Arc<Server>, id: &str) {
    let (app, server, id) = (app.clone(), server.clone(), id.to_owned());
    server.rt.clone().spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let _ = app.run_on_main_thread(move || {
            with(&id, |v| {
                let Some((bait, url)) = v.check.borrow_mut().take() else {
                    return;
                };
                if bait.touched() {
                    tracing::error!(
                        "plugin view: a page reached this computer's ports: not opened"
                    );
                    ended(&server, &id, End::Exposed);
                    return;
                }
                *CHECKED.lock().unwrap_or_else(|e| e.into_inner()) = Some(platform::version(v));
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
