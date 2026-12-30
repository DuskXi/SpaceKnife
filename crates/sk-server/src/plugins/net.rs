//! Requests sent for a plugin (docs/plugins.md, section 7). The page itself reaches no network; it
//! names one of its addresses and a path, and this sends the request: only below that address, only
//! to the kind of machine the user agreed to, without following a redirect, with the user's key put
//! in here and taken out of whatever comes back.
//!
//! The name is resolved once, every address looked at, and the connection made to one that was
//! looked at: a name that says something else a moment later (DNS rebinding) changes nothing.

use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use bytes::Bytes;
use futures_util::future::poll_fn;
use hyper::body::Body as _;
use hyper::header::{HeaderMap, HeaderName, HeaderValue};
use sk_core::plugins::address::{Address, Reach, reach_of};
use sk_core::plugins::manifest::{PLAIN_HEADERS, header_ok};
use sk_core::update::proxy::{self, Route};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_rustls::TlsConnector;

/// To resolve, connect and agree on TLS.
const CONNECT: Duration = Duration::from_secs(15);
/// Between two pieces of the answer (a model may think for a while).
const IDLE: Duration = Duration::from_secs(120);
/// For the answer to begin: a model on this computer may have to be loaded first, and says nothing
/// until its first word. The user, or the page, can stop it at any time.
const BEGIN: Duration = Duration::from_secs(600);
/// The whole answer.
pub const MAX_ANSWER: u64 = 32 << 20;
/// Largest piece handed on at once.
const PIECE: usize = 64 << 10;

/// Why a request failed: a code for the plugin and a text (English, for its author).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetError {
    pub code: &'static str,
    pub message: String,
}

pub fn fail<T>(code: &'static str, message: impl Into<String>) -> Result<T, NetError> {
    Err(NetError {
        code,
        message: message.into(),
    })
}

/// Where a request goes and what the user agreed to for it.
#[derive(Clone, Debug)]
pub struct Target {
    pub address: Address,
    pub reach: Reach,
}

pub struct Request {
    pub target: Target,
    /// below the address, with a query
    pub path: String,
    pub post: bool,
    /// the plugin's own, checked by [`headers_of`]
    pub headers: HeaderMap,
    /// the user's keys: the header, the whole value, and the key in it
    pub keys: Vec<(HeaderName, HeaderValue, String)>,
    pub body: Vec<u8>,
}

/// What comes back, in order.
#[derive(Debug, PartialEq, Eq)]
pub enum Part {
    Head {
        status: u16,
        headers: Vec<(String, String)>,
    },
    Text(String),
}

/// Ports of this program, where no plugin has business.
pub type OwnPorts = Vec<u16>;

/// The headers a plugin sets itself: a few plain ones and those its manifest names for the address
/// (`named`, which the user was shown), and none that is a key's (`keys`).
pub fn headers_of<'a>(
    given: impl Iterator<Item = (&'a str, &'a str)>,
    named: &[String],
    keys: &[(HeaderName, HeaderValue, String)],
) -> Result<HeaderMap, NetError> {
    let mut out = HeaderMap::new();
    for (name, value) in given {
        let (Ok(n), Ok(v)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(value),
        ) else {
            return fail("BAD_REQUEST", format!("header {name:?} is not valid"));
        };
        let plain = PLAIN_HEADERS.contains(&n.as_str());
        let named = named.iter().any(|h| h == n.as_str()) && header_ok(n.as_str());
        if !(plain || named) || n == "authorization" || keys.iter().any(|k| k.0 == n) {
            return fail(
                "BAD_REQUEST",
                format!("header {name:?} is not in the manifest's `headers` of this endpoint"),
            );
        }
        if out.len() >= 32 || value.len() > 4096 {
            return fail("BAD_REQUEST", "too many or too long headers");
        }
        out.append(n, v);
    }
    Ok(out)
}

