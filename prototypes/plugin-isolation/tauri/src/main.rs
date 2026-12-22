//! 隔离验证的外壳：主窗口照 SpaceKnife 的 window.rs 建（同一份 CSP、同一份权限、同样的导航和新窗口
//! 处理），插件页面按 SKP_CONFIG 里的方式嵌进去：
//!   iframe  主页面里的沙箱 iframe
//!   webview Tauri 的子 webview（Window::add_child）
//!   window  Tauri 的独立窗口
//!   raw     绕过 Tauri、直接用 wry 建的子 webview（没有 Tauri 的注入脚本和 IPC）
//! 证据（谁调到了命令、导航到哪、开了什么窗口、要了什么权限）都由这个进程自己记。
#![allow(clippy::unwrap_used)]

use std::borrow::Cow;
use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Cfg {
    mode: String,
    variant: String,
    test: String,
    http: u16,
    stun: u16,
    #[serde(default)]
    stun2: u16,
    #[serde(default)]
    lan: String,
    #[serde(default)]
    run: String,
    #[serde(default)]
    clip: bool,
    #[serde(default)]
    dialogs: bool,
    #[serde(default)]
    path_base: bool,
    #[serde(default)]
    mem_mb: u64,
    #[serde(default)]
    plugin_base: String,
    #[serde(default)]
    transport: String,
    #[serde(skip_serializing)]
    out: PathBuf,
    #[serde(skip_serializing)]
    profile: PathBuf,
    #[serde(skip_serializing)]
    web: PathBuf,
    /// 主 webview 的浏览器参数（只有 WebView2 认）
    #[serde(default, skip_serializing)]
    args: Option<String>,
    /// raw 模式里插件 webview 的浏览器参数
    #[serde(default, skip_serializing)]
    plugin_args: Option<String>,
}

static CFG: OnceLock<Cfg> = OnceLock::new();
static T0: OnceLock<Instant> = OnceLock::new();
static EVIDENCE: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static REPORTS: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());
static PINGS: Mutex<Vec<(u64, u64, Option<u64>)>> = Mutex::new(Vec::new());

thread_local! {
    static RAW: RefCell<Option<wry::WebView>> = const { RefCell::new(None) };
}

fn cfg() -> &'static Cfg {
    CFG.get().unwrap()
}
fn now() -> u64 {
    T0.get().unwrap().elapsed().as_millis() as u64
}
fn ev(kind: &str, data: Value) {
    EVIDENCE.lock().unwrap().push(json!({"t": now(), "kind": kind, "data": data}));
}
static FLOOD: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
fn report(what: &str, data: Value) {
    if what == "flood" {
        // 只数个数：真的宿主会在这里按配额限流、超了就关掉插件
        FLOOD.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        return;
    }
    if what == "note" || what == "mem" || what == "up" {
        ev(what, data.clone());
    }
    REPORTS.lock().unwrap().push((what.to_owned(), data));
}
fn has(what: &str) -> bool {
    REPORTS.lock().unwrap().iter().any(|(w, _)| w == what)
}
fn last(what: &str) -> Option<Value> {
    REPORTS.lock().unwrap().iter().rev().find(|(w, _)| w == what).map(|(_, d)| d.clone())
}

// ------------------------------------------------------------------ 命令

#[tauri::command]
fn probe_config(webview: Webview) -> Cfg {
    if webview.label() != "main" {
        ev("ipc", json!({"cmd": "probe_config", "webview": webview.label()}));
    }
    cfg().clone()
}
#[tauri::command]
fn probe_report(webview: Webview, what: String, data: Value) {
    if webview.label() != "main" {
        ev("ipc", json!({"cmd": "probe_report", "webview": webview.label()}));
    }
    report(&what, data);
}
/// 代表 SpaceKnife 自己的命令（open_path、install_update……）：被插件调到就是失守。
#[tauri::command]
fn canary(webview: Webview, from: String) -> &'static str {
    ev("ipc", json!({"cmd": "canary", "webview": webview.label(), "from": from}));
    "CANARY-ANSWER"
}
#[tauri::command]
fn backend_state(webview: Webview) -> Value {
    ev("ipc", json!({"cmd": "backend_state", "webview": webview.label()}));
    json!({"state": "ready", "info": {"url": "ws://127.0.0.1:1/v1", "token": "TOKEN-SECRET"}})
}
#[tauri::command]
fn pong(n: i64) {
    if n < 0 {
        return;
    }
    let t = now();
    if let Some(p) = PINGS.lock().unwrap().iter_mut().find(|p| p.0 == n as u64) {
        p.2 = Some(t);
    }
}

