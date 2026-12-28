//! A plugin's view on macOS: a WKWebView with a store of its own. The proxy doesn't cover this
//! computer's and the local network's addresses there, nor WebRTC: a content rule list stops every
//! request but the page's own before it is sent, and WebRTC is switched off in WebKit's
//! preferences. Without both the page is not loaded.

use std::sync::Arc;

use objc2::runtime::AnyClass;
use objc2::{MainThreadMarker, class, msg_send, sel};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore};
use sk_server::app::Server;
use sk_server::plugins::End;
use tauri::WebviewWindow;
use wry::WebViewExtMacOS as _;

use super::{Place, Shown};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const RULES: &str = r#"[
    {"trigger": {"url-filter": ".*"}, "action": {"type": "block"}},
    {"trigger": {"url-filter": "^skplugin://"}, "action": {"type": "ignore-previous-rules"}},
    {"trigger": {"url-filter": "^data:"}, "action": {"type": "ignore-previous-rules"}},
    {"trigger": {"url-filter": "^blob:"}, "action": {"type": "ignore-previous-rules"}}
]"#;

/// WebRTC can be switched off, and the web process ended: both by private methods (as wry sets
/// other switches), so asked for first. A plugin is not run with one of them missing.
pub fn can_isolate() -> bool {
    let has = |class: &AnyClass, sel| class.instance_method(sel).is_some();
    has(class!(WKPreferences), sel!(_setPeerConnectionEnabled:))
        && has(class!(WKWebView), sel!(_webProcessIdentifier))
}

pub fn build(
    window: &WebviewWindow,
    builder: wry::WebViewBuilder<'_>,
    server: &Arc<Server>,
    id: &str,
) -> Result<wry::WebView> {
    use wry::WebViewBuilderExtDarwin as _;
    let (s, id) = (server.clone(), id.to_owned());
    let view = builder
        .with_proxy_config(wry::ProxyConfig::Http(wry::ProxyEndpoint {
            host: "127.0.0.1".into(),
            port: "1".into(),
        }))
        .with_on_web_content_process_terminate_handler(move || {
            super::ended(&s, &id, End::Crashed);
        })
        .build_as_child(window)?;
    // SAFETY: can_isolate found the method; a BOOL argument, no result
    unsafe {
        let preferences = view.webview().configuration().preferences();
        let _: () = msg_send![&*preferences, _setPeerConnectionEnabled: false];
    }
    Ok(view)
}

/// Compiles the rules, puts them in place, then loads the page: compiling is asynchronous.
pub fn load(server: &Arc<Server>, id: &str, url: String) -> Result<()> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let (server, id) = (server.clone(), id.to_owned());
    let done = block2::RcBlock::new(move |list: *mut WKContentRuleList, error: *mut NSError| {
        // SAFETY: WebKit hands over a list or an error, valid during the call
        let list = unsafe { list.as_ref() };
        let Some(list) = list else {
            let why = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
            tracing::error!("plugin view: no content rules: {}", why.unwrap_or_default());
            super::ended(&server, &id, End::Failed);
            return;
        };
        super::with(&id, |v| {
            // SAFETY: on the main thread, a live content controller
            unsafe { v.view.manager().addContentRuleList(list) };
            let _ = v.view.load_url(&url);
        });
    });
    // SAFETY: on the main thread; the block is copied by WebKit
    unsafe {
        let store = WKContentRuleListStore::defaultStore(mtm).ok_or("no content rule store")?;
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&NSString::from_str("spaceknife-plugins")),
            Some(&NSString::from_str(RULES)),
            Some(&done),
        );
    }
    Ok(())
}

pub fn place(view: &wry::WebView, place: Place) {
    let _ = view.set_bounds(place.rect());
}

pub fn focus_main(main: tauri::webview::PlatformWebview) {
    // SAFETY: the main web view and its window, on the main thread
    unsafe {
        let view: *mut objc2::runtime::AnyObject = main.inner().cast();
        let window: *mut objc2::runtime::AnyObject = msg_send![view, window];
        if !window.is_null() {
            let _: bool = msg_send![window, makeFirstResponder: view];
        }
    }
}

fn process(shown: &Shown) -> i32 {
    // SAFETY: can_isolate found the method; it returns a pid_t
    unsafe { msg_send![&*shown.view.webview(), _webProcessIdentifier] }
}

pub fn end_process(shown: &Shown) {
    let pid = process(shown);
    if pid > 1 {
        // SAFETY: a signal to the view's own web process
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
}

pub fn memory(shown: &Shown) -> u64 {
    let pid = process(shown);
    if pid <= 1 {
        return 0;
    }
    // SAFETY: a zeroed struct of the version asked for
    unsafe {
        let mut u: libc::rusage_info_v4 = std::mem::zeroed();
        let r = libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, (&raw mut u).cast());
        if r == 0 { u.ri_phys_footprint } else { 0 }
    }
}

#[cfg(feature = "probe")]
pub fn click(_shown: &Shown) {}
