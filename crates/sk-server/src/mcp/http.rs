//! The app's MCP server: Streamable HTTP on 127.0.0.1 (setting `advanced.mcp_enabled`;
//! docs/mcp.md).
//!
//! Off by default. On, the backend listens on `127.0.0.1:<advanced.mcp_port>` (default
//! [`DEFAULT_PORT`]), path `/mcp`, and serves [`SpaceKnifeMcp`] in [`Mode::App`] (one for every
//! assistant: the scans and the basket are the app's anyway). Only a backend that is the app's
//! serves it ([`crate::app::Config::mcp_server`]: not `spaceknife-cli mcp`'s own, not the tests').
//!
//! Who may connect:
//!
//! - every request carries `Authorization: Bearer <token>` (401 otherwise): the token is made on
//!   first use and kept in the config folder (`mcp.json`, only the user can read it); the
//!   settings page copies it, and a new one locks out every assistant given the old;
//! - a `Host` other than the loopback address (DNS rebinding) and a browser `Origin` that is not a
//!   loopback one are refused (the SDK's checks: 403; 400 for a malformed `Host`);
//! - connections are counted and timed as the app's other server's are
//!   ([`crate::http::Limits`]: a program of this computer can't hold the app's sockets open),
//!   with the time a tool may take to answer.
//!
//! Another user of this computer can listen on the port first, while the server is off, and read
//! the token of an assistant that connects (the settings page says when the port is taken).

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::Request;
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use parking_lot::Mutex;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use sk_core::tr;
use sk_protocol::system::McpStatus;
use tokio::sync::oneshot;

use super::{Mode, SpaceKnifeMcp};
use crate::app::Server;

/// `advanced.mcp_port` by default.
pub const DEFAULT_PORT: u16 = 47330;

/// The server's state: what the settings asked for, what runs, why it does not.
#[derive(Default)]
pub struct McpHttp {
    state: Mutex<State>,
    /// the token, once read or made (shared with the running server's check)
    token: Arc<Mutex<Option<String>>>,
}

#[derive(Default)]
struct State {
    /// the port the settings ask for (None: off)
    wanted: Option<u16>,
    running: Option<Running>,
    error: String,
}

struct Running {
    port: u16,
    stop: Option<oneshot::Sender<()>>,
}

impl McpHttp {
    /// Start, stop or move the server as the settings say (`port`: None when it is off).
    pub fn apply(&self, server: &Arc<Server>, port: Option<u16>) {
        let mut st = self.state.lock();
        if st.wanted == port {
            return;
        }
        st.wanted = port;
        if let Some(mut r) = st.running.take()
            && let Some(stop) = r.stop.take()
        {
            let _ = stop.send(());
        }
        st.error.clear();
        let Some(port) = port else {
            tracing::info!("MCP server off");
            return;
        };
        // bound here (a port in use is known at once, for the settings page), served on the
        // backend's runtime
        let listener = match std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port))
            .and_then(|l| l.set_nonblocking(true).map(|()| l))
        {
            Ok(l) => l,
            Err(e) => {
                st.error = tr!(
                    "无法在 127.0.0.1:{port} 上监听：{reason}",
                    port = port,
                    reason = e.to_string()
                );
                tracing::warn!("MCP server: cannot listen on 127.0.0.1:{port}: {e}");
                return;
            }
        };
        if self.token.lock().is_none() {
            *self.token.lock() = Some(load_or_make_token());
        }
        let token = self.token.clone();
        let (tx, rx) = oneshot::channel();
        st.running = Some(Running {
            port,
            stop: Some(tx),
        });
        let srv = server.clone();
        server.rt.spawn(async move {
            if let Err(e) = serve(srv, listener, port, token, rx).await {
                tracing::error!("MCP server stopped: {e}");
            }
        });
        tracing::info!("MCP server on http://127.0.0.1:{port}/mcp");
    }

    /// What the settings page shows.
    pub fn status(&self, server: &Server) -> McpStatus {
        let st = self.state.lock();
        let port = st
            .running
            .as_ref()
            .map(|r| r.port)
            .or(st.wanted)
            .unwrap_or_else(|| {
                server
                    .settings
                    .get_int("advanced.mcp_port")
                    .clamp(1, u16::MAX as i64) as u16
            });
        McpStatus {
            enabled: st.wanted.is_some(),
            running: st.running.is_some(),
            url: format!("http://127.0.0.1:{port}/mcp"),
            port,
            error: st.error.clone(),
            cli: cli_program(),
        }
    }

    /// The token assistants send (made now when there is none); a new one with `regenerate`.
    pub fn token(&self, regenerate: bool) -> std::io::Result<String> {
        let mut t = self.token.lock();
        if regenerate {
            let new = crate::util::new_token();
            write_token(&new)?;
            *t = Some(new);
        } else if t.is_none() {
            *t = Some(load_or_make_token());
        }
        Ok(t.clone().unwrap_or_default())
    }
}