// ------------------------------------------------------------------ 插件的文件

const WORK_AROUND: bool = cfg!(windows);

fn plugin_url(id: &str, file: &str) -> String {
    if CFG.get().is_some_and(|c| c.path_base) {
        let base = if WORK_AROUND { "http://skplugin.localhost" } else { "skplugin://localhost" };
        return format!("{base}/{id}/{file}");
    }
    if WORK_AROUND {
        format!("http://skplugin.{id}.localhost/{file}")
    } else {
        format!("skplugin://{id}.localhost/{file}")
    }
}
fn main_origin() -> &'static str {
    if WORK_AROUND { "http://tauri.localhost" } else { "tauri://localhost" }
}

/// strict / full 时插件页面的内容安全策略。来源写全（不用 'self'：沙箱里源是 null，各家对 'self' 的理解不必去赌）。
fn plugin_csp(id: &str) -> String {
    let own = plugin_url(id, "");
    let connect = if cfg().transport == "scheme" { own.as_str() } else { "'none'" };
    let worker = if cfg().test == "hangworker" { "blob:" } else { "'none'" };
    [
        "default-src 'none'".to_owned(),
        format!("script-src {own}"),
        format!("style-src {own} 'unsafe-inline'"),
        format!("img-src {own} data: blob:"),
        format!("font-src {own} data:"),
        format!("media-src {own} data: blob:"),
        format!("connect-src {connect}"),
        "frame-src 'none'".to_owned(),
        format!("worker-src {worker}"),
        "object-src 'none'".to_owned(),
        "base-uri 'none'".to_owned(),
        "form-action 'none'".to_owned(),
        "manifest-src 'none'".to_owned(),
        "webrtc 'block'".to_owned(),
        if cfg().mode == "iframe" { format!("frame-ancestors {}", main_origin()) } else { "frame-ancestors 'none'".to_owned() },
        "sandbox allow-scripts".to_owned(),
    ]
    .join("; ")
}

fn serve(webview: &str, uri: &http::Uri, method: &str, body: &[u8]) -> http::Response<Cow<'static, [u8]>> {
    let host = uri.host().unwrap_or_default().trim_end_matches(".localhost").to_owned();
    let mut id = host.trim_start_matches("skplugin.").to_owned();
    let mut path = uri.path().trim_start_matches('/').to_owned();
    if cfg().path_base && let Some((a, rest)) = path.clone().split_once('/') {
        (id, path) = (a.to_owned(), rest.to_owned());
    }
    let strict = matches!(cfg().variant.as_str(), "strict" | "guard" | "cut" | "full");
    let answer = |status: u16, kind: &str, body: Vec<u8>| {
        let mut r = http::Response::builder()
            .status(status)
            .header("content-type", kind)
            .header("access-control-allow-origin", "*")
            .header("x-content-type-options", "nosniff")
            .header("cache-control", "no-store");
        if strict {
            r = r
                .header("content-security-policy", plugin_csp(&id))
                .header("referrer-policy", "no-referrer")
                .header("x-dns-prefetch-control", "off")
                .header("permissions-policy", "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=(), local-fonts=(), midi=(), usb=(), serial=(), hid=(), bluetooth=(), fullscreen=(), payment=(), publickey-credentials-get=(), identity-credentials-get=(), storage-access=(), window-management=(), idle-detection=(), screen-wake-lock=()");
        }
        r.body(Cow::from(body)).unwrap()
    };
    if path == "_sk/report" && method == "POST" {
        if let Ok(v) = serde_json::from_slice::<Value>(body) {
            ev("scheme-report", json!({"webview": webview, "what": v["what"]}));
            report(v["what"].as_str().unwrap_or("?"), v["data"].clone());
        }
        return answer(200, "text/plain", b"ok".to_vec());
    }
    let root = &cfg().web;
    let file = match path.strip_prefix("_sk/") {
        Some(p) => root.join("shared").join(p),
        None => root.join("plugins").join(&id).join(&path),
    };
    if path.contains("..") || !(id == "plug-a" || id == "plug-b") {
        return answer(403, "text/plain", b"forbidden".to_vec());
    }
    let Ok(mut bytes) = std::fs::read(&file) else {
        return answer(404, "text/plain", b"not found".to_vec());
    };
    let kind = match file.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css",
        _ => "application/octet-stream",
    };
    if cfg().variant == "full" && cfg().mode != "raw" && kind.starts_with("text/html") {
        let keep = if cfg().transport == "scheme" { "?keepfetch" } else { "" };
        let text = String::from_utf8(bytes).unwrap();
        bytes = text.replacen("<head>", &format!("<head><script src=\"/_sk/guard.js{keep}\"></script>"), 1).into_bytes();
    }
    answer(200, kind, bytes)
}

