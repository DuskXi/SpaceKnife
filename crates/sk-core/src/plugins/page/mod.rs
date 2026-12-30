//! What a plugin's view gets for an address (docs/plugins.md, section 2.1): the files the user
//! agreed to, from memory, and the program's own under `/_sk/`; every answer with a policy that
//! lets the page load from its own address and nothing else.
//!
//! The answers are made here, once, for both shells. A shell only hands them on.

mod built;

use std::sync::Arc;

pub use built::unbuilt;

use super::package::Files;

/// The scheme of plugins' pages. Each plugin has a host of its own, so an origin of its own.
pub const SCHEME: &str = "skplugin";
/// Files under this belong to the program, whatever a plugin has there.
const OWN: &str = "_sk/";

/// Runs in a plugin's page before anything of the plugin's, put there by the web view itself: the
/// channel to the program, and the interfaces that reach the network gone (the last line of
/// defence, never the only one).
pub const BRIDGE: &str = include_str!("bridge.js");
/// The page that tries the walls before the first plugin's is shown (check.html), and the host it
/// has: no plugin's, an id has a dot in it.
pub const CHECK: &str = include_str!("check.html");
pub const CHECK_ID: &str = "check";
pub const CHECK_HOST: &str = "check.localhost";
pub const V1_JS: &str = include_str!("v1.js");
pub const V1_CSS: &str = include_str!("v1.css");

/// Longest text a page may send in one message, and is sent.
pub const MAX_MESSAGE: usize = 1 << 20;

/// How a shell's web view writes a custom scheme's addresses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Addresses {
    /// `skplugin://<id>.localhost/`
    Scheme,
    /// WebView2 through wry: `http://skplugin.<id>.localhost/`
    Http,
}

impl Addresses {
    /// Those of the Tauri shell on this system.
    pub const fn tauri() -> Addresses {
        if cfg!(windows) {
            Addresses::Http
        } else {
            Addresses::Scheme
        }
    }

    /// A plugin's own address, with the slash at its end.
    pub fn base(self, id: &str) -> String {
        match self {
            Addresses::Scheme => format!("{SCHEME}://{id}.localhost/"),
            Addresses::Http => format!("http://{SCHEME}.{id}.localhost/"),
        }
    }
}

/// An answer to a request of a plugin's page.
#[derive(Clone, Debug)]
pub struct Answer {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Arc<[u8]>,
}

/// A plugin's page: the files it may load.
#[derive(Clone, Debug)]
pub struct Page {
    base: String,
    entry: String,
    files: Files,
}

impl Page {
    pub fn new(id: &str, entry: &str, files: Files, addresses: Addresses) -> Page {
        Page {
            base: addresses.base(id),
            entry: entry.to_owned(),
            files,
        }
    }

    /// The address of its own files, with the slash at its end.
    pub fn base(&self) -> &str {
        &self.base
    }

    /// The address the view opens.
    pub fn url(&self) -> String {
        format!("{}{}", self.base, encode(&self.entry))
    }

    /// Whether the view may go to `url`: its own pages only.
    pub fn owns(&self, url: &str) -> bool {
        url.starts_with(&self.base)
    }

    /// The answer to a request for `path` (as it is in the address, with or without the first
    /// slash; no query).
    pub fn answer(&self, method: &str, path: &str) -> Answer {
        let found = decode(path.trim_start_matches('/')).and_then(|p| self.find(&p));
        let (status, kind, body) = match found {
            _ if method != "GET" && method != "HEAD" => (405, TEXT, no_body()),
            Some((kind, body)) => (200, kind, body),
            None => (404, TEXT, no_body()),
        };
        Answer {
            status,
            headers: vec![
                ("content-type", kind.to_owned()),
                ("content-security-policy", self.policy()),
                ("permissions-policy", NO_FEATURES.to_owned()),
                ("referrer-policy", "no-referrer".to_owned()),
                ("x-content-type-options", "nosniff".to_owned()),
                ("x-dns-prefetch-control", "off".to_owned()),
                ("cache-control", "no-store".to_owned()),
                // the page's origin is opaque (sandbox): its fonts and modules are cross-origin
                // requests to its own address
                ("access-control-allow-origin", "*".to_owned()),
            ],
            body,
        }
    }

    fn find(&self, path: &str) -> Option<(&'static str, Arc<[u8]>)> {
        if let Some(own) = path.strip_prefix(OWN) {
            return match own {
                "v1.js" => Some((JS, V1_JS.as_bytes().into())),
                "v1.css" => Some((CSS, V1_CSS.as_bytes().into())),
                _ => None,
            };
        }
        // a key of the map or nothing: there is no way out of the plugin's own files
        let body = self.files.get(path)?.clone();
        Some((kind_of(path), body))
    }

    /// Sources written out, not `'self'`: the page is sandboxed, its origin is opaque, and what
    /// `'self'` means then is not the same everywhere.
    fn policy(&self) -> String {
        let own = self.base.as_str();
        [
            "default-src 'none'".to_owned(),
            format!("script-src {own}"),
            format!("style-src {own} 'unsafe-inline'"),
            format!("img-src {own} data: blob:"),
            format!("font-src {own} data:"),
            format!("media-src {own} data: blob:"),
            "connect-src 'none'".to_owned(),
            "frame-src 'none'".to_owned(),
            "worker-src 'none'".to_owned(),
            "object-src 'none'".to_owned(),
            "manifest-src 'none'".to_owned(),
            "base-uri 'none'".to_owned(),
            "form-action 'none'".to_owned(),
            "frame-ancestors 'none'".to_owned(),
            "webrtc 'block'".to_owned(),
            "sandbox allow-scripts".to_owned(),
        ]
        .join("; ")
    }
}

