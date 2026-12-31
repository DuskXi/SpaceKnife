//! SpaceKnife's scans as tools: a name, a JSON Schema of the arguments, a JSON answer. What
//! assistants reach through MCP ([`crate::mcp`]), and what plugins will (docs/plugins.md): one
//! implementation, whoever asks. Nothing here knows how the caller talks to SpaceKnife.
//!
//! The tools call the backend's own protocol methods through a session of this process
//! ([`Session::internal`]): what a caller asks for is checked and done exactly as the interface's
//! requests are. **No tool deletes anything**: the most one does is put items into the Delete
//! basket; executing it stays in the user's hands, in the app.

pub mod answers;
mod contents;
mod place;
mod survey;
#[cfg(test)]
pub(crate) use survey::too_much;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use futures_util::FutureExt as _;
use parking_lot::Mutex;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use sk_core::plugins::manifest::Permission;
use sk_protocol::envelope::RequestId;
use sk_protocol::filter::FilterSyntax;
use sk_protocol::session::{ClientInfo, ClientKind};

use crate::app::Server;
use crate::compute::Caller;
use crate::rpc::{Call, RpcError, RpcResult};
use crate::session::Session;

/// Whose backend the tools work on: what they reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// `spaceknife-cli mcp`: a backend of its own
    Cli,
    /// the running app's: its scans and its Delete basket
    App,
}

/// Folders of one answer that are said to look like something, at most.
const LOOKED_AT: usize = 60;

/// How long [`scan`](Tools::scan) waits for a scan by default, seconds (under the 60 s many
/// clients give a request).
const SCAN_WAIT_DEFAULT: u32 = 45;
/// The longest it waits, seconds: a call through a server needs at least that long.
pub const SCAN_WAIT_MAX: u32 = 3600;
/// With the answer of a scan that isn't over.
pub const STILL_SCANNING: &str = "Still scanning: ask scan_status with this scan_id (scanning the \
    same paths again waits for this scan too).";
/// Rows a listing returns by default, and at most.
const ROWS_DEFAULT: u32 = 50;
const ROWS_MAX: u32 = 500;
/// Nodes [`cleanup_candidates`](Tools::cleanup_candidates) looks at, at most.
const CLEANUP_VISIT_MAX: usize = 5_000_000;
/// Scans a plugin may have open at once.
const PLUGIN_SCANS: usize = 2;
/// How far [`find`](Tools::find) pages, at most (the matches before a page are kept in memory).
const FIND_OFFSET_MAX: usize = 100_000;

/// A tool as callers list it.
#[derive(Clone, Debug)]
pub struct ToolSpec {
    pub name: &'static str,
    pub title: &'static str,
    /// for the model or the person choosing a tool
    pub description: &'static str,
    /// JSON Schema of the arguments object
    pub input_schema: Arc<Map<String, Value>>,
    /// it changes nothing (the others open or close scans, or fill the Delete basket)
    pub read_only: bool,
}

/// The name of a plugin's sessions starts with this, its id follows.
const PLUGIN_CLIENT: &str = "plugin:";

/// The plugin a session of this process belongs to, if any.
pub fn plugin_of(session: &Session) -> Option<&str> {
    let client = session.client().filter(|_| session.is_internal())?;
    client.name.strip_prefix(PLUGIN_CLIENT)
}

/// Whom the computations for a plugin are charged to.
pub fn caller_of(server: &Server, plugin: &str) -> Arc<Caller> {
    server.callers.get(&format!("{PLUGIN_CLIENT}{plugin}"))
}

