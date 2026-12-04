//! MCP (the Model Context Protocol, <https://modelcontextprotocol.io>): SpaceKnife's scans as tools
//! for AI assistants (docs/mcp.md). Two ways in:
//!
//! - **`spaceknife-cli mcp`** ([`Mode::Cli`]): an assistant starts it and talks over stdio. It runs
//!   a backend of its own (as `spaceknife-cli scan` does): it scans folders and drives, opens the
//!   app's snapshots and answers what is where;
//! - **the app's MCP server** ([`Mode::App`], setting `mcp.enabled`, [`http`]): Streamable HTTP on
//!   127.0.0.1 into the running app. The same tools on the scans open in the app, and a little
//!   more: putting items into the deletion basket for the user to look at and delete in the app.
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
    /// the running app's MCP server: the app's scans and its deletion basket
    App,
}

/// How long [`scan`](Tools::scan) waits for a scan by default, and at most.
const SCAN_WAIT_DEFAULT: u32 = 300;
const SCAN_WAIT_MAX: u32 = 3600;
/// Rows a listing returns by default, and at most.
const ROWS_DEFAULT: u32 = 50;
const ROWS_MAX: u32 = 500;
/// Nodes [`cleanup_candidates`](Tools::cleanup_candidates) looks at, at most.
const CLEANUP_VISIT_MAX: usize = 5_000_000;

const INSTRUCTIONS: &str = "SpaceKnife shows where the disk space went. Typical use: `list_drives`, \
then `scan` a drive or folder (or `list_scans` for scans already open, `list_snapshots` + \
`open_snapshot` for earlier ones), then `describe` a path, `list_children` to go down, `find` with \
SpaceKnife's filter syntax (e.g. `*.iso;>1gb`, `\\node_modules`, `m>1y;>100mb`), and \
`cleanup_candidates` for folders SpaceKnife knows how to clean (caches, temp files, build output) \
with the reason and the safe way to clean them. Every size is the space taken on disk (allocated) \
unless it says logical. Paths are absolute, as the system writes them. Nothing here deletes \
anything.";

const INSTRUCTIONS_APP: &str = " In the app, `stage_for_deletion` puts items into SpaceKnife's \
deletion basket for the user to review: the user deletes them in the app (or not); \
`deletion_basket` shows what is in it.";

/// SpaceKnife's MCP service: one per assistant connection (stdio), or per HTTP session.
#[derive(Clone)]
pub struct SpaceKnifeMcp {
    inner: Arc<Inner>,
}

struct Inner {
    server: Arc<Server>,
    session: Arc<Session>,
    mode: Mode,
    /// scans this assistant opened (in the app, the only ones it may close)
    opened: Mutex<HashSet<String>>,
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
                session: Arc::new(Session::internal(client)),
                mode,
                opened: Mutex::new(HashSet::new()),
                ids: AtomicU64::new(1),
            }),
        }
    }

    pub fn mode(&self) -> Mode {
        self.inner.mode
    }

    /// A protocol method, as the interface would call it.
    async fn call(&self, method: &str, params: Value) -> RpcResult<Value> {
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
            session: inner.session.clone(),
            id: RequestId::Int(inner.ids.fetch_add(1, Ordering::Relaxed)),
        };
        let frame = handler(call, Some(raw)).await?;
        let mut v: Value =
            serde_json::from_str(&frame).map_err(|e| RpcError::internal(e.to_string()))?;
        Ok(v.get_mut("result").map(Value::take).unwrap_or(Value::Null))
    }

    /// Closes what this connection left open: its views (one-off: none stay), and in the CLI the
    /// scans it opened (the backend goes with it anyway).
    pub fn close(&self) {
        self.inner
            .server
            .views
            .close_session(&self.inner.session.id);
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
        let t = Tools(self);
        let out = match name.as_str() {
            "list_drives" => t.list_drives().await,
            "scan" => t.scan(parse(args)?).await,
            "scan_status" => t.scan_status(parse(args)?).await,
            "list_scans" => t.list_scans().await,
            "describe" => t.describe(parse(args)?).await,
            "list_children" => t.list_children(parse(args)?).await,
            "find" => t.find(parse(args)?).await,
            "cleanup_candidates" => t.cleanup_candidates(parse(args)?).await,
            "list_snapshots" => t.list_snapshots().await,
            "open_snapshot" => t.open_snapshot(parse(args)?).await,
            "close_scan" => t.close_scan(parse(args)?).await,
            "stage_for_deletion" => t.stage_for_deletion(parse(args)?).await,
            "deletion_basket" => t.deletion_basket().await,
            _ => unreachable!("listed tools are handled"),
        };
        Ok(match out {
            Ok(v) => {
                let text = serde_json::to_string(&v).unwrap_or_default();
                let mut r = CallToolResult::success(vec![ContentBlock::text(text)]);
                r.structured_content = Some(v);
                r
            }
            // a tool that ran and failed: the assistant reads why (not a protocol error)
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e.message)]),
        }
        .into())
    }
}