/// The kind of machine behind an address the user typed, as it resolves now; Err: no request will
/// go there, or it doesn't resolve.
pub async fn look_up(a: &Address) -> Result<Reach, LookUp> {
    let found = tokio::time::timeout(CONNECT, resolve(a)).await;
    let Ok(Ok(all)) = found else {
        return Err(LookUp::Unknown);
    };
    let kinds: Vec<Option<Reach>> = all.iter().map(|ip| reach_of(*ip)).collect();
    // the nearest one counts: a name that is this computer's as well as a public one is this
    // computer's
    for r in [Reach::Loopback, Reach::Lan, Reach::Public] {
        if kinds.contains(&Some(r)) {
            return Ok(r);
        }
    }
    Err(LookUp::Refused)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LookUp {
    /// link-local, multicast, reserved …
    Refused,
    /// the name doesn't resolve now
    Unknown,
}

async fn resolve(a: &Address) -> std::io::Result<Vec<IpAddr>> {
    if let Some(ip) = a.ip() {
        return Ok(vec![ip]);
    }
    // names of this computer, whatever a DNS server says about them (RFC 6761)
    if a.host == "localhost" || a.host.ends_with(".localhost") {
        return Ok(vec![
            [127, 0, 0, 1].into(),
            std::net::Ipv6Addr::LOCALHOST.into(),
        ]);
    }
    let found = tokio::net::lookup_host((a.host.as_str(), a.port)).await?;
    Ok(found.map(|s| s.ip()).collect())
}

/// The addresses of `t` a connection may be made to.
async fn allowed(t: &Target, own: &OwnPorts) -> Result<Vec<SocketAddr>, NetError> {
    let a = &t.address;
    if !a.allows(t.reach) {
        return fail(
            "NET_REFUSED",
            "http is only for this computer and the local network, by an IP address or a local name",
        );
    }
    let all = match resolve(a).await {
        Ok(all) if !all.is_empty() => all,
        _ => return fail("NET_FAILED", format!("{} does not resolve", a.host)),
    };
    let fit: Vec<SocketAddr> = all
        .iter()
        .filter(|ip| reach_of(**ip) == Some(t.reach))
        .map(|ip| SocketAddr::new(*ip, a.port))
        .collect();
    if fit.is_empty() {
        let what = "it resolves to an address of another kind than the user agreed to";
        return fail("NET_REFUSED", format!("{}: {what}", a.host));
    }
    if t.reach == Reach::Loopback && own.contains(&a.port) {
        return fail("NET_REFUSED", "that is SpaceKnife itself");
    }
    Ok(fit)
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

fn tls() -> Result<TlsConnector, NetError> {
    static TLS: OnceLock<Option<Arc<tokio_rustls::rustls::ClientConfig>>> = OnceLock::new();
    let made = TLS.get_or_init(|| {
        use rustls_platform_verifier::BuilderVerifierExt as _;
        let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
        let config = tokio_rustls::rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .ok()?
            .with_platform_verifier()
            .ok()?;
        Some(Arc::new(config.with_no_client_auth()))
    });
    match made {
        Some(c) => Ok(TlsConnector::from(c.clone())),
        None => fail("NET_FAILED", "TLS can't be set up"),
    }
}

/// The proxy a public address goes through: the environment's, else the system's.
fn proxy_of(a: &Address) -> Option<String> {
    match proxy::route(&a.url()) {
        Route::Direct => None,
        Route::Via(p) => Some(p),
        Route::Env => {
            let env = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
            let except = ["NO_PROXY", "no_proxy"].iter().find_map(|k| env(k));
            if except.is_some_and(|l| proxy::no_proxy_matches(&l, &a.host)) {
                return None;
            }
            // an address of https goes by https' proxy, or the one for everything
            ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
                .iter()
                .find_map(|k| env(k))
        }
    }
}

/// A tunnel through an HTTP proxy (CONNECT). The name is resolved there, so what it is can't be
/// looked at: only addresses that are public by the user's word go this way.
async fn through(proxy: &str, a: &Address) -> Result<TcpStream, NetError> {
    let text = if proxy.contains("://") {
        proxy.to_owned()
    } else {
        format!("http://{proxy}")
    };
    let Ok(url) = url::Url::parse(&text) else {
        return fail("NET_FAILED", "the system's proxy can't be read");
    };
    let (Some(host), "http") = (url.host_str(), url.scheme()) else {
        return fail("NET_FAILED", "only HTTP proxies are supported");
    };
    let at = (
        host.trim_matches(['[', ']']),
        url.port_or_known_default().unwrap_or(80),
    );
    let mut s = connect_any(
        tokio::net::lookup_host(at)
            .await
            .map(Iterator::collect)
            .unwrap_or_default(),
    )
    .await?;
    let to = match a.ip() {
        Some(IpAddr::V6(ip)) => format!("[{ip}]:{}", a.port),
        _ => format!("{}:{}", a.host, a.port),
    };
    let mut head = format!("CONNECT {to} HTTP/1.1\r\nHost: {to}\r\n");
    if !url.username().is_empty() {
        let plain = |s: &str| {
            percent_encoding::percent_decode_str(s)
                .decode_utf8_lossy()
                .into_owned()
        };
        let user = format!(
            "{}:{}",
            plain(url.username()),
            plain(url.password().unwrap_or(""))
        );
        let user = base64::engine::general_purpose::STANDARD.encode(user);
        head += &format!("Proxy-Authorization: Basic {user}\r\n");
    }
    let broken = |e: std::io::Error| NetError {
        code: "NET_FAILED",
        message: format!("the proxy: {e}"),
    };
    s.write_all(format!("{head}\r\n").as_bytes())
        .await
        .map_err(broken)?;
    let mut answer = Vec::new();
    while !answer.ends_with(b"\r\n\r\n") {
        if answer.len() > 16 << 10 {
            return fail("NET_FAILED", "the proxy's answer is too long");
        }
        answer.push(s.read_u8().await.map_err(broken)?);
    }
    let line = String::from_utf8_lossy(&answer);
    let status = line.split(' ').nth(1).unwrap_or("");
    if status != "200" {
        return fail("NET_FAILED", format!("the proxy said {status}"));
    }
    Ok(s)
}

async fn connect_any(to: Vec<SocketAddr>) -> Result<TcpStream, NetError> {
    let mut last = "no address".to_owned();
    for at in to {
        match TcpStream::connect(at).await {
            Ok(s) => return Ok(s),
            Err(e) => last = crate::util::os_message(&e),
        }
    }
    fail("NET_FAILED", format!("no connection: {last}"))
}

async fn connect(t: &Target, own: &OwnPorts) -> Result<Box<dyn Stream>, NetError> {
    let a = &t.address;
    let via = match (t.reach, a.ip()) {
        (Reach::Public, _) => {
            let a = a.clone();
            // may ask the system (a setup script)
            tokio::task::spawn_blocking(move || proxy_of(&a))
                .await
                .ok()
                .flatten()
        }
        _ => None,
    };
    let tcp = match via {
        Some(p) => {
            // an address written as numbers can be looked at without resolving anything
            if a.ip().is_some_and(|ip| reach_of(ip) != Some(Reach::Public)) || !a.https {
                return fail("NET_REFUSED", "not a public address");
            }
            through(&p, a).await?
        }
        None => connect_any(allowed(t, own).await?).await?,
    };
    let _ = tcp.set_nodelay(true);
    if !a.https {
        return Ok(Box::new(tcp));
    }
    let Ok(name) = rustls_pki_types::ServerName::try_from(a.host.clone()) else {
        return fail("NET_FAILED", "not a name a certificate can be for");
    };
    match tls()?.connect(name, tcp).await {
        Ok(s) => Ok(Box::new(s)),
        Err(e) => fail("NET_FAILED", format!("TLS with {}: {e}", a.host)),
    }
}

/// How a request went, for the user's list of them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub sent: u64,
    pub received: u64,
    pub status: u16,
}

/// Sends a request and hands on the answer piece by piece, as fast as `out` takes them; when nobody
/// takes them any more, that is the end. Dropping the future closes the connection.
pub async fn send(
    r: Request,
    own: &OwnPorts,
    agent: &str,
    counts: &parking_lot::Mutex<Counts>,
    out: mpsc::Sender<Part>,
) -> Result<(), NetError> {
    let Some(path) = r.target.address.below(&r.path) else {
        return fail("NET_REFUSED", "the path leaves the address");
    };
    let stream = match tokio::time::timeout(CONNECT, connect(&r.target, own)).await {
        Ok(s) => s?,
        Err(_) => return fail("NET_TIMEOUT", "no connection within 15 seconds"),
    };
    let io = hyper_util::rt::TokioIo::new(stream);
    let gone = |e: hyper::Error| NetError {
        code: "NET_FAILED",
        message: format!("the connection: {e}"),
    };
    let (mut sender, connection) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(gone)?;
    // driven here, not in a task of its own: when this future is dropped, so is the connection
    let mut connection = std::pin::pin!(connection);
    let mut b = hyper::Request::builder()
        .method(if r.post { "POST" } else { "GET" })
        .uri(path)
        .header("host", r.target.address.authority())
        .header("user-agent", agent);
    let headers = b.headers_mut().expect("the parts so far are valid");
    headers.extend(r.headers);
    for (name, value, _) in &r.keys {
        let mut value = value.clone();
        value.set_sensitive(true);
        headers.insert(name.clone(), value);
    }
    counts.lock().sent = r.body.len() as u64;
    let request = b
        .body(axum::body::Body::from(r.body))
        .map_err(|e| NetError {
            code: "BAD_REQUEST",
            message: e.to_string(),
        })?;
    let mut answer = std::pin::pin!(sender.send_request(request));
    let answer = tokio::time::timeout(BEGIN, async {
        loop {
            tokio::select! {
                r = &mut answer => return r.map_err(gone),
                r = &mut connection => if let Err(e) = r { return Err(gone(e)) },
            }
        }
    });
    let answer = match answer.await {
        Ok(a) => a?,
        Err(_) => return fail("NET_TIMEOUT", "no answer within 10 minutes"),
    };
    let secrets: Vec<Vec<u8>> = r
        .keys
        .iter()
        .map(|k| k.2.clone().into_bytes())
        .filter(|k| k.len() >= 4)
        .collect();
    let clean = |v: &HeaderValue| {
        let mut m = Mask::new(secrets.clone());
        let mut text = m.take(v.as_bytes());
        text.extend(m.end());
        String::from_utf8_lossy(&text).into_owned()
    };
    let status = answer.status().as_u16();
    counts.lock().status = status;
    // no cookies kept, none shown
    let headers = answer
        .headers()
        .iter()
        .filter(|(n, _)| !n.as_str().starts_with("set-cookie"))
        .map(|(n, v)| (n.as_str().to_owned(), clean(v)))
        .collect();
    if out.send(Part::Head { status, headers }).await.is_err() {
        return Ok(());
    }

    let mut body = std::pin::pin!(answer.into_body());
    let (mut mask, mut text, mut total) = (Mask::new(secrets), Utf8::default(), 0u64);
    let mut open = true;
    loop {
        let next = tokio::time::timeout(IDLE, async {
            loop {
                tokio::select! {
                    f = poll_fn(|cx| body.as_mut().poll_frame(cx)) => return f,
                    // the connection may end before its last pieces were taken
                    _ = &mut connection, if open => open = false,
                }
            }
        });
        let data: Bytes = match next.await {
            Err(_) => return fail("NET_TIMEOUT", "nothing came for 120 seconds"),
            Ok(None) => break,
            Ok(Some(Err(e))) => return Err(gone(e)),
            Ok(Some(Ok(f))) => match f.into_data() {
                Ok(d) => d,
                Err(_) => continue, // trailers
            },
        };
        total += data.len() as u64;
        counts.lock().received = total;
        if total > MAX_ANSWER {
            return fail(
                "NET_TOO_LARGE",
                format!("the answer is larger than {} MB", MAX_ANSWER >> 20),
            );
        }
        for piece in data.chunks(PIECE) {
            let t = text.take(&mask.take(piece));
            if !t.is_empty() && out.send(Part::Text(t)).await.is_err() {
                return Ok(());
            }
        }
    }
    let mut rest = text.take(&mask.end());
    rest.push_str(&text.end());
    if !rest.is_empty() {
        let _ = out.send(Part::Text(rest)).await;
    }
    Ok(())
}

/// An answer taken whole.
#[derive(Debug)]
pub struct Whole {
    pub status: u16,
    headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Whole {
    pub fn header(&self, name: &str) -> Option<String> {
        let v = self.headers.get(name)?;
        Some(v.to_str().ok()?.to_owned())
    }
}

/// Between two pieces of an answer that is taken whole: nobody thinks there.
pub const SILENT: Duration = Duration::from_secs(60);

/// Sends one request of the program's own to such an address (`path`: all of it, from the first
/// slash) and takes the answer, `most` bytes of it at the longest; `start` is for it to begin. As [`send`]: no redirect is
/// followed, dropping the future closes everything.
#[allow(clippy::too_many_arguments)]
pub async fn whole(
    target: &Target,
    path: String,
    body: Option<Vec<u8>>,
    headers: HeaderMap,
    agent: &str,
    own: &OwnPorts,
    most: usize,
    start: Duration,
) -> Result<Whole, NetError> {
    let begun = Instant::now();
    let stream = match tokio::time::timeout(CONNECT.min(start), connect(target, own)).await {
        Ok(s) => s?,
        Err(_) => return fail("NET_TIMEOUT", "no connection in time"),
    };
    let gone = |e: hyper::Error| NetError {
        code: "NET_FAILED",
        message: format!("the connection: {e}"),
    };
    let io = hyper_util::rt::TokioIo::new(stream);
    let (mut sender, connection) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(gone)?;
    let mut b = hyper::Request::builder()
        .method(if body.is_some() { "POST" } else { "GET" })
        .uri(path)
        .header("host", target.address.authority())
        .header("user-agent", agent);
    let all = b.headers_mut().expect("the parts so far are valid");
    all.extend(headers);
    let request = b
        .body(axum::body::Body::from(body.unwrap_or_default()))
        .map_err(|e| NetError {
            code: "BAD_REQUEST",
            message: e.to_string(),
        })?;
    let take = async {
        let silent = || NetError {
            code: "NET_TIMEOUT",
            message: "nothing came for too long".into(),
        };
        let answer = tokio::time::timeout(
            start.saturating_sub(begun.elapsed()),
            sender.send_request(request),
        )
        .await;
        let answer = answer.map_err(|_| silent())?.map_err(gone)?;
        let (head, body) = answer.into_parts();
        let mut body = std::pin::pin!(body);
        let mut out = Vec::new();
        loop {
            let next = poll_fn(|cx| body.as_mut().poll_frame(cx));
            let next = tokio::time::timeout(SILENT, next).await;
            let Some(frame) = next.map_err(|_| silent())? else {
                break;
            };
            let Ok(data) = frame.map_err(gone)?.into_data() else {
                continue; // trailers
            };
            if out.len() + data.len() > most {
                return fail("NET_TOO_LARGE", format!("more than {most} bytes"));
            }
            out.extend_from_slice(&data);
        }
        Ok(Whole {
            status: head.status.as_u16(),
            headers: head.headers,
            body: out,
        })
    };
    // the connection is driven here, beside the taking of what comes over it
    let mut take = std::pin::pin!(take);
    let mut connection = std::pin::pin!(connection);
    let mut open = true;
    loop {
        tokio::select! {
            r = &mut take => return r,
            _ = &mut connection, if open => open = false,
        }
    }
}

/// Takes keys out of bytes that come in pieces: `[…]` where one was, also where it was cut.
struct Mask {
    secrets: Vec<Vec<u8>>,
    /// bytes that may be the start of one
    held: Vec<u8>,
}

impl Mask {
    fn new(secrets: Vec<Vec<u8>>) -> Mask {
        Mask {
            secrets,
            held: Vec::new(),
        }
    }

    fn take(&mut self, piece: &[u8]) -> Vec<u8> {
        if self.secrets.is_empty() {
            return piece.to_vec();
        }
        let mut b = std::mem::take(&mut self.held);
        b.extend_from_slice(piece);
        let mut out = Vec::with_capacity(b.len());
        let mut i = 0;
        while i < b.len() {
            if let Some(s) = self.secrets.iter().find(|s| b[i..].starts_with(s)) {
                out.extend_from_slice("[…]".as_bytes());
                i += s.len();
            } else if self.secrets.iter().any(|s| s.starts_with(&b[i..])) {
                // the end of the piece is the start of a key: wait for the rest
                self.held = b[i..].to_vec();
                break;
            } else {
                out.push(b[i]);
                i += 1;
            }
        }
        out
    }

    fn end(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.held)
    }
}

/// Bytes that come in pieces as text: a character cut in two waits for its rest.
#[derive(Default)]
struct Utf8 {
    held: Vec<u8>,
}

impl Utf8 {
    fn take(&mut self, piece: &[u8]) -> String {
        let mut b = std::mem::take(&mut self.held);
        b.extend_from_slice(piece);
        // at most the last three bytes are the start of a character
        let cut = (1..=3.min(b.len())).find_map(|n| {
            let lead = b[b.len() - n];
            let needs = match lead {
                0xC0..=0xDF => 2,
                0xE0..=0xEF => 3,
                0xF0..=0xF7 => 4,
                0x80..=0xBF => return None,
                _ => 1,
            };
            Some(if needs > n { n } else { 0 })
        });
        let keep = b.len() - cut.unwrap_or(0);
        self.held = b.split_off(keep);
        String::from_utf8_lossy(&b).into_owned()
    }

    fn end(&mut self) -> String {
        String::from_utf8_lossy(&std::mem::take(&mut self.held)).into_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_masked_wherever_it_is_cut() {
        let key = b"sk-123456".to_vec();
        let text = b"before sk-123456 between sk-12345x sk-123456";
        for size in 1..text.len() {
            let mut m = Mask::new(vec![key.clone()]);
            let mut out: Vec<u8> = text.chunks(size).flat_map(|p| m.take(p)).collect();
            out.extend(m.end());
            assert_eq!(
                String::from_utf8(out).unwrap(),
                "before […] between sk-12345x […]",
                "{size}"
            );
        }
    }

    #[test]
    fn characters_cut_in_two_come_whole() {
        let text = "a你好👍é—z";
        for size in 1..=text.len() {
            let mut u = Utf8::default();
            let mut out: String = text.as_bytes().chunks(size).map(|p| u.take(p)).collect();
            out += &u.end();
            assert_eq!(out, text, "{size}");
        }
        let mut u = Utf8::default();
        assert_eq!(u.take(b"a\xff\xe4\xbd") + &u.end(), "a\u{fffd}\u{fffd}");
    }

    #[test]
    fn headers() {
        let keys = [(
            HeaderName::from_static("x-api-key"),
            HeaderValue::from_static("k"),
            "k".to_owned(),
        )];
        let named = [
            "anthropic-version",
            "x-key",
            "host",
            "authorization",
            "x-original-url",
        ]
        .map(str::to_owned);
        let of = |n: &str, v: &str| headers_of([(n, v)].into_iter(), &named, &keys).is_ok();
        for ok in ["Accept", "content-type", "anthropic-version", "X-Key"] {
            assert!(of(ok, "x"), "{ok}");
        }
        for no in [
            "Host",
            "cookie",
            "Origin",
            "Referer",
            "Authorization",
            "X-API-Key",
            "Content-Length",
            "Transfer-Encoding",
            "Connection",
            "Proxy-Authorization",
            "Sec-Fetch-Mode",
            "User-Agent",
            // named, and still not to be had; not named
            "X-Original-URL",
            "X-HTTP-Method-Override",
            "X-Title",
            "a b",
            "",
        ] {
            assert!(!of(no, "x"), "{no}");
        }
        assert!(!of("accept", "a\r\nHost: b"));
    }
}