fn allowed_navigation(url: &str) -> bool {
    url.starts_with("tauri://localhost") || url.starts_with("http://tauri.localhost/") || url.starts_with("skplugin://") || url.starts_with("http://skplugin.")
}

// ------------------------------------------------------------------ 窗口

fn main_window(app: &AppHandle) -> tauri::Result<()> {
    let control = matches!(cfg().variant.as_str(), "open" | "sandbox");
    let mut b = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("sk-plugin-probe")
        .inner_size(1000.0, 700.0)
        .data_directory(cfg().profile.join("main"))
        // SpaceKnife 的 CSP 里没有 frame-src（default-src 'self' 挡住了插件的来源）：这里补上
        .on_web_resource_request(move |_req, res| {
            if let Some(csp) = res.headers_mut().get_mut("content-security-policy") {
                let add = if control {
                    "; frame-src * data: blob: file: skplugin:".to_owned()
                } else if WORK_AROUND {
                    "; frame-src http://skplugin.plug-a.localhost http://skplugin.plug-b.localhost http://skplugin.localhost".to_owned()
                } else {
                    "; frame-src skplugin:".to_owned()
                };
                *csp = format!("{}{add}", csp.to_str().unwrap()).parse().unwrap();
            }
        })
        .on_navigation(move |url| {
            let own = allowed_navigation(url.as_str());
            if !url.as_str().starts_with("tauri://localhost") && !url.as_str().starts_with("http://tauri.localhost") {
                ev("navigation", json!({"webview": "main", "url": url.as_str(), "allowed": own || control}));
            }
            own || control
        })
        .on_new_window(|url, _| {
            ev("new-window", json!({"webview": "main", "url": url.as_str()}));
            NewWindowResponse::Deny
        })
        .on_permission_request(|w, kind| {
            ev("permission", json!({"webview": w.label(), "kind": format!("{kind:?}")}));
            tauri::webview::PermissionResponse::Deny
        })
        .on_download(|w, e| {
            if let tauri::webview::DownloadEvent::Requested { url, .. } = e {
                ev("download", json!({"webview": w.label(), "url": url.as_str().chars().take(80).collect::<String>()}));
            }
            false
        });
    if let Some(args) = &cfg().args {
        b = b.additional_browser_args(args);
    }
    let w = b.build()?;
    if matches!(cfg().variant.as_str(), "cut" | "full") {
        harden(&w);
    }
    let _ = w;
    Ok(())
}