/// The permissions a call of a plugin needs.
#[derive(Clone, Copy, Debug)]
pub enum Need {
    /// one of them is enough
    Any(&'static [Permission]),
    All(&'static [Permission]),
}

impl Need {
    /// What is missing; None: the call may be made.
    pub fn missing(self, allowed: impl Fn(Permission) -> bool) -> Option<Permission> {
        match self {
            Need::Any(of) if of.iter().any(|p| allowed(*p)) => None,
            Need::Any(of) => of.first().copied(),
            Need::All(of) => of.iter().copied().find(|p| !allowed(*p)),
        }
    }
}

/// What a plugin needs to use a tool (docs/plugins.md, section 6); None: plugins can't use it. A new
/// tool is none of theirs until it is in this list.
pub fn need_of(tool: &str) -> Option<Need> {
    use Permission as P;
    Some(match tool {
        "list_scans" | "scan_status" | "describe" | "list_children" | "find"
        | "cleanup_candidates" | "sort_by_purpose" | "compare_folders" | "survey" => {
            Need::All(&[P::ScanRead])
        }
        "list_drives" | "scan" => Need::All(&[P::ScanStart]),
        "list_snapshots" | "open_snapshot" => Need::All(&[P::SnapshotsRead]),
        // only what the caller opened itself
        "close_scan" => Need::Any(&[P::ScanStart, P::SnapshotsRead]),
        // (what these answer says whether a path is in a scan)
        "show" => Need::All(&[P::ViewControl, P::ScanRead]),
        "stage_for_deletion" => Need::All(&[P::BasketStage, P::ScanRead]),
        "deletion_basket" | "unstage_own" => Need::All(&[P::BasketStage]),
        _ => return None,
    })
}

/// A scan that was just opened, on its way to the caller. Nobody there to take it (the call was
/// given up while it opened): it is closed again, or it would keep its place for good.
struct Fresh {
    toolbox: Toolbox,
    id: String,
    status: Option<Value>,
}

impl Fresh {
    fn take(&mut self) -> Value {
        self.status.take().unwrap_or_default()
    }
}

impl Drop for Fresh {
    fn drop(&mut self) {
        if self.status.is_some() {
            self.toolbox.close_scan(std::mem::take(&mut self.id));
        }
    }
}

/// A scan that a caller opened; the rest is about a plugin's (`plugins::scans`).
#[derive(Clone, Copy, Default)]
struct Opened {
    /// it is shown in the window
    tab: bool,
    /// the user knows how much is read, or it needn't be asked
    allowed: bool,
}

/// The tools, for one caller: what it opened is its own to close.
#[derive(Clone)]
pub struct Toolbox {
    inner: Arc<Inner>,
}

struct Inner {
    server: Arc<Server>,
    client: ClientInfo,
    /// whom its computations are charged to
    caller: Arc<Caller>,
    mode: Mode,
    /// scans this caller opened (in the app, the only ones it may close)
    opened: Mutex<HashMap<String, Opened>>,
    /// places for the scans a plugin has open or is opening
    places: Arc<tokio::sync::Semaphore>,
    /// answers of `survey` with rows still to be fetched, the oldest first
    surveys: Mutex<Vec<survey::Answer>>,
    /// its page is gone: what still opens is closed at once
    gone: std::sync::atomic::AtomicBool,
    /// the sessions of the tool calls under way (each call has its own)
    calls: Mutex<HashSet<String>>,
    ids: AtomicU64,
}

impl Toolbox {
    /// `client`: the caller's name, as the backend's sessions carry it (`mcp`).
    pub fn new(server: Arc<Server>, mode: Mode, client: &str) -> Toolbox {
        let caller = server.callers.get(client);
        let client = ClientInfo {
            name: client.to_owned(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            kind: ClientKind::Other,
        };
        Toolbox {
            inner: Arc::new(Inner {
                server,
                client,
                caller,
                mode,
                opened: Mutex::default(),
                places: Arc::new(tokio::sync::Semaphore::new(PLUGIN_SCANS)),
                surveys: Mutex::default(),
                gone: false.into(),
                calls: Mutex::new(HashSet::new()),
                ids: AtomicU64::new(1),
            }),
        }
    }

    /// The tools for a plugin: the app's, and what it puts into the Delete basket is marked as its.
    pub fn for_plugin(server: Arc<Server>, plugin: &str) -> Toolbox {
        Toolbox::new(server, Mode::App, &format!("{PLUGIN_CLIENT}{plugin}"))
    }

    pub fn mode(&self) -> Mode {
        self.inner.mode
    }

    /// Whom its computations are charged to.
    pub fn caller(&self) -> Arc<Caller> {
        self.inner.caller.clone()
    }

    /// The tools of this mode, in a fixed order.
    pub fn list(&self) -> Vec<ToolSpec> {
        let mut all = tools(self.inner.mode);
        if self.plugin().is_some() {
            all.push(tool::<UnstageArgs>(
                "unstage_own",
                "Take own items out",
                "Take items out of the Delete basket again: only those this plugin put there, not \
                 the user's or another plugin's. Without paths: all of them. Nothing is deleted.",
                false,
            ));
            all.push(tool::<ShowArgs>(
                "show",
                "Show something",
                "Change what the user sees in SpaceKnife's window: go to a folder or file, mark \
                 items in the picture, switch the picture or its colours, filter it, or point at \
                 a part of the window. Every argument is optional: give only what should change. \
                 It answers what was done and what was not. The user can put it all back, and \
                 comes first: after NOT_NOW don't try again until they ask for something.",
                false,
            ));
        }
        all
    }

    /// The plugin these are the tools of; None: an assistant's.
    fn plugin(&self) -> Option<&str> {
        self.inner.client.name.strip_prefix(PLUGIN_CLIENT)
    }

    /// Whether this mode has a tool of that name.
    pub fn has(&self, name: &str) -> bool {
        self.list().iter().any(|t| t.name == name)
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

    /// Runs one tool in a session of its own: calls of one caller, or of several, never
    /// supersede each other's requests (the backend's "latest wins" is per session), and what a
    /// call opens is closed when it ends, also when it fails or panics (or the client gave up).
    ///
    /// A plugin's call stops where it is when this future is dropped: the user closed the plugin or
    /// took the permission away. An assistant's too when it only reads; what else an assistant no
    /// longer waits for (a scan) finishes.
    pub async fn run(&self, name: String, args: Value) -> RpcResult<Value> {
        /// Ends with the call, however that ends.
        struct Open(Toolbox, String);
        impl Drop for Open {
            fn drop(&mut self) {
                self.0.inner.server.views.close_session(&self.1);
                self.0.inner.calls.lock().remove(&self.1);
            }
        }
        struct Stop(Option<tokio::task::AbortHandle>);
        impl Drop for Stop {
            fn drop(&mut self) {
                if let Some(task) = &self.0 {
                    task.abort();
                }
            }
        }
        let session = Arc::new(Session::internal(self.inner.client.clone()));
        let sid = session.id.clone();
        self.inner.calls.lock().insert(sid.clone());
        let open = Open(self.clone(), sid);
        let me = self.clone();
        let fresh = Arc::<Mutex<Vec<Fresh>>>::default();
        let all = fresh.clone();
        let reads = self.list().iter().any(|t| t.name == name && t.read_only);
        let caller = self.inner.caller.clone();
        let work = async move {
            let _open = open;
            let tools = Tools {
                toolbox: me,
                session,
                fresh: all,
            };
            let out = std::panic::AssertUnwindSafe(tools.dispatch(&name, args))
                .catch_unwind()
                .await;
            if cfg!(debug_assertions)
                && let Ok(Ok(v)) = &out
                && let Err(why) = answers::check(&name, v)
            {
                panic!("the answer is not what its type says (tools/answers.rs): {why}\n{v}");
            }
            out.unwrap_or_else(|_| {
                tracing::error!("tool {name} panicked");
                Err(RpcError::internal(
                    "the tool failed with an internal error (SpaceKnife's log has the details)",
                ))
            })
        };
        let task = tokio::spawn(crate::compute::on_behalf(caller, reads, work));
        let _stop = Stop((reads || self.is_plugin()).then(|| task.abort_handle()));
        let out = task.await;
        // here it is, with whoever called: what was opened is theirs now
        fresh.lock().drain(..).for_each(|mut f| drop(f.take()));
        out.unwrap_or_else(|e| Err(RpcError::internal(format!("the tool was stopped: {e}"))))
    }

    fn is_plugin(&self) -> bool {
        self.inner.client.name.starts_with(PLUGIN_CLIENT)
    }

    /// Gives back the places of scans that the program closed itself, to make room for others.
    fn settle(&self) {
        let known: Vec<String> = self.inner.opened.lock().keys().cloned().collect();
        for id in known {
            if self.inner.server.scans.lookup(&id).is_none() {
                self.closed(&id);
            }
        }
    }

    /// A scan of this caller's is closed.
    fn closed(&self, id: &str) {
        if self.inner.opened.lock().remove(id).is_some() && self.is_plugin() {
            self.inner.places.add_permits(1);
        }
    }

    /// One of its scans gets a tab in the window; false: it isn't one of its (any more).
    pub fn show(&self, id: &str, allowed: bool) -> bool {
        let mut opened = self.inner.opened.lock();
        let Some(o) = opened.get_mut(id) else {
            return false;
        };
        *o = Opened { tab: true, allowed };
        true
    }

    /// The user has seen it: it is theirs, to keep and to close, and takes no place of the caller's.
    pub fn taken(&self, id: &str) {
        self.closed(id);
    }

    /// Closes one of its scans, with the tab that nobody has looked at.
    pub async fn drop_scan(&self, id: &str) {
        let tab = self.inner.opened.lock().get(id).is_some_and(|o| o.tab);
        if self.is_plugin() {
            // however short it was open: what it read counts
            self.inner.server.plugin_host.said.count(id, true);
        }
        let session = Arc::new(Session::internal(self.inner.client.clone()));
        if let Err(e) = self
            .call(&session, "scan.close", json!({ "scan_id": id }))
            .await
        {
            tracing::debug!("{}: scan {id}: {}", self.inner.client.name, e.message);
        }
        self.closed(id);
        if let Some(plugin) = self.plugin().filter(|_| tab) {
            crate::plugins::scans::untab(&self.inner.server, plugin, id);
        }
    }

    /// Closes the scans its calls opened, and those that are still opening (a plugin's, when its
    /// page goes). What the user sees in a tab stays, unless it is still reading and nobody was
    /// asked how much.
    pub fn close_scans(&self) {
        self.inner.gone.store(true, Ordering::SeqCst);
        let mut scans = Vec::new();
        self.inner.opened.lock().retain(|id, o| {
            let running = self
                .inner
                .server
                .scans
                .lookup(id)
                .is_some_and(|h| h.running());
            let stays = o.tab && (o.allowed || !running);
            if !stays {
                scans.push(id.clone());
            }
            !stays
        });
        for id in scans {
            self.close_scan(id);
        }
    }

    /// Closes a scan that nobody was told of. Only one of its own: a call can also answer with one
    /// the user has open.
    pub fn close_own(&self, id: String) {
        if self.inner.opened.lock().contains_key(&id) {
            self.close_scan(id);
        }
    }

    fn close_scan(&self, id: String) {
        let me = self.clone();
        self.inner
            .server
            .rt
            .clone()
            .spawn(async move { me.drop_scan(&id).await });
    }
}

/// What a caller reads when a tool fails: the reason, and the details the backend gave.
pub fn error_text(e: &RpcError) -> String {
    match &e.data {
        Some(d) if !d.is_null() => format!("{} ({d})", e.message),
        _ => e.message.clone(),
    }
}

/// A tool's arguments; ones it cannot use are the tool's error, with why.
pub fn parse<T: DeserializeOwned>(args: Value) -> RpcResult<T> {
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
struct NoArgs {}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ScanArgs {
    /// Folders or drives to scan, as absolute paths: `C:\`, `D:\Games`, `/home/lenny`, `/` (one
    /// path, or a list). Network paths (`\\server\share`) are not scanned here.
    #[serde(deserialize_with = "one_or_many")]
    paths: Vec<String>,
    /// How to read: `auto` (the default: on Windows, a whole NTFS drive is read from its master
    /// file table, much faster, when SpaceKnife already has administrator rights; it never asks
    /// for them here) or `hard` (list every folder).
    #[serde(default)]
    method: Option<String>,
    /// Seconds to wait for the scan to finish (default 45, at most 3600; 0: return at once).
    /// A scan still running is answered with its progress and id: ask `scan_status` later
    /// (many clients give up on a call after 60 seconds).
    #[serde(default)]
    wait_seconds: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ScanIdArgs {
    /// A scan's id, from `scan`, `list_scans` or `open_snapshot`.
    scan_id: String,
}

#[derive(Deserialize, JsonSchema)]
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
    /// With `syntax` "everything": the search syntax of voidtools' Everything instead.
    query: String,
    /// The language of `query`: `skf` (SpaceKnife's own, the default) or `everything`: a space is
    /// "and", `|` "or" (binds tighter), `!` "not", `< >` groups, `" "` quotes; `report` (in the
    /// file's name or a folder's it is in), `*.iso`, `ext:mp4;mkv`, `size:>1gb` (file length;
    /// `size-on-disk:`), `dm:<2024` `dm:lastweek` `dm:last3days` (modified; `dc:`, `da:`),
    /// `C:\Users\` (path), `path:`, `file:` (own name only), `folder:node_modules size:>1gb`
    /// (whole folders), `empty:`, `child:*.sln`, `parent:`, `attrib:h`, `class:video`, `regex:"…"`,
    /// `case:`. What SpaceKnife does not record (contents, duplicates, media tags) is an error.
    #[serde(default)]
    syntax: Option<String>,
    /// Only files under this absolute path (default: the whole scan).
    #[serde(default)]
    path: Option<String>,
    /// `size` (largest first; the default), `name` or `modified` (last changed first; a folder: when
    /// itself did, not what is in it).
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
#[serde(deny_unknown_fields)]
struct PurposeArgs {
    /// A scan's id.
    scan_id: String,
    /// The folder to sort, an absolute path (default: the whole scan).
    #[serde(default)]
    path: Option<String>,
    /// Folders to name in each group, largest first (default 8, at most 100).
    #[serde(default)]
    folders: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct SnapshotArgs {
    /// A snapshot file's path, from `list_snapshots`.
    path: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct StageArgs {
    /// A scan's id (open in the app).
    scan_id: String,
    /// Absolute paths of files or folders inside the scan (one path, or a list).
    #[serde(deserialize_with = "one_or_many")]
    paths: Vec<String>,
}

/// The pictures of a scan.
#[derive(Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ShowVisual {
    Treemap,
    Flame,
    Polar,
}

#[derive(Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ShowColors {
    Type,
    Age,
    Branch,
    Flat,
}

/// The parts of the window that can be pointed at. Nothing in it deletes, confirms, allows or
/// takes a key: nobody can be led there (docs/plugins.md, section 5.2).
#[derive(Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ShowPoint {
    Breadcrumbs,
    Filter,
    Visuals,
    Depth,
    Colors,
    Basket,
    Details,
    Progress,
    FreeSpace,
}

impl ShowVisual {
    pub fn id(self) -> &'static str {
        match self {
            ShowVisual::Treemap => "treemap",
            ShowVisual::Flame => "flame",
            ShowVisual::Polar => "flame_polar",
        }
    }
}

impl ShowColors {
    pub fn id(self) -> &'static str {
        match self {
            ShowColors::Type => "class",
            ShowColors::Age => "time",
            ShowColors::Branch => "branch",
            ShowColors::Flat => "flat",
        }
    }
}

impl ShowPoint {
    pub fn as_str(self) -> &'static str {
        match self {
            ShowPoint::Breadcrumbs => "breadcrumbs",
            ShowPoint::Filter => "filter",
            ShowPoint::Visuals => "visuals",
            ShowPoint::Depth => "depth",
            ShowPoint::Colors => "colors",
            ShowPoint::Basket => "basket",
            ShowPoint::Details => "details",
            ShowPoint::Progress => "progress",
            ShowPoint::FreeSpace => "free_space",
        }
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ShowArgs {
    /// Which scan; without: the one on the screen.
    #[serde(default)]
    pub scan_id: Option<String>,
    /// Go there: a folder fills the picture, a file is selected in its folder.
    #[serde(default)]
    pub path: Option<String>,
    /// Paths to mark in the picture (one, or a list of at most 20).
    #[serde(default, deserialize_with = "one_or_many_opt")]
    pub highlight: Option<Vec<String>>,
    /// The picture: treemap (areas), flame (folders in rows) or polar (folders in rings).
    #[serde(default)]
    pub visual: Option<ShowVisual>,
    /// How many levels of folders are drawn, 1 to 15.
    #[serde(default)]
    pub depth: Option<u32>,
    /// What the colours mean: type of file, age, branch (the top folder) or flat (nothing).
    #[serde(default)]
    pub colors: Option<ShowColors>,
    /// Show only what matches, in SpaceKnife's filter syntax (`*.mp4;>1gb`); "" shows all again.
    #[serde(default)]
    pub filter: Option<String>,
    /// Point at a part of the window, for "where do I …" questions.
    #[serde(default)]
    pub point_at: Option<ShowPoint>,
    /// One short sentence for the user, shown with it as your words.
    #[serde(default)]
    pub note: Option<String>,
    /// true: put everything back as it was before you changed it.
    #[serde(default)]
    pub back: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct UnstageArgs {
    /// Paths of items this plugin put into the basket (one path, or a list); without: all of them.
    #[serde(default, deserialize_with = "one_or_many")]
    paths: Vec<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CompareArgs {
    /// The scan holding the first folder.
    left_scan_id: String,
    /// The first folder (for a copy: the original), an absolute path inside that scan.
    left_path: String,
    /// The scan holding the second folder (default: the same scan as the first).
    #[serde(default)]
    right_scan_id: Option<String>,
    /// The second folder (for a copy: the copy), an absolute path inside its scan.
    right_path: String,
    /// What makes two files differ: `size` (the default; logical size, the same on any
    /// drive) or `size_and_time` (also the modified time, 2 seconds apart at most: FAT keeps
    /// 2-second times; copies made with Explorer, robocopy or rsync -t keep the time).
    #[serde(default)]
    check: Option<String>,
    /// Items to list per kind of difference, largest first (default 50, at most 500); the
    /// counts and sizes always cover everything.
    #[serde(default)]
    limit: Option<u32>,
    /// Whether to look for items that are on the other side under another path: `same_volume`
    /// (the default: both folders are taken to be on one drive, or one to be a copy of the
    /// other) or `off`. What moved to another drive is not looked for.
    #[serde(default)]
    moves: Option<String>,
}

fn schema<T: JsonSchema>() -> Arc<Map<String, Value>> {
    let v = serde_json::to_value(schemars::schema_for!(T)).unwrap_or_else(|_| json!({}));
    let mut obj = match v {
        Value::Object(o) => o,
        _ => Map::new(),
    };
    obj.remove("$schema");
    obj.remove("title");
    obj.entry("type").or_insert_with(|| json!("object"));
    Arc::new(obj)
}

/// `read_only`: it reads only; otherwise it changes something (never destructively).
fn tool<T: JsonSchema>(
    name: &'static str,
    title: &'static str,
    description: &'static str,
    read_only: bool,
) -> ToolSpec {
    ToolSpec {
        name,
        title,
        description,
        input_schema: schema::<T>(),
        read_only,
    }
}

/// The tools of a mode, for the types plugins are written against.
pub fn specs(mode: Mode) -> Vec<ToolSpec> {
    tools(mode)
}

/// The tools of a mode, in a fixed order.
fn tools(mode: Mode) -> Vec<ToolSpec> {
    let mut v = vec![
        tool::<NoArgs>(
            "list_drives",
            "List drives",
            "The drives and mounted volumes of this computer: size, used and free space, file \
             system, kind (system, removable, network). `location` says where the data of one is \
             that is not this computer's own (a server, a cloud service).",
            true,
        ),
        tool::<ScanArgs>(
            "scan",
            "Scan",
            "Scan folders or drives (read only: nothing on them changes) and wait for the result. \
             Returns the scan's id and its totals (no totals for a plugin without `scan.read`). \
             Large drives take minutes; a scan still running when the wait ends is answered with \
             its progress.",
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
             the folder (which app it belongs to, whether and how it can be cleaned up). \
             `location` is there when it is not only on this computer: a cloud service keeps it \
             in sync, some of its files are only online, or it is on another computer's drive; \
             tell the user before suggesting to delete it. `not_scanned` lists the folders in it \
             the scan did not go into (other drives, folders only online), whose sizes are not in \
             the totals. `contents` says what a folder looks like by the names, extensions and \
             sizes of what is in it, how sure that is, and what it is made of; where `about` \
             knows the folder, `about` comes first. It is no reason to delete anything: names can \
             say what they like.",
            true,
        ),
        tool::<survey::SurveyArgs>(
            "survey",
            "Survey a scan",
            "Several questions about a whole scan, answered in one call: use it instead of \
             `describe` or `find` for one folder after the other. First give names to `sets` of \
             folders or files: by what they are called, by what lies in them (`has`) or next to \
             them (`beside`), by size, age or class. Then ask for `tables`, each of one of two \
             kinds. With `of`, a row for each member of a set: `owner` adds the nearest member of \
             other sets that it lies in (or is), `measures` how much is in it, with other sets left \
             out where you say so. With `group_by`, a row for each class, ext, year, month or member \
             of a set, in which every file counts once. Sets may refer to each other, tables only \
             to sets. Sizes are bytes. When the answer has a `next`, there are more rows: call \
             again with scan_id and next only.",
            true,
        ),
        tool::<ChildrenArgs>(
            "list_children",
            "List a folder",
            "The items of a folder in a scan, largest first (or by name), with their sizes and \
             how many files and folders each holds. `contents` says of the first folders what \
             they look like by what is in them (see `describe`), with the percentages of what \
             takes the most.",
            true,
        ),
        tool::<FindArgs>(
            "find",
            "Find",
            "Find files in a scan with SpaceKnife's filter syntax or Everything's (see the query and \
             syntax parameters), largest first (or by name), with the number and size of all the \
             matching files. In the Everything syntax a folder that matches as a whole is one \
             result, with everything in it.",
            true,
        ),
        tool::<CleanupArgs>(
            "cleanup_candidates",
            "Cleanup candidates",
            "Folders of a scan that SpaceKnife recognises (caches, temporary files, build output, \
             installers, app data), largest first, with what each is, whether it is safe to \
             clean, and how (some only with the app's own tool or command, which is shown, not \
             run); how many there are and how large in all. Each kind's explanation is given \
             once, under `about`. `location` is there for one that is not only on this computer \
             (kept in sync by a cloud service, on a server): deleting it has effects elsewhere. \
             One with `from_extension_pack` is the claim of an extension \
             pack's author, not SpaceKnife's: it has no explanation, and may be wrong. \
             `contents` says what lies in it (see `describe`): if that is something else than \
             the folder is known for, tell the user.",
            true,
        ),
        tool::<PurposeArgs>(
            "sort_by_purpose",
            "Sort by purpose",
            "The space of a folder (or a whole scan) sorted by what it is for: models and \
             training, pictures, code, games, caches … A large folder is taken apart, and folders in \
             different places that serve the same purpose come together, largest first. Every \
             byte is in exactly one group. `by` says what put a folder there: `rule` \
             (SpaceKnife knows it), `place` (it lies where \
             programs or the system keep their things), `contents` (what it looks like by what is in it, \
             with how sure that is) or `files` (loose files, by their extensions). A good start \
             for telling the user where the space went; it says nothing about what may be \
             deleted.",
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
        tool::<CompareArgs>(
            "compare_folders",
            "Compare two folders",
            "Compare two folders item by item, matched by their path inside each folder: what is \
             only on one side (a folder only there counts as one item, with its files), and the \
             files whose size (or also modified time) differs; how many are the same. For \
             checking a copy or a backup, or two versions of a folder. What is on one side only \
             may be on the other side under another path, moved or renamed: `moved` lists that \
             (it stays in `only_left` and `only_right`, whose `moved` says how much of them it \
             is). The folders come from scans: two scans, or one scan holding both. Names, \
             sizes and times only: the files' contents are not read.",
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
            "Put files or folders into SpaceKnife's Delete basket for the user to review in the \
             app. Nothing is deleted: the user decides there and deletes (or takes them out). \
             Protected items (system folders, programs, drive roots) are refused, with why. An \
             item with a `location` is not only on this computer: tell the user what its \
             `if_deleted` says.",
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
        // of a snapshot: when the scan that it kept was made
        "finished_at": st["finished_at"],
    });
    // Windows: the file systems with hard links whose listings don't tell them apart
    let untold = |root: &Value| {
        let fs = root["volume"]["fs_type"].as_str();
        fs.is_some_and(|t| t.eq_ignore_ascii_case("Btrfs"))
    };
    let roots = st["roots"].as_array();
    if cfg!(windows) && st["method"] == "hard" && roots.is_some_and(|r| r.iter().any(untold)) {
        out["hard_links"] = json!(
            "counted once per link on the Btrfs drives here: a file linked into several places \
             counts several times there"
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

/// A file or folder in few words, with the names of `describe`'s fields.
pub(crate) fn item_json(
    scan: &crate::scans::ScanHandle,
    nodes: &sk_store::Nodes,
    n: sk_store::NodeId,
    classes: &sk_core::layout::basis::Classes,
    class_ids: &[String],
) -> Value {
    let (size, alloc) = nodes.effective_size(n);
    let dir = nodes.is_dir(n);
    let mut v = json!({
        "path": nodes.path_printable(n),
        "kind": match nodes.kind(n) {
            sk_store::Kind::File => "file",
            sk_store::Kind::Dir => "dir",
            sk_store::Kind::Link => "link",
            sk_store::Kind::Other => "other",
        },
        "size_on_disk": alloc,
        "logical_size": size,
        "modified": unix_time(nodes.mtime(n).into()),
    });
    if dir {
        v["files"] = json!(nodes.tot_files(n));
        v["folders"] = json!(nodes.tot_dirs(n));
    } else {
        v["class"] = json!(class_ids.get(classes.cls_of(nodes, n) as usize));
    }
    let flags = crate::scans::flag_names(nodes.flags(n));
    if !flags.is_empty() {
        v["flags"] = json!(flags);
    }
    let place = scan.place_of(nodes, n, None);
    if let Some(p) = place.as_ref().and_then(place::place_json) {
        v["location"] = p;
    }
    if let Some(i) = sk_core::insights::match_node(nodes, n, None) {
        v["about"] = insight_json(&i);
    }
    v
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

/// A path as given, made plain: Windows' `\\?\C:\…` is `C:\…`. White space before it is no part of an
/// absolute path, and hides no network one ([`local_path`]). What is at its end is the name's: next to
/// `twin ` there can be `twin`, and one never stands in for the other, not when it is gone either.
pub fn plain_path(p: &str) -> String {
    let p = p.trim_start();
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
    // (`\??\UNC\server\share` is one too)
    let start: String = p.chars().take(4).collect::<String>().replace('/', "\\");
    if cfg!(windows) && (start.starts_with(r"\\") || start == r"\??\") {
        return Err(RpcError::invalid_params(format!(
            "{p} is a network path: SpaceKnife does not open those for an assistant (Windows \
             would sign in to that computer with the user's account). Map the share to a drive \
             letter, or scan it in the app."
        )));
    }
    Ok(p)
}

/// `path` with every link on its way replaced by what it says, as Windows goes through them. One that
/// leads to another computer is refused, without going there. Every name is looked at as the disk has it
/// (`\\?\`), for so it is gone through; asked for plainly, some are others to Windows: `two.` is `two`,
/// `nul` a device. `..` goes by the text, before any link.
#[cfg(windows)]
fn followed(path: &str) -> RpcResult<PathBuf> {
    let no = |why: &str| RpcError::invalid_params(format!("{path} {why}"));
    let exact = |p: &Path| -> PathBuf {
        let mut exact = std::ffi::OsString::new();
        if !p.to_string_lossy().starts_with(r"\\?\") {
            exact.push(r"\\?\");
        }
        exact.push(p);
        exact.into()
    };
    local_path(path)?;
    if sk_core::ops::trash::win32_trims(path) {
        // (it is opened plainly in the end)
        return Err(no(
            "has a name in it that ends in a dot or a space, and Windows opens another one for that: \
             scan a folder above it",
        ));
    }
    let mut at = std::path::absolute(path).map_err(|e| no(&format!("is no path: {e}")))?;
    if at.as_os_str().as_encoded_bytes().get(1..3) != Some(br":\") {
        return Err(no("is no folder on a drive of this computer"));
    }
    let mut links = 0;
    'again: loop {
        let parts: Vec<PathBuf> = at.ancestors().map(Path::to_path_buf).collect();
        for part in parts.into_iter().rev() {
            if !std::fs::symlink_metadata(exact(&part)).is_ok_and(|m| m.is_symlink()) {
                continue;
            }
            links += 1;
            if links > 40 {
                return Err(no("leads in a circle"));
            }
            let to = std::fs::read_link(exact(&part)).ok();
            let to = to.and_then(|to| to.into_os_string().into_string().ok());
            let to = to.ok_or_else(|| no("has a link in it that can't be read"))?;
            let to = match to.starts_with(char::is_whitespace) {
                true => to, // the name of something next to the link
                false => plain_path(&to),
            };
            // (a drive without a letter, or one that is mounted in a folder)
            if !to.starts_with(r"\\?\Volume{") {
                local_path(&to).map_err(|_| {
                    no(
                        "leads to a network path: SpaceKnife does not open those for an assistant \
                         (Windows would sign in to that computer with the user's account)",
                    )
                })?;
                // (`\folder` of the same drive reads as the system's own `\Device\Mup\server\share` does)
                if to.starts_with(['\\', '/']) {
                    return Err(no("has a link in it that names no drive"));
                }
            }
            let rest = at.strip_prefix(&part).unwrap_or(Path::new(""));
            let next = part.parent().unwrap_or(&part);
            let next = next.join(to.replace('/', "\\")).join(rest);
            at = PathBuf::new();
            for name in next.components() {
                match name {
                    std::path::Component::CurDir => {}
                    std::path::Component::ParentDir => _ = at.pop(),
                    name => at.push(name),
                }
            }
            continue 'again;
        }
        return Ok(exact(&at));
    }
}

/// Where a path leads, its links followed. On Windows one that ends on another computer is refused
/// without going there: only looking signs in to it with the user's account.
pub fn real_path(path: &str) -> RpcResult<PathBuf> {
    let given = Path::new(path);
    #[cfg(not(windows))]
    let at = given;
    #[cfg(windows)]
    let at = followed(path)?; // (what was looked at is opened, and nothing else)
    let Ok(real) = std::fs::canonicalize(at) else {
        return Ok(given.to_path_buf()); // the scan says what is wrong with it
    };
    let text = plain_path(&real.to_string_lossy());
    // (the drive letter of a network share, and a drive without a letter, are known by that)
    if cfg!(windows) && text.as_bytes().get(1) != Some(&b':') {
        return Ok(given.to_path_buf());
    }
    Ok(PathBuf::from(text))
}

fn local_paths(paths: &[String]) -> RpcResult<Vec<String>> {
    paths.iter().map(|p| local_path(p)).collect()
}

/// What `stage_for_deletion` is asked to put into the basket: the scan, and the paths in it.
pub fn stage_places(args: &Value) -> RpcResult<(String, Vec<String>)> {
    let a: StageArgs = parse(args.clone())?;
    if a.paths.is_empty() {
        return Err(RpcError::invalid_params("give the paths to stage"));
    }
    Ok((a.scan_id, stageable(&a.paths)?))
}

/// What may be put into the basket is looked at on the disk first, through links: one that leads to
/// another computer is refused before that. (A share that the user scanned themselves is theirs; and a
/// name that Windows opens as another one is refused later, without a look at the disk.)
fn stageable(paths: &[String]) -> RpcResult<Vec<String>> {
    let paths: Vec<String> = paths.iter().map(|p| plain_path(p)).collect();
    #[cfg(windows)]
    for p in &paths {
        if local_path(p).is_err() || sk_core::ops::trash::win32_trims(p) {
            continue;
        }
        let there = followed(p)?;
        // (a name that is no text is shown as `t\ud800o`, and can't be looked at by that)
        let low = p.to_lowercase();
        let mut ends = low.split(r"\ud").skip(1).map(|x| x.as_bytes());
        let shown = ends.any(|x| {
            matches!(x, [b'8'..=b'9' | b'a'..=b'f', a, b, ..] if a.is_ascii_hexdigit() && b.is_ascii_hexdigit())
        });
        if shown && std::fs::symlink_metadata(there).is_err() {
            return Err(RpcError::invalid_params(format!(
                "{p} has a name in it that is no text, which can't be looked at on the disk first: \
                 only the user can put it there"
            )));
        }
    }
    Ok(paths)
}

/// What the tool `scan` is asked to read, and how long its caller waits.
pub fn scan_places(args: &Value) -> RpcResult<(Vec<String>, Duration)> {
    let a: ScanArgs = parse(args.clone())?;
    if a.paths.is_empty() {
        return Err(RpcError::invalid_params("give at least one path to scan"));
    }
    let wait = a.wait_seconds.unwrap_or(SCAN_WAIT_DEFAULT);
    let wait = Duration::from_secs(wait.min(SCAN_WAIT_MAX).into());
    Ok((local_paths(&a.paths)?, wait))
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

/// One tool call: its session, and the toolbox it came through.
struct Tools {
    toolbox: Toolbox,
    session: Arc<Session>,
    /// what a plugin's call opened, until [`Toolbox::run`] gives its answer to somebody
    fresh: Arc<Mutex<Vec<Fresh>>>,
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
            "survey" => self.survey(parse(args)?).await,
            "cleanup_candidates" => self.cleanup_candidates(parse(args)?).await,
            "sort_by_purpose" => self.sort_by_purpose(parse(args)?).await,
            "list_snapshots" => self.list_snapshots().await,
            "open_snapshot" => self.open_snapshot(parse(args)?).await,
            "close_scan" => self.close_scan(parse(args)?).await,
            "compare_folders" => self.compare_folders(parse(args)?).await,
            "stage_for_deletion" => self.stage_for_deletion(parse(args)?).await,
            "deletion_basket" => self.deletion_basket().await,
            "unstage_own" if self.toolbox.plugin().is_some() => {
                self.unstage_own(parse(args)?).await
            }
            _ => Err(RpcError::invalid_params(format!("unknown tool {name}"))),
        }
    }

    async fn call(&self, method: &str, params: Value) -> RpcResult<Value> {
        self.toolbox.call(&self.session, method, params).await
    }

    fn server(&self) -> &Arc<Server> {
        &self.toolbox.inner.server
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
                    let end = match p.ends_with(char::is_whitespace) {
                        true => "; this one ends in white space, which counts as part of the name",
                        false => "",
                    };
                    return Err(RpcError::invalid_params(format!(
                        "{p} is not in scan {scan_id} (paths are absolute, as the system writes \
                         them{end})"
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
                            "location": place::volume_json(d),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({"drives": drives}))
    }

    /// Opens a scan or a snapshot for this caller. A plugin takes a place first (the program has a few
    /// for everyone), and gives it back when it closes the scan. From taking the place to knowing
    /// the scan nothing is given up halfway, whoever stops waiting: a scan nobody knows would keep
    /// its place for good.
    async fn open(&self, method: &'static str, params: Value) -> RpcResult<Value> {
        let place = if self.toolbox.is_plugin() {
            self.toolbox.settle();
            let Ok(p) = self.toolbox.inner.places.clone().try_acquire_owned() else {
                return Err(RpcError::invalid_params(format!(
                    "at most {PLUGIN_SCANS} scans and snapshots at once: close one with \
                     `close_scan` first"
                )));
            };
            Some(p)
        } else {
            None
        };
        let (me, session) = (self.toolbox.clone(), self.session.clone());
        let task = tokio::spawn(async move {
            let st = me.call(&session, method, params).await?;
            let id = st["scan_id"].as_str().unwrap_or_default().to_owned();
            me.inner.opened.lock().insert(id.clone(), Opened::default());
            if let Some(p) = place {
                p.forget(); // until `closed`
            }
            if me.inner.gone.load(Ordering::SeqCst) {
                me.close_scans();
            }
            Ok(Fresh {
                toolbox: me,
                id,
                status: Some(st),
            })
        });
        let opened = task.await;
        let mut fresh = opened.unwrap_or_else(|e| Err(RpcError::internal(e.to_string())))?;
        if !self.toolbox.is_plugin() {
            // an assistant that gave up waiting finds it again
            return Ok(fresh.take());
        }
        let status = fresh.status.clone().unwrap_or_default();
        self.fresh.lock().push(fresh);
        Ok(status)
    }

    async fn scan(&self, a: ScanArgs) -> RpcResult<Value> {
        if a.paths.is_empty() {
            return Err(RpcError::invalid_params("give at least one path to scan"));
        }
        let paths = local_paths(&a.paths)?;
        let all = paths.clone();
        let look = move || all.iter().try_for_each(|p| real_path(p).map(|_| ()));
        crate::compute::blocking(look).await??;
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
                let p = json!({"roots": paths, "method": method, "auto_snapshot": false});
                self.open("scan.start", p).await?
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
            notes.push(STILL_SCANNING);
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
            let kinds = kinds_json(&s["levels"]);
            if !kinds.is_empty() {
                out["by_kind"] = json!(kinds);
            }
        }
        let known = known_json(&s["marks"]);
        if !known.is_empty() {
            out["known_places"] = json!(known);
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
        if node["kind"] == "dir" {
            // the newest change of anything in it
            out["latest_change"] = unix_time(s["latest_mtime"].as_i64().unwrap_or(0));
        }
        let v = &s["volume"];
        if v["mount_point"].is_string() {
            let (total, free) = (v["total"].as_i64(), v["free"].as_i64());
            out["drive"] = json!({"path": v["mount_point"], "total": total, "free": free,
                "free_text": free.map(size_text)});
        }
        if !s["folder_class"].is_null() {
            out["folder_type"] = s["folder_class"].clone();
        }
        out["on_disk"] = s["on_disk"].clone();
        place::add(&mut out, &s["place"]);
        let skipped: Vec<Value> = s["skipped"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| {
                let mut v = json!({"path": f["path"]});
                place::add(&mut v, &f["place"]);
                v
            })
            .collect();
        if !skipped.is_empty() {
            out["not_scanned"] = json!(skipped);
        }
        if let Some(insight) = self.insight(&a.scan_id, &node).await {
            out["about"] = insight;
        }
        if node["kind"] == "dir"
            && let Ok(h) = self.scan_handle(&a.scan_id)
        {
            let id = node["id"].as_u64().unwrap_or(0) as u32;
            if let Ok(look) = crate::compute::compute(move || h.look(id)).await? {
                out["contents"] = contents::full(&look);
            }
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
        let mut items: Vec<Value> = r["items"]
            .as_array()
            .map(|i| {
                i.iter()
                    .map(|n| node_json(n, Some(join(&path, n["name"].as_str().unwrap_or("")))))
                    .collect()
            })
            .unwrap_or_default();
        let ids: Vec<Option<u32>> = r["items"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|n| (n["kind"] == "dir").then(|| n["id"].as_u64().unwrap_or(0) as u32))
            .collect();
        let top = node["id"].as_u64().unwrap_or(0) as u32;
        self.add_contents(&a.scan_id, top, &ids, &mut items).await?;
        Ok(json!({"folder": node_json(&node, Some(path)), "total": r["total"], "items": items}))
    }

    /// Says of the first [`LOOKED_AT`] folders among `rows` (`ids`: None for what is none) what
    /// they look like. Only adds to a row.
    async fn add_contents(
        &self,
        scan_id: &str,
        top: u32,
        ids: &[Option<u32>],
        rows: &mut [Value],
    ) -> RpcResult<()> {
        let at: Vec<(usize, u32)> = ids
            .iter()
            .enumerate()
            .filter_map(|(i, n)| Some((i, (*n)?)))
            .take(LOOKED_AT)
            .collect();
        if at.is_empty() {
            return Ok(());
        }
        let h = self.scan_handle(scan_id)?;
        let of: Vec<u32> = at.iter().map(|a| a.1).collect();
        let looks = crate::compute::compute(move || h.looks_below(top, &of)).await?;
        // a scan that changes just now: the rows without it
        for ((i, _), look) in at.iter().zip(looks.unwrap_or_default()) {
            if let Some(l) = look
                && let Some(row) = rows.get_mut(*i)
            {
                row["contents"] = contents::short(&l);
            }
        }
        Ok(())
    }

    async fn sort_by_purpose(&self, a: PurposeArgs) -> RpcResult<Value> {
        let (node, path) = self.resolve(&a.scan_id, a.path.as_deref(), true).await?;
        let h = self.scan_handle(&a.scan_id)?;
        let top = node["id"].as_u64().unwrap_or(0) as u32;
        let most = a.folders.unwrap_or(8).clamp(1, 100) as usize;
        let (bytes, files, groups) = crate::compute::compute(move || {
            let nodes = h.store.read();
            let found = h.folder_classes.found(&nodes);
            let g = sk_core::composition::groups(&nodes, top, most, Some(&found))?;
            Ok((g.bytes, g.files, contents::purposes(&nodes, &g)))
        })
        .await?
        .map_err(crate::handlers::composition::failed)?;
        Ok(
            json!({"under": path, "size_on_disk": bytes, "size_on_disk_text": size_text(bytes),
                  "files": files, "groups": groups}),
        )
    }

    async fn find(&self, a: FindArgs) -> RpcResult<Value> {
        let syntax = a.syntax.as_deref().unwrap_or("skf");
        if FilterSyntax::from_str(syntax).is_none() {
            return Err(RpcError::invalid_params(format!(
                "syntax {syntax:?}: use \"skf\" or \"everything\""
            )));
        }
        let parsed = self
            .call("filter.parse", json!({"text": a.query, "syntax": syntax}))
            .await?;
        if let Some(d) = parsed["diagnostics"].as_array().filter(|d| {
            d.iter()
                .any(|x| x["severity"] == "error" || x["level"] == "error")
        }) {
            return Err(RpcError::invalid_params(format!(
                "the query does not parse: {}",
                serde_json::to_string(d).unwrap_or_default()
            )));
        }
        let order = match a.sort.as_deref().unwrap_or("size") {
            "size" => Order::Size,
            "name" => Order::Name,
            "modified" => Order::Modified,
            other => {
                return Err(RpcError::invalid_params(format!(
                    "sort {other:?}: use \"size\", \"name\" or \"modified\""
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
            .call(
                "view.filter",
                json!({"view_id": view_id, "text": a.query, "syntax": syntax}),
            )
            .await
        {
            Ok(_) => match self.server().views.lookup(&view_id) {
                Some(host) => {
                    crate::compute::compute(move || matches(&h, &host, top, order, offset, limit))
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
        out["syntax"] = json!(syntax);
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
        let mut page: Vec<Value> = wanted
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
        // what is in them, beside what they are by the rules: which folders these are is settled
        let ids: Vec<Option<u32>> = page
            .iter_mut()
            .map(|f| Some(f.as_object_mut()?.remove("node")?.as_u64()? as u32))
            .collect();
        self.add_contents(&a.scan_id, top, &ids, &mut page).await?;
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
        let st = self.open("snapshot.load", json!({"path": path})).await?;
        Ok(scan_json(&st))
    }

    async fn close_scan(&self, a: ScanIdArgs) -> RpcResult<Value> {
        let mine = self.toolbox.inner.opened.lock().contains_key(&a.scan_id);
        if self.toolbox.inner.mode == Mode::App && !mine {
            return Err(RpcError::invalid_params(
                "this scan was opened in the app, or the user has it open there now: only they \
                 close it",
            ));
        }
        if self.toolbox.is_plugin() {
            self.toolbox.drop_scan(&a.scan_id).await;
            return Ok(json!({"closed": a.scan_id}));
        }
        if self.server().scans.lookup(&a.scan_id).is_some() {
            self.call("scan.close", json!({"scan_id": a.scan_id}))
                .await?;
        }
        self.toolbox.closed(&a.scan_id);
        Ok(json!({"closed": a.scan_id}))
    }

    async fn compare_folders(&self, a: CompareArgs) -> RpcResult<Value> {
        let right_scan = a
            .right_scan_id
            .clone()
            .unwrap_or_else(|| a.left_scan_id.clone());
        let by_time = match a.check.as_deref().unwrap_or("size") {
            "size" => false,
            "size_and_time" => true,
            other => {
                return Err(RpcError::invalid_params(format!(
                    "check {other:?}: use \"size\" or \"size_and_time\""
                )));
            }
        };
        let moves = match a.moves.as_deref().unwrap_or("same_volume") {
            "same_volume" => true,
            "off" => false,
            other => {
                return Err(RpcError::invalid_params(format!(
                    "moves {other:?}: use \"same_volume\" or \"off\""
                )));
            }
        };
        let limit = a.limit.unwrap_or(50).clamp(1, ROWS_MAX) as usize;
        let (left, left_path) = self
            .resolve(&a.left_scan_id, Some(&a.left_path), false)
            .await?;
        let (right, right_path) = self
            .resolve(&right_scan, Some(&a.right_path), false)
            .await?;
        for (n, p) in [(&left, &left_path), (&right, &right_path)] {
            if n["kind"] != "dir" {
                return Err(RpcError::invalid_params(format!("{p} is not a folder")));
            }
        }
        let lh = self.scan_handle(&a.left_scan_id)?;
        let rh = self.scan_handle(&right_scan)?;
        if lh.running() || rh.running() {
            return Err(RpcError::invalid_params(
                "a scan is still running: compare once it is done (scan_status)",
            ));
        }
        let (l, r) = (
            left["id"].as_u64().unwrap_or(0) as u32,
            right["id"].as_u64().unwrap_or(0) as u32,
        );
        if Arc::ptr_eq(&lh, &rh) && l == r {
            return Err(RpcError::invalid_params("that is the same folder twice"));
        }
        let mut out = crate::compute::compute(move || {
            let lg = lh.store.read();
            if Arc::ptr_eq(&lh, &rh) {
                diff_folders(&lg, l, &lg, r, by_time, moves, limit)
            } else {
                let rg = rh.store.read();
                diff_folders(&lg, l, &rg, r, by_time, moves, limit)
            }
        })
        .await??;
        out["left"] = json!(left_path);
        out["right"] = json!(right_path);
        out["check"] = json!(if by_time { "size_and_time" } else { "size" });
        Ok(out)
    }

    async fn stage_for_deletion(&self, a: StageArgs) -> RpcResult<Value> {
        if a.paths.is_empty() {
            return Err(RpcError::invalid_params("give the paths to stage"));
        }
        let paths = a.paths.clone();
        crate::compute::blocking(move || stageable(&paths)).await??;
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
                         "already_covered": r["merged"], "replaced": r["absorbed"],
                         "refused": r["refused"],
                         "basket": basket_json(state, self.toolbox.plugin())});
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
        Ok(basket_json(&r, self.toolbox.plugin()))
    }

    /// Only what this plugin put there: the user's own choice is not a plugin's to undo.
    async fn unstage_own(&self, a: UnstageArgs) -> RpcResult<Value> {
        let own = self.toolbox.plugin().unwrap_or_default().to_owned();
        let state = self.call("basket.list", json!({})).await?;
        let wanted: Vec<String> = a.paths.iter().map(|p| plain_path(p)).collect();
        // (written as it may be written to put it there)
        let is = |w: &String, path: &str| crate::plugins::scans::same_name(w, path);
        let (mut ids, mut taken, mut others) = (Vec::new(), Vec::new(), Vec::new());
        for x in state["items"].as_array().into_iter().flatten() {
            let path = x["path"].as_str().unwrap_or_default();
            if !wanted.is_empty() && !wanted.iter().any(|w| is(w, path)) {
                continue;
            }
            if x["plugin"] == own.as_str() {
                ids.push(x["id"].clone());
                taken.push(path.to_owned());
            } else if !wanted.is_empty() {
                others.push(path.to_owned());
            }
        }
        let found = |w: &String| taken.iter().chain(&others).any(|p| is(w, p));
        let none: Vec<&String> = wanted.iter().filter(|w| !found(w)).collect();
        let none = json!(none);
        let state = match ids.is_empty() {
            true => state,
            false => self.call("basket.remove", json!({"ids": ids})).await?,
        };
        Ok(
            json!({"taken_out": taken, "not_yours": others, "not_there": none,
                  "basket": basket_json(&state, Some(&own))}),
        )
    }
}

/// The basket as the tools answer it; for a plugin with which items are its own.
pub fn basket_json(state: &Value, plugin: Option<&str>) -> Value {
    let items: Vec<Value> = state["items"]
        .as_array()
        .map(|i| {
            i.iter()
                .map(|x| {
                    let alloc = x["alloc"].as_i64().unwrap_or(0);
                    let mut out = json!({"path": x["path"], "kind": x["kind"], "size_on_disk": alloc,
                           "size_on_disk_text": size_text(alloc), "files": x["files"],
                           "status": x["status"], "note": x["note"]});
                    if let Some(plugin) = plugin {
                        out["mine"] = json!(x["plugin"] == plugin);
                    }
                    place::add(&mut out, &x["place"]);
                    out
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

/// What `find` puts first.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Order {
    Size,
    Name,
    Modified,
}

/// What a view's filter matches below `top`: the page `offset..offset + limit` in an order, and how
/// many files match in all. A folder that matches as a whole (Everything syntax)
/// is one result, what is in it is not listed again.
fn matches(
    h: &crate::scans::ScanHandle,
    host: &crate::views::ViewHost,
    top: u32,
    order: Order,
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
    let mut found = 0usize;
    let rank = |n: u32| {
        if order == Order::Modified {
            i64::from(nodes.mtime(n))
        } else if nodes.is_dir(n) {
            result.alloc[n as usize]
        } else {
            nodes.alloc(n)
        }
    };
    let mut largest: BinaryHeap<Reverse<(i64, Reverse<u32>)>> = BinaryHeap::new();
    let mut first: BinaryHeap<(String, u32)> = BinaryHeap::new();
    let mut stack = vec![top];
    let (stop, mut round) = (sk_core::aside::here(), 0usize);
    while let Some(n) = stack.pop() {
        stop.check_at(round);
        round += 1;
        let i = n as usize;
        if i >= result.n
            || i >= nodes.len()
            || (result.count[i] == 0 && result.folder_total(n) == 0)
        {
            continue;
        }
        let whole = n != top && result.whole_folder(n);
        if result.matched[i] || whole {
            found += 1;
            if order == Order::Name {
                first.push((nodes.name(n).to_lowercase(), n));
                if first.len() > keep {
                    first.pop();
                }
            } else {
                largest.push(Reverse((rank(n), Reverse(n))));
                if largest.len() > keep {
                    largest.pop();
                }
            }
        }
        if nodes.is_dir(n) && !whole {
            stack.extend(nodes.children(n));
        }
    }
    let ordered: Vec<u32> = if order == Order::Name {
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
            let dir = nodes.is_dir(n);
            // a folder: the files in it, all of which match
            let (logical, on_disk) = if dir {
                let (_, on_disk, logical) = result.totals(n);
                (logical, on_disk)
            } else {
                nodes.effective_size(n)
            };
            let mut v = json!({"path": nodes.path_printable(n), "name": nodes.name(n),
                               "size_on_disk": on_disk, "size_on_disk_text": size_text(on_disk),
                               "logical_size": logical});
            if nodes.mtime(n) > 0 {
                v["modified"] = unix_time(nodes.mtime(n) as i64);
            }
            if dir {
                v["kind"] = json!("folder");
                v["files"] = json!(result.totals(n).0);
            }
            v
        })
        .collect();
    let more = offset + rows.len() < found;
    let mut out = json!({
        "matching_files": count,
        "matching_size_on_disk": alloc,
        "matching_size_on_disk_text": size_text(alloc),
        "matching_logical_size": size,
        "offset": offset,
        "results": rows,
        "more": more,
    });
    if result.folder_total(top) > 0 {
        out["matching_folders"] = json!(result.folder_total(top));
    }
    Ok(out)
}

/// The largest languages and formats of a summary's `levels`, by their fixed ids.
fn kinds_json(levels: &Value) -> Vec<Value> {
    const MOST: usize = 15;
    let tree = sk_core::classtree::of(&sk_core::classes::active());
    // (numbers of another tree mean something else)
    if levels["version"].as_u64() != Some(tree.version) {
        return Vec::new();
    }
    let details = levels["details"].as_array().into_iter().flatten();
    details
        .filter(|d| d["bytes"].as_i64().unwrap_or(0) > 0)
        .take(MOST)
        .filter_map(|d| {
            let i = d["index"].as_u64()? as usize;
            let b = d["bytes"].as_i64()?;
            (i < tree.details()).then(|| {
                json!({"kind": tree.detail_id(i), "size_on_disk": b,
                       "size_on_disk_text": size_text(b), "files": d["files"]})
            })
        })
        .collect()
}

/// The known places a path leads through, from the outside in: fixed words, and where they are.
/// Their names stay out: those of the user's rules are anybody's text.
fn known_json(marks: &Value) -> Vec<Value> {
    let parts: Vec<&str> = marks["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let upto = |i: usize| {
        let mut path = parts.first().copied().unwrap_or("").to_owned();
        for p in parts.iter().take(i + 1).skip(1) {
            path = join(&path, p);
        }
        path
    };
    let spans = marks["spans"].as_array().into_iter().flatten();
    spans
        .filter_map(|s| {
            let to = s["to"].as_u64()? as usize;
            let p = &s["place"];
            Some(json!({"id": p["id"], "kind": p["kind"], "sure": p["sure"], "path": upto(to)}))
        })
        .collect()
}

fn insight_json(i: &sk_core::insights::Insight) -> Value {
    // an extension pack's: what it calls the item and whose word that is. None of its other text:
    // an assistant might do what it says
    if !i.pack.is_empty() {
        return json!({
            "what": i.title,
            "cleanup": i.cleanup.as_str(),
            "from_extension_pack": i.pack,
            "extension_pack_id": i.pack_id(),
        });
    }
    let mut v = json!({
        "rule": i.rule,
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

/// One side's item in a folder compare: its place below the compared folder, what it is, and
/// its size (a folder: its files and their size in all).
struct Item {
    rel: String,
    dir: bool,
    files: i64,
    size: i64,
    /// as every tool counts it: allocated, a further hard link 0
    on_disk: i64,
    mtime: u32,
}

/// A part of what is only on one side.
#[derive(Clone, Copy, Default)]
struct Part {
    /// items that are in it as a whole
    count: i64,
    files: i64,
    size: i64,
    on_disk: i64,
}

impl Part {
    fn json(&self) -> Value {
        json!({"files": self.files, "size": self.size, "size_text": size_text(self.size),
               "size_on_disk": self.on_disk})
    }
}

/// The largest `limit` of a kind of difference, and how many and how large in all.
struct Kind {
    count: i64,
    files: i64,
    size: i64,
    on_disk: i64,
    top: std::collections::BinaryHeap<std::cmp::Reverse<(i64, String)>>,
    /// the node, and what is said of it
    rows: std::collections::HashMap<String, (u32, Value)>,
    limit: usize,
    /// whether a size in all means something (only on one side: yes; differing files: no)
    sized: bool,
    /// what of it is on the other side under another path
    moved: Option<Part>,
    /// files that are another one than on the other side at the same path, and moved
    replaced: i64,
    /// nodes that are not an item of this kind although only on this side
    apart: Vec<u32>,
}

impl Kind {
    fn new(limit: usize, sized: bool) -> Kind {
        Kind {
            count: 0,
            files: 0,
            size: 0,
            on_disk: 0,
            top: std::collections::BinaryHeap::new(),
            rows: std::collections::HashMap::new(),
            limit,
            sized,
            moved: None,
            replaced: 0,
            apart: Vec::new(),
        }
    }

    /// Counts an item; keeps its row if it is among the largest.
    fn add(
        &mut self,
        node: u32,
        (weight, files, size, on_disk): (i64, i64, i64, i64),
        rel: &str,
        row: impl FnOnce() -> Value,
    ) {
        self.count += 1;
        self.files += files;
        self.size += size;
        self.on_disk += on_disk;
        if self.top.len() < self.limit
            || self
                .top
                .peek()
                .is_some_and(|std::cmp::Reverse((w, _))| weight > *w)
        {
            self.top.push(std::cmp::Reverse((weight, rel.to_owned())));
            self.rows.insert(rel.to_owned(), (node, row()));
            if self.top.len() > self.limit
                && let Some(std::cmp::Reverse((_, gone))) = self.top.pop()
            {
                self.rows.remove(&gone);
            }
        }
    }

    /// How much of what is only on this side moved: in all, of how many items nothing else is left,
    /// and of each item listed. `moved`: the nodes that moved; `side`: everything only on this side.
    fn mark_moved(
        &mut self,
        nodes: &sk_store::Nodes,
        side: &sk_core::diff::Rows,
        moved: impl Iterator<Item = u32>,
    ) {
        use sk_store::Kind::File;
        let mut by_item: std::collections::HashMap<u32, Part> = Default::default();
        // a file and a folder of one name are listed as different, not as missing
        let apart: std::collections::HashSet<u32> = self.apart.iter().copied().collect();
        for node in moved {
            if !side.get(node) {
                self.replaced += i64::from(!nodes.is_dir(node));
                continue;
            }
            let mut top = node;
            loop {
                let up = nodes.parent(top);
                if up <= 0 || !side.get(up as u32) {
                    break;
                }
                top = up as u32;
            }
            if apart.contains(&top) {
                continue;
            }
            let item = by_item.entry(top).or_default();
            // as the item's own numbers count it: a folder's blocks go to the folder it is in
            if nodes.is_dir(node) {
                item.on_disk += nodes.alloc(node);
                continue;
            }
            item.files += i64::from(top == node || nodes.kind(node) == File);
            item.size += match top == node {
                true => nodes.size(node),
                false => nodes.effective_size(node).0,
            };
            item.on_disk += nodes.effective_size(node).1;
        }
        let mut all = Part::default();
        for (&top, item) in &by_item {
            all.count += i64::from(!nodes.is_dir(top) || item.files >= nodes.tot_files(top) as i64);
            all.files += item.files;
            all.size += item.size;
            all.on_disk += item.on_disk;
        }
        for (node, row) in self.rows.values_mut() {
            if let Some(item) = by_item.get(node) {
                row["moved"] = item.json();
            }
        }
        self.moved = Some(all);
    }

    fn json(mut self) -> Value {
        let mut order: Vec<(i64, String)> =
            self.top.drain().map(|std::cmp::Reverse(x)| x).collect();
        order.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let rows: Vec<Value> = order
            .into_iter()
            .filter_map(|(_, rel)| Some(self.rows.remove(&rel)?.1))
            .collect();
        let mut v = json!({"count": self.count, "files": self.files});
        if self.sized {
            v["size"] = json!(self.size);
            v["size_text"] = json!(size_text(self.size));
            v["size_on_disk"] = json!(self.on_disk);
        }
        if let Some(part) = self.moved.filter(|m| m.files > 0) {
            v["moved"] = part.json();
            v["moved"]["count"] = json!(part.count);
        }
        if (rows.len() as i64) < self.count {
            v["more"] = json!(self.count - rows.len() as i64);
        }
        v["items"] = json!(rows);
        v
    }
}

/// Two folders compared by the paths below them (names case-insensitive on Windows): what is
/// only in one, which files differ (logical size; with `by_time` also the modified time, 2 s
/// apart at most), how much is the same, and the folders that couldn't be read on either side.
/// With `moves`: what of all that is on the other side under another path ([`moved_json`]).
fn diff_folders(
    ln: &sk_store::Nodes,
    l: u32,
    rn: &sk_store::Nodes,
    r: u32,
    by_time: bool,
    moves: bool,
    limit: usize,
) -> RpcResult<Value> {
    use sk_core::diff::{Leftovers, Rows, ids_hold, other_id};
    use sk_store::Flags;
    use std::collections::HashMap;
    let fold = cfg!(windows);
    let key = |s: &str| if fold { s.to_lowercase() } else { s.to_owned() };
    let item = |n: &sk_store::Nodes, id: u32, rel: String| {
        let dir = n.is_dir(id);
        Item {
            rel,
            dir,
            files: if dir { n.tot_files(id) as i64 } else { 1 },
            size: if dir { n.tot_size(id) } else { n.size(id) },
            on_disk: n.effective_size(id).1,
            mtime: n.mtime(id),
        }
    };
    let sep = if ln.path_printable(l).contains('\\') {
        '\\'
    } else {
        '/'
    };
    let mut only_left = Kind::new(limit, true);
    let mut only_right = Kind::new(limit, true);
    let mut differ = Kind::new(limit, false);
    let (mut same_files, mut same_size) = (0i64, 0i64);
    let mut unread: Vec<Value> = Vec::new();
    // for the moves: what is on one side only, and what has another file number at its path
    let bits = |n: &sk_store::Nodes| Rows::new(if moves { n.len() } else { 0 });
    let (gone, new, other_l, other_r) = (bits(ln), bits(rn), bits(ln), bits(rn));
    let (mut ids_same, mut ids_other) = (0u64, 0u64);
    let ids_differ = |c: u32, d: u32| moves && other_id(ln.ino(c), rn.ino(d)) == Some(true);
    let side_row = |it: &Item| {
        json!({"path": it.rel, "kind": if it.dir { "folder" } else { "file" },
               "files": it.files, "size": it.size, "size_text": size_text(it.size),
               "size_on_disk": it.on_disk})
    };
    let mut stack: Vec<(u32, u32, String)> = vec![(l, r, String::new())];
    let stop = sk_core::aside::here();
    while let Some((a, b, prefix)) = stack.pop() {
        stop.check();
        for (side, n, id) in [("left", ln, a), ("right", rn, b)] {
            let f = n.flags(id);
            let denied = f.intersects(Flags::ACCESS_DENIED);
            if (denied || f.intersects(Flags::PENDING)) && unread.len() < limit {
                let path = if prefix.is_empty() {
                    "."
                } else {
                    prefix.as_str()
                };
                let why = if denied {
                    "could not be read"
                } else {
                    "not read yet"
                };
                unread.push(json!({"path": path, "side": side, "why": why}));
            }
        }
        let mut right: HashMap<String, u32> =
            rn.children(b).map(|c| (key(&rn.name(c)), c)).collect();
        for c in ln.children(a) {
            let name = ln.name(c);
            let rel = if prefix.is_empty() {
                name.to_string()
            } else {
                format!("{prefix}{sep}{name}")
            };
            let li = item(ln, c, rel.clone());
            match right.remove(&key(&name)) {
                None => {
                    if moves {
                        gone.set_below(ln, c);
                    }
                    only_left.add(c, (li.size, li.files, li.size, li.on_disk), &rel, || {
                        side_row(&li)
                    });
                }
                Some(d) => {
                    let ri = item(rn, d, rel.clone());
                    if li.dir == ri.dir && ids_differ(c, d) {
                        other_l.set(c);
                        other_r.set(d);
                    }
                    match (li.dir, ri.dir) {
                        (true, true) => stack.push((c, d, rel)),
                        (false, false) => {
                            if moves && li.size == ri.size && li.mtime == ri.mtime {
                                match other_id(ln.ino(c), rn.ino(d)) {
                                    Some(true) => ids_other += 1,
                                    Some(false) => ids_same += 1,
                                    None => {}
                                }
                            }
                            let time_differs =
                                by_time && (li.mtime as i64 - ri.mtime as i64).abs() > 2;
                            if li.size == ri.size && !time_differs {
                                same_files += 1;
                                same_size += li.size;
                            } else {
                                differ.add(c, (li.size.max(ri.size), 1, 0, 0), &rel, || {
                                    let mut v = json!({"path": rel, "left_size": li.size,
                                                       "right_size": ri.size});
                                    if by_time {
                                        v["left_modified"] = unix_time(li.mtime as i64);
                                        v["right_modified"] = unix_time(ri.mtime as i64);
                                    }
                                    v
                                });
                            }
                        }
                        _ => {
                            if moves {
                                gone.set_below(ln, c);
                                new.set_below(rn, d);
                                only_left.apart.push(c);
                                only_right.apart.push(d);
                            }
                            differ.add(c, (li.size.max(ri.size), 1, 0, 0), &rel, || {
                                json!({"path": rel,
                                       "left_kind": if li.dir { "folder" } else { "file" },
                                       "right_kind": if ri.dir { "folder" } else { "file" }})
                            });
                        }
                    }
                }
            }
        }
        for (_, d) in right {
            let name = rn.name(d);
            let rel = if prefix.is_empty() {
                name.to_string()
            } else {
                format!("{prefix}{sep}{name}")
            };
            let ri = item(rn, d, rel.clone());
            if moves {
                new.set_below(rn, d);
            }
            only_right.add(d, (ri.size, ri.files, ri.size, ri.on_disk), &rel, || {
                side_row(&ri)
            });
        }
    }
    let moved = moves.then(|| {
        let ids = ids_hold(ids_same, ids_other);
        let known = |bits: Rows| if ids { bits } else { Rows::new(0) };
        let (was_gone, was_new) = (gone.clone(), new.clone());
        let left = Leftovers {
            gone,
            new,
            replaced_base: known(other_l),
            replaced_target: known(other_r),
            ids,
        };
        let found = sk_core::diff::find_moves(ln, rn, fold, left);
        let parts = || found.each().flat_map(|(m, pairs)| below_top(ln, m, pairs));
        only_left.mark_moved(ln, &was_gone, parts().map(|p| p.from));
        only_right.mark_moved(rn, &was_new, parts().map(|p| p.to));
        let below = |n: &sk_store::Nodes, top: u32, node: u32| {
            let mut parts = Vec::new();
            let mut at = node;
            while at != top && at != 0 {
                parts.push(n.name(at).into_owned());
                at = n.parent(at).max(0) as u32;
            }
            parts.reverse();
            // the folder itself: some of its files moved
            let path = parts.join(sep.encode_utf8(&mut [0; 4]));
            if path.is_empty() {
                ".".to_owned()
            } else {
                path
            }
        };
        moved_json(
            (ln, rn),
            &found,
            limit,
            |m| {
                let (pl, pr) = (
                    ln.parent(m.from).max(0) as u32,
                    rn.parent(m.to).max(0) as u32,
                );
                (below(ln, l, m.from), below(rn, r, m.to), {
                    m.from != l && m.to != r && key(&below(ln, l, pl)) == key(&below(rn, r, pr))
                })
            },
            &mut only_left,
            &mut only_right,
        )
    });
    let replaced = (only_left.replaced, only_right.replaced);
    let identical = only_left.count == 0 && only_right.count == 0 && differ.count == 0;
    let mut out = json!({
        "identical": identical && unread.is_empty(),
        "same": {"files": same_files, "size": same_size, "size_text": size_text(same_size)},
        "only_left": only_left.json(),
        "only_right": only_right.json(),
        "different": differ.json(),
    });
    if let Some(moved) = moved {
        out["moved"] = moved;
        // another file at the same path: the one that was there is elsewhere now, or the one that
        // is there was elsewhere
        if replaced != (0, 0) {
            out["different"]["moved"] =
                json!({"left_files": replaced.0, "right_files": replaced.1});
        }
    }
    if !unread.is_empty() {
        out["not_compared"] = json!(unread);
        out["note"] = json!(
            "Some folders could not be read (or were not read yet): their contents are not \
             compared, so the folders may differ there."
        );
    }
    Ok(out)
}

/// The pairs of a move without the folder itself: like everywhere, a folder's size is that of what is
/// in it, and its own blocks (Linux, macOS) are part of the folder it is in.
fn below_top<'a>(
    left: &sk_store::Nodes,
    m: &sk_core::diff::Move,
    pairs: &'a [sk_core::diff::MovedPair],
) -> &'a [sk_core::diff::MovedPair] {
    match pairs.first() {
        Some(p) if p.from == m.from && left.is_dir(p.from) => &pairs[1..],
        _ => pairs,
    }
}

/// The moves for the answer, the largest first: `from` (below the left folder) and `to` (below the
/// right one), each with how large what moved is there, how many files, what says that it is the
/// same (`by`), and how many of the files the folder had are known to be there
/// (`matched_percent`). The items listed as only on one side get their other end. `ends`: both
/// paths, and whether it kept its folder.
///
/// Every file is in one move at most, so the numbers add up (docs/mcp.md): the sum of `from` and
/// of `to` over all moves is what the totals say, and taking the moves out of the folders they
/// are in, on both sides, leaves the change of the rest.
fn moved_json(
    (ln, rn): (&sk_store::Nodes, &sk_store::Nodes),
    found: &sk_core::diff::Moves,
    limit: usize,
    ends: impl Fn(&sk_core::diff::Move) -> (String, String, bool),
    only_left: &mut Kind,
    only_right: &mut Kind,
) -> Value {
    use sk_core::diff::{Evidence, MoveKind};
    let end = |size: i64, on_disk: i64| {
        json!({"size": size, "size_text": size_text(size),
               "size_on_disk": on_disk})
    };
    // (size, on disk) at both ends, and in all
    let mut order: Vec<(&sk_core::diff::Move, [(i64, i64); 2])> = found
        .each()
        .map(|(m, pairs)| {
            let mut at = [(m.base_size, m.base_alloc), (m.target_size, m.target_alloc)];
            if below_top(ln, m, pairs).len() < pairs.len() {
                at[0].1 -= ln.alloc(m.from);
                at[1].1 -= rn.alloc(m.to);
            }
            (m, at)
        })
        .collect();
    let mut sums = [(0i64, 0i64); 2];
    for (_, at) in &order {
        for (sum, x) in sums.iter_mut().zip(at) {
            *sum = (sum.0 + x.0, sum.1 + x.1);
        }
    }
    order.sort_by_key(|(m, at)| (std::cmp::Reverse(at[0].1.max(at[1].1)), m.from));
    let mut rows = Vec::new();
    let listed = |side: &Kind| -> std::collections::HashMap<u32, String> {
        let row = |(rel, (node, _)): (&String, &(u32, Value))| (*node, rel.clone());
        side.rows.iter().map(row).collect()
    };
    let (left, right) = (listed(only_left), listed(only_right));
    for (i, (m, at)) in order.iter().enumerate() {
        let whole = m.kind != MoveKind::Files;
        let at_left = left.get(&m.from).filter(|_| whole);
        let at_right = right.get(&m.to).filter(|_| whole);
        if i >= limit && at_left.is_none() && at_right.is_none() {
            continue;
        }
        let (from, to, renamed) = ends(m);
        if let Some((_, row)) = at_left.and_then(|rel| only_left.rows.get_mut(rel)) {
            row["moved_to"] = json!({ "path": to });
        }
        if let Some((_, row)) = at_right.and_then(|rel| only_right.rows.get_mut(rel)) {
            row["moved_from"] = json!({ "path": from });
        }
        if i >= limit {
            continue;
        }
        let [mut was, mut is] = [end(at[0].0, at[0].1), end(at[1].0, at[1].1)];
        was["path"] = json!(from);
        is["path"] = json!(to);
        let mut v = json!({
            "from": was,
            "to": is,
            "kind": match m.kind {
                MoveKind::File => "file",
                MoveKind::Folder => "folder",
                MoveKind::Files => "files",
            },
            "renamed": renamed,
            "files": m.files,
            "by": match m.by {
                Evidence::Id => "file_id",
                Evidence::Content => "name_size_time",
            },
        });
        if m.kind == MoveKind::Folder {
            v["left_files"] = json!(m.of);
            v["matched_percent"] = json!(m.known * 100 / m.of.max(1));
        }
        if m.changed > 0 {
            v["changed_files"] = json!(m.changed);
            v["grown"] = json!(m.grown);
        }
        rows.push(v);
    }
    let count = found.units.len();
    // all of them, not only those listed
    let mut out = json!({
        "count": count,
        "files": found.units.iter().map(|m| m.files).sum::<u64>(),
        "from": end(sums[0].0, sums[0].1),
        "to": end(sums[1].0, sums[1].1),
    });
    if rows.len() < count {
        out["more"] = json!(count - rows.len());
    }
    out["items"] = json!(rows);
    out
}

/// Folders below `top` that an insight rule names and that may be cleaned (not `keep`),
/// largest first; a folder named is not looked into further. Except one that only an extension
/// pack names: it counts when nothing in it is known to SpaceKnife or the user's own rules, else
/// what is known in it does (a pack can't have a folder of repositories called a cache).
fn cleanup_walk(h: &crate::scans::ScanHandle, top: u32) -> Vec<Value> {
    use sk_core::insights::Cleanup;
    /// A folder an extension pack names, within another such (`up`).
    struct Claim {
        up: Option<usize>,
        holds: bool,
        found: (i64, Value),
    }
    let nodes = h.store.read();
    if top as usize >= nodes.len() {
        return Vec::new();
    }
    let mut found: Vec<(i64, Value)> = Vec::new();
    let mut claims: Vec<Claim> = Vec::new();
    let give_up = |claims: &mut Vec<Claim>, mut at: Option<usize>| {
        while let Some(c) = at {
            claims[c].holds = false;
            at = claims[c].up;
        }
    };
    let holds = |claims: &[Claim], mut at: Option<usize>| {
        while let Some(c) = at {
            if claims[c].holds {
                return true;
            }
            at = claims[c].up;
        }
        false
    };
    // node 0 is above the roots of a scan (no folder of its own): its roots, then
    let mut queue: VecDeque<(u32, Option<usize>)> = if top == 0 {
        nodes.roots().map(|n| (n, None)).collect()
    } else {
        VecDeque::from([(top, None)])
    };
    let mut seen = 0usize;
    let stop = sk_core::aside::here();
    while let Some((n, within)) = queue.pop_front() {
        stop.check_at(seen);
        seen += 1;
        if seen > CLEANUP_VISIT_MAX {
            // what is in the rest is not known
            for at in std::iter::once(within).chain(queue.iter().map(|q| q.1)) {
                give_up(&mut claims, at);
            }
            break;
        }
        let mut below = within;
        if let Some(i) = sk_core::insights::match_node(&nodes, n, None) {
            let own = i.pack.is_empty();
            if own {
                give_up(&mut claims, within);
            }
            // inside a claimed folder, only what a rule names itself is another claim
            if i.cleanup != Cleanup::Keep && (own || within.is_none() || !i.inside) {
                let (size, alloc) = nodes.effective_size(n);
                let mut v = insight_json(&i);
                v["node"] = json!(n);
                v["path"] = json!(nodes.path_printable(n));
                v["size_on_disk"] = json!(alloc);
                v["size_on_disk_text"] = json!(size_text(alloc));
                v["logical_size"] = json!(size);
                if let Some(at) = h
                    .place_of(&nodes, n, None)
                    .and_then(|p| place::place_json(&p))
                {
                    v["location"] = at;
                }
                if own {
                    found.push((alloc, v));
                    continue;
                }
                claims.push(Claim {
                    up: within,
                    holds: true,
                    found: (alloc, v),
                });
                below = Some(claims.len() - 1);
            }
        }
        if nodes.is_dir(n) {
            // in a claimed folder the files too: a rule may know one (a virtual machine's disk)
            let files = holds(&claims, below);
            let next = nodes.children(n).filter(|&c| files || nodes.is_dir(c));
            queue.extend(next.map(|c| (c, below)));
        }
    }
    let standing: Vec<bool> = claims
        .iter()
        .map(|c| c.holds && !holds(&claims, c.up))
        .collect();
    let standing = claims.into_iter().zip(standing).filter(|(_, yes)| *yes);
    found.extend(standing.map(|(c, _)| c.found));
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|(_, v)| v).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sk_store::{Entry, EntryBatch, Store};
    use std::collections::{HashMap, VecDeque};

    /// `(path, size, file number, modified)`; a path that ends in `/` is a folder.
    type Items<'a> = &'a [(&'a str, i64, u64, u32)];

    fn tree(items: Items<'_>) -> Store {
        let store = Store::new();
        {
            let mut app = store.appender();
            let root = app
                .add_root_dir(if cfg!(windows) { "C:\\r" } else { "/r" })
                .unwrap();
            let mut kids: HashMap<&str, Vec<(&str, i64, u64, u32)>> = HashMap::new();
            for &(path, size, ino, time) in items {
                let whole = path.trim_end_matches('/');
                let up = whole.rsplit_once('/').map_or("", |x| x.0);
                kids.entry(up).or_default().push((path, size, ino, time));
            }
            let mut todo = VecDeque::from([(root, "")]);
            while let Some((node, path)) = todo.pop_front() {
                let list = kids.get(path).cloned().unwrap_or_default();
                let mut batch = EntryBatch::new();
                for (p, size, ino, time) in &list {
                    let name = p.trim_end_matches('/').rsplit('/').next().unwrap();
                    let e = match p.ends_with('/') {
                        true => Entry::dir(name.as_bytes()),
                        false => Entry::file(name.as_bytes(), *size, *size),
                    };
                    batch.push(Entry {
                        ino: *ino,
                        mtime: *time,
                        ctime: 1_600_000_000 + *ino as u32,
                        ..e
                    });
                }
                let first = app.ingest_listing(node, &batch).unwrap();
                for (i, (p, ..)) in list.iter().enumerate() {
                    if let Some(p) = p.strip_suffix('/') {
                        todo.push_back((first + i as u32, p));
                    }
                }
            }
        }
        store
    }

    fn compared(left: &Store, right: &Store, moves: bool) -> Value {
        let (l, r) = (left.read(), right.read());
        let (a, b) = (l.roots().next().unwrap(), r.roots().next().unwrap());
        let v = diff_folders(&l, a, &r, b, false, moves, 50).unwrap();
        // one way to write the paths
        serde_json::from_str(&v.to_string().replace("\\\\", "/")).unwrap()
    }

    const T: u32 = 1_700_000_000;

    /// White space at the end is the name's; before the path it hides no network path.
    #[test]
    fn a_path_keeps_its_end() {
        for end in [" ", "  ", "\n", "\t", "\u{3000}", "\u{a0}", " \r\n"] {
            let p = format!("/a/twin{end}");
            assert_eq!(plain_path(&format!(" \n\u{3000}{p}")), p);
            assert!(!same_path(&p, "/a/twin"), "{end:?}");
        }
        if !cfg!(windows) {
            return;
        }
        assert_eq!(plain_path(" \\\\?\\C:\\twin "), "C:\\twin ");
        for net in [
            r"\\server\share",
            "//server/share",
            r"\/server",
            r"\\?\UNC\server\share",
            r"\\?\unc\server\share",
            r"\\.\UNC\server\share",
            r"\\?\GLOBALROOT\Device\Mup\server\share",
            r"\??\UNC\server\share",
            "/??/UNC/server/share",
        ] {
            for start in ["", " ", "\t", "\r\n", "\u{3000}", "\u{a0} "] {
                for end in ["", " ", "\n"] {
                    let e = local_path(&format!("{start}{net}{end}")).unwrap_err();
                    assert!(e.message.contains("network path"), "{start:?}{net}{end:?}");
                }
            }
        }
    }

    /// A link with this very target: the ordinary ways put it in order first.
    #[cfg(windows)]
    fn raw_link(at: &Path, target: &str) -> std::io::Result<()> {
        use std::os::windows::fs::OpenOptionsExt as _;
        use std::os::windows::io::AsRawHandle as _;
        use windows_sys::Win32::System::IO::DeviceIoControl;
        std::fs::create_dir(at)?;
        let name: Vec<u8> = target.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let n = name.len() as u16;
        let mut data = 0xA000_000C_u32.to_le_bytes().to_vec(); // IO_REPARSE_TAG_SYMLINK
        for x in [12 + 2 * n, 0, 0, n, n, n, 0, 0] {
            data.extend(x.to_le_bytes()); // (the last two: the target is no relative one)
        }
        data.extend(&name);
        data.extend(&name);
        let (len, mut got) = (data.len() as u32, 0);
        let mut open = std::fs::OpenOptions::new();
        let f = open.write(true).custom_flags(0x0220_0000).open(at)?; // the folder, not what it leads to
        let (h, out) = (f.as_raw_handle(), std::ptr::null_mut());
        // FSCTL_SET_REPARSE_POINT
        let ok = unsafe {
            let data = data.as_ptr().cast();
            DeviceIoControl(
                h,
                0x0009_00A4,
                data,
                len,
                out,
                0,
                &mut got,
                std::ptr::null_mut(),
            )
        };
        match ok {
            0 => Err(std::io::Error::last_os_error()),
            _ => Ok(()),
        }
    }

    /// On Windows a name opened by its path can be another one than the one that is gone through: whether a
    /// place is on another computer must not be told from the wrong one (security review, 65-04 and 65-05).
    /// The share is one that this computer doesn't have.
    #[cfg(windows)]
    #[test]
    fn no_odd_name_hides_a_link_to_another_computer() {
        use std::ffi::{OsStr, OsString};
        use std::os::windows::ffi::OsStringExt as _;
        use std::os::windows::fs::symlink_dir;
        let tmp = tempfile::tempdir().unwrap();
        let raw = |p: &Path| PathBuf::from(format!(r"\\?\{}", p.display()));
        let share = r"\\127.0.0.1\sk-no-such-share\x";
        // (a link takes a right that not every account has)
        if let Err(e) = symlink_dir(share, tmp.path().join("try")) {
            eprintln!("skipped, no links here: {e}");
            return;
        }
        // the drive by its number, as a link can name it
        let drive = &tmp.path().to_string_lossy()[..2];
        let out = std::process::Command::new("mountvol")
            .args([drive, "/L"])
            .output()
            .unwrap();
        let volume = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        assert!(volume.starts_with(r"\\?\Volume{"), "{volume}");
        let by_volume = |p: &Path| PathBuf::from(&volume).join(&p.to_string_lossy()[3..]);
        let far = tmp.path().join("far away");
        std::fs::create_dir_all(far.join("in")).unwrap();
        let joint = |link: &Path, to: &Path| {
            let mut c = std::process::Command::new("cmd");
            let done = c.args(["/c", "mklink", "/J"]).arg(link).arg(to).output();
            assert!(done.unwrap().status.success(), "{}", link.display());
        };

        let names = [
            "two",
            " two",
            "\u{3000}two",
            "two ",
            "two.",
            "two\u{3000}",
            "two. ",
            "two ..",
            ".two",
            "...",
            "nul",
            "aux",
            "con",
            "com1",
            "aux.txt",
            "nul .x",
            "conin$",
        ];
        let mut names: Vec<OsString> = names.iter().map(OsString::from).collect();
        names.push(OsString::from_wide(&[0x74, 0xd800, 0x6f])); // (no text)
        for (i, name) in names.iter().enumerate() {
            let dir = tmp.path().join(i.to_string());
            std::fs::create_dir_all(dir.join("home")).unwrap();
            let there = raw(&dir).join(name);
            let of = |start: &str, end: &str| {
                let mut p = OsString::from(start);
                p.push(name);
                p.push(end);
                p
            };
            symlink_dir(share, &there).unwrap();
            symlink_dir(name, dir.join("one")).unwrap();
            symlink_dir(of("", r"\in"), dir.join("deep")).unwrap();
            symlink_dir(of(r"..\", ""), dir.join(r"home\up")).unwrap();
            symlink_dir(&there, dir.join("whole")).unwrap();
            symlink_dir(by_volume(&dir).join(name), dir.join("volume")).unwrap();
            symlink_dir(by_volume(&dir), dir.join("again")).unwrap();
            // (into a link and out again is where one was, not beside where it leads)
            symlink_dir(&far, dir.join("far")).unwrap();
            symlink_dir(of(r"far\..\", ""), dir.join("back")).unwrap();
            joint(&dir.join("joint"), &dir);
            let mut last = OsString::from("one");
            for n in 0..10 {
                let next = format!("chain{n}");
                symlink_dir(&last, dir.join(&next)).unwrap();
                last = next.into();
            }
            let mut ways: Vec<OsString> = [
                "back",
                r"far\..\one",
                r"joint\one",
                r"joint\..\0\..\again\one",
                "chain9",
                "one",
                r"one\in",
                "deep",
                r"home\up",
                "whole",
                "volume",
                r"again\one",
            ]
            .iter()
            .map(OsString::from)
            .collect();
            if name.to_str().is_some() {
                ways.extend([
                    of("", r"\in"),
                    of("", "/in"),
                    of(r"again\", r"\in"),
                    of(r"home\..\", r"\in"),
                    of(r"far\..\", r"\in"),
                    of(r"joint\", r"\in"),
                    of("", r"::$INDEX_ALLOCATION\in"),
                ]);
            }
            for way in ways {
                let path = dir.join(&way);
                let r = real_path(path.to_str().unwrap());
                assert!(r.is_err(), "{name:?}, {way:?}: {r:?}");
            }
            std::fs::remove_dir(there).unwrap(); // (not followed when all is cleared away)
        }

        for given in [
            r"\??\UNC\127.0.0.1\sk-no-such-share\x",
            "/??/UNC/127.0.0.1/sk-no-such-share/x",
            r"\\?\UNC\127.0.0.1\sk-no-such-share\x",
            r"\\?\GLOBALROOT\Device\Mup\127.0.0.1\sk-no-such-share\x",
            share,
        ] {
            assert!(real_path(given).is_err(), "{given}");
        }

        // links that no ordinary way makes: the system's own names, written as they are
        for (i, target) in [
            r"\Device\Mup\127.0.0.1\sk-no-such-share\x",
            r"\GLOBAL??\UNC\127.0.0.1\sk-no-such-share\x",
            r"\DosDevices\UNC\127.0.0.1\sk-no-such-share\x",
            r"\??\UNC\127.0.0.1\sk-no-such-share\x",
        ]
        .iter()
        .enumerate()
        {
            let made = tmp.path().join(format!("made{i}"));
            if let Err(e) = raw_link(&made, target) {
                eprintln!("skipped, no such link here: {target}: {e}");
                continue;
            }
            for path in [made.clone(), made.join("in")] {
                let r = real_path(path.to_str().unwrap());
                assert!(r.is_err(), "{target}: {r:?}");
            }
            std::fs::remove_dir(made).unwrap();
        }

        // what stays on this computer is followed as before
        joint(&tmp.path().join("joint"), &far);
        let got = real_path(tmp.path().join("joint").to_str().unwrap()).unwrap();
        assert_eq!(raw(&got), far.canonicalize().unwrap());
        for (i, name) in ["near", " near", "\u{3000}near", "near\u{3000}", "near."]
            .iter()
            .enumerate()
        {
            let (dir, to) = (raw(&tmp.path().join(name)), |n: &str| {
                tmp.path().join(format!("to{i}{n}"))
            });
            std::fs::create_dir_all(dir.join("in")).unwrap();
            symlink_dir(name, to("")).unwrap();
            symlink_dir(by_volume(tmp.path()).join(name), to("v")).unwrap();
            for link in [to(""), to("v")] {
                let real = |p: &Path| p.canonicalize().unwrap();
                let got = |p: &Path| raw(&real_path(p.to_str().unwrap()).unwrap());
                assert_eq!(got(&link), real(&dir), "{name:?}");
                assert_eq!(got(&link.join("in")), real(&dir.join("in")), "{name:?}");
            }
        }
        // Windows would open `near` for these
        for name in ["near.", "near ", r"near.\in", r"near \in"] {
            let r = real_path(tmp.path().join(OsStr::new(name)).to_str().unwrap());
            assert!(
                r.unwrap_err().message.contains("ends in a dot or a space"),
                "{name:?}"
            );
        }
        let round = tmp.path().join("round");
        symlink_dir("round", &round).unwrap();
        assert!(
            real_path(round.to_str().unwrap())
                .unwrap_err()
                .message
                .contains("in a circle")
        );
    }

    #[test]
    fn a_comparison_says_what_moved_beside_the_old_numbers() {
        let before = tree(&[
            ("down/", 0, 1, T),
            ("down/film.mkv", 900_000, 2, T),
            ("down/disk.iso", 500_000, 3, T),
            ("work/", 0, 4, T),
            ("work/p/", 0, 5, T),
            ("work/p/a", 10_000, 6, T),
            ("work/p/b", 20_000, 7, T),
            ("work/p/c", 30_000, 8, T),
            ("gone/", 0, 9, T),
            ("gone/x", 7000, 10, T),
        ]);
        let after = tree(&[
            ("down/", 0, 1, T),
            // another file of the name where one was that moved
            ("down/disk.iso", 1000, 20, T + 9),
            ("films/", 0, 21, T),
            ("films/film.mkv", 900_000, 2, T),
            ("films/disk.iso", 500_000, 3, T),
            ("work/", 0, 4, T),
            ("work/q/", 0, 5, T),
            ("work/q/a", 10_000, 6, T),
            ("work/q/b", 25_000, 7, T + 9),
        ]);
        let got = compared(&before, &after, true);
        // everything an answer had before is as it was
        let mut old = got.clone();
        let strip = |v: &mut Value| {
            for side in ["only_left", "only_right"] {
                let o = v[side].as_object_mut().unwrap();
                o.remove("moved");
                for row in o["items"].as_array_mut().unwrap() {
                    for k in ["moved", "moved_to", "moved_from"] {
                        row.as_object_mut().unwrap().remove(k);
                    }
                }
            }
            v["different"].as_object_mut().unwrap().remove("moved");
            v.as_object_mut().unwrap().remove("moved");
        };
        strip(&mut old);
        assert_eq!(old, compared(&before, &after, false));

        assert_eq!(got["only_left"]["size"], 900_000 + 60_000 + 7000);
        // of the three items one moved as a whole: what is gone are the other two, less the part
        // of `work/p` that moved
        assert_eq!(got["only_left"]["count"], 3);
        assert_eq!(
            got["only_left"]["moved"],
            json!({"count": 1, "files": 3, "size": 930_000, "size_text": size_text(930_000),
                   "size_on_disk": 930_000})
        );
        assert_eq!(got["only_right"]["count"], 2);
        assert_eq!(got["only_right"]["moved"]["count"], 2);
        assert_eq!(got["only_right"]["moved"]["size_on_disk"], 1_435_000);
        assert_eq!(
            got["different"]["moved"],
            json!({"left_files": 1, "right_files": 0})
        );
        let moved = &got["moved"];
        assert_eq!((&moved["count"], &moved["files"]), (&json!(3), &json!(4)));
        assert_eq!(moved["from"]["size_on_disk"], 1_430_000);
        assert_eq!(moved["to"]["size_on_disk"], 1_435_000);
        let end = |path: &str, size: i64| {
            json!({"path": path, "size": size, "size_text": size_text(size),
                   "size_on_disk": size})
        };
        assert_eq!(
            moved["items"][0],
            json!({"from": end("down/film.mkv", 900_000), "to": end("films/film.mkv", 900_000),
                   "kind": "file", "renamed": false, "files": 1, "by": "file_id"})
        );
        assert_eq!(moved["items"][1]["from"]["path"], "down/disk.iso");
        assert_eq!(
            moved["items"][2],
            json!({"from": end("work/p", 30_000), "to": end("work/q", 35_000),
                   "kind": "folder", "renamed": true, "files": 2, "left_files": 3,
                   "matched_percent": 66, "changed_files": 1, "grown": 5000, "by": "file_id"})
        );
        // the items listed know their other end, and how much of them it is
        let of = |side: &str, path: &str| {
            let rows = got[side]["items"].as_array().unwrap();
            rows.iter().find(|r| r["path"] == path).unwrap().clone()
        };
        assert_eq!(of("only_left", "work/p")["moved_to"]["path"], "work/q");
        assert_eq!(of("only_left", "work/p")["moved"]["files"], 2);
        assert_eq!(of("only_right", "work/q")["moved_from"]["path"], "work/p");
        assert_eq!(of("only_right", "films")["moved"]["size"], 1_400_000);
        assert!(of("only_right", "films").get("moved_from").is_none());
        assert!(of("only_left", "gone").get("moved").is_none());
    }

    /// What docs/mcp.md promises to who takes the moves out of a tree of changes: with `from` added
    /// to the item it names and every folder above it, and `to` taken off likewise, each folder's
    /// change is that of what did not move, and the whole adds up.
    #[test]
    fn a_folder_without_its_moves_changed_by_what_did_not_move() {
        let before = tree(&[
            ("a/", 0, 1, T),
            ("a/one", 40_000, 2, T),
            ("a/stays", 5000, 3, T),
            ("a/in/", 0, 4, T),
            ("a/in/x", 70_000, 5, T),
            ("a/in/y", 80_000, 6, T),
            ("a/in/gone", 900, 7, T),
            ("b/", 0, 8, T),
            ("b/cut", 60_000, 9, T),
        ]);
        let after = tree(&[
            ("a/", 0, 1, T),
            ("a/stays", 6500, 3, T + 5),
            ("a/one", 123, 20, T + 5),
            ("b/", 0, 8, T),
            ("b/cut", 60_000, 9, T),
            ("b/one", 40_000, 2, T),
            ("c/", 0, 21, T),
            ("c/in/", 0, 4, T),
            ("c/in/x", 70_000, 5, T),
            ("c/in/y", 81_000, 6, T + 5),
            ("c/new", 333, 22, T),
        ]);
        let got = compared(&before, &after, true);
        let size = |t: &Store, path: &str| {
            let n = t.read();
            let mut at = n.roots().next().unwrap();
            for part in path.split('/').filter(|p| !p.is_empty()) {
                match n.children(at).find(|&c| n.name(c) == part) {
                    Some(c) => at = c,
                    None => return 0,
                }
            }
            n.effective_size(at).1
        };
        let moved = got["moved"]["items"].as_array().unwrap();
        assert_eq!(moved.len(), 2, "{got}");
        let rest = |folder: &str| {
            let inside = |v: &Value| {
                let p = v["path"].as_str().unwrap();
                folder.is_empty() || p == folder || p.starts_with(&format!("{folder}/"))
            };
            let of = |end: &str| -> i64 {
                let here = moved.iter().map(|m| &m[end]).filter(|e| inside(e));
                here.map(|e| e["size_on_disk"].as_i64().unwrap()).sum()
            };
            size(&after, folder) - size(&before, folder) + of("from") - of("to")
        };
        assert_eq!(rest("a/in"), -900);
        assert_eq!(rest("a"), -900 + 1500 + 123);
        assert_eq!(rest("a/one"), 123);
        assert_eq!(rest("b"), 0);
        assert_eq!(rest("c/in"), 0);
        assert_eq!(rest("c"), 333);
        // everything that changed: the folders without their moves, and what the moves grew by
        let (from, to) = (&got["moved"]["from"], &got["moved"]["to"]);
        let grown = to["size_on_disk"].as_i64().unwrap() - from["size_on_disk"].as_i64().unwrap();
        assert_eq!(grown, 1000);
        assert_eq!(rest("") + grown, size(&after, "") - size(&before, ""));
    }

    #[test]
    fn nothing_moved() {
        let a = tree(&[("x", 5, 1, T), ("k/", 0, 2, T), ("k/in", 9, 3, T)]);
        let b = tree(&[("y", 6, 9, T + 1), ("k", 9, 4, T)]);
        let v = compared(&a, &b, true);
        assert_eq!(v["moved"]["count"], 0);
        assert_eq!(v["moved"]["items"], json!([]));
        assert!(v["only_left"].get("moved").is_none());
        assert!(compared(&a, &b, false).get("moved").is_none());
    }

    #[test]
    fn one_kind_of_item_in_the_place_of_another() {
        // a folder that is a file now, while its files are elsewhere: it is among the different
        // ones, so it is no part of what is only on the left
        let a = tree(&[("k/", 0, 2, T), ("k/in", 90_000, 3, T), ("z", 1, 8, T)]);
        let b = tree(&[
            ("k", 9, 4, T),
            ("m/", 0, 5, T),
            ("m/in", 90_000, 3, T),
            ("z", 1, 8, T),
        ]);
        let v = compared(&a, &b, true);
        assert_eq!(v["moved"]["count"], 1, "{v}");
        assert!(v["only_left"].get("moved").is_none(), "{v}");
        assert_eq!(v["only_right"]["moved"]["size_on_disk"], 90_000);
    }
}
