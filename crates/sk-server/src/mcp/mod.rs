//! MCP (the Model Context Protocol, <https://modelcontextprotocol.io>): SpaceKnife's scans as tools
//! for AI assistants (docs/mcp.md). Two ways in:
//!
//! - **`spaceknife-cli mcp`** ([`Mode::Cli`]): an assistant starts it and talks over stdio. It runs
//!   a backend of its own (as `spaceknife-cli scan` does): it scans folders and drives, opens the
//!   app's snapshots and answers what is where;
//! - **the app's MCP server** ([`Mode::App`], setting `mcp.enabled`, [`http`]): Streamable HTTP on
//!   127.0.0.1 into the running app. The same tools on the scans open in the app, and a little
//!   more: putting items into the Delete basket for the user to look at and delete in the app.
//!
//! The tools call the backend's own protocol methods through a session of this process
//! ([`Session::internal`]): what an assistant asks for is checked and done exactly as the
//! interface's requests are. **Nothing is ever deleted through MCP**: the most a tool does is
//! put items into the basket; executing it stays in the user's hands, in the app.
//!
//! The protocol itself (versions 2026-07-28 and 2025-11-25 and earlier, stdio and Streamable
//! HTTP) is the official SDK's (`rmcp`).

pub mod http;

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use futures_util::FutureExt as _;
use parking_lot::Mutex;
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    JsonObject, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::schemars::{self, JsonSchema};
use rmcp::service::RequestContext;
use rmcp::{ErrorData as McpError, RoleServer, ServerHandler};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sk_protocol::envelope::RequestId;
use sk_protocol::session::{ClientInfo, ClientKind};

use crate::app::Server;
use crate::rpc::{Call, RpcError, RpcResult};
use crate::session::Session;

/// Which way the assistant came in: what the tools reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// `spaceknife-cli mcp`: a backend of its own
    Cli,
    /// the running app's MCP server: the app's scans and its Delete basket
    App,
}

/// How long [`scan`](Tools::scan) waits for a scan by default (under the 60 s many clients give
/// a request), and at most.
const SCAN_WAIT_DEFAULT: u32 = 45;
const SCAN_WAIT_MAX: u32 = 3600;
/// Rows a listing returns by default, and at most.
const ROWS_DEFAULT: u32 = 50;
const ROWS_MAX: u32 = 500;
/// Nodes [`cleanup_candidates`](Tools::cleanup_candidates) looks at, at most.
const CLEANUP_VISIT_MAX: usize = 5_000_000;
/// How far [`find`](Tools::find) pages, at most (the matches before a page are kept in memory).
const FIND_OFFSET_MAX: usize = 100_000;

const INSTRUCTIONS: &str = "SpaceKnife shows where the disk space went. Typical use: `list_drives`, \
then `scan` a drive or folder (or `list_scans` for scans already open, `list_snapshots` + \
`open_snapshot` for earlier ones), then `describe` a path, `list_children` to go down, `find` with \
SpaceKnife's filter syntax (e.g. `*.iso;>1gb`, `\\node_modules`, `m>1y;>100mb`), and \
`cleanup_candidates` for folders SpaceKnife knows how to clean (caches, temp files, build output) \
with the reason and the safe way to clean them. Every size is the space taken on disk (allocated) \
unless it says logical. Paths are absolute, as the system writes them. On Windows, a scan that \
lists every folder (method `hard`) can't tell hard links apart: a file linked in several places \
(uv, pnpm and other caches do this) counts once per link, so totals can exceed the drive's used \
space; the MFT scan (method `auto`, the default when SpaceKnife has administrator rights) counts \
each file once. A cleanup candidate is SpaceKnife's guess from the folder's name and place: tell \
the user what it is and how to clean it, and let them decide. Nothing here deletes anything.";

const INSTRUCTIONS_APP: &str = " In the app, `stage_for_deletion` puts items into SpaceKnife's \
Delete basket for the user to review: the user deletes them in the app (or not); \
`deletion_basket` shows what is in it.";

/// SpaceKnife's MCP service: one per assistant connection (stdio), or one for every assistant of
/// the app's server.
#[derive(Clone)]
pub struct SpaceKnifeMcp {
    inner: Arc<Inner>,
}

struct Inner {
    server: Arc<Server>,
    client: ClientInfo,
    mode: Mode,
    /// scans this assistant opened (in the app, the only ones it may close)
    opened: Mutex<HashSet<String>>,
    /// the sessions of the tool calls under way (each call has its own)
    calls: Mutex<HashSet<String>>,
    ids: AtomicU64,
}

