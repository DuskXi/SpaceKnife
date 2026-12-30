//! The delete basket and file operations on the server (W5, docs/manage.md §2; Python
//! `server/ops_service.py`).
//!
//! The basket lives here, one per backend, shared by every session: `basket.changed` goes to all
//! of them. Executing it runs the operation on a blocking thread ([`sk_core::ops::trash`]), streams
//! `ops.progress` to the session that asked, and keeps what undo needs: the trash references of
//! what went to the recycle bin, the items that left the basket. A permanent deletion waits
//! [`OpsService::delete_delay`] first (the undo window: nothing has been touched yet). Afterwards
//! the tree follows: with live monitoring the file change hooks see it; without, the parent
//! folders are read again.
//!
//! Moving to the trash never turns into a permanent deletion: an item the trash cannot take comes
//! back as `no_trash` and stays where it is (`ops::trash` guarantees it, this layer only reports).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use sk_core::ops::{Basket, BasketItem, OpOptions, OpResult, Refused, Target, TrashStatus};
use sk_core::settings::SettingsStore;
use sk_core::tr;
use sk_protocol::ErrorCode;
use sk_protocol::methods::{BasketChanged, OpsProgress};
use sk_protocol::ops::{
    BasketAddParams, BasketAddResult, BasketEvent, BasketExecuteParams, BasketItemKind,
    BasketState, BasketVolume, ItemFacts, OpCode, OpMode, OpPhase, OpProgressEvent, OpTask,
    PathForms, Refusal,
};
use sk_store::{NodeId, Store};

use crate::app::{Config, Server};
use crate::rpc::{RpcError, RpcResult};
use crate::session::Session;

/// Permanent deletion: the undo window before anything is touched.
pub const DELETE_DELAY: Duration = Duration::from_secs(5);
pub const PROGRESS_GAP: Duration = Duration::from_millis(100);
/// Recycle bin state per volume, read again at most this often.
pub const TRASH_INFO_TTL: Duration = Duration::from_secs(30);
/// Finished operations remembered for undo.
pub const KEEP_TASKS: usize = 8;
/// After file changes, the basket is checked again once this quiet.
pub const REFRESH_QUIET: Duration = Duration::from_secs(1);

/// A test hook run while `basket.execute` registers an operation.
#[doc(hidden)]
pub type RegisteringHook = Arc<dyn Fn() + Send + Sync>;
/// A test hook run as each item of an operation becomes final: (task id, items done).
#[doc(hidden)]
pub type ProgressHook = Arc<dyn Fn(&str, usize) + Send + Sync>;

/// Test hooks of one backend's operations ([`OpsService::set_test_hooks`]).
#[doc(hidden)]
#[derive(Clone, Default)]
pub struct TestHooks {
    /// runs while `basket.execute` registers an operation, right after its busy check (tests
    /// widen that moment)
    pub registering: Option<RegisteringHook>,
    /// runs as each item of an operation becomes final
    pub progress: Option<ProgressHook>,
}

mod text {
    pub const NOT_ON_DISK: &str = "只能操作「现在」还在磁盘上的项";
    pub const NO_BLOCK: &str = "这个块已经不在视图里了，请再试一次";
    pub const BUSY: &str = "还有文件操作在进行，完成后再执行";
    pub const UNKNOWN_TASK: &str = "没有这个文件操作：{id}";
    pub const NOTHING: &str = "删除篮里没有可以执行的项";
    pub const TRASH_SAME: &str = "回收站在同一个卷上：清空回收站后才真正释放空间";
    pub const TRASH_USED: &str = "{note}，回收站现在有 {size}";
    pub const STALE: &str = "树刚刚重新编号过，请在新的画面里再选一次";
    pub const CHANGED: &str = "删除篮在确认之后有了变化，什么都没有执行；请按现在的内容再确认一次";
}

/// Node ids read in a numbering the tree no longer has (it was renumbered: compaction after file
/// changes, an MFT scan taking over, a comparison computed again): they name other items now.
pub(crate) fn stale_nodes() -> RpcError {
    RpcError::new(ErrorCode::UnknownNode, tr!(text::STALE))
}

struct RunState {
    done: i64,
    current: String,
    phase: OpPhase,
    results: Vec<OpResult>,
    freed: i64,
    /// items that left the basket (undo)
    left: Vec<BasketItem>,
    /// trash references (undo)
    refs: Vec<String>,
    /// trash reference → the path as it was asked for: a restore reports the path recorded in the
    /// bin, which may be spelled otherwise (Windows: long names for 8.3 short ones)
    trashed_as: HashMap<String, String>,
    last_emit: Option<Instant>,
}