/// A tool's arguments; a malformed call is a protocol error (invalid params).
fn parse<T: DeserializeOwned>(args: Value) -> Result<T, McpError> {
    serde_json::from_value(args)
        .map_err(|e| McpError::invalid_params(format!("invalid arguments: {e}"), None))
}

// ------------------------------------------------------------------------------- the tools

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct NoArgs {}

#[derive(Deserialize, JsonSchema)]
#[schemars(crate = "rmcp::schemars")]
#[serde(deny_unknown_fields)]
struct ScanArgs {
    /// Folders or drives to scan, as absolute paths: `C:\`, `D:\Games`, `/home/lenny`, `/`.
    paths: Vec<String>,
    /// How to read: `hard` (list every folder; the default) or `auto` (on Windows, read a whole
    /// NTFS drive's master file table, much faster; it may ask the user for administrator
    /// rights).
    #[serde(default)]
    method: Option<String>,
    /// Seconds to wait for the scan to finish (default 300, at most 3600; 0: return at once).
    /// A scan still running is answered with its progress; ask `scan_status` later.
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
    /// An absolute path inside the scan; omitted: the scan's root.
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
    /// An absolute path of a folder inside the scan; omitted: the scan's root.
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
    /// SpaceKnife's filter syntax: conditions separated by `;` must all hold. `*.mp4;*.mkv`
    /// (name masks), `>1gb`, `<10mb` (size on disk; `s>1gb` logical size), `m>1y` (modified more
    /// than a year ago; `m<10min` within 10 minutes; `c` created, `a` accessed), `\temp` (inside
    /// a folder named temp, at any level), `|*.exe` (not), `:class:Video`, `:attr:h` (hidden).
    query: String,
    /// Only results under this absolute path (default: the whole scan).
    #[serde(default)]
    path: Option<String>,
    /// `size` (largest first; the default), `name` or `count`.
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
    /// Folders to return, largest first (default 30, at most 200).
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
    /// Absolute paths of files or folders inside the scan.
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
             largest files, the space by file type, the largest items in it, and what SpaceKnife \
             knows about the folder (which app it belongs to, whether and how it can be cleaned \
             up).",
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
             largest first. Many small matching files of one folder come as one group row.",
            true,
        ),
        tool::<CleanupArgs>(
            "cleanup_candidates",
            "Cleanup candidates",
            "Folders of a scan that SpaceKnife recognises (caches, temporary files, build output, \
             installers, app data), largest first, with what each is, whether it is safe to \
             clean, and how (some only with the app's own tool or command, which is shown, not \
             run).",
            true,
        ),
        tool::<NoArgs>(
            "list_snapshots",
            "List snapshots",
            "Saved scans (SpaceKnife keeps one after every scan): when, which roots, how large.",
            true,
        ),
        tool::<SnapshotArgs>(
            "open_snapshot",
            "Open a snapshot",
            "Open a saved scan as a scan (no rescan; it shows the disk as it was then).",
            true,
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
            "Put files or folders into SpaceKnife's deletion basket for the user to review in the \
             app. Nothing is deleted: the user decides there and deletes (or takes them out). \
             Protected items (system folders, programs, drive roots) are refused, with why.",
            false,
        ));
        v.push(tool::<NoArgs>(
            "deletion_basket",
            "Deletion basket",
            "What is in SpaceKnife's deletion basket now, and how much space deleting it would \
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
    let mut out = json!({
        "scan_id": st["scan_id"],
        "state": st["state"],
        "source": st["source"],
        "roots": roots,
        "items": st["items"],
        "files": st["files"],
        "folders": st["dirs"],
        "size_on_disk": alloc,
        "size_on_disk_text": size_text(alloc),
        "logical_size": st["bytes_size"],
        "errors": st["errors"],
        "elapsed_s": st["elapsed_s"],
    });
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

struct Tools<'a>(&'a SpaceKnifeMcp);

impl Tools<'_> {
    async fn call(&self, method: &str, params: Value) -> RpcResult<Value> {
        self.0.call(method, params).await
    }

    /// The node at `path` of a scan (None: its first root), with its path.
    async fn resolve(&self, scan_id: &str, path: Option<&str>) -> RpcResult<(Value, String)> {
        match path.filter(|p| !p.trim().is_empty()) {
            Some(p) => {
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
                    .unwrap_or(p)
                    .to_owned();
                Ok((r["node"].clone(), path))
            }
            None => {
                let st = self
                    .call("scan.status", json!({"scan_id": scan_id}))
                    .await?;
                let root = st["roots"]
                    .get(0)
                    .cloned()
                    .ok_or_else(|| RpcError::invalid_params("the scan has no root"))?;
                let node = self
                    .call(
                        "tree.node",
                        json!({"scan_id": scan_id, "node": root["node"]}),
                    )
                    .await?;
                Ok((
                    node["node"].clone(),
                    root["path"].as_str().unwrap_or("").to_owned(),
                ))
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
        let method = match a.method.as_deref().unwrap_or("hard") {
            "hard" => "hard",
            "auto" => "auto",
            other => {
                return Err(RpcError::invalid_params(format!(
                    "method {other:?}: use \"hard\" or \"auto\""
                )));
            }
        };
        let st = self
            .call("scan.start", json!({"roots": a.paths, "method": method}))
            .await?;
        let id = st["scan_id"].as_str().unwrap_or_default().to_owned();
        self.0.inner.opened.lock().insert(id.clone());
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
        Ok(scan_json(&st))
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
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref()).await?;
        let id = node["id"].clone();
        let top = a.top.unwrap_or(10).min(100);
        let s = self
            .call(
                "tree.summary",
                json!({"scan_id": a.scan_id, "node": id, "top": top}),
            )
            .await?;
        let mut out = node_json(&s["node"], Some(path.clone()));
        let files: Vec<Value> = s["top_files"]
            .as_array()
            .map(|f| {
                f.iter()
                    .map(|t| {
                        let rel = t["rel_parent"].as_str().unwrap_or("");
                        let parent = if rel.is_empty() {
                            path.clone()
                        } else {
                            join(&path, rel)
                        };
                        let name = t["node"]["name"].as_str().unwrap_or("");
                        let mut v = node_json(&t["node"], Some(join(&parent, name)));
                        v["type"] = t["class_id"].clone();
                        v
                    })
                    .collect()
            })
            .unwrap_or_default();
        out["largest_files"] = json!(files);
        let classes: Vec<Value> = s["classes"]
            .as_array()
            .map(|c| {
                c.iter()
                    .map(|c| {
                        let b = c["bytes"].as_i64().unwrap_or(0);
                        json!({"type": c["class_id"], "size_on_disk": b,
                               "size_on_disk_text": size_text(b), "files": c["files"]})
                    })
                    .collect()
            })
            .unwrap_or_default();
        out["by_file_type"] = json!(classes);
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
            out["largest_items"] = json!(items);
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
        let h = self.0.inner.server.scans.lookup(scan_id)?;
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
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref()).await?;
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
        let sort = match a.sort.as_deref().unwrap_or("size") {
            s @ ("size" | "name" | "count") => s,
            other => {
                return Err(RpcError::invalid_params(format!(
                    "sort {other:?}: use \"size\", \"name\" or \"count\""
                )));
            }
        };
        let limit = a.limit.unwrap_or(ROWS_DEFAULT).clamp(1, ROWS_MAX) as usize;
        let offset = a.offset.unwrap_or(0) as usize;
        let v = self
            .call(
                "view.open",
                json!({"scan_id": a.scan_id,
                       "viewport": {"width": 1024, "height": 768, "dpr": 1}}),
            )
            .await?;
        let view_id = v["state"]["view_id"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let result = self.find_in(&view_id, &a, sort, offset, limit).await;
        let _ = self.call("view.close", json!({"view_id": view_id})).await;
        result
    }

    async fn find_in(
        &self,
        view_id: &str,
        a: &FindArgs,
        sort: &str,
        offset: usize,
        limit: usize,
    ) -> RpcResult<Value> {
        self.call("view.filter", json!({"view_id": view_id, "text": a.query}))
            .await?;
        let h = self
            .0
            .inner
            .server
            .scans
            .lookup(&a.scan_id)
            .ok_or_else(|| RpcError::invalid_params(format!("no scan {}", a.scan_id)))?;
        let scope = match a.path.as_deref().filter(|p| !p.trim().is_empty()) {
            Some(p) => Some(
                self.resolve(&a.scan_id, Some(p)).await?.0["id"]
                    .as_u64()
                    .unwrap_or(0) as u32,
            ),
            None => None,
        };
        let mut rows: Vec<Value> = Vec::new();
        let mut skipped = 0usize;
        let mut at = 0u32;
        let mut summary = Value::Null;
        // whole pages until enough rows (under `scope`) are found
        'pages: loop {
            let r = self
                .call(
                    "view.results",
                    json!({"view_id": view_id, "sort": sort, "offset": at, "limit": ROWS_MAX}),
                )
                .await?;
            if summary.is_null() {
                let alloc = r["alloc"].as_i64().unwrap_or(0);
                summary = json!({"matches": r["total"], "files": r["files"],
                                 "size_on_disk": alloc, "size_on_disk_text": size_text(alloc)});
            }
            let page = r["rows"].as_array().cloned().unwrap_or_default();
            if page.is_empty() {
                break;
            }
            at += page.len() as u32;
            let ids: Vec<u32> = page
                .iter()
                .map(|r| r["node"].as_u64().unwrap_or(0) as u32)
                .collect();
            let h2 = h.clone();
            let places = crate::compute::compute(move || placed(&h2, &ids, scope)).await?;
            for (row, (path, inside)) in page.iter().zip(places) {
                if !inside {
                    continue;
                }
                if skipped < offset {
                    skipped += 1;
                    continue;
                }
                let alloc = row["alloc"].as_i64().unwrap_or(0);
                let mut v = json!({"path": path, "name": row["name"], "kind": row["kind"],
                                   "size_on_disk": alloc, "size_on_disk_text": size_text(alloc),
                                   "logical_size": row["size"]});
                if row["kind"] == "group" || row["kind"] == "rest" {
                    // many small matches of one folder: the folder's path
                    v["files"] = row["count"].clone();
                }
                rows.push(v);
                if rows.len() >= limit {
                    break 'pages;
                }
            }
            if scope.is_none() && at as usize >= offset + limit {
                break;
            }
        }
        let mut out = json!({"query": a.query, "results": rows});
        if scope.is_none() {
            out["total"] = summary;
        }
        Ok(out)
    }

    async fn cleanup_candidates(&self, a: CleanupArgs) -> RpcResult<Value> {
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref()).await?;
        let h = self
            .0
            .inner
            .server
            .scans
            .lookup(&a.scan_id)
            .ok_or_else(|| RpcError::invalid_params(format!("no scan {}", a.scan_id)))?;
        let top = node["id"].as_u64().unwrap_or(0) as u32;
        let limit = a.limit.unwrap_or(30).clamp(1, 200) as usize;
        let found = crate::compute::compute(move || cleanup_walk(&h, top, limit))
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?;
        let total: i64 = found
            .iter()
            .map(|f| f["size_on_disk"].as_i64().unwrap_or(0))
            .sum();
        Ok(json!({"under": path, "candidates": found,
                  "listed_size_on_disk": total, "listed_size_on_disk_text": size_text(total)}))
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
        let st = self.call("snapshot.load", json!({"path": a.path})).await?;
        let id = st["scan_id"].as_str().unwrap_or_default().to_owned();
        self.0.inner.opened.lock().insert(id);
        Ok(scan_json(&st))
    }

    async fn close_scan(&self, a: ScanIdArgs) -> RpcResult<Value> {
        let mine = self.0.inner.opened.lock().contains(&a.scan_id);
        if self.0.inner.mode == Mode::App && !mine {
            return Err(RpcError::invalid_params(
                "this scan was opened in the app: only the user closes it",
            ));
        }
        self.call("scan.close", json!({"scan_id": a.scan_id}))
            .await?;
        self.0.inner.opened.lock().remove(&a.scan_id);
        Ok(json!({"closed": a.scan_id}))
    }

    async fn stage_for_deletion(&self, a: StageArgs) -> RpcResult<Value> {
        if a.paths.is_empty() {
            return Err(RpcError::invalid_params("give the paths to stage"));
        }
        let mut nodes = Vec::new();
        let mut missing = Vec::new();
        for p in &a.paths {
            let r = self
                .call("tree.find", json!({"scan_id": a.scan_id, "path": p}))
                .await?;
            match r["node"]["id"].as_u64() {
                Some(id) => nodes.push(id),
                None => missing.push(p.clone()),
            }
        }
        let mut out = json!({});
        if !nodes.is_empty() {
            let r = self
                .call("basket.add", json!({"scan_id": a.scan_id, "nodes": nodes}))
                .await?;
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

/// The path of each node and whether it is `scope` or below it (no scope: everything is).
fn placed(h: &crate::scans::ScanHandle, ids: &[u32], scope: Option<u32>) -> Vec<(String, bool)> {
    let nodes = h.store.read();
    ids.iter()
        .map(|&n| {
            if n as usize >= nodes.len() {
                return (String::new(), false);
            }
            let inside = scope.is_none_or(|s| n == s || nodes.ancestors(n).any(|a| a == s));
            (nodes.path_printable(n), inside)
        })
        .collect()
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
    if !i.note.is_empty() {
        v["note"] = json!(i.note);
    }
    if !i.command.is_empty() {
        v["command"] = json!(i.command);
    }
    v
}

/// Folders below `top` that an insight rule names and that may be cleaned (not `keep`),
/// largest first; a folder named is not looked into further.
fn cleanup_walk(h: &crate::scans::ScanHandle, top: u32, limit: usize) -> Vec<Value> {
    use sk_core::insights::Cleanup;
    let nodes = h.store.read();
    if top as usize >= nodes.len() {
        return Vec::new();
    }
    let mut found: Vec<(i64, Value)> = Vec::new();
    let mut queue: VecDeque<u32> = VecDeque::from([top]);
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
    found.truncate(limit);
    found.into_iter().map(|(_, v)| v).collect()
}