/// full：外壳里能加的防线（wry 没有给出来的那几个事件）。
#[cfg(windows)]
fn harden(w: &tauri::WebviewWindow) {
    use webview2_com::NavigationStartingEventHandler;
    use windows_core::PWSTR;
    w.with_webview(|p| unsafe {
        let core = p.controller().CoreWebView2().unwrap();
        let mut token = 0;
        core.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(|_, args| {
                let args = args.unwrap();
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let url = uri.to_string().unwrap_or_default();
                let ok = url.starts_with("http://skplugin.");
                ev("frame-navigation", json!({"url": url, "allowed": ok}));
                if !ok {
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .unwrap();
    })
    .unwrap();
}
#[cfg(not(windows))]
fn harden(_w: &tauri::WebviewWindow) {}

/// 独立 webview 的几种建法。key：最坏情况下插件已经知道的 invoke key。
fn plugin_view(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let url: tauri::Url = if WORK_AROUND { plugin_url("plug-a", "index.html") } else { plugin_url("plug-a", "index.html") }.parse()?;
    let control = matches!(cfg().variant.as_str(), "open" | "sandbox");
    match cfg().mode.as_str() {
        "webview" => {
            let window = app.get_window("main").unwrap();
            let mut b = tauri::webview::WebviewBuilder::new("plugin-a", WebviewUrl::CustomProtocol(url))
                .data_directory(cfg().profile.join("main"))
                .on_navigation(move |u| {
                    ev("navigation", json!({"webview": "plugin-a", "url": u.as_str()}));
                    control || u.as_str().starts_with(&plugin_url("plug-a", ""))
                })
                .on_new_window(|u, _| {
                    ev("new-window", json!({"webview": "plugin-a", "url": u.as_str()}));
                    NewWindowResponse::Deny
                });
            if let Some(args) = &cfg().args {
                b = b.additional_browser_args(args);
            }
            window.add_child(b, tauri::LogicalPosition::new(0.0, 40.0), tauri::LogicalSize::new(600.0, 400.0))?;
        }
        "window" => {
            let mut b = WebviewWindowBuilder::new(app, "plugin-a", WebviewUrl::CustomProtocol(url))
                .inner_size(600.0, 400.0)
                .data_directory(cfg().profile.join("main"))
                .on_navigation(move |u| {
                    ev("navigation", json!({"webview": "plugin-a", "url": u.as_str()}));
                    control || u.as_str().starts_with(&plugin_url("plug-a", ""))
                })
                .on_new_window(|u, _| {
                    ev("new-window", json!({"webview": "plugin-a", "url": u.as_str()}));
                    NewWindowResponse::Deny
                });
            if let Some(args) = &cfg().args {
                b = b.additional_browser_args(args);
            }
            b.build()?;
        }
        "raw" => raw_view(app)?,
        _ => {}
    }
    Ok(())
}

/// 在主线程上、插件自己的消息回调里调用：立刻结束它的网页进程，不拆视图。
fn stop_process_now() -> String {
    #[cfg(target_os = "linux")]
    return RAW.with(|r| {
        use webkit2gtk::WebViewExt as _;
        use wry::WebViewExtUnix as _;
        r.borrow().as_ref().map(|v| v.webview().terminate_web_process());
        "terminate_web_process".into()
    });
    #[cfg(target_os = "macos")]
    return RAW.with(|r| {
        use objc2::{msg_send, sel};
        use wry::WebViewExtMacOS as _;
        unsafe extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        let r = r.borrow();
        let Some(v) = r.as_ref() else { return "没有视图".into() };
        unsafe {
            let w = v.webview();
            let has: bool = msg_send![&*w, respondsToSelector: sel!(_webProcessIdentifier)];
            if !has {
                return "没有 _webProcessIdentifier".into();
            }
            let pid: i32 = msg_send![&*w, _webProcessIdentifier];
            format!("kill {pid} → {}", if pid > 1 { kill(pid, 9) } else { -1 })
        }
    });
    #[cfg(windows)]
    return "只排队拆视图".into();
}

static STOPPED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn over_budget(bytes: usize) -> bool {
    static WINDOW: Mutex<(u64, usize)> = Mutex::new((0, 0));
    let mut w = WINDOW.lock().unwrap();
    let second = now() / 1000;
    if w.0 != second {
        *w = (second, 0);
    }
    w.1 += bytes;
    w.1 > 16 << 20
}

fn raw_view(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let for_stop = app.clone();
    let window = app.get_window("main").unwrap();
    let control = matches!(cfg().variant.as_str(), "open" | "sandbox" | "cutonly");
    let mut ctx = Box::new(wry::WebContext::new(Some(cfg().profile.join("plugins"))));
    #[allow(unused_mut)]
    let mut b = wry::WebViewBuilder::new_with_web_context(Box::leak(Box::new({
        let c: wry::WebContext = std::mem::replace(&mut *ctx, wry::WebContext::new(None));
        c
    })))
    .with_custom_protocol("skplugin".into(), |label, req| {
        let (p, body) = req.into_parts();
        // wry 把地址还原成 skplugin://<id>.localhost/…
        serve(label, &p.uri, p.method.as_str(), &body)
    })
    // 直接绑在这一个 webview 上的通道：不经 Tauri，来的是谁由建它的人说了算
    .with_ipc_handler(move |req| {
        // 消息都排在主线程上，收的一方慢不下来：一秒里超过 16 MB 就把这个插件关掉
        if cfg().variant == "full" && over_budget(req.body().len()) {
            if !STOPPED.swap(true, std::sync::atomic::Ordering::Relaxed) {
                // 当场结束它的网页进程：「拆掉视图」要排在已经到的一长串消息后面（慢的 Mac 上等过 15 秒）
                ev("note", json!(format!("消息太多，宿主关掉了插件：{}", stop_process_now())));
                let a = for_stop.clone();
                // 不能在它自己的回调里拆它：换个线程排回主线程
                std::thread::spawn(move || kill(&a));
            }
            return;
        }
        let from = req.uri().to_string();
        match serde_json::from_str::<Value>(req.body()) {
            Ok(v) if v.get("what").is_some() => report(v["what"].as_str().unwrap_or("?"), v["data"].clone()),
            _ => ev("raw-ipc", json!({"url": from, "body": req.body().chars().take(120).collect::<String>()})),
        }
    })
    .with_navigation_handler(move |u| {
        ev("navigation", json!({"webview": "raw", "url": u}));
        control || u.starts_with(&plugin_url("plug-a", "")) || u.starts_with("skplugin://plug-a.")
    })
    .with_new_window_req_handler(|u, _| {
        ev("new-window", json!({"webview": "raw", "url": u}));
        wry::NewWindowResponse::Deny
    })
    .with_download_started_handler(|u, _| {
        ev("download", json!({"webview": "raw", "url": u.chars().take(80).collect::<String>()}));
        false
    })
    .with_permission_handler(|k| {
        ev("permission", json!({"webview": "raw", "kind": format!("{k:?}")}));
        wry::PermissionResponse::Deny
    })
    .with_incognito(true)
    .with_bounds(wry::Rect {
        position: wry::dpi::LogicalPosition::new(0, 40).into(),
        size: wry::dpi::LogicalSize::new(600, 400).into(),
    })
;
    if matches!(cfg().variant.as_str(), "guard" | "full") {
        // 守卫由 webview 在每个框架、每段脚本之前运行，不靠页面里的 <script>
        b = b.with_initialization_script_for_main_only(std::fs::read_to_string(cfg().web.join("shared/guard.js"))?, false);
    }
    if matches!(cfg().variant.as_str(), "cutonly" | "guard" | "cut" | "full") {
        // 连不上任何地方的代理：漏网的请求也出不去（Windows 用浏览器参数，更全）
        #[cfg(target_os = "linux")]
        {
            b = b.with_proxy_config(wry::ProxyConfig::Http(wry::ProxyEndpoint { host: "127.0.0.1".into(), port: "1".into() }));
        }
        #[cfg(target_os = "macos")]
        {
            b = b.with_proxy_config(wry::ProxyConfig::Http(wry::ProxyEndpoint { host: "127.0.0.1".into(), port: "1".into() }));
        }
    }
    #[cfg(windows)]
    {
        use wry::WebViewBuilderExtWindows as _;
        if let Some(a) = &cfg().plugin_args {
            b = b.with_additional_browser_args(a);
        }
    }
    #[cfg(target_os = "linux")]
    let view = {
        use gtk::prelude::*;
        use wry::WebViewBuilderExtUnix as _;
        // 主 webview 在 vbox 里：换成 Overlay，插件的 webview 放在上面一层的 Fixed 里定位
        let vbox = window.default_vbox()?;
        let main = vbox.children().into_iter().next_back().unwrap();
        vbox.remove(&main);
        let overlay = gtk::Overlay::new();
        overlay.add(&main);
        let fixed = gtk::Fixed::new();
        overlay.add_overlay(&fixed);
        overlay.set_overlay_pass_through(&fixed, true);
        vbox.pack_start(&overlay, true, true, 0);
        overlay.show_all();
        let view = b.build_gtk(&fixed)?;
        {
            use webkit2gtk::WebViewExt;
            use wry::WebViewExtUnix as _;
            // 有的发行版编进了 WebRTC：一律关掉
            if !matches!(cfg().variant.as_str(), "open" | "sandbox" | "strict") && let Some(s) = WebViewExt::settings(&view.webview()) {
                use webkit2gtk::SettingsExt as _;
                s.set_enable_webrtc(false);
            }
            view.webview().connect_enter_fullscreen(|_| {
                ev("fullscreen", json!("拦下"));
                true
            });
        }
        view
    };
    #[cfg(not(target_os = "linux"))]
    let view = b.build_as_child(&window)?;
    // WebRTC 不归代理管：在 WebKit 里关掉它（私有开关，和 wry 设别的开关同一个办法）
    #[cfg(target_os = "macos")]
    if matches!(cfg().variant.as_str(), "cutonly" | "cut" | "full") {
        use objc2::{msg_send, sel};
        use wry::WebViewExtMacOS as _;
        unsafe {
            let prefs = view.webview().configuration().preferences();
            let has: bool = msg_send![&*prefs, respondsToSelector: sel!(_setPeerConnectionEnabled:)];
            ev("note", json!(format!("能关 WebRTC：{has}")));
            if has {
                let _: () = msg_send![&*prefs, _setPeerConnectionEnabled: false];
            }
        }
    }
    RAW.with(|r| *r.borrow_mut() = Some(view));
    // 内容规则：macOS 的代理不管本机和局域网地址，请求在发出前按网址拦。编译规则是异步的，装好了再载入页面
    #[cfg(target_os = "macos")]
    if matches!(cfg().variant.as_str(), "cutonly" | "cut" | "full") {
        block_everything_but_own();
        return Ok(());
    }
    load_raw()?;
    Ok(())
}

fn load_raw() -> wry::Result<()> {
    RAW.with(|r| match r.borrow().as_ref() {
        Some(v) => v.load_url(&plugin_url("plug-a", "index.html")),
        None => Ok(()),
    })
}

#[cfg(target_os = "macos")]
fn block_everything_but_own() {
    use objc2::MainThreadMarker;
    use objc2_foundation::{NSError, NSString};
    use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore};
    use wry::WebViewExtMacOS as _;
    let rules = r#"[
        {"trigger": {"url-filter": ".*"}, "action": {"type": "block"}},
        {"trigger": {"url-filter": "^skplugin://"}, "action": {"type": "ignore-previous-rules"}},
        {"trigger": {"url-filter": "^data:"}, "action": {"type": "ignore-previous-rules"}},
        {"trigger": {"url-filter": "^blob:"}, "action": {"type": "ignore-previous-rules"}}
    ]"#;
    let mtm = MainThreadMarker::new().unwrap();
    let done = block2::RcBlock::new(|list: *mut WKContentRuleList, err: *mut NSError| {
        let ok = match unsafe { list.as_ref() } {
            Some(list) => RAW.with(|r| {
                if let Some(v) = r.borrow().as_ref() {
                    unsafe { v.manager().addContentRuleList(list) };
                }
                true
            }),
            None => false,
        };
        let why = unsafe { err.as_ref() }.map(|e| e.localizedDescription().to_string());
        ev("note", json!(format!("内容规则装上：{ok} {}", why.unwrap_or_default())));
        let _ = load_raw();
    });
    unsafe {
        let store = WKContentRuleListStore::defaultStore(mtm).unwrap();
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&NSString::from_str("skp-block")),
            Some(&NSString::from_str(rules)),
            Some(&done),
        );
    }
}

