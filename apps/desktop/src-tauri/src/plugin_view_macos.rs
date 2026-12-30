//! A plugin's view on macOS: a WKWebView with a store of its own. The proxy doesn't cover this
//! computer's and the local network's addresses there, nor WebRTC: a content rule list stops every
//! request but the page's own before it is sent, and WebRTC is switched off in WebKit's
//! preferences. Neither the rules nor the page's policy cover all connections made ahead of a request:
//! the view is told that it may reach no host at all. Without all of it the page is not loaded.

use std::sync::Arc;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, NSObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{ClassType as _, MainThreadMarker, MainThreadOnly, class, define_class, msg_send, sel};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{
    NSArray, NSDataBase64EncodingOptions, NSDictionary, NSError, NSSet, NSString, NSURL,
};
use objc2_web_kit::{
    WKContentRuleList, WKContentRuleListStore, WKFrameInfo, WKMediaCaptureType, WKNavigationAction,
    WKOpenPanelParameters, WKPermissionDecision, WKPreferences, WKSecurityOrigin, WKUIDelegate,
    WKWebView, WKWebViewConfiguration, WKWebsiteDataStore, WKWindowFeatures,
};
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

define_class!(
    /// What the page asks of the program's window: nothing is given. In place of wry's delegate,
    /// which opens the file dialog; what isn't answered here (alert, confirm, prompt) WebKit
    /// answers without asking anyone.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SKPluginUIDelegate"]
    struct Deny;

    unsafe impl NSObjectProtocol for Deny {}

    unsafe impl WKUIDelegate for Deny {
        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn open_panel(
            &self,
            _view: &WKWebView,
            _parameters: &WKOpenPanelParameters,
            _frame: &WKFrameInfo,
            done: &block2::Block<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            done.call((std::ptr::null_mut(),));
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        fn capture(
            &self,
            _view: &WKWebView,
            _origin: &WKSecurityOrigin,
            _frame: &WKFrameInfo,
            _kind: WKMediaCaptureType,
            decide: &block2::Block<dyn Fn(WKPermissionDecision)>,
        ) {
            decide.call((WKPermissionDecision::Deny,));
        }

        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn window(
            &self,
            _view: &WKWebView,
            _configuration: &WKWebViewConfiguration,
            _action: &WKNavigationAction,
            _features: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            None
        }
    }
);

thread_local! {
    /// WebKit holds its delegate weakly: one for every view, kept for good.
    static DENY: std::cell::OnceCell<Retained<Deny>> = const { std::cell::OnceCell::new() };
}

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

/// The view can be kept from every host, WebRTC be switched off, the keyboard kept from a page that wants
/// it, the web process ended, and what a page puts into the network's process seen: all by private methods
/// (as wry sets other switches), so asked for first. A plugin is not run with one of them missing.
pub fn can_isolate() -> bool {
    let has = |class: &AnyClass, sel| class.instance_method(sel).is_some();
    let view = class!(WKWebView);
    has(class!(WKPreferences), sel!(_setPeerConnectionEnabled:))
        && has(
            class!(WKPreferences),
            sel!(_setAllowsPictureInPictureMediaPlayback:),
        )
        && has(view, sel!(_setShouldSuppressFirstResponderChanges:))
        && has(view, sel!(_webProcessIdentifier))
        && has(
            class!(WKWebViewConfiguration),
            sel!(_setAllowedNetworkHosts:),
        )
        && has(class!(WKWebsiteDataStore), sel!(_networkProcessIdentifier))
}

pub fn build(
    window: &WebviewWindow,
    builder: wry::WebViewBuilder<'_>,
    server: &Arc<Server>,
    id: &str,
) -> Result<wry::WebView> {
    use wry::{WebViewBuilderExtDarwin as _, WebViewBuilderExtMacos as _};
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let (s, id) = (server.clone(), id.to_owned());
    // SAFETY: on the main thread; can_isolate found the method, which copies the set
    let configuration = unsafe {
        let c = WKWebViewConfiguration::new(mtm);
        // (wry leaves the session of a configuration that it is given as it is)
        c.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
        if !super::leaks(super::Wall::Hosts) {
            // A connection made ahead of a request (<link rel=preconnect>, and to where a link leads as
            // soon as it is clicked, by a script too) carries nothing. But the name it looks for does, to
            // all of the local network where that ends in .local; and macOS asks the user, in this
            // program's name, whether it may go there.
            let nowhere = NSSet::<NSString>::new();
            let _: () = msg_send![&*c, _setAllowedNetworkHosts: &*nowhere];
        }
        c
    };
    let nowhere = wry::ProxyConfig::Http(wry::ProxyEndpoint {
        host: "127.0.0.1".into(),
        port: "1".into(),
    });
    let builder = if super::leaks(super::Wall::Requests) {
        builder
    } else {
        builder.with_proxy_config(nowhere)
    };
    let view = builder
        .with_webview_configuration(configuration)
        // (the system fetches the page of a link that is pressed hard, past the rules and the proxy)
        .with_allow_link_preview(false)
        .with_on_web_content_process_terminate_handler(move || {
            super::ended(&s, &id, End::Crashed);
        })
        .build_as_child(window)?;
    // SAFETY: can_isolate found the method; a BOOL argument, no result
    unsafe {
        let preferences = view.webview().configuration().preferences();
        let on = super::leaks(super::Wall::WebRtc);
        let _: () = msg_send![&*preferences, _setPeerConnectionEnabled: on];
        // wry lets every view fill the screen and float a video over other programs: after one click a page
        // could draw a window of the program there, or one that asks for a password
        preferences.setElementFullscreenEnabled(false);
        let _: () = msg_send![&*preferences, _setAllowsPictureInPictureMediaPlayback: false];
        if !super::leaks(super::Wall::Paste) && !no_paste_button(&preferences) {
            tracing::warn!(
                "plugin view: this WebKit has no switch for its button to paste, only bridge.js keeps \
                 a page from it"
            );
        }
        // As soon as a field of a page has the focus, also by its script, WebKit gives the view the
        // keyboard of the window, from wherever the user is typing. Not this one: it has it when the user
        // clicks into it, and when the program gives it (AppKit's own ways, which this leaves alone)
        let _: () = msg_send![&*view.webview(), _setShouldSuppressFirstResponderChanges: true];
    }
    let network = network(&view.webview());
    BEFORE.set((network, footprint(network)));
    DENY.with(|d| {
        let deny = d.get_or_init(|| {
            // SAFETY: NSObject's init on a new object without fields
            unsafe { msg_send![Deny::alloc(mtm), init] }
        });
        // SAFETY: on the main thread; the delegate outlives every view
        unsafe {
            view.webview()
                .setUIDelegate(Some(ProtocolObject::from_ref(&**deny)));
        }
    });
    no_menu(window, &view.webview())?;
    Ok(view)
}

/// When a page wants to read the clipboard after a click, WebKit puts a button "Paste" next to the
/// pointer: one more click there, and the page has what the user copied in another program. bridge.js
/// takes the ways to ask for that away; this is WebKit's own switch. It has no method of its own, so it
/// is looked for by its name among all there are. Whether it was found.
///
/// # Safety
/// On the main thread.
unsafe fn no_paste_button(preferences: &WKPreferences) -> bool {
    fn is_it(feature: &AnyObject) -> bool {
        // SAFETY: every feature has a key, a string
        let key: Option<Retained<NSString>> = unsafe { msg_send![feature, key] };
        key.is_some_and(|k| k.to_string() == "DOMPasteAccessRequestsEnabled")
    }
    let class = WKPreferences::class();
    let can = |sel: Sel| class.instance_method(sel).is_some();
    let lists = |sel: Sel| class.class_method(sel).is_some();
    let mut found = false;
    // SAFETY: each method is asked for first; the types are those of WKPreferencesPrivate.h
    unsafe {
        // (with both of these a page would be given it without even a button; they are off by default)
        if can(sel!(_setDOMPasteAllowed:)) {
            let _: () = msg_send![preferences, _setDOMPasteAllowed: false];
        }
        if can(sel!(_setJavaScriptCanAccessClipboard:)) {
            let _: () = msg_send![preferences, _setJavaScriptCanAccessClipboard: false];
        }
        if lists(sel!(_features)) && can(sel!(_setEnabled:forFeature:)) {
            let all: Option<Retained<NSArray<AnyObject>>> = msg_send![class, _features];
            for f in all.iter().flat_map(|a| a.iter()).filter(|f| is_it(f)) {
                let _: () = msg_send![preferences, _setEnabled: false, forFeature: &*f];
                found = true;
            }
        }
        if lists(sel!(_internalDebugFeatures)) && can(sel!(_setEnabled:forInternalDebugFeature:)) {
            let all: Option<Retained<NSArray<AnyObject>>> =
                msg_send![class, _internalDebugFeatures];
            for f in all.iter().flat_map(|a| a.iter()).filter(|f| is_it(f)) {
                let _: () =
                    msg_send![preferences, _setEnabled: false, forInternalDebugFeature: &*f];
                found = true;
            }
        }
    }
    found
}

thread_local! {
    /// The window's own view: the only one with a menu.
    static MAIN: std::cell::Cell<*const AnyObject> = const { std::cell::Cell::new(std::ptr::null()) };
}

/// No menu for a right click: WebKit's downloads and shares links and searches the web for what is
/// selected. WebKit asks the view itself before it opens one, and wry's class of views doesn't answer
/// that, so an answer is added to it. The window's own web view is of that class as well, and keeps its menu.
fn no_menu(window: &WebviewWindow, view: &WKWebView) -> Result<()> {
    unsafe extern "C-unwind" fn open(
        this: &AnyObject,
        _asked: Sel,
        menu: &AnyObject,
        event: *mut AnyObject,
    ) {
        // SAFETY: called by AppKit with a view, an NSMenu and an NSEvent, on the main thread
        unsafe {
            if std::ptr::eq(this, MAIN.get()) {
                let _: () = msg_send![super(this, WKWebView::class()), willOpenMenu: menu, withEvent: event];
            } else {
                let _: () = msg_send![menu, removeAllItems]; // (one without items isn't opened)
            }
        }
    }
    type Open = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, *mut AnyObject);
    window.with_webview(|main| MAIN.set(main.inner().cast_const().cast()))?;
    let view: &AnyObject = view;
    // the class right below WebKit's (what watches a view's properties may have put another over it)
    let mut class = view.class();
    while let Some(up) = class.superclass() {
        if up == WKWebView::class() {
            let asked = sel!(willOpenMenu:withEvent:);
            // SAFETY: a method that returns nothing and is given two objects, as its types say. With one
            // there already (from the view before) this does nothing.
            let open = unsafe {
                let open = std::mem::transmute::<Open, Imp>(open);
                let class: *const AnyClass = class;
                objc2::ffi::class_addMethod(class.cast_mut(), asked, open, c"v@:@@".as_ptr());
                open
            };
            // (should wry answer it some day, ours isn't there: then no view, rather than one with a menu)
            let there = class.instance_method(asked).map(|m| m.implementation());
            return match there {
                Some(there) if std::ptr::fn_addr_eq(there, open) => Ok(()),
                _ => Err("another answers for the menu of the view".into()),
            };
        }
        class = up;
    }
    Err("the view is of another class than wry's".into())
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
            if !super::leaks(super::Wall::Requests) {
                unsafe { v.view.manager().addContentRuleList(list) };
            }
        });
        if let Err(e) = super::load_now(&id, &url) {
            tracing::error!("plugin view: {e}");
        }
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