impl SpaceKnifeMcp {
    pub fn new(server: Arc<Server>, mode: Mode) -> SpaceKnifeMcp {
        let client = ClientInfo {
            name: "mcp".to_owned(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            kind: ClientKind::Other,
        };
        SpaceKnifeMcp {
            inner: Arc::new(Inner {
                server,
                client,
                mode,
                opened: Mutex::new(HashSet::new()),
                calls: Mutex::new(HashSet::new()),
                ids: AtomicU64::new(1),
            }),
        }
    }

    pub fn mode(&self) -> Mode {
        self.inner.mode
    }

    /// A protocol method, as the interface would call it, in a tool call's session.
    async fn call(&self, session: &Arc<Session>, method: &str, params: Value) -> RpcResult<Value> {
        let inner = &self.inner;
        let handler = inner
            .server
            .router
            .get(method)
            .cloned()
            .ok_or_else(|| crate::rpc::not_found(method))?;
        let raw = serde_json::value::to_raw_value(&params)
            .map_err(|e| RpcError::internal(e.to_string()))?;
        let call = Call {
            server: inner.server.clone(),
            session: session.clone(),
            id: RequestId::Int(inner.ids.fetch_add(1, Ordering::Relaxed)),
        };
        let frame = handler(call, Some(raw)).await?;
        let mut v: Value =
            serde_json::from_str(&frame).map_err(|e| RpcError::internal(e.to_string()))?;
        Ok(v.get_mut("result").map(Value::take).unwrap_or(Value::Null))
    }

    /// Closes what tool calls still under way have open (their views): the connection or the
    /// server goes.
    pub fn close(&self) {
        let calls: Vec<String> = self.inner.calls.lock().drain().collect();
        for id in calls {
            self.inner.server.views.close_session(&id);
        }
    }

    /// Runs one tool in a session of its own: calls of one assistant, or of several, never
    /// supersede each other's requests (the backend's "latest wins" is per session), and what a
    /// call opens is closed when it ends, also when it fails or panics (or the client gave up).
    async fn run(&self, name: String, args: Value) -> RpcResult<Value> {
        let session = Arc::new(Session::internal(self.inner.client.clone()));
        let sid = session.id.clone();
        self.inner.calls.lock().insert(sid.clone());
        let me = self.clone();
        let task = tokio::spawn(async move {
            let tools = Tools {
                mcp: me.clone(),
                session,
            };
            let out = std::panic::AssertUnwindSafe(tools.dispatch(&name, args))
                .catch_unwind()
                .await;
            me.inner.server.views.close_session(&sid);
            me.inner.calls.lock().remove(&sid);
            out.unwrap_or_else(|_| {
                tracing::error!("MCP tool {name} panicked");
                Err(RpcError::internal(
                    "the tool failed with an internal error (SpaceKnife's log has the details)",
                ))
            })
        });
        task.await
            .unwrap_or_else(|e| Err(RpcError::internal(format!("the tool was stopped: {e}"))))
    }
}

/// What an assistant reads when a tool fails: the reason, and the details the backend gave.
fn error_text(e: &RpcError) -> String {
    match &e.data {
        Some(d) if !d.is_null() => format!("{} ({d})", e.message),
        _ => e.message.clone(),
    }
}

impl ServerHandler for SpaceKnifeMcp {
    fn get_info(&self) -> ServerConfig {
        let mut instructions = INSTRUCTIONS.to_owned();
        if self.inner.mode == Mode::App {
            instructions.push_str(INSTRUCTIONS_APP);
        }
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(
                Implementation::new("spaceknife", env!("CARGO_PKG_VERSION"))
                    .with_title("SpaceKnife")
                    .with_description("Where the disk space went: scans, snapshots, cleanup"),
            )
            .with_instructions(instructions)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        Ok(ListToolsResult::with_all_items(tools(self.inner.mode)))
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        tools(self.inner.mode).into_iter().find(|t| t.name == name)
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        let name = request.name.to_string();
        if self.get_tool(&name).is_none() {
            return Err(McpError::invalid_params(
                format!("Unknown tool: {name}"),
                None,
            ));
        }
        let args = Value::Object(request.arguments.unwrap_or_default());
        Ok(match self.run(name, args).await {
            Ok(v) => {
                let text = serde_json::to_string(&v).unwrap_or_default();
                let mut r = CallToolResult::success(vec![ContentBlock::text(text)]);
                r.structured_content = Some(v);
                r
            }
            // a tool that ran and failed, arguments it could not use included: the assistant
            // reads why and can correct the call (a protocol error many clients show as an
            // opaque failure)
            Err(e) => CallToolResult::error(vec![ContentBlock::text(error_text(&e))]),
        }
        .into())
    }
}

/// A tool's arguments; ones it cannot use are the tool's error, with why.
fn parse<T: DeserializeOwned>(args: Value) -> RpcResult<T> {
    serde_json::from_value(args)
        .map_err(|e| RpcError::invalid_params(format!("invalid arguments: {e}")))
}

/// One path or a list of them.
fn one_or_many<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        One(String),
        Many(Vec<String>),
    }
    Ok(match OneOrMany::deserialize(d)? {
        OneOrMany::One(s) => vec![s],
        OneOrMany::Many(v) => v,
    })
}

/// [`one_or_many`] of an optional argument.
fn one_or_many_opt<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Vec<String>>, D::Error> {
    one_or_many(d).map(Some)
}

// ------------------------------------------------------------------------------- the tools