/// One file operation.
pub struct OpRun {
    pub id: String,
    pub mode: OpMode,
    session: Weak<Session>,
    pub total: i64,
    /// what is executed, in order (results come back in this order)
    targets: Vec<Target>,
    /// as the file system names them (results and the maps below: as shown)
    paths: Vec<std::path::PathBuf>,
    sizes: HashMap<String, i64>,
    /// folder path -> the longest path below it as last scanned (trash: no walk when it fits)
    longest: HashMap<String, usize>,
    /// path -> logical bytes as last scanned (what the trash records for it)
    bytes: HashMap<String, i64>,
    /// item path -> freeable bytes (what a success frees)
    alloc: HashMap<String, i64>,
    /// path -> scan id (refresh the tree afterwards)
    scans: HashMap<String, String>,
    /// path -> its scan root (case twins, kept with the item so it holds once the scan is closed)
    roots: HashMap<String, String>,
    /// path as shown -> as the protocol writes it (a name that is not Unicode escaped, as 0.3.4
    /// sent it): the results and the progress name items so
    printable: HashMap<String, String>,
    st: Mutex<RunState>,
    cancel: AtomicBool,
    called_off: AtomicBool,
    wake: tokio::sync::Notify,
}

impl OpRun {
    fn event(&self) -> OpProgressEvent {
        let st = self.st.lock();
        let is_final = matches!(
            st.phase,
            OpPhase::Done | OpPhase::Cancelled | OpPhase::Undone
        );
        let shown = |p: &str| {
            self.printable
                .get(p)
                .cloned()
                .unwrap_or_else(|| p.to_owned())
        };
        OpProgressEvent {
            task_id: self.id.clone(),
            mode: self.mode,
            done: st.done,
            total: self.total,
            current: shown(&st.current),
            phase: st.phase,
            results: if is_final {
                st.results
                    .iter()
                    .map(|r| sk_protocol::ops::OpItemResult {
                        path: shown(&r.path),
                        ..r.to_protocol()
                    })
                    .collect()
            } else {
                Vec::new()
            },
            freed: st.freed,
            // a move to the trash stopped midway can be undone too: what went there comes back
            can_undo: st.phase == OpPhase::Waiting
                || (matches!(st.phase, OpPhase::Done | OpPhase::Cancelled) && !st.refs.is_empty()),
        }
    }

    fn emit(&self, force: bool) {
        {
            let mut st = self.st.lock();
            if !force && st.last_emit.is_some_and(|t| t.elapsed() < PROGRESS_GAP) {
                return;
            }
            st.last_emit = Some(Instant::now());
        }
        if let Some(s) = self.session.upgrade() {
            s.emit::<OpsProgress>(&self.event());
        }
    }

    pub fn phase(&self) -> OpPhase {
        self.st.lock().phase
    }

    /// Trash references still to restore (tests clean up with them).
    pub fn refs(&self) -> Vec<String> {
        self.st.lock().refs.clone()
    }
}

/// Rows of a compare view found in its tab's live tree ([`OpsService::live`]).
struct Live {
    scan_id: String,
    nodes: Vec<i64>,
    /// the rows that are not on disk now
    refused: Vec<Refused>,
    /// the live tree's numbering `nodes` are in (None: not known, nothing found)
    generation: Option<u64>,
}

/// The basket and the operations of this backend.
/// An item's facts: of which state of it (`rev`, its size and files), in which language.
type Known = ((i64, i64, i64), sk_core::i18n::Language, Option<ItemFacts>);

pub struct OpsService {
    pub basket: Arc<Basket>,
    runs: Mutex<Vec<Arc<OpRun>>>,
    ids: AtomicU64,
    trash_info: Mutex<HashMap<String, (Instant, TrashStatus)>>,
    /// [`OpsService::with_facts`], by the item's id
    facts: Mutex<HashMap<String, Known>>,
    /// [`OpsService::seen`], by path
    fresh: Mutex<HashMap<String, ItemFacts>>,
    /// [`OpsService::with_hidden`]: of which list, and by the item's id
    hidden: Mutex<(Vec<String>, HashMap<String, i64>)>,
    dirty_at: Mutex<Option<Instant>>,
    refreshing: AtomicBool,
    locking: AtomicBool,
    /// items whose holders are still to be asked about
    lock_queue: Mutex<Vec<String>>,
    delay: Mutex<Duration>,
    hooks: Mutex<TestHooks>,
}

fn rpc_internal(e: impl std::fmt::Display) -> RpcError {
    RpcError::internal(e.to_string())
}

impl OpsService {
    pub fn new(_config: &Config, _settings: &Arc<SettingsStore>) -> OpsService {
        OpsService {
            basket: Arc::new(Basket::new(None)),
            runs: Mutex::new(Vec::new()),
            ids: AtomicU64::new(1),
            trash_info: Mutex::new(HashMap::new()),
            facts: Mutex::default(),
            fresh: Mutex::default(),
            hidden: Mutex::default(),
            dirty_at: Mutex::new(None),
            refreshing: AtomicBool::new(false),
            locking: AtomicBool::new(false),
            lock_queue: Mutex::new(Vec::new()),
            delay: Mutex::new(DELETE_DELAY),
            hooks: Mutex::new(TestHooks::default()),
        }
    }

    /// Set the test hooks (tests only).
    #[doc(hidden)]
    pub fn set_test_hooks(&self, hooks: TestHooks) {
        *self.hooks.lock() = hooks;
    }

    /// The undo window of a permanent deletion.
    pub fn delete_delay(&self) -> Duration {
        *self.delay.lock()
    }

    /// Change the undo window (tests shorten it).
    pub fn set_delete_delay(&self, d: Duration) {
        *self.delay.lock() = d;
    }