/// The system's framework: the same until the program ends.
pub fn version(_shown: &Shown) -> String {
    String::new()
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

/// The page as it is drawn, as a JPEG in base 64; "" for none.
pub fn picture(view: &wry::WebView, then: impl FnOnce(String) + 'static) {
    picture_of(&view.webview(), then);
}

/// The same of the window's own page (tests, probe.rs).
#[cfg(feature = "probe")]
pub fn draw(main: tauri::webview::PlatformWebview, then: impl FnOnce(String) + 'static) {
    // SAFETY: the main web view, on the main thread
    let view: Option<&WKWebView> = unsafe { main.inner().cast::<WKWebView>().as_ref() };
    match view {
        Some(view) => picture_of(view, then),
        None => then(String::new()),
    }
}

fn picture_of(view: &WKWebView, then: impl FnOnce(String) + 'static) {
    let then = std::cell::Cell::new(Some(then));
    let done = block2::RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
        // SAFETY: null, or an image that lives through this call
        let jpeg = unsafe { image.as_ref() }.and_then(|i| {
            let rep = NSBitmapImageRep::imageRepWithData(&*i.TIFFRepresentation()?)?;
            // SAFETY: no properties, so none of a wrong type
            unsafe {
                rep.representationUsingType_properties(
                    NSBitmapImageFileType::JPEG,
                    &NSDictionary::new(),
                )
            }
        });
        let plain = NSDataBase64EncodingOptions::empty();
        let text = jpeg.map(|d| d.base64EncodedStringWithOptions(plain).to_string());
        if let Some(then) = then.take() {
            then(text.unwrap_or_default());
        }
    });
    // SAFETY: on the main thread; the block is kept by the view until it is called
    unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &done) };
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

thread_local! {
    /// The process below, and what it took when the open view was made.
    static BEFORE: std::cell::Cell<(i32, u64)> = const { std::cell::Cell::new((0, 0)) };
}

/// WebKit's one process for the network's part of every view: what a page puts into blobs is in the
/// memory of that, not in the page's own (nor in files: the view's session leaves nothing behind).
fn network(view: &WKWebView) -> i32 {
    // SAFETY: on the main thread; can_isolate found the method, which returns a pid_t
    unsafe {
        let store = view.configuration().websiteDataStore();
        msg_send![&*store, _networkProcessIdentifier]
    }
}

/// Of the open view's own process, and what the network's grew by since.
pub fn memory(shown: &Shown) -> u64 {
    let (pid, before) = BEFORE.get();
    let now = network(&shown.view.webview());
    let taken = footprint(now);
    // The least it was: what the view before had left goes only now and then. (Another process than then:
    // WebKit started it anew, and all of it is since)
    let before = if now == pid { before.min(taken) } else { 0 };
    BEFORE.set((now, before));
    footprint(process(shown)) + (taken - before)
}

fn footprint(pid: i32) -> u64 {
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