/// No arguments; any given are ignored (some clients add one to every call).
#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
struct NoArgs {}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct ScanArgs {
    /// Folders or drives to scan, as absolute paths: `C:\`, `D:\Games`, `/home/lenny`, `/` (one
    /// path, or a list). Network paths (`\\server\share`) are not scanned here.
    #[serde(deserialize_with = "one_or_many")]
    paths: Vec<String>,
    /// How to read: `auto` (the default: on Windows, a whole NTFS drive is read from its master
    /// file table, much faster and counting hard links once, when SpaceKnife already has
    /// administrator rights; it never asks for them here) or `hard` (list every folder).
    #[serde(default)]
    method: Option<String>,
    /// Seconds to wait for the scan to finish (default 45, at most 3600; 0: return at once).
    /// A scan still running is answered with its progress and id: ask `scan_status` later
    /// (many clients give up on a call after 60 seconds).
    #[serde(default)]
    wait_seconds: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct ScanIdArgs {
    /// A scan's id, from `scan`, `list_scans` or `open_snapshot`.
    scan_id: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct DescribeArgs {
    /// A scan's id.
    scan_id: String,
    /// An absolute path inside the scan; omitted: the scan's root (a scan of several roots needs
    /// one of them, or a path inside one).
    #[serde(default)]
    path: Option<String>,
    /// How many of the largest files to list (default 10, at most 100).
    #[serde(default)]
    top: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct ChildrenArgs {
    /// A scan's id.
    scan_id: String,
    /// An absolute path of a folder inside the scan; omitted: the scan's root (for a scan of
    /// several roots: the roots).
    #[serde(default)]
    path: Option<String>,
    /// `size` (largest first; the default) or `name`.
    #[serde(default)]
    sort: Option<String>,
    /// Rows to skip (paging).
    #[serde(default)]
    offset: Option<u32>,
    /// Rows to return (default 50, at most 500).
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct FindArgs {
    /// A scan's id.
    scan_id: String,
    /// SpaceKnife's filter syntax, conditions separated by `;`. Conditions of one kind match any
    /// of them (`*.mp4;*.mkv`: mp4 or mkv files), different kinds must all hold (`*.iso;>1gb`:
    /// ISO files over 1 GB). Name masks; `>1gb`, `<10mb` (size on disk; also `d>` or `disk>`;
    /// `s>1gb` or `size>1gb` logical size); `m>1y` (modified more than a year ago, also
    /// `modified>`; `m<10min` within 10 minutes; `c`/`created`, `a`/`accessed`); `\temp` (inside
    /// a folder named temp, at any level); `|*.exe` (not); `:class:Video`; `:attr:h` (hidden).
    query: String,
    /// Only files under this absolute path (default: the whole scan).
    #[serde(default)]
    path: Option<String>,
    /// `size` (largest first; the default) or `name`.
    #[serde(default)]
    sort: Option<String>,
    /// Rows to skip (paging).
    #[serde(default)]
    offset: Option<u32>,
    /// Rows to return (default 50, at most 500).
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct CleanupArgs {
    /// A scan's id.
    scan_id: String,
    /// Only below this absolute path (default: the whole scan).
    #[serde(default)]
    path: Option<String>,
    /// Only these ways of cleaning (one, or a list): `safe` (can be deleted as it is), `tool`
    /// (clean with the app's own setting or command), `review` (look before deleting).
    #[serde(default, deserialize_with = "one_or_many_opt")]
    cleanup: Option<Vec<String>>,
    /// Folders to skip (paging).
    #[serde(default)]
    offset: Option<u32>,
    /// Folders to return, largest first (default 15, at most 200).
    #[serde(default)]
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct SnapshotArgs {
    /// A snapshot file's path, from `list_snapshots`.
    path: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct StageArgs {
    /// A scan's id (open in the app).
    scan_id: String,
    /// Absolute paths of files or folders inside the scan (one path, or a list).
    #[serde(deserialize_with = "one_or_many")]
    paths: Vec<String>,
}

fn schema<T: JsonSchema>() -> Arc<JsonObject> {
    let v = serde_json::to_value(schemars::schema_for!(T)).unwrap_or_else(|_| json!({}));
    let mut obj = match v {
        Value::Object(o) => o,
        _ => JsonObject::new(),
    };
    obj.remove("$schema");
    obj.remove("title");
    obj.entry("type").or_insert_with(|| json!("object"));
    Arc::new(obj)
}

/// A tool as listed: `ro` reads only; otherwise it changes something (never destructively).
fn tool<T: JsonSchema>(name: &'static str, title: &str, description: &str, ro: bool) -> Tool {
    let mut t = Tool::new(name, description.to_owned(), schema::<T>());
    t.title = Some(title.to_owned());
    t.annotations = Some(
        ToolAnnotations::with_title(title)
            .read_only(ro)
            .destructive(false)
            .idempotent(ro)
            .open_world(false),
    );
    t
}

/// The tools of a mode, in a fixed order.
fn tools(mode: Mode) -> Vec<Tool> {
    let mut v = vec![
        tool::<NoArgs>(
            "list_drives",
            "List drives",
            "The drives and mounted volumes of this computer: size, used and free space, file \
             system, kind (system, removable, network).",
            true,
        ),
        tool::<ScanArgs>(
            "scan",
            "Scan",
            "Scan folders or drives (read only: nothing on them changes) and wait for the result. \
             Returns the scan's id and its totals. Large drives take minutes; a scan still running \
             when the wait ends is answered with its progress.",
            false,
        ),
        tool::<ScanIdArgs>(
            "scan_status",
            "Scan status",
            "A scan's state and totals, or its progress while it runs.",
            true,
        ),
        tool::<NoArgs>(
            "list_scans",
            "List scans",
            "The scans open now (in the app: also the ones the user opened), with their ids, \
             roots and totals.",
            true,
        ),
        tool::<DescribeArgs>(
            "describe",
            "Describe a path",
            "What is at a path of a scan: size on disk and logical, files and folders below, the \
             largest files, the space by class (SpaceKnife's file classes: the files of a \
             recognised folder, such as a program, a game or a code repository, take its class \
             whatever their extension), the largest items in it, and what SpaceKnife knows about \
             the folder (which app it belongs to, whether and how it can be cleaned up).",
            true,
        ),
        tool::<ChildrenArgs>(
            "list_children",
            "List a folder",
            "The items of a folder in a scan, largest first (or by name), with their sizes and \
             how many files and folders each holds.",
            true,
        ),
        tool::<FindArgs>(
            "find",
            "Find",
            "Find files in a scan with SpaceKnife's filter syntax (see the query parameter), \
             largest first (or by name), with the number and size of all the matching files.",
            true,
        ),
        tool::<CleanupArgs>(
            "cleanup_candidates",
            "Cleanup candidates",
            "Folders of a scan that SpaceKnife recognises (caches, temporary files, build output, \
             installers, app data), largest first, with what each is, whether it is safe to \
             clean, and how (some only with the app's own tool or command, which is shown, not \
             run); how many there are and how large in all. Each kind's explanation is given \
             once, under `about`.",
            true,
        ),
        tool::<NoArgs>(
            "list_snapshots",
            "List snapshots",
            "Saved scans (the app keeps one after every scan; an assistant's scans are not \
             saved): when, which roots, how large.",
            true,
        ),
        tool::<SnapshotArgs>(
            "open_snapshot",
            "Open a snapshot",
            "Open a saved scan, one `list_snapshots` lists, as a scan (no rescan; it shows the \
             disk as it was then).",
            false,
        ),
        tool::<ScanIdArgs>(
            "close_scan",
            "Close a scan",
            "Close a scan this assistant opened, to free its memory.",
            false,
        ),
    ];
    if mode == Mode::App {
        v.push(tool::<StageArgs>(
            "stage_for_deletion",
            "Stage for deletion",
            "Put files or folders into SpaceKnife's Delete basket for the user to review in the \
             app. Nothing is deleted: the user decides there and deletes (or takes them out). \
             Protected items (system folders, programs, drive roots) are refused, with why.",
            false,
        ));
        v.push(tool::<NoArgs>(
            "deletion_basket",
            "Delete basket",
            "What is in SpaceKnife's Delete basket now, and how much space deleting it would \
             free.",
            true,
        ));
    }
    v
}

fn size_text(bytes: i64) -> String {
    sk_core::fmt::size(bytes as f64)
}

/// A scan's state, as the tools answer it.
fn scan_json(st: &Value) -> Value {
    let roots: Vec<Value> = st["roots"]
        .as_array()
        .map(|r| r.iter().map(|x| x["path"].clone()).collect())
        .unwrap_or_default();
    let alloc = st["bytes_alloc"].as_i64().unwrap_or(0);
    let (files, folders) = (
        st["files"].as_i64().unwrap_or(0),
        st["dirs"].as_i64().unwrap_or(0),
    );
    let mut out = json!({
        "scan_id": st["scan_id"],
        "state": st["state"],
        "source": st["source"],
        "method": st["method"],
        "roots": roots,
        // files and folders (the backend's `items` counts the rows of its node table, which
        // live monitoring adds to until it compacts them)
        "items": files + folders,
        "files": files,
        "folders": folders,
        "size_on_disk": alloc,
        "size_on_disk_text": size_text(alloc),
        "logical_size": st["bytes_size"],
        "errors": st["errors"],
        "elapsed_s": st["elapsed_s"],
    });
    if cfg!(windows) && st["method"] == "hard" {
        out["hard_links"] = json!(
            "counted once per link: a folder-by-folder scan on Windows can't tell them apart, so \
             caches that link files into many places (uv, pnpm) count several times and the \
             total can exceed the drive's used space; an MFT scan (method auto, with \
             administrator rights) counts each file once"
        );
    }
    if st["state"] == "scanning" || st["state"] == "queued" {
        out["progress"] = st["progress"].clone();
        out["remaining_s"] = st["remaining_s"].clone();
        out["current_path"] = st["current_path"].clone();
    }
    if let Some(d) = st["denied"].as_array().filter(|d| !d.is_empty()) {
        out["unreadable_folders"] = json!(d.len());
    }
    if st["message"].as_str().is_some_and(|m| !m.is_empty()) {
        out["message"] = st["message"].clone();
    }
    if !st["snapshot"].is_null() {
        out["snapshot"] = st["snapshot"].clone();
    }
    out
}

/// A node of a listing, as the tools answer it.
fn node_json(n: &Value, path: Option<String>) -> Value {
    let alloc = n["alloc"].as_i64().unwrap_or(0);
    let mut out = json!({
        "name": n["name"],
        "kind": n["kind"],
        "size_on_disk": alloc,
        "size_on_disk_text": size_text(alloc),
        "logical_size": n["size"],
    });
    if let Some(p) = path {
        out["path"] = json!(p);
    }
    if n["kind"] == "dir" {
        out["files"] = n["files"].clone();
        out["folders"] = n["dirs"].clone();
    }
    if n["mtime"].as_i64().is_some_and(|t| t > 0) {
        out["modified"] = unix_time(n["mtime"].as_i64().unwrap_or(0));
    }
    if let Some(f) = n["flags"].as_array().filter(|f| !f.is_empty()) {
        out["flags"] = json!(f);
    }
    out
}

fn unix_time(secs: i64) -> Value {
    chrono::DateTime::from_timestamp(secs, 0)
        .map(|t| json!(t.to_rfc3339()))
        .unwrap_or(Value::Null)
}

fn join(parent: &str, name: &str) -> String {
    if parent.ends_with(['\\', '/']) {
        format!("{parent}{name}")
    } else {
        format!("{parent}{}{name}", std::path::MAIN_SEPARATOR)
    }
}

/// A path as given, made plain: Windows' `\\?\C:\…` is `C:\…`.
fn plain_path(p: &str) -> String {
    let p = p.trim();
    if cfg!(windows)
        && let Some(rest) = p.strip_prefix(r"\\?\").or_else(|| p.strip_prefix("//?/"))
        && rest.as_bytes().get(1) == Some(&b':')
    {
        return rest.to_owned();
    }
    p.to_owned()
}

/// A path the tools may open on disk: not a network one. On Windows, opening
/// `\\server\share` signs in to that computer with the user's account, unasked (a path planted
/// in what an assistant reads would send the user's credentials out); a share the user mapped
/// to a drive letter is theirs to scan.
fn local_path(p: &str) -> RpcResult<String> {
    let p = plain_path(p);
    let network = cfg!(windows)
        && ["\\\\", "//", "\\/", "/\\"]
            .iter()
            .any(|start| p.starts_with(start));
    if network {
        return Err(RpcError::invalid_params(format!(
            "{p} is a network path: SpaceKnife does not open those for an assistant (Windows \
             would sign in to that computer with the user's account). Map the share to a drive \
             letter, or scan it in the app."
        )));
    }
    Ok(p)
}

/// Two paths of the same folder, as the system compares them (roughly: case on Windows only).
fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let t = plain_path(s);
        let t = t.trim_end_matches(['\\', '/']);
        if cfg!(windows) {
            t.replace('/', "\\").to_lowercase()
        } else {
            t.to_owned()
        }
    };
    norm(a) == norm(b)
}

/// One tool call: its session, and the service it belongs to.
struct Tools {
    mcp: SpaceKnifeMcp,
    session: Arc<Session>,
}

impl Tools {
    async fn dispatch(&self, name: &str, args: Value) -> RpcResult<Value> {
        match name {
            "list_drives" => self.list_drives().await,
            "scan" => self.scan(parse(args)?).await,
            "scan_status" => self.scan_status(parse(args)?).await,
            "list_scans" => self.list_scans().await,
            "describe" => self.describe(parse(args)?).await,
            "list_children" => self.list_children(parse(args)?).await,
            "find" => self.find(parse(args)?).await,
            "cleanup_candidates" => self.cleanup_candidates(parse(args)?).await,
            "list_snapshots" => self.list_snapshots().await,
            "open_snapshot" => self.open_snapshot(parse(args)?).await,
            "close_scan" => self.close_scan(parse(args)?).await,
            "stage_for_deletion" => self.stage_for_deletion(parse(args)?).await,
            "deletion_basket" => self.deletion_basket().await,
            _ => Err(RpcError::invalid_params(format!("unknown tool {name}"))),
        }
    }

    async fn call(&self, method: &str, params: Value) -> RpcResult<Value> {
        self.mcp.call(&self.session, method, params).await
    }

    fn server(&self) -> &Arc<Server> {
        &self.mcp.inner.server
    }

    fn scan_handle(&self, scan_id: &str) -> RpcResult<Arc<crate::scans::ScanHandle>> {
        self.server()
            .scans
            .lookup(scan_id)
            .ok_or_else(|| RpcError::invalid_params(format!("no scan {scan_id}")))
    }

    /// The node at `path` of a scan, with its path. Without a path: the scan's root; a scan of
    /// several roots is taken whole (node 0, every root) when `whole`, else the roots are named
    /// for the assistant to pick one.
    async fn resolve(
        &self,
        scan_id: &str,
        path: Option<&str>,
        whole: bool,
    ) -> RpcResult<(Value, String)> {
        match path.filter(|p| !p.trim().is_empty()) {
            Some(p) => {
                let p = plain_path(p);
                let r = self
                    .call("tree.find", json!({"scan_id": scan_id, "path": p}))
                    .await?;
                if r["node"].is_null() {
                    return Err(RpcError::invalid_params(format!(
                        "{p} is not in scan {scan_id} (paths are absolute, as the system writes \
                         them)"
                    )));
                }
                let path = self
                    .call(
                        "tree.node",
                        json!({"scan_id": scan_id, "node": r["node"]["id"]}),
                    )
                    .await?["path"]
                    .as_str()
                    .unwrap_or(&p)
                    .to_owned();
                Ok((r["node"].clone(), path))
            }
            None => {
                let st = self
                    .call("scan.status", json!({"scan_id": scan_id}))
                    .await?;
                let roots = st["roots"].as_array().cloned().unwrap_or_default();
                let names: Vec<&str> = roots.iter().filter_map(|r| r["path"].as_str()).collect();
                match roots.len() {
                    0 => Err(RpcError::invalid_params("the scan has no root")),
                    1 => {
                        let node = self
                            .call(
                                "tree.node",
                                json!({"scan_id": scan_id, "node": roots[0]["node"]}),
                            )
                            .await?;
                        Ok((node["node"].clone(), names.join("")))
                    }
                    _ if whole => Ok((json!({"id": 0, "kind": "dir"}), names.join(", "))),
                    n => Err(RpcError::invalid_params(format!(
                        "scan {scan_id} has {n} roots ({}): give the path of one of them, or a \
                         path inside one",
                        names.join(", ")
                    ))),
                }
            }
        }
    }

    async fn list_drives(&self) -> RpcResult<Value> {
        let r = self.call("volume.list", json!({})).await?;
        let drives: Vec<Value> = r["volumes"]
            .as_array()
            .map(|v| {
                v.iter()
                    .map(|d| {
                        let (total, free) = (
                            d["total"].as_i64().unwrap_or(0),
                            d["free"].as_i64().unwrap_or(0),
                        );
                        json!({
                            "path": d["mount_point"],
                            "label": d["label"],
                            "file_system": d["fs_type"],
                            "total": total,
                            "total_text": size_text(total),
                            "free": free,
                            "free_text": size_text(free),
                            "used": d["used"],
                            "used_text": size_text(d["used"].as_i64().unwrap_or(0)),
                            "used_percent": if total > 0 {
                                json!(((total - free) as f64 * 1000.0 / total as f64).round() / 10.0)
                            } else {
                                Value::Null
                            },
                            "media": d["media"],
                            "system": d["is_system"],
                            "removable": d["is_removable"],
                            "network": d["is_remote"],
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({"drives": drives}))
    }

    async fn scan(&self, a: ScanArgs) -> RpcResult<Value> {
        if a.paths.is_empty() {
            return Err(RpcError::invalid_params("give at least one path to scan"));
        }
        let paths = a
            .paths
            .iter()
            .map(|p| local_path(p))
            .collect::<RpcResult<Vec<String>>>()?;
        let mut notes: Vec<&str> = Vec::new();
        // the quick scan only where it asks nothing: an assistant never brings up the
        // administrator prompt (again and again, until the user gives in)
        let ready = self.server().scans.mft_ready();
        let method = match a.method.as_deref() {
            None if ready => "auto",
            None | Some("hard") => "hard",
            Some("auto") if ready => "auto",
            Some("auto") => {
                notes.push(
                    "The quick scan (auto) needs administrator rights SpaceKnife doesn't have \
                     now: every folder is listed instead.",
                );
                "hard"
            }
            Some(other) => {
                return Err(RpcError::invalid_params(format!(
                    "method {other:?}: use \"hard\" or \"auto\""
                )));
            }
        };
        // the same paths already being scanned (an earlier call that gave up waiting): that scan
        let open = self.call("scan.list", json!({})).await?;
        let running = open["scans"].as_array().and_then(|scans| {
            scans
                .iter()
                .find(|s| {
                    let roots = s["roots"].as_array().cloned().unwrap_or_default();
                    (s["state"] == "scanning" || s["state"] == "queued")
                        && roots.len() == paths.len()
                        && paths.iter().all(|p| {
                            roots
                                .iter()
                                .any(|r| same_path(r["path"].as_str().unwrap_or(""), p))
                        })
                })
                .cloned()
        });
        let st = match running {
            Some(st) => st,
            None => {
                // not saved as a snapshot: an assistant's scans would push the user's own
                // snapshots of the same folders out (only so many are kept per folder)
                let st = self
                    .call(
                        "scan.start",
                        json!({"roots": paths, "method": method, "auto_snapshot": false}),
                    )
                    .await?;
                let id = st["scan_id"].as_str().unwrap_or_default().to_owned();
                self.mcp.inner.opened.lock().insert(id);
                st
            }
        };
        let id = st["scan_id"].as_str().unwrap_or_default().to_owned();
        let wait = a
            .wait_seconds
            .unwrap_or(SCAN_WAIT_DEFAULT)
            .min(SCAN_WAIT_MAX);
        let until = Instant::now() + Duration::from_secs(wait as u64);
        let mut st = st;
        while (st["state"] == "scanning" || st["state"] == "queued") && Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(500)).await;
            st = self.call("scan.status", json!({"scan_id": id})).await?;
        }
        let mut out = scan_json(&st);
        if st["state"] == "scanning" || st["state"] == "queued" {
            notes.push(
                "Still scanning: ask scan_status with this scan_id (scanning the same paths again \
                 waits for this scan too).",
            );
        }
        if !notes.is_empty() {
            out["note"] = json!(notes.join(" "));
        }
        Ok(out)
    }

    async fn scan_status(&self, a: ScanIdArgs) -> RpcResult<Value> {
        let st = self
            .call("scan.status", json!({"scan_id": a.scan_id}))
            .await?;
        Ok(scan_json(&st))
    }

    async fn list_scans(&self) -> RpcResult<Value> {
        let r = self.call("scan.list", json!({})).await?;
        let scans: Vec<Value> = r["scans"]
            .as_array()
            .map(|s| s.iter().map(scan_json).collect())
            .unwrap_or_default();
        Ok(json!({"scans": scans}))
    }

    async fn describe(&self, a: DescribeArgs) -> RpcResult<Value> {
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref(), false).await?;
        let id = node["id"].clone();
        let top = a.top.unwrap_or(10).min(100);
        let s = self
            .call(
                "tree.summary",
                json!({"scan_id": a.scan_id, "node": id, "top": top}),
            )
            .await?;
        let mut out = node_json(&s["node"], Some(path.clone()));
        // the folder the files' places are given from: a file's own (its largest file is itself)
        let base = if node["kind"] == "dir" {
            path.clone()
        } else {
            std::path::Path::new(&path)
                .parent()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        let files: Vec<Value> = s["top_files"]
            .as_array()
            .map(|f| {
                f.iter()
                    .map(|t| {
                        let rel = t["rel_parent"].as_str().unwrap_or("");
                        let parent = if rel.is_empty() {
                            base.clone()
                        } else {
                            join(&base, rel)
                        };
                        let name = t["node"]["name"].as_str().unwrap_or("");
                        let mut v = node_json(&t["node"], Some(join(&parent, name)));
                        v["class"] = t["class_id"].clone();
                        v
                    })
                    .collect()
            })
            .unwrap_or_default();
        let classes: Vec<Value> = s["classes"]
            .as_array()
            .map(|c| {
                c.iter()
                    .map(|c| {
                        let b = c["bytes"].as_i64().unwrap_or(0);
                        json!({"class": c["class_id"], "size_on_disk": b,
                               "size_on_disk_text": size_text(b), "files": c["files"]})
                    })
                    .collect()
            })
            .unwrap_or_default();
        if node["kind"] != "dir" {
            // a file: its class (its largest file would be itself)
            out["class"] = classes
                .first()
                .map(|c| c["class"].clone())
                .unwrap_or(Value::Null);
        } else {
            out["largest_files"] = json!(files);
            out["by_class"] = json!(classes);
        }
        if node["kind"] == "dir" {
            let kids = self
                .call(
                    "tree.children",
                    json!({"scan_id": a.scan_id, "node": id, "sort": "size", "limit": 10}),
                )
                .await?;
            let items: Vec<Value> = kids["items"]
                .as_array()
                .map(|i| {
                    i.iter()
                        .map(|n| node_json(n, Some(join(&path, n["name"].as_str().unwrap_or("")))))
                        .collect()
                })
                .unwrap_or_default();
            // with no folders in it, its largest items are its largest files, listed above
            if node["dirs"].as_i64() != Some(0) {
                out["largest_items"] = json!(items);
            }
            out["item_count"] = kids["total"].clone();
        }
        if !s["folder_class"].is_null() {
            out["folder_type"] = s["folder_class"].clone();
        }
        out["on_disk"] = s["on_disk"].clone();
        if let Some(insight) = self.insight(&a.scan_id, &node).await {
            out["about"] = insight;
        }
        Ok(out)
    }

    /// What SpaceKnife's insight rules say about a node.
    async fn insight(&self, scan_id: &str, node: &Value) -> Option<Value> {
        let h = self.server().scans.lookup(scan_id)?;
        let id = node["id"].as_u64()? as u32;
        crate::compute::compute(move || {
            let nodes = h.store.read();
            if id as usize >= nodes.len() {
                return None;
            }
            sk_core::insights::match_node(&nodes, id, None).map(|i| insight_json(&i))
        })
        .await
        .ok()
        .flatten()
    }

    async fn list_children(&self, a: ChildrenArgs) -> RpcResult<Value> {
        // a scan of several roots, no path: its roots are the top level
        if a.path.as_deref().is_none_or(|p| p.trim().is_empty()) {
            let st = self
                .call("scan.status", json!({"scan_id": a.scan_id}))
                .await?;
            let roots = st["roots"].as_array().cloned().unwrap_or_default();
            if roots.len() > 1 {
                let mut items = Vec::new();
                for r in &roots {
                    let n = self
                        .call(
                            "tree.node",
                            json!({"scan_id": a.scan_id, "node": r["node"]}),
                        )
                        .await?;
                    items.push(node_json(&n["node"], r["path"].as_str().map(str::to_owned)));
                }
                items.sort_by_key(|i| std::cmp::Reverse(i["size_on_disk"].as_i64().unwrap_or(0)));
                return Ok(json!({"roots": items.len(), "total": items.len(), "items": items}));
            }
        }
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref(), false).await?;
        if node["kind"] != "dir" {
            return Err(RpcError::invalid_params(format!("{path} is not a folder")));
        }
        let sort = match a.sort.as_deref().unwrap_or("size") {
            s @ ("size" | "name") => s,
            other => {
                return Err(RpcError::invalid_params(format!(
                    "sort {other:?}: use \"size\" or \"name\""
                )));
            }
        };
        let limit = a.limit.unwrap_or(ROWS_DEFAULT).clamp(1, ROWS_MAX);
        let r = self
            .call(
                "tree.children",
                json!({"scan_id": a.scan_id, "node": node["id"], "sort": sort,
                       "offset": a.offset.unwrap_or(0), "limit": limit}),
            )
            .await?;
        let items: Vec<Value> = r["items"]
            .as_array()
            .map(|i| {
                i.iter()
                    .map(|n| node_json(n, Some(join(&path, n["name"].as_str().unwrap_or("")))))
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({"folder": node_json(&node, Some(path)), "total": r["total"], "items": items}))
    }

    async fn find(&self, a: FindArgs) -> RpcResult<Value> {
        let parsed = self.call("filter.parse", json!({"text": a.query})).await?;
        if let Some(d) = parsed["diagnostics"].as_array().filter(|d| {
            d.iter()
                .any(|x| x["severity"] == "error" || x["level"] == "error")
        }) {
            return Err(RpcError::invalid_params(format!(
                "the query does not parse: {}",
                serde_json::to_string(d).unwrap_or_default()
            )));
        }
        let by_name = match a.sort.as_deref().unwrap_or("size") {
            "size" => false,
            "name" => true,
            other => {
                return Err(RpcError::invalid_params(format!(
                    "sort {other:?}: use \"size\" or \"name\""
                )));
            }
        };
        let limit = a.limit.unwrap_or(ROWS_DEFAULT).clamp(1, ROWS_MAX) as usize;
        let offset = (a.offset.unwrap_or(0) as usize).min(FIND_OFFSET_MAX);
        let h = self.scan_handle(&a.scan_id)?;
        let (node, under) = self.resolve(&a.scan_id, a.path.as_deref(), true).await?;
        let top = node["id"].as_u64().unwrap_or(0) as u32;
        // the filter as a view applies it (the user's file classes and tags included); the
        // matches are read from its result, every one of them, not from a drawn frame (which
        // folds what it does not draw into the blocks around it)
        let v = self
            .call(
                "view.open",
                json!({"scan_id": a.scan_id,
                       "viewport": {"width": 64, "height": 64, "dpr": 1}}),
            )
            .await?;
        let view_id = v["state"]["view_id"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let found = match self
            .call("view.filter", json!({"view_id": view_id, "text": a.query}))
            .await
        {
            Ok(_) => match self.server().views.lookup(&view_id) {
                Some(host) => {
                    crate::compute::compute(move || matches(&h, &host, top, by_name, offset, limit))
                        .await
                        .and_then(|r| r)
                }
                None => Err(RpcError::internal("the view went away")),
            },
            Err(e) => Err(e),
        };
        let _ = self.call("view.close", json!({"view_id": view_id})).await;
        let mut out = found?;
        out["query"] = json!(a.query);
        out["under"] = json!(under);
        Ok(out)
    }

    async fn cleanup_candidates(&self, a: CleanupArgs) -> RpcResult<Value> {
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref(), true).await?;
        let h = self.scan_handle(&a.scan_id)?;
        let top = node["id"].as_u64().unwrap_or(0) as u32;
        let limit = a.limit.unwrap_or(15).clamp(1, 200) as usize;
        let offset = a.offset.unwrap_or(0) as usize;
        let ways: Option<Vec<String>> = a
            .cleanup
            .map(|v| v.iter().map(|w| w.trim().to_lowercase()).collect());
        if let Some(bad) = ways
            .iter()
            .flatten()
            .find(|w| !["safe", "review", "tool"].contains(&w.as_str()))
        {
            return Err(RpcError::invalid_params(format!(
                "cleanup {bad:?}: use \"safe\", \"tool\" or \"review\""
            )));
        }
        let found = crate::compute::compute(move || cleanup_walk(&h, top)).await?;
        let wanted: Vec<Value> = found
            .into_iter()
            .filter(|f| {
                ways.as_ref()
                    .is_none_or(|w| w.iter().any(|x| f["cleanup"] == x.as_str()))
            })
            .collect();
        let count = wanted.len();
        let total: i64 = wanted
            .iter()
            .map(|f| f["size_on_disk"].as_i64().unwrap_or(0))
            .sum();
        // each kind's explanation once (the same paragraph under every node_modules or target
        // folder made the answer too large for clients to show)
        let mut about = serde_json::Map::new();
        let page: Vec<Value> = wanted
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(|mut f| {
                if let Some(o) = f.as_object_mut()
                    && let Some(why) = o.remove("why")
                {
                    let what = o
                        .get("what")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned();
                    about.entry(what).or_insert(why);
                }
                f
            })
            .collect();
        let more = offset + page.len() < count;
        Ok(json!({"under": path, "count": count, "size_on_disk": total,
                  "size_on_disk_text": size_text(total), "offset": offset, "more": more,
                  "candidates": page, "about": about}))
    }

    async fn list_snapshots(&self) -> RpcResult<Value> {
        let r = self.call("snapshot.list", json!({})).await?;
        let snaps: Vec<Value> = r["snapshots"]
            .as_array()
            .map(|s| {
                s.iter()
                    .map(|x| {
                        let alloc = x["bytes_alloc"].as_i64().unwrap_or(0);
                        json!({"path": x["path"], "saved": x["created_at"], "roots": x["roots"],
                               "items": x["node_count"], "files": x["files"],
                               "size_on_disk": alloc, "size_on_disk_text": size_text(alloc)})
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({"snapshots": snaps}))
    }

    async fn open_snapshot(&self, a: SnapshotArgs) -> RpcResult<Value> {
        // only SpaceKnife's own snapshots: a file elsewhere could be anyone's, with names and
        // sizes made up (and on Windows a network path signs in to that computer)
        let path = local_path(&a.path)?;
        let listed = self.call("snapshot.list", json!({})).await?;
        let known = listed["snapshots"].as_array().is_some_and(|s| {
            s.iter()
                .any(|x| same_path(x["path"].as_str().unwrap_or(""), &path))
        });
        if !known {
            return Err(RpcError::invalid_params(format!(
                "{path} is not one of SpaceKnife's snapshots: open one `list_snapshots` lists"
            )));
        }
        let st = self.call("snapshot.load", json!({"path": path})).await?;
        let id = st["scan_id"].as_str().unwrap_or_default().to_owned();
        self.mcp.inner.opened.lock().insert(id);
        Ok(scan_json(&st))
    }

    async fn close_scan(&self, a: ScanIdArgs) -> RpcResult<Value> {
        let mine = self.mcp.inner.opened.lock().contains(&a.scan_id);
        if self.mcp.inner.mode == Mode::App && !mine {
            return Err(RpcError::invalid_params(
                "this scan was opened in the app: only the user closes it",
            ));
        }
        self.call("scan.close", json!({"scan_id": a.scan_id}))
            .await?;
        self.mcp.inner.opened.lock().remove(&a.scan_id);
        Ok(json!({"closed": a.scan_id}))
    }

    async fn stage_for_deletion(&self, a: StageArgs) -> RpcResult<Value> {
        if a.paths.is_empty() {
            return Err(RpcError::invalid_params("give the paths to stage"));
        }
        let h = self.scan_handle(&a.scan_id)?;
        // the ids go with the numbering they were read in: a tree renumbered meanwhile (compacted
        // after many changes, or replaced by a quick scan) is refused, and read again once
        let mut attempt = 0;
        let (r, missing) = loop {
            let generation = h.store.generation();
            let mut nodes = Vec::new();
            let mut missing = Vec::new();
            for p in &a.paths {
                let p = plain_path(p);
                let r = self
                    .call("tree.find", json!({"scan_id": a.scan_id, "path": p}))
                    .await?;
                match r["node"]["id"].as_u64() {
                    Some(id) => nodes.push(id),
                    None => missing.push(p),
                }
            }
            if nodes.is_empty() {
                break (None, missing);
            }
            match self
                .call(
                    "basket.add",
                    json!({"scan_id": a.scan_id, "nodes": nodes, "generation": generation}),
                )
                .await
            {
                Ok(r) => break (Some(r), missing),
                Err(_) if attempt == 0 && h.store.generation() != generation => {
                    attempt += 1;
                }
                Err(e) => return Err(e),
            }
        };
        let mut out = json!({});
        if let Some(r) = r {
            let state = &r["state"];
            out = json!({"added": r["added"], "merged": r["merged"],
                         "already_covered": r["absorbed"],
                         "refused": r["refused"], "basket": basket_json(state)});
        }
        if !missing.is_empty() {
            out["not_in_scan"] = json!(missing);
        }
        out["note"] = json!(
            "Nothing was deleted. The user reviews the basket in SpaceKnife and \
                             deletes from there."
        );
        Ok(out)
    }

    async fn deletion_basket(&self) -> RpcResult<Value> {
        let r = self.call("basket.list", json!({})).await?;
        Ok(basket_json(&r))
    }
}

fn basket_json(state: &Value) -> Value {
    let items: Vec<Value> = state["items"]
        .as_array()
        .map(|i| {
            i.iter()
                .map(|x| {
                    let alloc = x["alloc"].as_i64().unwrap_or(0);
                    json!({"path": x["path"], "kind": x["kind"], "size_on_disk": alloc,
                           "size_on_disk_text": size_text(alloc), "files": x["files"],
                           "status": x["status"], "note": x["note"]})
                })
                .collect()
        })
        .unwrap_or_default();
    let mut out = json!({"items": items});
    for k in ["freeable", "total_alloc", "count"] {
        if !state[k].is_null() {
            out[k] = state[k].clone();
        }
    }
    out
}

/// The files below `top` that a view's filter matches: the page `offset..offset + limit`,
/// largest first (or by name), and how many match in all.
fn matches(
    h: &crate::scans::ScanHandle,
    host: &crate::views::ViewHost,
    top: u32,
    by_name: bool,
    offset: usize,
    limit: usize,
) -> RpcResult<Value> {
    use std::cmp::Reverse;
    use std::collections::BinaryHeap;
    let Some(result) = host.view.lock().filter.result.clone() else {
        return Err(RpcError::invalid_params(
            "the query has no condition: it would match every file",
        ));
    };
    let nodes = h.store.read();
    let (count, alloc, size) = if (top as usize) < nodes.len() {
        result.totals(top)
    } else {
        (0, 0, 0)
    };
    // the best offset + limit, kept as the walk goes (only into folders that hold a match)
    let keep = offset + limit;
    let mut largest: BinaryHeap<Reverse<(i64, Reverse<u32>)>> = BinaryHeap::new();
    let mut first: BinaryHeap<(String, u32)> = BinaryHeap::new();
    let mut stack = vec![top];
    while let Some(n) = stack.pop() {
        let i = n as usize;
        if i >= result.n || i >= nodes.len() || result.count[i] == 0 {
            continue;
        }
        if result.matched[i] {
            if by_name {
                first.push((nodes.name(n).to_lowercase(), n));
                if first.len() > keep {
                    first.pop();
                }
            } else {
                largest.push(Reverse((nodes.alloc(n), Reverse(n))));
                if largest.len() > keep {
                    largest.pop();
                }
            }
        }
        if nodes.is_dir(n) {
            stack.extend(nodes.children(n));
        }
    }
    let ordered: Vec<u32> = if by_name {
        first
            .into_sorted_vec()
            .into_iter()
            .map(|(_, n)| n)
            .collect()
    } else {
        largest
            .into_sorted_vec()
            .into_iter()
            .map(|Reverse((_, Reverse(n)))| n)
            .collect()
    };
    let rows: Vec<Value> = ordered
        .into_iter()
        .skip(offset)
        .map(|n| {
            let (logical, on_disk) = nodes.effective_size(n);
            let mut v = json!({"path": nodes.path_printable(n), "name": nodes.name(n),
                               "size_on_disk": on_disk, "size_on_disk_text": size_text(on_disk),
                               "logical_size": logical});
            if nodes.mtime(n) > 0 {
                v["modified"] = unix_time(nodes.mtime(n) as i64);
            }
            v
        })
        .collect();
    let more = offset + rows.len() < count as usize;
    Ok(json!({
        "matching_files": count,
        "matching_size_on_disk": alloc,
        "matching_size_on_disk_text": size_text(alloc),
        "matching_logical_size": size,
        "offset": offset,
        "results": rows,
        "more": more,
    }))
}

fn insight_json(i: &sk_core::insights::Insight) -> Value {
    let mut v = json!({
        "what": i.title,
        "why": i.reason,
        "cleanup": i.cleanup.as_str(),
    });
    if !i.app.is_empty() {
        v["app"] = json!(i.app);
    }
    // the short note, where it says more than the title
    if !i.note.is_empty() && i.note != i.title {
        v["note"] = json!(i.note);
    }
    if !i.command.is_empty() {
        v["command"] = json!(i.command);
    }
    v
}

/// Folders below `top` that an insight rule names and that may be cleaned (not `keep`),
/// largest first; a folder named is not looked into further.
fn cleanup_walk(h: &crate::scans::ScanHandle, top: u32) -> Vec<Value> {
    use sk_core::insights::Cleanup;
    let nodes = h.store.read();
    if top as usize >= nodes.len() {
        return Vec::new();
    }
    let mut found: Vec<(i64, Value)> = Vec::new();
    // node 0 is above the roots of a scan (no folder of its own): its roots, then
    let mut queue: VecDeque<u32> = if top == 0 {
        nodes.roots().collect()
    } else {
        VecDeque::from([top])
    };
    let mut seen = 0usize;
    while let Some(n) = queue.pop_front() {
        seen += 1;
        if seen > CLEANUP_VISIT_MAX {
            break;
        }
        if let Some(i) = sk_core::insights::match_node(&nodes, n, None)
            && i.cleanup != Cleanup::Keep
        {
            let (size, alloc) = nodes.effective_size(n);
            let mut v = insight_json(&i);
            v["path"] = json!(nodes.path_lossy(n));
            v["size_on_disk"] = json!(alloc);
            v["size_on_disk_text"] = json!(size_text(alloc));
            v["logical_size"] = json!(size);
            found.push((alloc, v));
            continue;
        }
        if nodes.is_dir(n) {
            queue.extend(nodes.children(n).filter(|&c| nodes.is_dir(c)));
        }
    }
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|(_, v)| v).collect()
}