    /// A run by id (still remembered).
    pub fn run(&self, task_id: &str) -> Option<Arc<OpRun>> {
        self.runs.lock().iter().find(|r| r.id == task_id).cloned()
    }

    fn store_of(server: &Server) -> impl FnMut(&str) -> Option<Store> + '_ {
        |scan_id: &str| server.scans.lookup(scan_id).map(|h| h.store.clone())
    }

    fn trash(&self, volume: &str) -> TrashStatus {
        if let Some((t, s)) = self.trash_info.lock().get(volume)
            && t.elapsed() <= TRASH_INFO_TTL
        {
            return s.clone();
        }
        let s = sk_core::ops::trash_status(volume, true);
        self.trash_info
            .lock()
            .insert(volume.to_owned(), (Instant::now(), s.clone()));
        s
    }

    /// The basket for the front ends (reads volumes: call on a blocking thread).
    pub fn state_sync(&self) -> BasketState {
        let items = self.basket.items();
        let freeable = self.basket.freeable();
        let mounts: std::collections::BTreeSet<String> = items
            .iter()
            .filter(|i| !i.volume.is_empty())
            .map(|i| i.volume.clone())
            .collect();
        let mut volumes = Vec::new();
        let mut known = HashMap::new();
        for mount in mounts {
            let on = sk_core::volume::volume_for(Path::new(&mount)).unwrap_or_default();
            let st = self.trash(&mount);
            let note = if st.available {
                let mut note = if st.same_volume {
                    tr!(text::TRASH_SAME)
                } else {
                    st.location.clone()
                };
                if st.used >= 0 {
                    note = tr!(
                        text::TRASH_USED,
                        note = note,
                        size = sk_core::fmt::size(st.used as f64)
                    );
                }
                note
            } else {
                st.reason.clone()
            };
            volumes.push(BasketVolume {
                freeable: freeable.get(&mount).copied().unwrap_or(0),
                mount_point: mount.clone(),
                total: on.total,
                free: on.free,
                trash: st.available,
                trash_note: note,
                place: on.place,
                service: on.service.clone(),
                server: on.remote_path.clone(),
            });
            known.insert(mount, on);
        }
        BasketState {
            items: items
                .iter()
                .map(|i| {
                    let online = Some((i.online_files, i.online_bytes));
                    let volume = known.get(&i.volume);
                    let place = sk_core::view::places::facts_of_path(&i.path, volume, online);
                    sk_protocol::ops::BasketItem {
                        place: (!place.is_plain()).then_some(place),
                        ..i.to_protocol()
                    }
                })
                .collect(),
            volumes,
            freeable: freeable.values().sum(),
        }
    }

    pub async fn state(&self, server: &Arc<Server>) -> RpcResult<BasketState> {
        let srv = server.clone();
        crate::compute::blocking(move || {
            let mut state = srv.ops.state_sync();
            srv.ops.with_facts(&srv, &mut state);
            srv.ops.with_hidden(&srv, &mut state);
            let name = |id: &str| {
                let m = srv.plugins.get(id).and_then(|p| p.manifest);
                m.map_or_else(|| id.to_owned(), |m| srv.plugin_host.name_since(id, &m))
            };
            let during = srv.ops.basket.during();
            for i in &mut state.items {
                if !i.plugin.is_empty() {
                    i.plugin_name = name(&i.plugin);
                } else if let Some(id) = during.get(&i.id) {
                    i.during_name = name(id);
                }
            }
            state
        })
        .await
    }

    /// What was just seen of an item on the disk, for the question about it: the basket says the
    /// same, not what an older scan has.
    pub fn seen(&self, path: &Path, facts: &ItemFacts) {
        let mut all = self.fresh.lock();
        if all.len() > 1000 {
            all.clear();
        }
        let path = sk_store::names::printable(path.as_os_str().as_encoded_bytes());
        all.insert(path.into_owned(), facts.clone());
    }

    /// Beside each item what SpaceKnife knows of it: all of it for what a plugin put there, for the
    /// user's own what its rules say to keep. Kept until the item changes.
    fn with_facts(&self, server: &Server, state: &mut BasketState) {
        use crate::plugins::stage;
        let lang = sk_core::i18n::language();
        let mut kept = self.facts.lock();
        kept.retain(|id, _| state.items.iter().any(|i| i.id == *id));
        for i in &mut state.items {
            if let Some((rev, l, f)) = kept.get(&i.id)
                && (*rev, *l) == ((i.rev, i.alloc, i.files), lang)
            {
                i.facts = f.clone();
                continue;
            }
            let dir = i.kind == BasketItemKind::Dir;
            let scan = server.scans.lookup(&i.scan_id);
            let own = !i.plugin.is_empty();
            // (once: when the item changes after that, what the scan has is the newer)
            let fresh = own.then(|| self.fresh.lock().remove(&i.path)).flatten();
            let whole = fresh.or_else(|| {
                let h = scan.filter(|_| own)?;
                let node = h.store.read().find_shown(Path::new(&i.path))?;
                Some(stage::facts(&h, node))
            });
            let facts = whole.or_else(|| {
                let known = match i.kind {
                    BasketItemKind::Group => None,
                    _ => stage::known_at(&i.path, dir, i.alloc),
                };
                let some = own || known.as_ref().is_some_and(|k| k.keep);
                some.then(|| ItemFacts {
                    files: i.files,
                    known,
                    ..ItemFacts::default()
                })
            });
            kept.insert(
                i.id.clone(),
                ((i.rev, i.alloc, i.files), lang, facts.clone()),
            );
            i.facts = facts;
        }
    }

    /// Beside each item how many hidden folders are in it: the picture doesn't show that they go too.
    /// Of an item whose scan was closed what was known then.
    fn with_hidden(&self, server: &Server, state: &mut BasketState) {
        let list = crate::handlers::view::hidden_list(&server.settings);
        // each scan's (None: closed), before the lock: a scan that is busy keeps its readers waiting
        let mut scans: HashMap<String, Option<HashMap<String, i64>>> = HashMap::new();
        for i in &state.items {
            scans.entry(i.scan_id.clone()).or_insert_with(|| {
                let h = server.scans.lookup(&i.scan_id)?;
                let nodes = h.store.read();
                let folders = sk_core::view::hidden_folders(&nodes, &list);
                Some(self.basket.holding(&nodes, &folders))
            });
        }
        let mut last = self.hidden.lock();
        for i in &mut state.items {
            i.hidden = match &scans[&i.scan_id] {
                Some(found) => found.get(&i.id).copied().unwrap_or(0),
                None => last.1.get(&i.id).copied().unwrap_or(0),
            };
        }
        let now = state.items.iter().map(|i| (i.id.clone(), i.hidden));
        *last = (list, now.collect());
    }

    /// The settings changed: when the list of hidden folders did, what the basket says of its items.
    pub fn follow_hidden(server: &Arc<Server>) {
        let ops = &server.ops;
        let list = crate::handlers::view::hidden_list(&server.settings);
        if ops.basket.is_empty() || ops.hidden.lock().0 == list {
            return;
        }
        let srv = server.clone();
        server.rt.spawn(async move {
            let _ = srv.ops.broadcast(&srv).await;
        });
    }

    /// The basket to every session.
    pub async fn broadcast(&self, server: &Arc<Server>) -> RpcResult<BasketState> {
        let state = self.state(server).await?;
        server.broadcast::<BasketChanged>(
            &BasketEvent {
                state: state.clone(),
            },
            None,
        );
        Ok(state)
    }

    // ------------------------------------------------------------- path forms (W5-09…14)

    pub async fn path_forms(
        &self,
        server: &Arc<Server>,
        scan_id: &str,
        node: NodeId,
    ) -> RpcResult<PathForms> {
        // from the stored bytes: the text forms show what is not Unicode as U+FFFD, which the
        // interface never hands the system (tree.node's escaped path could name another item)
        if let Some(r) = server.compares.path_bytes(scan_id, node) {
            let (raw, on_disk) = r?;
            let mut f = sk_core::ops::paths::path_forms_bytes(&raw, None);
            f.on_disk = on_disk;
            return Ok(f);
        }
        let h = server.scans.get(scan_id)?;
        h.check_node(node)?;
        crate::compute::blocking(move || {
            let nodes = h.store.read();
            let mut f = sk_core::ops::paths::path_forms_bytes(&nodes.path_bytes(node), None);
            f.on_disk = crate::scans::on_disk(&nodes, node);
            f
        })
        .await
    }

    // ------------------------------------------------------------- adding

    pub async fn add(
        &self,
        server: &Arc<Server>,
        session: &Arc<Session>,
        p: BasketAddParams,
    ) -> RpcResult<BasketAddResult> {
        let mut scan_id = p.scan_id.clone();
        let mut nodes: Vec<i64> = p.nodes.iter().map(|&n| i64::from(n)).collect();
        let mut members: Option<Vec<i64>> = None;
        // the numbering `nodes` are in: the client's word for its ids, the frame's for a block
        let mut generation = p.generation;
        if let (Some(key), Some(view_id)) = (p.key, &p.view_id) {
            let host = server.views.get(session, view_id)?;
            let h = host.clone();
            let asked = p.generation;
            let found = crate::compute::blocking(move || {
                let v = h.view.lock();
                let frame = v.last.as_ref()?;
                if asked.is_some_and(|g| g != frame.generation) {
                    return Some(Err(stale_nodes())); // the key is a frame's of another numbering
                }
                let key = u32::try_from(key).ok()?;
                let row = frame.draw.row(key)?;
                let picked = match frame.draw.members.get(&key).filter(|g| !g.is_empty()) {
                    Some(group) => {
                        let parent = i64::from(v.store().read().parent(group[0]));
                        (
                            vec![parent],
                            Some(group.iter().map(|&m| i64::from(m)).collect::<Vec<_>>()),
                        )
                    }
                    None => (vec![i64::from(frame.draw.node[row])], None),
                };
                Some(Ok((picked, frame.generation)))
            })
            .await?;
            let Some(found) = found else {
                return Err(RpcError::invalid_params(tr!(text::NO_BLOCK)));
            };
            let ((n, m), g) = found?;
            nodes = n;
            members = m;
            generation = Some(g);
            scan_id = host.scan_id.clone();
        }
        let mut refused: Vec<Refused> = Vec::new();
        if server.scans.lookup(&scan_id).is_none()
            && server.compares.view_target(&scan_id).is_some()
        {
            // a compare view's rows: the same items in the tab's live tree (a group: its folder
            // and its members, each)
            let found = Self::live(server, &scan_id, &nodes, generation)?;
            refused.extend(found.refused);
            if let Some(m) = members.take() {
                let of_members = Self::live(server, &scan_id, &m, generation)?;
                if of_members.generation != found.generation {
                    return Err(stale_nodes());
                }
                refused.extend(of_members.refused);
                members = Some(of_members.nodes);
            }
            scan_id = found.scan_id;
            nodes = found.nodes;
            generation = found.generation;
        }
        let Some(handle) = server.scans.lookup(&scan_id) else {
            return Err(RpcError::new(
                ErrorCode::UnknownScan,
                format!("unknown scan: {scan_id}"),
            ));
        };
        let mut result = sk_core::ops::AddResult::default();
        if !nodes.is_empty() && members.as_ref().is_none_or(|m| !m.is_empty()) {
            let basket = self.basket.clone();
            let id = handle.id.clone();
            let plugin = crate::tools::plugin_of(session).unwrap_or("").to_owned();
            let plugins = server.clone();
            result = crate::compute::compute(move || {
                // the user may have taken it away since the call came
                if !plugin.is_empty()
                    && let Some(no) = crate::plugins::may_not_stage(&plugins, &plugin)
                {
                    let no = format!("the user has not allowed {}", no.as_str());
                    return Err(RpcError::invalid_request(no));
                }
                let r = handle.store.read();
                // renumbered since the ids were read: they name other items now
                if generation.is_some_and(|g| g != handle.store.generation()) {
                    return Err(stale_nodes());
                }
                basket
                    .add_for(&r, &id, &nodes, members.as_deref(), &plugin)
                    .map_err(|e| RpcError::invalid_params(e.to_string()))
            })
            .await??;
        }
        result.refused.splice(0..0, refused);
        let new_items = result.added.clone();
        if !p.during.is_empty() && !session.is_internal() {
            self.basket.chosen_during(&new_items, &p.during);
        }
        let out = self.added(server, result).await;
        self.check_locks(server, new_items);
        out
    }

    /// Rows of the comparison `compare_id`'s change tree (read in its numbering `generation`)
    /// → the same items in its tab's live tree.
    fn live(
        server: &Server,
        compare_id: &str,
        nodes: &[i64],
        generation: Option<u64>,
    ) -> RpcResult<Live> {
        let mut target = server
            .compares
            .lookup(compare_id)
            .map(|h| h.scan_id.clone())
            .unwrap_or_default();
        let found = match server.compares.live_nodes(compare_id, nodes, generation) {
            Some(r) => Some(r?),
            None => None,
        };
        let live_generation = found.as_ref().map(|f| f.generation);
        let (mut live, mut refused) = (Vec::new(), Vec::new());
        for (i, &n) in nodes.iter().enumerate() {
            match found.as_ref().and_then(|f| f.found[i]) {
                Some(node) => {
                    target = found.as_ref().unwrap().scan_id.clone();
                    live.push(i64::from(node));
                }
                None => {
                    let path = u32::try_from(n)
                        .ok()
                        .and_then(|n| server.compares.tree_node(compare_id, n as NodeId))
                        .and_then(|r| r.ok())
                        .map_or_else(|| n.to_string(), |r| r.path);
                    refused.push(Refused {
                        path,
                        reason: tr!(text::NOT_ON_DISK),
                    });
                }
            }
        }
        Ok(Live {
            scan_id: target,
            nodes: live,
            refused,
            generation: live_generation,
        })
    }

    async fn added(
        &self,
        server: &Arc<Server>,
        r: sk_core::ops::AddResult,
    ) -> RpcResult<BasketAddResult> {
        let state = self.broadcast(server).await?;
        Ok(BasketAddResult {
            state,
            added: r.added.len() as i64,
            merged: r.merged.len() as i64,
            absorbed: r.absorbed.len() as i64,
            refused: r
                .refused
                .iter()
                .map(|x| Refusal {
                    path: x.path.clone(),
                    reason: x.reason.clone(),
                })
                .collect(),
        })
    }

    pub async fn remove(&self, server: &Arc<Server>, ids: &[String]) -> RpcResult<BasketState> {
        self.basket.remove(ids);
        self.broadcast(server).await
    }

    pub async fn clear(&self, server: &Arc<Server>) -> RpcResult<BasketState> {
        self.basket.clear();
        self.broadcast(server).await
    }

    /// Who holds the items `ids` open (UI-W5-37), in the background; the drawer updates. Only
    /// the items just added are asked about: the others were when they came (asking about the
    /// whole basket after every add read every file of it again each time). Items added while a
    /// check runs are checked by it next.
    fn check_locks(&self, server: &Arc<Server>, ids: Vec<String>) {
        if ids.is_empty() {
            return;
        }
        self.lock_queue.lock().extend(ids);
        if self.locking.swap(true, Ordering::SeqCst) {
            return;
        }
        let srv = server.clone();
        server.rt.spawn(async move {
            let ops = &srv.ops;
            loop {
                let ids: Vec<String> = std::mem::take(&mut *ops.lock_queue.lock());
                if ids.is_empty() {
                    ops.locking.store(false, Ordering::SeqCst);
                    // asked for between the take and the store: this check takes it after all
                    if ops.lock_queue.lock().is_empty() || ops.locking.swap(true, Ordering::SeqCst)
                    {
                        break;
                    }
                    continue;
                }
                let paths: Vec<String> = ops
                    .basket
                    .targets(Some(&ids))
                    .into_iter()
                    .map(|t| t.path)
                    .collect();
                if paths.is_empty() {
                    continue;
                }
                let before = ops.basket.version();
                let basket = ops.basket.clone();
                let ok = tokio::task::spawn_blocking(move || {
                    let lockers = sk_core::ops::locks::find_lockers(&paths);
                    basket.set_lockers_for(&paths, &lockers);
                })
                .await;
                if ok.is_err() {
                    tracing::error!("checking basket locks failed");
                } else if ops.basket.version() != before {
                    let _ = ops.broadcast(&srv).await;
                }
            }
        });
    }

    // ------------------------------------------------------------- tree changes

    /// Files changed (monitor, or an operation of ours): sizes and missing items again.
    pub fn on_tree_changed(&self, server: &Arc<Server>, scan_id: &str) {
        if self.basket.is_empty() || !self.basket.items().iter().any(|i| i.scan_id == scan_id) {
            return;
        }
        *self.dirty_at.lock() = Some(Instant::now());
        if self.refreshing.swap(true, Ordering::SeqCst) {
            return;
        }
        let srv = server.clone();
        server.rt.spawn(async move {
            loop {
                let due = srv
                    .ops
                    .dirty_at
                    .lock()
                    .map_or(Instant::now(), |t| t + REFRESH_QUIET);
                let now = Instant::now();
                if due <= now {
                    break;
                }
                tokio::time::sleep(due - now).await;
            }
            srv.ops.refreshing.store(false, Ordering::SeqCst);
            if let Err(e) = srv.ops.refresh(&srv).await {
                tracing::error!("refreshing the basket failed: {e}");
            }
        });
    }

    /// Find every item again in its tree (no store reader held: `Basket::refresh` takes its own).
    async fn refresh(&self, server: &Arc<Server>) -> RpcResult<()> {
        let srv = server.clone();
        crate::compute::compute(move || {
            let mut store_of = Self::store_of(&srv);
            srv.ops.basket.refresh(&mut store_of);
        })
        .await?;
        self.broadcast(server).await?;
        Ok(())
    }

    // ------------------------------------------------------------- executing (W5-41…49)

    /// Start executing the items `p.ids` (None: the whole basket; a front end sends the ids it
    /// asked the user to confirm). One operation at a time: the busy check and the registration
    /// are one step under the list of runs, so two requests at once never both start.
    pub fn execute(
        &self,
        server: &Arc<Server>,
        session: &Arc<Session>,
        p: &BasketExecuteParams,
    ) -> RpcResult<OpTask> {
        let mut runs = self.runs.lock();
        if runs
            .iter()
            .any(|r| matches!(r.phase(), OpPhase::Waiting | OpPhase::Running))
        {
            return Err(RpcError::invalid_request(tr!(text::BUSY)));
        }
        let registering = self.hooks.lock().registering.clone();
        if let Some(f) = registering {
            f();
        }
        let targets = match &p.confirm {
            // exactly what the user confirmed, as it was then; nothing when it changed since
            Some(confirm) => {
                let shown: Vec<(String, u64)> = confirm
                    .iter()
                    .map(|c| (c.id.clone(), u64::try_from(c.rev).unwrap_or(u64::MAX)))
                    .collect();
                match self.basket.confirmed_targets(&shown) {
                    Ok(t) => t,
                    Err(changed) => {
                        tracing::info!(
                            "basket.execute: {} confirmed items changed since, nothing runs",
                            changed.len()
                        );
                        return Err(RpcError::new(ErrorCode::BasketChanged, tr!(text::CHANGED)));
                    }
                }
            }
            None => self.basket.targets(p.ids.as_deref()),
        };
        if targets.is_empty() {
            return Err(RpcError::invalid_request(tr!(text::NOTHING)));
        }
        let items: HashMap<String, BasketItem> = self
            .basket
            .items()
            .into_iter()
            .map(|i| (i.id.clone(), i))
            .collect();
        let mut alloc = HashMap::new();
        let mut scans = HashMap::new();
        for t in &targets {
            let Some(it) = items.get(&t.item) else {
                continue;
            };
            scans.insert(t.path.clone(), it.scan_id.clone());
            // a group frees its members' share; a single item its own freeable bytes
            let a = if it.members.is_empty() {
                it.alloc
            } else {
                it.alloc / it.members.len().max(1) as i64
            };
            alloc.insert(t.path.clone(), a);
        }
        let delete = p.mode == OpMode::Delete;
        let run = Arc::new(OpRun {
            id: format!("op-{}", self.ids.fetch_add(1, Ordering::SeqCst)),
            mode: p.mode,
            session: Arc::downgrade(session),
            total: targets.len() as i64,
            paths: targets.iter().map(|t| t.os_path.clone()).collect(),
            sizes: targets.iter().map(|t| (t.path.clone(), t.size)).collect(),
            longest: targets
                .iter()
                .filter_map(|t| t.longest.map(|l| (t.path.clone(), l)))
                .collect(),
            bytes: targets
                .iter()
                .filter_map(|t| t.bytes.map(|b| (t.path.clone(), b)))
                .collect(),
            alloc,
            scans,
            roots: targets
                .iter()
                .filter(|t| !t.root.is_empty())
                .map(|t| (t.path.clone(), t.root.clone()))
                .collect(),
            printable: targets
                .iter()
                .map(|t| (t.path.clone(), sk_core::ops::printable_path(&t.os_path)))
                .collect(),
            targets,
            st: Mutex::new(RunState {
                done: 0,
                current: String::new(),
                phase: if delete {
                    OpPhase::Waiting
                } else {
                    OpPhase::Running
                },
                results: Vec::new(),
                freed: 0,
                left: Vec::new(),
                refs: Vec::new(),
                trashed_as: HashMap::new(),
                last_emit: None,
            }),
            cancel: AtomicBool::new(false),
            called_off: AtomicBool::new(false),
            wake: tokio::sync::Notify::new(),
        });
        runs.push(run.clone());
        while runs.len() > KEEP_TASKS {
            runs.remove(0);
        }
        drop(runs);
        tracing::info!(
            "file operation {}: {} {} items",
            run.id,
            p.mode.as_str(),
            run.total
        );
        let delay = self.delete_delay();
        let (srv, r) = (server.clone(), run.clone());
        server
            .rt
            .spawn(async move { srv.ops.run_op(&srv, r, delay).await });
        Ok(OpTask {
            task_id: run.id.clone(),
            mode: run.mode,
            total: run.total,
            delay_s: if delete { delay.as_secs_f64() } else { 0.0 },
        })
    }

    async fn run_op(&self, server: &Arc<Server>, run: Arc<OpRun>, delay: Duration) {
        if run.mode == OpMode::Delete {
            run.emit(true);
            let woken = run.wake.notified();
            tokio::pin!(woken);
            if !run.called_off.load(Ordering::SeqCst) {
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = &mut woken => {}
                }
            }
            if run.called_off.load(Ordering::SeqCst) {
                run.st.lock().phase = OpPhase::Undone; // called off in the undo window: nothing touched
                run.emit(true);
                return;
            }
            run.st.lock().phase = OpPhase::Running;
        }
        run.emit(true);
        let r = run.clone();
        let hook = self.hooks.lock().progress.clone();
        let results = tokio::task::spawn_blocking(move || {
            let mut progress = |done: usize, _total: usize, res: &OpResult| {
                {
                    let mut st = r.st.lock();
                    st.done = done as i64;
                    st.current = res.path.clone();
                }
                r.emit(false);
                if let Some(f) = &hook {
                    f(&r.id, done);
                }
            };
            let cancel = || r.cancel.load(Ordering::SeqCst);
            let opts = OpOptions {
                progress: Some(&mut progress),
                cancel: Some(&cancel),
                sizes: (r.mode == OpMode::Trash).then_some(&r.sizes),
                longest: (r.mode == OpMode::Trash).then_some(&r.longest),
                bytes: (r.mode == OpMode::Trash).then_some(&r.bytes),
                roots: Some(&r.roots),
                ..OpOptions::default()
            };
            if r.mode == OpMode::Trash {
                sk_core::ops::move_to_trash(&r.paths, opts)
            } else {
                sk_core::ops::delete_permanently(&r.paths, opts)
            }
        })
        .await;
        match results {
            Ok(results) => {
                // matched by target: two targets can show the same path
                let left = self.basket.apply_results(run.targets.iter().zip(&results));
                let ok = results.iter().filter(|r| r.ok).count();
                let failed: Vec<&OpResult> = results
                    .iter()
                    .filter(|r| !r.ok && r.code != OpCode::Cancelled)
                    .collect();
                for f in failed.iter().take(20) {
                    tracing::warn!("{}: {} ({})", f.path, f.message, f.code.as_str());
                }
                let mut st = run.st.lock();
                st.done = results
                    .iter()
                    .filter(|r| r.code != OpCode::Cancelled)
                    .count() as i64;
                st.freed = results
                    .iter()
                    .filter(|r| r.ok)
                    .map(|r| run.alloc.get(&r.path).copied().unwrap_or(0))
                    .sum();
                st.refs = results
                    .iter()
                    .filter(|r| r.ok && !r.trash_ref.is_empty())
                    .map(|r| r.trash_ref.clone())
                    .collect();
                st.trashed_as = results
                    .iter()
                    .filter(|r| r.ok && !r.trash_ref.is_empty())
                    .map(|r| (r.trash_ref.clone(), r.path.clone()))
                    .collect();
                st.left = left;
                st.phase = if run.cancel.load(Ordering::SeqCst) {
                    OpPhase::Cancelled
                } else {
                    OpPhase::Done
                };
                tracing::info!(
                    "file operation {}: {ok} ok, {} failed, {} freed",
                    run.id,
                    failed.len(),
                    sk_core::fmt::size(st.freed as f64)
                );
                st.results = results;
            }
            Err(e) => {
                tracing::error!("file operation {} failed: {e}", run.id);
                run.st.lock().phase = OpPhase::Done;
            }
        }
        run.emit(true);
        // every item's folder, not only those done: a deletion that failed or was cancelled partway
        // may have removed part of it (listing one level again where nothing changed costs little)
        let touched: Vec<String> = run
            .st
            .lock()
            .results
            .iter()
            .map(|r| r.path.clone())
            .collect();
        self.after(server, &run, &touched);
        let _ = self.broadcast(server).await;
    }

    /// The tree follows what changed: the folders that held the items are listed again, one level
    /// each, at once (live monitoring on or off).
    fn after(&self, server: &Arc<Server>, run: &OpRun, paths: &[String]) {
        let mut by_scan: HashMap<&str, HashSet<String>> = HashMap::new();
        for p in paths {
            if let Some(scan) = run.scans.get(p) {
                let trimmed = p.trim_end_matches(['\\', '/']);
                let parent = Path::new(trimmed)
                    .parent()
                    .map(|x| x.to_string_lossy().into_owned())
                    .filter(|x| !x.is_empty())
                    .unwrap_or_else(|| p.clone());
                by_scan.entry(scan.as_str()).or_default().insert(parent);
            }
        }
        for (scan_id, parents) in by_scan {
            let Some(h) = server.scans.lookup(scan_id) else {
                continue;
            };
            if h.running() {
                continue; // the scan's own monitor takes changes in once it is done
            }
            // the folders that held what went away, one level each, now: also with live
            // monitoring on, whose watchers may see it late (a deletion of many files is a
            // storm, and a storm's subtree waits for a quiet moment a system drive never has)
            let mut parents: Vec<String> = parents.into_iter().collect();
            parents.sort();
            let folders: Vec<std::path::PathBuf> = {
                let nodes = h.store.read();
                parents
                    .iter()
                    .filter(|p| nodes.find_path(Path::new(p.as_str())).is_some())
                    .map(std::path::PathBuf::from)
                    .collect()
            };
            if let Err(e) = server.monitors.relist(server, &h, &folders) {
                tracing::warn!("re-reading folders after a file operation: {}", e.message);
            }
        }
    }

    fn get(&self, task_id: &str) -> RpcResult<Arc<OpRun>> {
        self.run(task_id)
            .ok_or_else(|| RpcError::invalid_params(tr!(text::UNKNOWN_TASK, id = task_id)))
    }

    pub fn cancel(&self, task_id: &str) -> RpcResult<()> {
        let run = self.get(task_id)?;
        match run.phase() {
            OpPhase::Waiting => {
                run.called_off.store(true, Ordering::SeqCst);
                run.wake.notify_waiters();
                run.wake.notify_one();
            }
            OpPhase::Running => run.cancel.store(true, Ordering::SeqCst),
            _ => {}
        }
        Ok(())
    }

    /// Call off a deletion still waiting, or put what went to the trash back, also from a move
    /// to the trash that was stopped (UI-W5-44).
    pub async fn undo(&self, server: &Arc<Server>, task_id: &str) -> RpcResult<()> {
        let run = self.get(task_id)?;
        let refs = {
            let mut st = run.st.lock();
            match st.phase {
                OpPhase::Waiting => {
                    drop(st);
                    return self.cancel(task_id);
                }
                OpPhase::Done | OpPhase::Cancelled if !st.refs.is_empty() => {
                    std::mem::take(&mut st.refs)
                }
                _ => return Ok(()),
            }
        };
        let asked = refs.clone();
        let results = tokio::task::spawn_blocking(move || sk_core::ops::restore(&refs))
            .await
            .map_err(rpc_internal)?;
        let trashed_as = std::mem::take(&mut run.st.lock().trashed_as);
        for r in results.iter().filter(|r| !r.ok) {
            tracing::warn!("restoring {}: {} ({})", r.path, r.message, r.code.as_str());
        }
        // each restored item under both spellings: as restored and as it was trashed
        let restored: HashSet<String> = results
            .iter()
            .zip(&asked)
            .filter(|(r, _)| r.ok)
            .flat_map(|(r, at)| [Some(r.path.clone()), trashed_as.get(at).cloned()])
            .flatten()
            .collect();
        let back: Vec<BasketItem> = run
            .st
            .lock()
            .left
            .iter()
            .filter(|it| {
                restored.contains(&it.path) || it.members.iter().any(|m| restored.contains(m))
            })
            .cloned()
            .collect();
        self.basket.reinstate(&back);
        {
            let mut st = run.st.lock();
            st.phase = OpPhase::Undone;
            st.results = results;
        }
        run.emit(true);
        let mut paths: Vec<String> = restored.into_iter().collect();
        paths.sort();
        self.after(server, &run, &paths);
        self.refresh(server).await
    }
}