/// `spaceknife-cli` next to this program (what an assistant starts for stdio), or "" when there is
/// none that stays: an AppImage's is in its mount point (gone when the app quits, another one at
/// every start), and a macOS app opened where it was downloaded runs from a random place
/// (App Translocation).
fn cli_program() -> String {
    if sk_core::update::install_kind() == sk_protocol::update::InstallKind::Appimage {
        return String::new();
    }
    let name = if cfg!(windows) {
        "spaceknife-cli.exe"
    } else {
        "spaceknife-cli"
    };
    std::env::current_exe()
        .ok()
        .and_then(|exe| {
            let me = exe
                .file_name()?
                .to_string_lossy()
                .eq_ignore_ascii_case(name);
            let p = if me { exe } else { exe.parent()?.join(name) };
            let text = p.to_string_lossy().into_owned();
            let passing = text.contains("/AppTranslocation/") || text.contains("/.mount_");
            (p.is_file() && !passing).then_some(text)
        })
        .unwrap_or_default()
}

fn token_file() -> std::path::PathBuf {
    sk_core::paths::config_dir().join("mcp.json")
}

fn load_or_make_token() -> String {
    let read = std::fs::read(token_file())
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v["token"].as_str().map(str::to_owned))
        .filter(|t| t.len() >= 16);
    if let Some(t) = read {
        return t;
    }
    let t = crate::util::new_token();
    if let Err(e) = write_token(&t) {
        tracing::warn!("MCP token not saved ({e}): assistants need a new one after a restart");
    }
    t
}

/// Writes the token file, readable by the user only (a new file, then renamed over the old).
fn write_token(token: &str) -> std::io::Result<()> {
    let path = token_file();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(0o600);
    }
    {
        use std::io::Write as _;
        let mut f = opts.open(&tmp)?;
        f.write_all(serde_json::json!({ "token": token }).to_string().as_bytes())?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, &path)
}

async fn serve(
    server: Arc<Server>,
    listener: std::net::TcpListener,
    port: u16,
    token: Arc<Mutex<Option<String>>>,
    stop: oneshot::Receiver<()>,
) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::from_std(listener)?;
    let shared = SpaceKnifeMcp::new(server.clone(), Mode::App);
    let mut config = StreamableHttpServerConfig::default();
    config.allowed_hosts = ["127.0.0.1", "localhost"]
        .iter()
        .flat_map(|h| [h.to_string(), format!("{h}:{port}")])
        .collect();
    config.allowed_origins = vec![
        "http://127.0.0.1:*".to_owned(),
        "http://localhost:*".to_owned(),
    ];
    let sessions = config.cancellation_token.clone();
    let mcp = shared.clone();
    let service = StreamableHttpService::new(
        move || Ok(mcp.clone()),
        Arc::new(LocalSessionManager::default()),
        config,
    );
    let app = axum::Router::new()
        .route_service("/mcp", service)
        .layer(middleware::from_fn(move |req: Request, next: Next| {
            let token = token.clone();
            async move { guard(&token, req, next).await }
        }));
    let shutdown = {
        let server = server.clone();
        async move {
            tokio::select! {
                _ = stop => {}
                _ = server.wait_shutdown() => {}
            }
            sessions.cancel();
        }
    };
    tracing::debug!(
        "MCP server serving {}",
        SocketAddr::from((Ipv4Addr::LOCALHOST, port))
    );
    // counted and timed as the app's other server is; a tool may take as long as a scan it
    // waits for (`scan`'s wait_seconds, at most an hour)
    let limits = crate::http::Limits {
        max_sockets: 32,
        header_timeout: Duration::from_secs(20),
        request_timeout: Duration::from_secs(crate::tools::SCAN_WAIT_MAX as u64 + 60),
    };
    crate::http::serve_guarded(listener, app, None, limits, shutdown).await;
    shared.close();
    Ok(())
}

/// Only requests with the token reach the MCP service.
async fn guard(token: &Mutex<Option<String>>, req: Request, next: Next) -> Response {
    let want = token.lock().clone().unwrap_or_default();
    let given = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    if want.is_empty() || !same(given.as_bytes(), want.as_bytes()) {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            "the MCP token is missing or wrong (SpaceKnife: Settings, Advanced, AI assistants)",
        )
            .into_response();
    }
    next.run(req).await
}

/// Compares in time independent of where they differ.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}