const TEXT: &str = "text/plain; charset=utf-8";
const JS: &str = "text/javascript; charset=utf-8";
const CSS: &str = "text/css; charset=utf-8";

const NO_FEATURES: &str = "accelerometer=(), autoplay=(), bluetooth=(), camera=(), \
    clipboard-read=(), clipboard-write=(), display-capture=(), fullscreen=(), geolocation=(), \
    gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), local-fonts=(), \
    magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), \
    publickey-credentials-get=(), screen-wake-lock=(), serial=(), storage-access=(), usb=(), \
    web-share=(), window-management=(), xr-spatial-tracking=()";

fn no_body() -> Arc<[u8]> {
    Arc::from(&[][..])
}

fn kind_of(path: &str) -> &'static str {
    let ending = path.rsplit('/').next().unwrap_or("").rsplit_once('.');
    match ending.map(|(_, e)| e.to_ascii_lowercase()).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => JS,
        Some("css") => CSS,
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("mp3") => "audio/mpeg",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("txt" | "md" | "csv") => TEXT,
        _ => "application/octet-stream",
    }
}

/// `%20` and the like in a path, one level; None when it isn't UTF-8 then.
fn decode(path: &str) -> Option<String> {
    let b = path.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = path.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A plugin's path in an address: its names have only ASCII, so few characters need it.
fn encode(path: &str) -> String {
    path.chars()
        .map(|c| match c {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '/' | '.' | '_' | '-' => c.to_string(),
            c => format!("%{:02X}", c as u32),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::package::Collector;
    use super::*;

    fn page(addresses: Addresses) -> Page {
        let mut c = Collector::default();
        for (p, text) in [
            ("web/index.html", "<p>"),
            ("web/my file (1).js", "1"),
            ("_sk/v1.js", "the plugin's own"),
            ("plugin.toml", ""),
        ] {
            assert!(c.wants(p).unwrap());
            c.add(p, text.into()).unwrap();
        }
        Page::new("lenny.page", "web/index.html", c.done(), addresses)
    }

    #[test]
    fn its_own_files_and_nothing_else() {
        let p = page(Addresses::Scheme);
        let ok = |path: &str| {
            let a = p.answer("GET", path);
            (a.status == 200).then(|| String::from_utf8(a.body.to_vec()).unwrap())
        };
        assert_eq!(ok("/web/index.html").as_deref(), Some("<p>"));
        assert_eq!(ok("/web/my%20file%20(1).js").as_deref(), Some("1"));
        assert!(ok("/_sk/v1.js").unwrap().contains("sk"));
        assert_ne!(ok("/_sk/v1.js").as_deref(), Some("the plugin's own"));
        for no in [
            "/",
            "/web",
            "/web/",
            "/web/../plugin.toml",
            "/web/%2e%2e/plugin.toml",
            "/..%2f..%2fetc/passwd",
            "/%2fetc/passwd",
            "/C:/Windows/win.ini",
            "/_sk/",
            "/_sk/bridge.js",
            "/_sk/../plugin.toml",
            "/%",
            "/%zz",
            "/%ff",
            "/WEB/index.html",
            "/web%5cindex.html",
        ] {
            assert_eq!(ok(no), None, "{no}");
        }
        assert_eq!(p.answer("POST", "/web/index.html").status, 405);
    }

    #[test]
    fn every_answer_has_the_policy() {
        for (addresses, base) in [
            (Addresses::Scheme, "skplugin://lenny.page.localhost/"),
            (Addresses::Http, "http://skplugin.lenny.page.localhost/"),
        ] {
            let p = page(addresses);
            assert_eq!(p.url(), format!("{base}web/index.html"));
            for (method, path) in [
                ("GET", "/web/index.html"),
                ("GET", "/none"),
                ("PUT", "/x"),
                ("GET", "/_sk/v1.css"),
            ] {
                let a = p.answer(method, path);
                let csp = &a
                    .headers
                    .iter()
                    .find(|h| h.0 == "content-security-policy")
                    .unwrap()
                    .1;
                assert!(csp.starts_with("default-src 'none'; "), "{csp}");
                assert!(
                    csp.contains("connect-src 'none'") && csp.ends_with("sandbox allow-scripts")
                );
                // the only address in it is the plugin's own
                let sources: Vec<&str> = csp
                    .split([' ', ';'])
                    .filter(|s| s.contains("://") || s.contains('*'))
                    .collect();
                assert!(sources.iter().all(|s| *s == base), "{sources:?}");
            }
            assert!(p.owns(&format!("{base}x")));
            assert!(!p.owns("skplugin://lenny.page.localhost.evil.test/"));
            assert!(!p.owns("http://skplugin.lenny.other.localhost/"));
        }
    }

    #[test]
    fn kinds() {
        assert_eq!(kind_of("a/b.HTML"), "text/html; charset=utf-8");
        assert_eq!(kind_of("a.js/b"), "application/octet-stream");
        assert_eq!(kind_of("a.exe"), "application/octet-stream");
    }
}