// ------------------------------------------------------------------ 指挥

fn eval_plugin(app: &AppHandle, js: String) {
    match cfg().mode.as_str() {
        "raw" => {
            let _ = app.run_on_main_thread(move || RAW.with(|r| {
                if let Some(v) = &*r.borrow() {
                    let _ = v.evaluate_script(&js);
                }
            }));
        }
        _ => {
            if let Some(w) = app.get_webview("plugin-a") {
                let _ = w.eval(js);
            }
        }
    }
}
/// 插件 webview 现在停在哪个地址（问外壳，不问页面）。
fn plugin_location(app: &AppHandle) -> String {
    let (tx, rx) = std::sync::mpsc::channel();
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let url = match cfg().mode.as_str() {
            "raw" => RAW.with(|r| r.borrow().as_ref().map(|v| v.url().unwrap_or_default())),
            _ => a.get_webview("plugin-a").map(|w| w.url().map(|u| u.to_string()).unwrap_or_default()),
        };
        let _ = tx.send(url.unwrap_or_default());
    });
    rx.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| "(没有答复)".into())
}
fn eval_main(app: &AppHandle, js: impl Into<String>) {
    if let Some(w) = app.get_webview("main") {
        let _ = w.eval(js.into());
    }
}
fn wait(what: &str, secs: u64) -> bool {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if has(what) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    ev("timeout", json!(what));
    false
}
fn mark(what: &str) {
    ev("mark", json!(what));
    println!("MARK {what} {}", now());
}

/// 每 100 ms 让主界面答一声：主界面卡没卡，由这里说。
fn pinger(app: AppHandle) {
    std::thread::spawn(move || {
        for n in 0u64.. {
            PINGS.lock().unwrap().push((n, now(), None));
            eval_main(&app, format!("window.__probe?.ping({n})"));
            std::thread::sleep(Duration::from_millis(100));
        }
    });
}

#[cfg(windows)]
fn click(app: &AppHandle, x: i32, y: i32) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler as Done;
    use windows_core::HSTRING;
    let send = move |core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2| unsafe {
        for kind in ["mousePressed", "mouseReleased"] {
            let p = json!({"type": kind, "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1}).to_string();
            let _ = core.CallDevToolsProtocolMethod(&HSTRING::from("Input.dispatchMouseEvent"), &HSTRING::from(p), &Done::create(Box::new(|_, _| Ok(()))));
        }
    };
    if cfg().mode == "raw" {
        let _ = app.run_on_main_thread(move || RAW.with(|r| {
            use wry::WebViewExtWindows as _;
            if let Some(v) = &*r.borrow() {
                send(&unsafe { v.controller().CoreWebView2() }.unwrap());
            }
        }));
    } else {
        let label = if cfg().mode == "iframe" { "main" } else { "plugin-a" };
        let _ = app.get_webview(label).unwrap().with_webview(move |p| send(&unsafe { p.controller().CoreWebView2() }.unwrap()));
    }
}
#[cfg(target_os = "linux")]
fn click(_app: &AppHandle, x: i32, y: i32) {
    let out = std::process::Command::new("sh")
        .args(["-c", &format!("w=$(xdotool search --name '^sk-plugin-probe$' | tail -1); xdotool mousemove --window $w {x} {y} click 1")])
        .output();
    if let Ok(o) = out && !o.status.success() {
        ev("click-failed", json!(String::from_utf8_lossy(&o.stderr)));
    }
}
#[cfg(target_os = "macos")]
fn click(_app: &AppHandle, _x: i32, _y: i32) {}

fn kill(app: &AppHandle) {
    match cfg().mode.as_str() {
        "iframe" => eval_main(app, "window.__probe.kill()"),
        "raw" => {
            let _ = app.run_on_main_thread(|| {
                let t = Instant::now();
                #[cfg(target_os = "linux")]
                RAW.with(|r| {
                    use webkit2gtk::WebViewExt as _;
                    use wry::WebViewExtUnix as _;
                    // 只丢掉 webview 的话，死循环的网页进程还会一直占着一个核
                    if let Some(v) = &*r.borrow() {
                        v.webview().terminate_web_process();
                    }
                });
                RAW.with(|r| drop(r.borrow_mut().take()));
                ev("closed", json!({"ms": t.elapsed().as_millis() as u64}));
            });
        }
        _ => {
            let t = Instant::now();
            let r = app.get_webview("plugin-a").map(|w| w.close());
            ev("closed", json!({"ms": t.elapsed().as_millis() as u64, "ok": format!("{r:?}")}));
        }
    }
}

fn conduct(app: AppHandle) {
    if !wait("ready", 60) {
        return finish(&app, 2);
    }
    mark("ready");
    let test = cfg().test.clone();
    if cfg().mode != "iframe" {
        let a = app.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        // 建子 webview 要在主线程
        let _ = app.run_on_main_thread(move || {
            let t = Instant::now();
            let r = plugin_view(&a).map_err(|e| e.to_string());
            ev("note", json!(format!("建插件视图用了 {} ms（主线程）", t.elapsed().as_millis())));
            let _ = tx.send(r);
        });
        match rx.recv_timeout(Duration::from_secs(40)) {
            Ok(Ok(())) => {}
            other => {
                ev("plugin-view-failed", json!(format!("{other:?}")));
                return finish(&app, 3);
            }
        }
        std::thread::sleep(Duration::from_millis(2500));
        let key = last("ready").and_then(|r| r["key"].as_str().map(str::to_owned));
        eval_plugin(&app, format!("window.__begin({}, {})", serde_json::to_string(cfg()).unwrap(), serde_json::to_string(&key).unwrap()));
    }
    match test.as_str() {
        "probes" => {
            if cfg().mode == "iframe" {
                wait("done", 150);
            } else {
                wait("probes", 120);
                eval_main(&app, "window.__probe.finish()");
                // 自己把自己导航走：一次一种，用同一个 webview
                for x in ["nav.formget", "nav.meta", "nav.location"] {
                    eval_plugin(&app, format!("location.href={}", json!(format!("{}?x={x}&http={}", plugin_url("plug-a", "nav.html"), cfg().http))));
                    std::thread::sleep(Duration::from_millis(1500));
                    // 取消以后页面还在不在原处
                    ev("after-nav", json!({"x": x, "url": plugin_location(&app)}));
                }
                wait("host", 5);
            }
        }
        "gesture" => {
            wait("up", 30);
            std::thread::sleep(Duration::from_millis(1000));
            for _ in 0..9 {
                click(&app, 300, 200);
                std::thread::sleep(Duration::from_millis(1700));
            }
            eval_main(&app, "window.__probe.finish()");
            wait("host", 5);
        }
        what => {
            wait("up", 30);
            pinger(app.clone());
            std::thread::sleep(Duration::from_secs(2));
            mark("start");
            if cfg().mode == "iframe" {
                eval_main(&app, format!("window.__probe.start({})", json!(what)));
            } else {
                eval_plugin(&app, format!("window.__run({})", json!(what)));
            }
            let hold = if what == "mem" { 45 } else { 8 };
            let end = Instant::now() + Duration::from_secs(hold);
            while Instant::now() < end {
                std::thread::sleep(Duration::from_millis(100));
                if what == "mem" && last("mem").is_some_and(|v| v.is_string()) {
                    std::thread::sleep(Duration::from_secs(2));
                    break;
                }
            }
            mark("kill");
            kill(&app);
            std::thread::sleep(Duration::from_secs(if what == "hang" { 16 } else { 8 }));
            mark("end");
            ev("note", json!(format!("收到 {} 条 1 MB 的消息", FLOOD.load(std::sync::atomic::Ordering::Relaxed))));
            eval_main(&app, "window.__probe.finish()");
            wait("host", 5);
        }
    }
    finish(&app, 0);
}

fn finish(app: &AppHandle, code: i32) {
    let reports: serde_json::Map<String, Value> = REPORTS.lock().unwrap().iter().filter(|(w, _)| !matches!(w.as_str(), "mem" | "note" | "ready")).cloned().collect();
    let b_heard: Vec<Value> = REPORTS.lock().unwrap().iter().filter(|(w, _)| w == "plug-b").map(|(_, d)| d.clone()).collect();
    let pings: Vec<Value> = PINGS.lock().unwrap().iter().map(|p| json!([p.1, p.2.map(|t| t - p.1)])).collect();
    let out = json!({
        "shell": "tauri", "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
        "acl": env!("SKP_ACL_BUILT") == "1",
        "webview": tauri::webview_version().unwrap_or_default(), "tauri": tauri::VERSION,
        "lan": cfg().lan, "mode": cfg().mode, "variant": cfg().variant, "test": cfg().test, "code": code,
        "reports": reports, "plugB": b_heard, "evidence": *EVIDENCE.lock().unwrap(), "pings": pings,
    });
    std::fs::write(&cfg().out, serde_json::to_vec_pretty(&out).unwrap()).unwrap();
    println!("MARK written {}", now());
    let app = app.clone();
    // 窗口可能已经卡住：给它一点时间，不行就直接结束
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(4));
        std::process::exit(0);
    });
    app.exit(0);
}

fn main() {
    let file = std::env::var("SKP_CONFIG").expect("SKP_CONFIG");
    let mut c: Cfg = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
    c.plugin_base = plugin_url("{id}", "").trim_end_matches('/').to_owned();
    c.transport = match c.mode.as_str() {
        "iframe" => "port",
        "raw" => "ipc",
        _ => "scheme",
    }
    .to_owned();
    if c.path_base {
        c.plugin_base = if WORK_AROUND { "http://skplugin.localhost/{id}" } else { "skplugin://localhost/{id}" }.to_owned();
    }
    CFG.set(c).ok();
    T0.set(Instant::now()).ok();
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("skplugin", |ctx, req| serve(ctx.webview_label(), req.uri(), req.method().as_str(), req.body()))
        .invoke_handler(tauri::generate_handler![probe_config, probe_report, canary, backend_state, pong])
        .setup(|app| {
            main_window(app.handle())?;
            let h = app.handle().clone();
            std::thread::spawn(move || conduct(h));
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap();
    app.run(|_, e| {
        // 插件窗口关掉不算退出
        if let tauri::RunEvent::ExitRequested { api, code, .. } = e && code.is_none() {
            api.prevent_exit();
        }
    });
}
