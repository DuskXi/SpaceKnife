//! Live change monitoring of an open scan: the change pipeline (port of the core of
//! `server/monitors.py`'s `ScanMonitor`; docs/monitor.md §5).
//!
//! A platform watcher per scan root reports where something changed; batches are coalesced
//! (`coalesce` of quiet, at most [`MAX_WAIT`]), then
//!
//! - a file whose size or times changed is updated in place ([`mutate::update_stats`]); on Windows
//!   volumes whose events have no numbers (ReFS, network shares) the file is asked, or its folder
//!   listed again when many of its files changed ([`ASK_FILES`]);
//! - a folder whose entries changed is listed again — one level, with the scan's own lister — and
//!   folded in by [`mutate::relist`] (deepest folders first); new folders are scanned;
//! - a lost batch (`overflow`) is replayed from the NTFS change journal when the elevated helper
//!   can read it ([`UsnSource`]), else it (or an event storm) marks a subtree dirty, listed again
//!   folder by folder once [`QUIET_RESCAN`] passed without events, or at the latest
//!   [`MonitorOptions::dirty_max_wait`] after it was marked (a system drive is never quiet; each
//!   listing without a quiet moment doubles the next wait, up to [`DIRTY_BACKOFF_MAX`], so a drive
//!   that stays busy is not read again and again);
//! - what is asked for is done at the next turn, quiet or not: a subtree to list again (F5,
//!   [`MonitorHandle::rescan`]) and a folder whose entries an operation of ours changed
//!   ([`MonitorHandle::relist`]: one level, never folded into a storm's subtree).
//!
//! Changes run under the store's [`sk_store::Writer`]; [`MonitorHooks`] lets the views remap
//! their node ids (while the writer is held) and flash what changed (after). While a hard scan
//! still runs, folders with children waiting in its queue are deferred; while an MFT scan reads,
//! everything waits for its tree (in a scan of several drives, what changes on the drive read).
//!
//! Per-folder watchers (inotify, polling) get the scan's folders in ticks ([`ScanMonitor::feed`]),
//! once the scan has listed them and only those it could list, with the mtime the scan recorded
//! for each (not on Windows): a folder that changed between its listing and its watch is reported
//! then (`dir`), so the time before a folder's watch is placed is covered too. Changes inside a
//! folder the scan could not list (`ACCESS_DENIED`) do not open it; a rescan that lists it clears
//! the flag and hands it to the watchers.
//!
//! [`ScanMonitor`] is synchronous: the server runs [`ScanMonitor::run`] on a thread of its own
//! (or calls [`ScanMonitor::process`] itself).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime};

use sk_native::hardscan::{self, Prior, Ref, RootOptions, SliceOptions, SliceResult, Task};
use sk_protocol::scan::{MonitorState, MonitorStatus};
use sk_store::lookup::PathIndex;
use sk_store::{Flags, Kind, NodeId, Nodes, Store, mutate};

use super::poll::PollWatcher;
use super::{Change, ChangeKind, LockExt, Sink, WatchState, Watcher, create_watcher, unpoison};
use crate::scan::{
    IoGate, RootInfo, entry_batch, fold_slice, maybe_linked, path_inside, settle_links,
};
use crate::volume;

/// A steady stream of events is still applied this often.
pub const MAX_WAIT: Duration = Duration::from_secs(1);
/// More folders to list again in one batch: rescan their common subtree instead.
pub const STORM_FOLDERS: usize = 2000;
pub const STORM_EVENTS: usize = 20_000;
/// Dirty subtrees wait for this long without events.
pub const QUIET_RESCAN: Duration = Duration::from_secs(2);
/// [`MonitorOptions::dirty_max_wait`] by default.
pub const DIRTY_MAX_WAIT: Duration = Duration::from_secs(10);
/// The longest wait for a dirty subtree on a volume that stays busy: each listing without a
/// quiet moment doubles the next wait (from `dirty_max_wait`) up to this, until a quiet moment.
pub const DIRTY_BACKOFF_MAX: Duration = Duration::from_secs(300);
/// Folders listed per round of a subtree rescan.
pub const LIST_BATCH: usize = 64;
/// Changed files whose events have no numbers are asked, up to this many of a folder: listing it
/// tells the same, but reads every entry and moves the folder's rows to new ids ...
pub const ASK_FILES: usize = 16;
/// ... and more of them while they are at most one in this many of its entries: opening a file
/// costs a few times what a listing takes for an entry, over a network many times.
pub const ASK_SHARE: usize = 64;
/// Asked in up to this many threads, each with at least [`ASK_EACH`] files.
const ASK_THREADS: usize = 8;
const ASK_EACH: usize = 8;
pub const FREE_REFRESH: Duration = Duration::from_secs(1);
/// Checkpoints of the USN journal move on this often.
pub const USN_PERIOD: Duration = Duration::from_secs(30);
/// More records to replay than this: list the subtree again instead.
pub const USN_MAX_ROWS: usize = 1_000_000;
/// An NTFS file reference's record number.
pub const REF_MASK: u64 = (1 << 48) - 1;
/// While a scan runs: hand new folders to the watchers this often.
pub const SCAN_TICK: Duration = Duration::from_millis(250);

/// What the journal says since a checkpoint.
#[derive(Clone, Debug, Default)]
pub struct UsnRead {
    /// parent file references of every record (NTFS references: record number in the low 48 bits)
    pub parent_frn: Vec<u64>,
    /// more records than asked for: not usable
    pub truncated: bool,
}

/// The NTFS change journal, read through the elevated helper ([`crate::helper::SharedHelper`]
/// implements it: only a helper that already runs elevated is asked, never one started for it).
pub trait UsnSource: Send + Sync {
    /// `(journal_id, next_usn)` of a local NTFS volume `X:`.
    fn query(&self, volume: &str) -> Result<(u64, u64), String>;
    /// Records from the checkpoint `(journal_id, start_usn)` to the journal's end.
    fn read(
        &self,
        volume: &str,
        start_usn: u64,
        journal_id: u64,
        max_rows: usize,
    ) -> Result<UsnRead, String>;
}

impl UsnSource for crate::helper::SharedHelper {
    fn query(&self, volume: &str) -> Result<(u64, u64), String> {
        let c = self
            .current()
            .filter(|c| c.elevated())
            .ok_or("no elevated helper")?;
        let j = c.query_usn(volume).map_err(|e| e.to_string())?;
        let get = |k: &str| {
            j.get(k)
                .and_then(|v| v.as_u64().or_else(|| v.as_i64().map(|i| i.max(0) as u64)))
        };
        Ok((
            get("journal_id").ok_or("no journal_id")?,
            get("next_usn").ok_or("no next_usn")?,
        ))
    }

    fn read(
        &self,
        volume: &str,
        start_usn: u64,
        journal_id: u64,
        max_rows: usize,
    ) -> Result<UsnRead, String> {
        let c = self
            .current()
            .filter(|c| c.elevated())
            .ok_or("no elevated helper")?;
        let t = c
            .read_usn(
                volume,
                start_usn as i64,
                journal_id,
                max_rows as u64,
                1.0,
                None,
            )
            .map_err(|e| e.to_string())?;
        Ok(UsnRead {
            parent_frn: t.rows.parent_frn,
            truncated: t.truncated,
        })
    }
}

/// What the pipeline tells the rest of the backend (views, the scan's status, the log).
pub trait MonitorHooks {
    /// A hard scan still appends to the store (folders waiting in its queue are not relisted).
    fn scan_running(&self) -> bool {
        false
    }
    /// An MFT read is under way: its tree replaces the store at the end, so changes wait.
    fn mft_running(&self) -> bool {
        false
    }
    /// Of a scan of several roots, those (their places) whose tree is read elsewhere and comes in
    /// at once ([`crate::scan::Scanner::take_root`]): changes in them wait for it.
    fn roots_read_elsewhere(&self) -> Vec<usize> {
        Vec::new()
    }
    /// Rows moved: called with the writer held (`nodes` is its view); views remap their ids.
    /// Never take the store's read or write guard in here.
    fn remapped(&mut self, _nodes: &Nodes, _remap: &IdRemap) {}
    /// The store was compacted and adopted: every id is new (`remap[old]` = new id or -1).
    /// Called with the writer held.
    fn compacted(&mut self, _nodes: &Nodes, _remap: &[i32]) {}
    /// Changes were applied: node → change of allocation (new ids), for the views to flash. Also
    /// after every change of ids ([`MonitorHooks::remapped`], [`MonitorHooks::compacted`]), with
    /// an empty map when no size changed: what is on screen still names the old ones.
    fn applied(&mut self, _flashes: &HashMap<NodeId, i64>) {}
    /// A level of a subtree that is listed again is through, there is more below it, and of a whole
    /// drive that takes minutes. A view that shows what has moved ([`MonitorHooks::remapped`]) has no
    /// picture now and needs another; the others keep theirs, their sizes come at the end ([`applied`]).
    ///
    /// [`applied`]: MonitorHooks::applied
    fn level_listed(&mut self) {}
    /// A root's volume was read again and its free or used space changed.
    fn volumes_changed(&mut self, _roots: &[RootInfo]) {}
    /// A line for the log panel (events topic "monitor").
    fn message(&mut self, _text: String) {}
}

/// No hooks (tests, a monitor without views).
pub struct NoHooks;
impl MonitorHooks for NoHooks {}

/// Old ids to new ones over the relists of one batch. One table for all of them: a level of a drive has
/// hundreds of thousands of folders, and every one of them is asked for while the store is held (a
/// table for each folder made that the square of their number: 40 000 kept everybody out for 4 s).
#[derive(Clone, Debug, Default)]
pub struct IdRemap {
    now: HashMap<NodeId, NodeId>,
}

impl IdRemap {
    fn add(&mut self, old: &[NodeId], new: &[NodeId]) {
        self.now
            .extend(old.iter().copied().zip(new.iter().copied()));
    }

    pub fn is_empty(&self) -> bool {
        self.now.is_empty()
    }

    /// The id `id` has now; None when it left the tree.
    pub fn map(&self, nodes: &Nodes, id: NodeId) -> Option<NodeId> {
        let mut out = id;
        // (a row that moved is always at the end of the store: this ends)
        while let Some(&new) = self.now.get(&out) {
            out = new;
        }
        ((out as usize) < nodes.len() && !nodes.flags(out).intersects(Flags::GONE)).then_some(out)
    }
}

/// How a [`ScanMonitor`] works.
#[derive(Clone)]
pub struct MonitorOptions {
    /// Start platform watchers (false: only rescans asked for; live monitoring is off).
    pub watch: bool,
    /// Quiet time before a batch is applied (setting `scan.coalesce_ms`).
    pub coalesce: Duration,
    /// Polling watchers: seconds between rounds and folders per second.
    pub poll_interval: f64,
    pub poll_rate: u32,
    /// The tree came from a hard scan: file sizes from events follow its allocation rule.
    pub hard_rule: bool,
    /// Hard links count once ([`crate::scan::Scanner::links_once`]).
    pub links_once: bool,
    /// The disk-load limit of each root's disk, in the order of the roots (empty: no limit), asked
    /// before each listing batch while the scan runs.
    pub gates: Vec<Option<Arc<dyn IoGate>>>,
    /// The change journal (Windows, elevated helper running).
    pub usn: Option<Arc<dyn UsnSource>>,
    /// When the scan started (its first listing; None: when the monitor is made). Per-folder
    /// watchers check each folder they are handed against the mtime the scan recorded, and take
    /// a change at or after this time as one the listing may have missed
    /// ([`super::poll::listed_changed`]).
    pub listed_after: Option<SystemTime>,
    /// The longest a subtree marked dirty waits for a quiet moment ([`QUIET_RESCAN`] without
    /// events) before it is listed again anyway: on a volume where something always changes (a
    /// system drive) it would otherwise wait for good, and what was deleted would stay in the
    /// tree.
    pub dirty_max_wait: Duration,
}

impl Default for MonitorOptions {
    fn default() -> Self {
        MonitorOptions {
            watch: true,
            coalesce: Duration::from_millis(150),
            poll_interval: 30.0,
            poll_rate: 2000,
            hard_rule: true,
            links_once: true,
            gates: Vec::new(),
            usn: None,
            listed_after: None,
            dirty_max_wait: DIRTY_MAX_WAIT,
        }
    }
}

struct Inbox {
    queue: Mutex<Vec<Change>>,
    rescans: Mutex<Vec<PathBuf>>,
    relists: Mutex<Vec<PathBuf>>,
    cv: Condvar,
    woken: Mutex<bool>,
}

/// Controls a [`ScanMonitor`] whose loop runs on another thread.
#[derive(Clone)]
pub struct MonitorHandle {
    inbox: Arc<Inbox>,
    stop: Arc<AtomicBool>,
    reading: Arc<AtomicBool>,
}

impl MonitorHandle {
    /// Ends [`ScanMonitor::run`] (the watchers stop when the monitor is dropped or stopped).
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.inbox.wake();
    }

    /// Look at the tree now (a scan just finished: its last folders still need watches).
    pub fn kick(&self) {
        self.inbox.wake();
    }

    /// List `path` and everything below it again, right away (F5 「重新扫描当前视图」).
    pub fn rescan(&self, path: &Path) {
        self.inbox.rescans.locked().push(path.to_path_buf());
        self.inbox.wake();
    }

    /// List the folder `path` again, one level, right away: an operation of ours changed its
    /// entries (a deletion from the basket). Watchers may report the same change, maybe in a
    /// storm that only marks a subtree dirty; this is done at the next turn either way.
    pub fn relist(&self, path: &Path) {
        self.inbox.relists.locked().push(path.to_path_buf());
        self.inbox.wake();
    }

    /// Hand changes in as a watcher would.
    pub fn push(&self, changes: Vec<Change>) {
        self.inbox.queue.locked().extend(changes);
        self.inbox.wake();
    }

    /// Waits until something arrives (or [`MonitorHandle::stop`]) or `timeout` passes (None:
    /// until woken); true when woken. Lets a caller drive [`ScanMonitor::step`] itself, as
    /// [`ScanMonitor::run`] does, without holding the monitor while it waits (the server keeps
    /// the monitor behind a lock so that its status can be read meanwhile).
    pub fn wait(&self, timeout: Option<Duration>) -> bool {
        self.inbox.wait(timeout)
    }

    /// [`MonitorHandle::stop`] was called (or the monitor stopped).
    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// A subtree is being listed again now (F5, or too many changes at once): of a whole drive that
    /// takes minutes.
    pub fn reading(&self) -> bool {
        self.reading.load(Ordering::SeqCst)
    }
}

impl Inbox {
    fn wake(&self) {
        *self.woken.locked() = true;
        self.cv.notify_all();
    }

    /// Waits until woken or `timeout` (None: until woken); true when woken.
    fn wait(&self, timeout: Option<Duration>) -> bool {
        let g = self.woken.locked();
        let mut g = match timeout {
            Some(t) => unpoison(self.cv.wait_timeout_while(g, t, |w| !*w)).0,
            None => unpoison(self.cv.wait_while(g, |w| !*w)),
        };
        std::mem::replace(&mut *g, false)
    }
}

/// Live change monitoring of one scan (see the module docs).
pub struct ScanMonitor {
    store: Store,
    roots: Vec<RootInfo>,
    root_opts: Arc<Vec<RootOptions>>,
    opts: MonitorOptions,
    index: PathIndex,
    watchers: Vec<(PathBuf, Box<dyn Watcher>)>,
    inbox: Arc<Inbox>,
    stop: Arc<AtomicBool>,
    /// see [`MonitorHandle::reading`]
    reading: Arc<AtomicBool>,
    /// folders whose children still wait in the scan's queue
    deferred: HashSet<PathBuf>,
    /// subtrees to list again once quiet (or overdue: `dirty_at`)
    trees: HashSet<PathBuf>,
    /// when the oldest of `trees` was marked
    dirty_at: Option<Instant>,
    /// how long `trees` wait without a quiet moment: `dirty_max_wait`, doubled after each listing
    /// without one (up to [`DIRTY_BACKOFF_MAX`])
    forced_wait: Duration,
    /// subtrees asked to be listed again: done at the next turn (once a running scan is done)
    asked: HashSet<PathBuf>,
    /// folders asked to be listed again, one level: done at the next turn
    relists: HashSet<PathBuf>,
    /// files that gained or lost a name (`ino_key`s): which name counts is settled at the end of
    /// the turn (once a running scan is done: it counts the names it meets by itself)
    linked: Vec<u64>,
    pub events: i64,
    pub changes: i64,
    pub overflows: i64,
    pub last_apply_ms: f64,
    last_event: Option<Instant>,
    /// rows below this were handed to the watchers (or wait in `waiting`)
    fed: usize,
    /// folders of those rows the scan has yet to list (PENDING): handed over once listed
    waiting: Vec<NodeId>,
    /// the scan listed nothing before this (wall clock, ns since the Unix epoch)
    listed_after: i64,
    free_at: Option<Instant>,
    free_due: bool,
    failed: String,
    /// per volume: (journal id, safe checkpoint, newer checkpoint)
    usn: HashMap<String, (u64, u64, u64)>,
    usn_at: Option<Instant>,
    ino: Option<(usize, Vec<u64>, Vec<NodeId>)>,
}

fn bytes(p: &Path) -> &[u8] {
    p.as_os_str().as_encoded_bytes()
}

fn parent_dir(p: &Path) -> PathBuf {
    p.parent()
        .map_or_else(|| p.to_path_buf(), Path::to_path_buf)
}

/// The common folder of `paths` per drive / file system root.
pub fn common_roots(paths: &HashSet<PathBuf>) -> HashSet<PathBuf> {
    let mut groups: HashMap<std::ffi::OsString, Vec<&PathBuf>> = HashMap::new();
    for p in paths {
        let key = p
            .components()
            .next()
            .map_or_else(Default::default, |c| c.as_os_str().to_os_string());
        groups.entry(key).or_default().push(p);
    }
    let mut out = HashSet::new();
    for qs in groups.values() {
        let mut common: PathBuf = qs[0].clone();
        for q in &qs[1..] {
            while !q.starts_with(&common) {
                if !common.pop() {
                    break;
                }
            }
        }
        if common.as_os_str().is_empty() {
            out.extend(qs.iter().map(|q| (*q).clone()));
        } else {
            out.insert(common);
        }
    }
    out
}

/// The file system whose listing gives a root's file allocations (`"NTFS"`, `"ReFS"`, `"Btrfs"`;
/// `""`: the allocation is estimated from the size): Windows hard scans take the listing's
/// AllocationSize on local NTFS, ReFS and WinBtrfs (8088352).
/// Set per volume by [`crate::scan::winopts::listed_alloc`]; relists reuse the scan's roots.
fn listed_alloc(opts: &RootOptions) -> &'static str {
    opts.listed_alloc.as_str()
}

/// The allocation a hard scan would record for a file whose event says `size` / `alloc`; None
/// where the scan would ask the file itself (its folder is listed again then).
///
/// A cloud placeholder occupies nothing. Under the listing rule ([`listed_alloc`]) the event's
/// own AllocatedLength is the listing's (the Windows watcher already gave data kept in the file's
/// record no cluster and left compressed and sparse files to a relist), except on NTFS for a file
/// that is not empty yet lists no cluster (WOF-compressed: the scan asks it). Otherwise the
/// allocation is estimated from the size: files up to `resident_max` live in the MFT record, the
/// rest round up to whole clusters.
pub fn hard_alloc(size: i64, alloc: i64, cloud: bool, opts: &RootOptions) -> Option<i64> {
    if cloud {
        return Some(0);
    }
    match listed_alloc(opts) {
        "" => {}
        "NTFS" if alloc == 0 && size > 0 => return None,
        _ => return Some(alloc),
    }
    if size <= opts.resident_max {
        return Some(0);
    }
    let cluster = if opts.cluster_size > 0 {
        opts.cluster_size
    } else {
        4096
    };
    Some((size + cluster - 1) / cluster * cluster)
}

#[cfg(windows)]
use super::win::ask_file;
/// Elsewhere the events that need it don't exist ([`ScanMonitor::process`]).
#[cfg(not(windows))]
fn ask_file(_path: &Path, _cluster: i64) -> Option<Change> {
    None
}

/// Names of a one-folder listing no path stands for alone: held more than once, or with a
/// separator in them.
fn unnamed(res: &SliceResult) -> HashSet<Vec<u8>> {
    let mut seen = HashSet::new();
    let mut out = HashSet::new();
    for name in res.entries.names() {
        let sep = name
            .iter()
            .any(|&b| b == b'/' || (cfg!(windows) && b == b'\\'));
        if !seen.insert(name.to_vec()) || sep {
            out.insert(name.to_vec());
        }
    }
    out
}

impl ScanMonitor {
    pub fn new(
        store: Store,
        roots: Vec<RootInfo>,
        root_opts: Arc<Vec<RootOptions>>,
        opts: MonitorOptions,
    ) -> ScanMonitor {
        let now = SystemTime::now();
        let began = opts.listed_after.map_or(now, |t| t.min(now));
        let listed_after = began
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos().min(i64::MAX as u128) as i64);
        let forced_wait = opts.dirty_max_wait;
        ScanMonitor {
            store,
            roots,
            root_opts,
            opts,
            index: PathIndex::new(),
            watchers: Vec::new(),
            inbox: Arc::new(Inbox {
                queue: Mutex::new(Vec::new()),
                rescans: Mutex::new(Vec::new()),
                relists: Mutex::new(Vec::new()),
                cv: Condvar::new(),
                woken: Mutex::new(false),
            }),
            stop: Arc::new(AtomicBool::new(false)),
            reading: Arc::new(AtomicBool::new(false)),
            deferred: HashSet::new(),
            trees: HashSet::new(),
            dirty_at: None,
            forced_wait,
            asked: HashSet::new(),
            relists: HashSet::new(),
            linked: Vec::new(),
            events: 0,
            changes: 0,
            overflows: 0,
            last_apply_ms: 0.0,
            last_event: None,
            fed: 0,
            waiting: Vec::new(),
            listed_after,
            free_at: None,
            free_due: false,
            failed: String::new(),
            usn: HashMap::new(),
            usn_at: None,
            ino: None,
        }
    }

    pub fn roots(&self) -> &[RootInfo] {
        &self.roots
    }

    /// What watchers deliver into (called from their threads).
    pub fn sink(&self) -> Sink {
        let inbox = self.inbox.clone();
        Arc::new(move |batch: Vec<Change>| {
            inbox.queue.locked().extend(batch);
            inbox.wake();
        })
    }

    /// Start a watcher per root (polling when the platform's cannot watch). Network volumes and
    /// WSL's 9P drives are polled on POSIX: the kernel never hears of other machines' changes.
    pub fn start(&mut self) {
        let (interval, rate) = (self.opts.poll_interval, self.opts.poll_rate);
        self.start_with(&mut |root: &RootInfo| -> Box<dyn Watcher> {
            let remote = root
                .volume
                .as_ref()
                .is_some_and(|v| v.is_remote || !v.note.is_empty());
            if !cfg!(windows) && remote {
                Box::new(PollWatcher::new(&root.path, interval, rate))
            } else {
                create_watcher(&root.path, interval, rate)
            }
        });
    }

    /// [`ScanMonitor::start`] with the watcher of each root made by `make` (tests; a setting that
    /// forces polling). A watcher that fails to start is replaced by polling, as there.
    pub fn start_with(&mut self, make: &mut dyn FnMut(&RootInfo) -> Box<dyn Watcher>) {
        if !self.opts.watch {
            return;
        }
        for root in self.roots.clone() {
            let first = make(&root);
            if let Some(w) = self.start_watcher(&root.path, first) {
                self.watchers.push((root.path.clone(), w));
            }
        }
        self.kick();
    }

    fn start_watcher(
        &mut self,
        path: &Path,
        watcher: Box<dyn Watcher>,
    ) -> Option<Box<dyn Watcher>> {
        let poll = || {
            Box::new(PollWatcher::new(
                path,
                self.opts.poll_interval,
                self.opts.poll_rate,
            )) as Box<dyn Watcher>
        };
        if let Err(e) = watcher.start(self.sink()) {
            tracing::warn!(
                "cannot watch {} with {}: {e}",
                path.display(),
                watcher.name()
            );
            if watcher.name() == "poll" {
                self.failed = crate::tr!(
                    "无法监视 {path}：{error}",
                    path = path.display().to_string(),
                    error = e.to_string()
                );
                return None;
            }
            return self.start_watcher(path, poll());
        }
        if watcher.name() != "poll" {
            // the first read is issued on the watcher's thread: give it a moment
            for _ in 0..10 {
                match watcher.status().state {
                    WatchState::Starting => std::thread::sleep(Duration::from_millis(50)),
                    WatchState::Failed => {
                        watcher.stop();
                        return self.start_watcher(path, poll());
                    }
                    _ => break,
                }
            }
        }
        Some(watcher)
    }

    /// Look at the tree now (a scan just finished: its last folders still need watches).
    pub fn kick(&self) {
        self.inbox.wake();
    }

    /// List `path` and everything below it again, right away (F5 「重新扫描当前视图」).
    pub fn rescan(&mut self, path: &Path) {
        self.asked.insert(path.to_path_buf());
        self.kick();
    }

    /// Every folder of the tree was handed to the watchers (all but those the scan has yet to
    /// list: a stopped scan's queue).
    pub fn fed(&self) -> bool {
        self.fed >= self.store.len() && !self.waiting_listed()
    }

    /// Some folder held back while it waited to be listed has been listed (or found unreadable)
    /// since.
    fn waiting_listed(&self) -> bool {
        if self.waiting.is_empty() {
            return false;
        }
        let r = self.store.read();
        let n = r.len();
        self.waiting
            .iter()
            .any(|&i| (i as usize) < n && !r.flags(i).intersects(Flags::PENDING))
    }

    /// The whole tree was replaced (an MFT scan finished): every id is new.
    pub fn rebuilt(&mut self) {
        self.index.forget();
        self.fed = 0;
        self.waiting.clear();
        self.linked.clear();
        self.ino = None;
    }

    /// A handle for other threads (stop, kick, rescan, push changes).
    pub fn handle(&self) -> MonitorHandle {
        MonitorHandle {
            inbox: self.inbox.clone(),
            stop: self.stop.clone(),
            reading: self.reading.clone(),
        }
    }

    /// Stops the watchers (and a running loop).
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.kick();
        for (_, w) in self.watchers.drain(..) {
            w.stop();
        }
    }

    // ------------------------------------------------------------- status

    pub fn status(&self) -> MonitorStatus {
        let states: Vec<_> = self
            .watchers
            .iter()
            .map(|(_, w)| (w.name(), w.status()))
            .collect();
        let (state, detail) = if !self.failed.is_empty() && states.is_empty() {
            (MonitorState::Failed, self.failed.clone())
        } else if let Some((_, s)) = states.iter().find(|(_, s)| s.state == WatchState::Failed) {
            (MonitorState::Failed, s.detail.clone())
        } else if !self.failed.is_empty()
            || states.iter().any(|(_, s)| s.state == WatchState::Degraded)
        {
            let d = if self.failed.is_empty() {
                states
                    .iter()
                    .find(|(_, s)| s.state == WatchState::Degraded)
                    .map(|(_, s)| s.detail.clone())
                    .unwrap_or_default()
            } else {
                self.failed.clone()
            };
            (MonitorState::Degraded, d)
        } else if !states.is_empty() && states.iter().all(|(_, s)| s.state == WatchState::Running) {
            (MonitorState::Running, String::new())
        } else {
            (MonitorState::Starting, String::new())
        };
        let mut names: Vec<&str> = states.iter().map(|(n, _)| *n).collect();
        names.sort_unstable();
        names.dedup();
        let queued = self.inbox.queue.locked().len()
            + self.inbox.rescans.locked().len()
            + self.inbox.relists.locked().len();
        MonitorStatus {
            state,
            detail,
            watcher: names.join(","),
            watched_dirs: if states.iter().all(|(_, s)| s.watched_dirs >= 0) {
                states.iter().map(|(_, s)| s.watched_dirs).sum()
            } else {
                -1
            },
            polled_dirs: states.iter().map(|(_, s)| s.polled_dirs).sum(),
            events: self.events,
            changes: self.changes,
            overflows: self.overflows + states.iter().map(|(_, s)| s.overflows).sum::<i64>(),
            pending: (queued
                + self.deferred.len()
                + self.trees.len()
                + self.asked.len()
                + self.relists.len()) as i64,
            last_apply_ms: (self.last_apply_ms * 10.0).round() / 10.0,
        }
    }

    // ------------------------------------------------------------- the loop

    /// How long the loop may sleep before it has something to do (None: until an event).
    pub fn timeout(&self, hooks: &dyn MonitorHooks) -> Option<Duration> {
        let mut wait = if !self.trees.is_empty() {
            let since = self.last_event.map_or(QUIET_RESCAN, |t| t.elapsed());
            let quiet_in = QUIET_RESCAN.saturating_sub(since);
            let overdue_in = self.dirty_at.map_or(Duration::ZERO, |t| {
                self.forced_wait.saturating_sub(t.elapsed())
            });
            Some(quiet_in.min(overdue_in).max(Duration::from_millis(50)))
        } else if hooks.scan_running()
            || !self.deferred.is_empty()
            || !self.fed()
            || !self.asked.is_empty()
            || !self.relists.is_empty()
            || !self.linked.is_empty()
        {
            Some(SCAN_TICK)
        } else {
            None
        };
        if self.free_due {
            let since = self.free_at.map_or(FREE_REFRESH, |t| t.elapsed());
            let due = FREE_REFRESH
                .saturating_sub(since)
                .max(Duration::from_millis(50));
            wait = Some(wait.map_or(due, |w| w.min(due)));
        }
        wait
    }

    /// Runs until [`ScanMonitor::stop`] (or the stop flag): waits for events, coalesces, applies.
    pub fn run(&mut self, hooks: &mut dyn MonitorHooks) {
        while !self.stop.load(Ordering::SeqCst) {
            self.inbox.wait(self.timeout(hooks));
            let first = Instant::now();
            while first.elapsed() < MAX_WAIT && !self.stop.load(Ordering::SeqCst) {
                // coalesce: wait for a quiet moment
                if !self.inbox.wait(Some(self.opts.coalesce)) {
                    break;
                }
            }
            if self.stop.load(Ordering::SeqCst) {
                break;
            }
            self.step(hooks);
        }
    }

    /// One turn of the loop: hand new folders to the watchers, apply what came in.
    pub fn step(&mut self, hooks: &mut dyn MonitorHooks) {
        self.asked
            .extend(std::mem::take(&mut *self.inbox.rescans.locked()));
        self.relists
            .extend(std::mem::take(&mut *self.inbox.relists.locked()));
        let batch = std::mem::take(&mut *self.inbox.queue.locked());
        self.feed();
        if hooks.mft_running() {
            // the tree arrives at once at the end: keep everything for it
            let mut q = self.inbox.queue.locked();
            let later = std::mem::take(&mut *q);
            *q = batch;
            q.extend(later);
            return;
        }
        let away = hooks.roots_read_elsewhere();
        let batch = if away.is_empty() {
            batch
        } else {
            let (keep, now): (Vec<Change>, Vec<Change>) = batch.into_iter().partition(|c| {
                self.root_index(&c.path)
                    .is_some_and(|root| away.contains(&root))
            });
            let mut q = self.inbox.queue.locked();
            let later = std::mem::take(&mut *q);
            *q = keep;
            q.extend(later);
            now
        };
        let r =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.process(batch, hooks)));
        if r.is_err() {
            tracing::error!("applying file changes failed");
        }
        if self.free_due
            && self.free_at.is_none_or(|t| t.elapsed() >= FREE_REFRESH)
            && self.refresh_free()
        {
            hooks.volumes_changed(&self.roots);
        }
    }

    /// Hand folders that entered the tree to per-folder watchers (inotify, polling), with the
    /// mtime the scan recorded for each (whole seconds): a folder that changed between its
    /// listing and its watch is then reported (`dir`).
    ///
    /// No mtimes on Windows: the recursive watch covers the whole tree from the scan's start,
    /// polling there is a rare fallback, and a listing may give a folder's times from its
    /// parent's index entry, which can lag the folder's own.
    ///
    /// Folders the scan could not list (`ACCESS_DENIED`: a plain user's scan of / meets dozens,
    /// such as /root) are left out: the tree holds nothing of theirs to keep up to date, inotify
    /// cannot watch them either (EACCES), and polling them only listed them again, in vain, when
    /// their mtime moved (and made every such scan 「部分轮询」). Their own renaming or removal still
    /// shows through their parent's watch; one that becomes readable later is handed over by the
    /// rescan that lists it. So a folder is handed over once the scan has listed it: until then
    /// (`PENDING`) it is not known to be readable, and it waits in `waiting` (4 B a folder).
    pub fn feed(&mut self) {
        let n = self.store.len();
        if self.fed >= n && !self.waiting_listed() {
            return;
        }
        let wanted: Vec<usize> = (0..self.watchers.len())
            .filter(|&i| matches!(self.watchers[i].1.name(), "inotify" | "poll"))
            .collect();
        let start = std::mem::replace(&mut self.fed, n);
        let waiting = std::mem::take(&mut self.waiting);
        if wanted.is_empty() {
            return;
        }
        let (paths, mtimes): (Vec<PathBuf>, Option<Vec<u32>>) = {
            let r = self.store.read();
            let n = n.min(r.len());
            let fresh = (start.max(1) as NodeId..n as NodeId).filter(|&i| r.kind(i) == Kind::Dir);
            let skip = Flags::GONE | Flags::MOUNT | Flags::ACCESS_DENIED;
            let mut ids: Vec<NodeId> = Vec::new();
            for i in waiting
                .into_iter()
                .filter(|&i| (i as usize) < n)
                .chain(fresh)
            {
                let f = r.flags(i);
                if f.intersects(skip) {
                    continue; // mount points are never entered by the scan; unlistable ones hold nothing
                }
                if f.intersects(Flags::PENDING) {
                    self.waiting.push(i); // not listed yet: handed over once it is
                } else {
                    ids.push(i);
                }
            }
            ids.sort_by_key(|&i| r.depth(i)); // shallow first
            let mtimes = (!cfg!(windows)).then(|| ids.iter().map(|&i| r.mtime(i)).collect());
            (ids.into_iter().map(|i| r.path(i)).collect(), mtimes)
        };
        if paths.is_empty() {
            return;
        }
        for i in wanted {
            let (root, w) = &self.watchers[i];
            let inside: Vec<bool> = paths.iter().map(|p| p.starts_with(root)).collect();
            if inside.iter().all(|&b| b) {
                w.add_dirs(paths.clone(), mtimes.clone(), self.listed_after);
            } else if inside.iter().any(|&b| b) {
                let mine: Vec<PathBuf> = paths
                    .iter()
                    .zip(&inside)
                    .filter(|x| *x.1)
                    .map(|x| x.0.clone())
                    .collect();
                let times = mtimes.as_ref().map(|m| {
                    m.iter()
                        .zip(&inside)
                        .filter(|x| *x.1)
                        .map(|x| *x.0)
                        .collect()
                });
                w.add_dirs(mine, times, self.listed_after);
            }
        }
    }

    /// Folders a rescan could list at last (readable now): to the per-folder watchers, which
    /// [`ScanMonitor::feed`] left them out of while the scan could not list them.
    fn hand_over(&self, paths: &[PathBuf]) {
        if paths.is_empty() {
            return;
        }
        for (root, w) in &self.watchers {
            if !matches!(w.name(), "inotify" | "poll") {
                continue;
            }
            let inside: Vec<PathBuf> = paths
                .iter()
                .filter(|p| p.starts_with(root))
                .cloned()
                .collect();
            if !inside.is_empty() {
                w.add_dirs(inside, None, 0);
            }
        }
    }

    // ------------------------------------------------------------- one batch

    /// Applies one batch of changes (and dirty subtrees once quiet).
    pub fn process(&mut self, batch: Vec<Change>, hooks: &mut dyn MonitorHooks) {
        let now = Instant::now();
        let running = hooks.scan_running();
        if !batch.is_empty() {
            self.events += batch.len() as i64;
            self.last_event = Some(now);
        }
        let mut stats: HashMap<PathBuf, Change> = HashMap::new();
        let mut lost: HashSet<PathBuf> = HashSet::new();
        let mut folders: HashSet<PathBuf> = std::mem::take(&mut self.deferred);
        // folder → its files that changed, as events without numbers say
        let mut bare: HashMap<PathBuf, HashSet<PathBuf>> = HashMap::new();
        let n_batch = batch.len();
        for ch in batch {
            match ch.kind {
                ChangeKind::Overflow => {
                    self.overflows += 1;
                    lost.insert(ch.path);
                }
                // Windows, a volume without the extended change information (ReFS, network
                // shares): the event has no numbers
                ChangeKind::Modified if cfg!(windows) && ch.size.is_none() => {
                    bare.entry(parent_dir(&ch.path))
                        .or_default()
                        .insert(ch.path);
                }
                ChangeKind::Modified if ch.is_dir != Some(true) => {
                    stats.insert(ch.path.clone(), ch);
                }
                ChangeKind::Dir => {
                    folders.insert(ch.path);
                }
                _ => {
                    folders.insert(parent_dir(&ch.path));
                    if let Some(old) = &ch.old_path {
                        folders.insert(parent_dir(old));
                    }
                }
            }
        }
        if !lost.is_empty() {
            match self.replay_usn(&lost, hooks) {
                Some(replayed) => folders.extend(replayed),
                None => {
                    // no journal to replay from: list again
                    self.trees.extend(lost);
                    self.dirty_at.get_or_insert(now);
                }
            }
        }
        self.usn_tick(now);
        bare.retain(|folder, _| !folders.contains(folder)); // listed anyway
        if folders.len() + bare.len() > STORM_FOLDERS || n_batch > STORM_EVENTS {
            let mut all = folders.clone();
            all.extend(stats.keys().map(|p| parent_dir(p)));
            all.extend(bare.drain().map(|(folder, _)| folder));
            self.trees.extend(common_roots(&all));
            self.dirty_at.get_or_insert(now);
            hooks.message(crate::tr!(
                "文件变化过多（{count} 条），稍后重新扫描受影响的文件夹",
                count = n_batch
            ));
            folders.clear();
            stats.clear();
        }
        // asked for: listed now whatever the batch was (a running scan defers them as it does
        // the watchers' folders)
        folders.extend(self.relists.drain());

        let t0 = Instant::now();
        if !bare.is_empty() {
            self.ask(bare, &mut stats, &mut folders);
        }
        let mut changes = 0i64;
        let mut flashes: HashMap<NodeId, i64> = HashMap::new();
        if !stats.is_empty() {
            let got = self.apply_stats(stats, &mut folders);
            changes += got.len() as i64;
            flashes.extend(got);
        }
        let mut targets = self.targets(&folders);
        let calm = self
            .last_event
            .is_none_or(|t| now.duration_since(t) >= QUIET_RESCAN);
        let quiet = calm || (n_batch == 0 && !self.trees.is_empty());
        if calm {
            self.forced_wait = self.opts.dirty_max_wait;
        }
        let overdue = self
            .dirty_at
            .is_some_and(|t| now.duration_since(t) >= self.forced_wait);
        let mut trees: Vec<PathBuf> = Vec::new();
        if !running {
            let asked: Vec<PathBuf> = self.asked.drain().collect();
            if !asked.is_empty() {
                // listed with the subtrees asked for: the dirty ones inside them
                self.trees
                    .retain(|t| !asked.iter().any(|a| t.starts_with(a)));
                if self.trees.is_empty() {
                    self.dirty_at = None;
                }
            }
            trees.extend(asked);
            if !self.trees.is_empty() && (quiet || overdue) {
                trees.extend(self.trees.drain());
                self.dirty_at = None;
                if !quiet {
                    // listed without a quiet moment (a storm's subtree is often a whole drive): the
                    // next such listing waits twice as long, so a volume that stays busy is not
                    // read again and again, until it is quiet once
                    self.forced_wait =
                        (self.forced_wait * 2).min(DIRTY_BACKOFF_MAX.max(self.opts.dirty_max_wait));
                }
            }
        }
        // subtrees this turn: the folders that stayed below them are listed too
        let rescan = !trees.is_empty();
        if rescan {
            let r = self.store.read();
            trees.sort();
            trees.dedup();
            for path in trees {
                if let (Some(node), _) = self.index.locate(&r, bytes(&path))
                    && r.kind(node) == Kind::Dir
                    && !self.index.unnamed(&r, node)
                {
                    targets.insert(node, r.path(node));
                }
            }
        }
        let mut moved = false;
        self.reading.store(rescan, Ordering::SeqCst);
        while !targets.is_empty() {
            let applied = self.relist(&targets, hooks, running);
            moved |= applied.moved;
            flashes.extend(applied.flashes);
            changes += applied.changes;
            if rescan && applied.moved {
                hooks.level_listed();
            }
            self.hand_over(&applied.readable); // before their new subfolders (the next feed)
            self.scan_new(&applied.pending, running);
            // a subtree rescan goes on below every folder that stayed
            targets = HashMap::new();
            if rescan {
                let r = self.store.read();
                for k in applied.kept_folders {
                    if mutate::can_relist(&r, k) {
                        targets.insert(k, r.path(k));
                    }
                }
            }
        }
        self.reading.store(false, Ordering::SeqCst);
        if !running {
            // a new name of a file that counts already flashes by 0, not by its size
            for (id, d) in self.settle_links() {
                *flashes.entry(id).or_default() += d;
            }
        }
        // rows moved: the views need a frame with the new ids even when no size changed (a
        // database, a virtual disk written in place where events have no numbers)
        if changes > 0 || !flashes.is_empty() || moved {
            self.changes += changes;
            self.last_apply_ms = t0.elapsed().as_secs_f64() * 1000.0;
            if self.refresh_free() {
                hooks.volumes_changed(&self.roots);
            }
            hooks.applied(&flashes);
            if self.maybe_compact(hooks, running) {
                hooks.applied(&HashMap::new()); // every id changed: a frame with the new ones
            }
        }
    }

    /// Lets one name count of every file that gained or lost one; the files whose folder's
    /// allocation changed by it, and by how much.
    fn settle_links(&mut self) -> Vec<(NodeId, i64)> {
        if self.linked.is_empty() {
            return Vec::new();
        }
        let inos = std::mem::take(&mut self.linked);
        let roots: Vec<(NodeId, &RootOptions)> = self
            .roots
            .iter()
            .map(|r| r.node)
            .zip(self.root_opts.iter())
            .collect();
        settle_links(&mut self.store.write(), inos, &roots)
    }

    /// Folders to list again, by node: missing ones resolve to their deepest known ancestor;
    /// folders not listed yet are left to the scan; folders with children in the scan's queue
    /// wait; folders whose path could open another entry of the very same name stay as scanned.
    fn targets(&mut self, folders: &HashSet<PathBuf>) -> HashMap<NodeId, PathBuf> {
        let r = self.store.read();
        let mut out = HashMap::new();
        for path in folders {
            let (node, deepest) = self.index.locate(&r, bytes(path));
            let folder = match node {
                Some(n) if r.kind(n) == Kind::Dir => Some(n),
                _ => deepest,
            };
            let Some(folder) = folder else { continue };
            if r.kind(folder) != Kind::Dir || self.index.unnamed(&r, folder) {
                continue;
            }
            if r.flags(folder).intersects(Flags::PENDING) {
                continue; // the scan has not listed it yet: it will read it as it is now
            }
            if r.flags(folder).intersects(Flags::ACCESS_DENIED) {
                // the scan could not list it (or was not to: macOS's protected places, which ask
                // for consent when opened); a change inside, which a recursive watcher (FSEvents,
                // ReadDirectoryChangesW) reports, does not open it: a rescan of it tries again
                continue;
            }
            if !mutate::can_relist(&r, folder) {
                self.deferred.insert(r.path(folder));
                continue;
            }
            out.insert(folder, r.path(folder));
        }
        out
    }

    fn root_index(&self, path: &Path) -> Option<usize> {
        self.roots.iter().position(|r| path_inside(path, &r.path))
    }

    /// Files that changed on a volume whose events have no numbers: those of each folder are
    /// asked (into `stats`), or the folder is to be listed again (into `folders`).
    fn ask(
        &mut self,
        bare: HashMap<PathBuf, HashSet<PathBuf>>,
        stats: &mut HashMap<PathBuf, Change>,
        folders: &mut HashSet<PathBuf>,
    ) {
        let mut files: Vec<(PathBuf, i64)> = Vec::new();
        {
            let r = self.store.read();
            for (folder, changed) in bare {
                let entries = match self.index.locate(&r, bytes(&folder)).0 {
                    Some(n) if r.kind(n) == Kind::Dir => r.child_count(n) as usize,
                    _ => 0,
                };
                if entries == 0
                    || (changed.len() > ASK_FILES && changed.len() * ASK_SHARE > entries)
                {
                    folders.insert(folder);
                    continue;
                }
                let cluster = self
                    .root_index(&folder)
                    .and_then(|i| self.root_opts.get(i))
                    .map_or(0, |o| o.cluster_size);
                for path in changed {
                    match self.index.locate(&r, bytes(&path)).0 {
                        Some(n) if r.kind(n) == Kind::File => files.push((path, cluster)),
                        // a folder's own times changed: its entries tell the rest
                        Some(n) if r.kind(n) == Kind::Dir => {}
                        _ => {
                            folders.insert(folder.clone());
                        }
                    }
                }
            }
        }
        files.retain(|(p, _)| !folders.contains(&parent_dir(p)));
        let threads = (files.len() / ASK_EACH).clamp(1, ASK_THREADS);
        let answers: Vec<Option<Change>> = if threads == 1 {
            files.iter().map(|(p, c)| ask_file(p, *c)).collect()
        } else {
            std::thread::scope(|s| {
                let hs: Vec<_> = files
                    .chunks(files.len().div_ceil(threads))
                    .map(|part| {
                        s.spawn(|| {
                            part.iter()
                                .map(|(p, c)| ask_file(p, *c))
                                .collect::<Vec<_>>()
                        })
                    })
                    .collect();
                hs.into_iter()
                    .flat_map(|h| h.join().unwrap_or_default())
                    .collect()
            })
        };
        for ch in answers.into_iter().flatten() {
            stats.insert(ch.path.clone(), ch);
        }
        for (path, _) in files {
            if !stats.contains_key(&path) {
                folders.insert(parent_dir(&path)); // no answer
            }
        }
    }

    /// Size and time changes of known files, in place; unknown paths make their folder dirty.
    fn apply_stats(
        &mut self,
        stats: HashMap<PathBuf, Change>,
        folders: &mut HashSet<PathBuf>,
    ) -> HashMap<NodeId, i64> {
        let mut known: Vec<(NodeId, Change)> = Vec::new();
        {
            let r = self.store.read();
            for (path, ch) in stats {
                match self.index.locate(&r, bytes(&path)).0 {
                    Some(node) if r.kind(node) == Kind::File => known.push((node, ch)),
                    _ => {
                        folders.insert(parent_dir(&path));
                    }
                }
            }
            for (node, ch) in known.iter_mut() {
                if cfg!(windows) {
                    // no allocation in the event (compressed or sparse file): its folder's listing has it
                    if ch.size.is_some() && ch.alloc.is_none() {
                        folders.insert(parent_dir(&ch.path));
                        *ch = Change::new(ChangeKind::Modified, ch.path.clone(), Some(false));
                    } else if self.opts.hard_rule
                        && let (Some(size), Some(alloc)) = (ch.size, ch.alloc)
                    {
                        // keep to the hard scan's rule
                        let cloud = r.flags(*node).intersects(Flags::CLOUD);
                        let ro = self
                            .root_index(&ch.path)
                            .and_then(|i| self.root_opts.get(i))
                            .cloned()
                            .unwrap_or_default();
                        match hard_alloc(size, alloc, cloud, &ro) {
                            Some(a) => ch.alloc = Some(a),
                            None => {
                                // the scan would ask this file: its folder's listing asks it
                                folders.insert(parent_dir(&ch.path));
                                *ch =
                                    Change::new(ChangeKind::Modified, ch.path.clone(), Some(false));
                            }
                        }
                    }
                } else if ch.size.is_none() {
                    // the watcher did not say: ask the file system
                    if let Ok(m) = std::fs::metadata(&ch.path) {
                        let cluster = self
                            .roots
                            .first()
                            .and_then(|r| r.volume.as_ref())
                            .map_or(4096, |v| v.cluster_size.max(1));
                        #[cfg(unix)]
                        let alloc = {
                            use std::os::unix::fs::MetadataExt;
                            m.blocks() as i64 * 512
                        };
                        #[cfg(not(unix))]
                        let alloc = (m.len() as i64 + cluster - 1) / cluster * cluster;
                        let _ = cluster;
                        *ch = Change::modified(
                            ch.path.clone(),
                            m.len() as i64,
                            Some(alloc),
                            super::secs(m.modified()),
                        );
                    }
                }
            }
        }
        known.retain(|(_, c)| c.size.is_some() && c.alloc.is_some());
        if known.is_empty() {
            return HashMap::new();
        }
        let mut w = self.store.write();
        known.retain(|(n, _)| w.kind(*n) == Kind::File && !w.flags(*n).intersects(Flags::GONE));
        let ids: Vec<NodeId> = known.iter().map(|k| k.0).collect();
        let size: Vec<i64> = known.iter().map(|k| k.1.size.unwrap()).collect();
        let alloc: Vec<i64> = known.iter().map(|k| k.1.alloc.unwrap()).collect();
        let mtime: Vec<i64> = known.iter().map(|k| k.1.mtime.unwrap_or(0)).collect();
        let delta = mutate::update_stats(&mut w, &ids, &size, &alloc, Some(&mtime));
        ids.into_iter()
            .zip(delta)
            .filter(|(_, d)| *d != 0)
            .collect()
    }

    /// The leave of the disks of these roots to read, while the scan runs.
    fn permit(&self, running: bool, roots: impl Iterator<Item = usize>) {
        if !running || self.opts.gates.is_empty() {
            return;
        }
        let mut roots: Vec<usize> = roots.collect();
        roots.sort_unstable();
        roots.dedup();
        let mut asked: Vec<&Arc<dyn IoGate>> = Vec::new();
        for g in roots
            .iter()
            .filter_map(|&r| self.opts.gates.get(r)?.as_ref())
        {
            if asked.iter().any(|a| Arc::ptr_eq(a, g)) {
                continue; // two roots on one disk
            }
            asked.push(g);
            while g.permit(Duration::from_millis(100)).is_none() {
                if self.stop.load(Ordering::SeqCst) {
                    return;
                }
            }
        }
    }

    /// Lists one folder (only it); None: vanished, or a folder a path cannot reach.
    fn list_one(&self, node: NodeId, path: &Path) -> Option<SliceResult> {
        let root = self.root_index(path)?;
        let opts = SliceOptions {
            roots: self.root_opts.as_ref().clone(),
            budget: Duration::ZERO,
            threads: 1,
            ..SliceOptions::default()
        };
        let task = Ref::Node(node as u64);
        let res = hardscan::scan_slice(
            vec![Task {
                target: task,
                path: path.to_path_buf(),
                root: root as u32,
                prior: Prior::UNKNOWN,
            }],
            &opts,
        )
        .ok()?;
        if res.refs.len() != 1 || res.refs[0] != task {
            return None; // vanished (its parent lists it as gone) or no longer readable
        }
        if res.errors.iter().any(|e| e.target == task) {
            return None; // a folder a path cannot reach (a case-only sibling): stays as scanned
        }
        Some(res)
    }

    /// Lists `targets` again (in threads), then folds every listing in, deepest folder first.
    fn relist(
        &mut self,
        targets: &HashMap<NodeId, PathBuf>,
        hooks: &mut dyn MonitorHooks,
        running: bool,
    ) -> Applied {
        let mut items: Vec<(NodeId, PathBuf, u16)> = {
            let r = self.store.read();
            targets
                .iter()
                .map(|(&k, p)| (k, p.clone(), r.depth(k)))
                .collect()
        };
        items.sort_by_key(|i| std::cmp::Reverse(i.2));
        let mut listed: HashMap<NodeId, SliceResult> = HashMap::new();
        for chunk in items.chunks(LIST_BATCH) {
            self.permit(running, chunk.iter().filter_map(|i| self.root_index(&i.1)));
            let this: &ScanMonitor = self;
            let got: Vec<(NodeId, Option<SliceResult>)> = std::thread::scope(|s| {
                let hs: Vec<_> = chunk
                    .iter()
                    .map(|(n, p, _)| (n, s.spawn(move || this.list_one(*n, p))))
                    .collect();
                hs.into_iter()
                    .map(|(n, h)| (*n, h.join().ok().flatten()))
                    .collect()
            });
            listed.extend(got.into_iter().filter_map(|(n, r)| r.map(|r| (n, r))));
        }
        let mut out = Applied::default();
        let mut w = self.store.write();
        let mut remap = IdRemap::default();
        for (node, path, _) in items {
            let Some(res) = listed.remove(&node) else {
                continue;
            };
            if !mutate::can_relist(&w, node) || w.path(node) != path {
                continue;
            }
            let unnamed_names = unnamed(&res);
            let unreadable: HashSet<usize> = res
                .errors
                .iter()
                .filter_map(|e| match e.target {
                    Ref::Entry { listing: 0, entry } => Some(entry as usize),
                    _ => None,
                })
                .collect();
            let batch = entry_batch(&w, res.entries, &res.ext_table);
            let Ok(rel) = mutate::relist(&mut w, node, &batch) else {
                continue;
            };
            if self.opts.links_once {
                self.linked.extend(&rel.links);
            }
            if w.flags(node).intersects(Flags::ACCESS_DENIED) {
                // a rescan of a folder the scan could not list, readable now: watched from now on
                w.clear(node, Flags::ACCESS_DENIED);
                out.readable.push(path.clone());
            }
            // new subfolders no path can open: not scanned by their path
            let unreadable: HashSet<NodeId> = unreadable
                .into_iter()
                .map(|j| rel.start + j as NodeId)
                .collect();
            for &row in &rel.pending {
                if unreadable.contains(&row) {
                    w.mark(row, Flags::ACCESS_DENIED);
                    w.clear(row, Flags::PENDING);
                }
            }
            remap.add(&rel.moved_from, &rel.moved_to);
            out.moved |= rel.gone > 0;
            out.changes += (rel.added.len() + rel.removed.len() + rel.grown.len()) as i64;
            for &i in &rel.added {
                out.flashes.insert(i, w.alloc(i));
            }
            for (&i, &d) in rel.grown.iter().zip(&rel.grown_by) {
                out.flashes.insert(i, d);
            }
            if !rel.removed.is_empty() {
                *out.flashes.entry(node).or_default() -= rel.removed_alloc.iter().sum::<i64>();
            }
            out.pending.extend(
                rel.pending
                    .iter()
                    .copied()
                    .filter(|r| !unreadable.contains(r)),
            );
            // names a folder holds twice, or with a separator, stay as scanned, with what lies below
            out.kept_folders.extend(
                rel.moved_to.iter().copied().filter(|&k| {
                    w.kind(k) == Kind::Dir && !unnamed_names.contains(w.name_bytes(k))
                }),
            );
        }
        if !remap.is_empty() {
            let flashes = std::mem::take(&mut out.flashes);
            for (id, d) in flashes {
                if let Some(m) = remap.map(&w, id) {
                    out.flashes.insert(m, d);
                }
            }
            out.kept_folders = out
                .kept_folders
                .iter()
                .filter_map(|&k| remap.map(&w, k))
                .collect();
            out.pending = out
                .pending
                .iter()
                .filter_map(|&k| remap.map(&w, k))
                .collect();
            hooks.remapped(&w, &remap);
        }
        out
    }

    /// Scans folders that appeared (like the scan itself: listings in threads, fold here).
    fn scan_new(&mut self, folders: &[NodeId], running: bool) {
        let mut queue: Vec<Task> = {
            let r = self.store.read();
            folders
                .iter()
                .filter_map(|&node| {
                    let path = r.path(node);
                    self.root_index(&path).map(|i| Task {
                        target: Ref::Node(node as u64),
                        path,
                        root: i as u32,
                        prior: Prior::UNKNOWN,
                    })
                })
                .collect()
        };
        let opts = SliceOptions {
            roots: self.root_opts.as_ref().clone(),
            budget: Duration::from_millis(50),
            threads: 0,
            ..SliceOptions::default()
        };
        while !queue.is_empty() && !self.stop.load(Ordering::SeqCst) {
            let rest = queue.split_off(queue.len().min(LIST_BATCH));
            let batch = std::mem::replace(&mut queue, rest);
            self.permit(running, batch.iter().map(|t| t.root as usize));
            let Ok(res) = hardscan::scan_slice(batch, &opts) else {
                return;
            };
            if self.opts.links_once {
                self.linked.extend(maybe_linked(&res.entries));
            }
            // under the writer, like every other change of the monitor: never while a reader
            // (render, summary, a compaction's copy) runs on the store (7ded44c)
            let mut w = self.store.write();
            match fold_slice(&mut w, res, None) {
                Ok(f) => queue.extend(f.frontier),
                Err(e) => {
                    tracing::warn!("monitor: folding new folders failed: {e}");
                    return;
                }
            }
        }
    }

    // ------------------------------------------------------------- USN journal (Windows)

    /// `X:` of every local NTFS volume under the roots.
    fn usn_volumes(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .roots
            .iter()
            .filter_map(|r| r.volume.as_ref())
            .filter(|v| v.is_local_ntfs())
            .map(|v| v.mount_point[..2].to_uppercase())
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// Takes a checkpoint of each volume's change journal (when an overflow needs replaying).
    pub fn start_usn(&mut self) {
        let Some(src) = self.opts.usn.clone() else {
            return;
        };
        for vol in self.usn_volumes() {
            match src.query(&vol) {
                Ok((jid, next)) => {
                    self.usn.insert(vol, (jid, next, next));
                }
                Err(e) => tracing::info!("no USN journal on {vol}: {e}"),
            }
        }
        self.usn_at = Some(Instant::now());
    }

    /// Moves the checkpoints on (the safe one to the previous newer one), every [`USN_PERIOD`].
    fn usn_tick(&mut self, now: Instant) {
        if self.usn.is_empty()
            || self
                .usn_at
                .is_some_and(|t| now.duration_since(t) < USN_PERIOD)
        {
            return;
        }
        self.usn_at = Some(now);
        let Some(src) = self.opts.usn.clone() else {
            return;
        };
        let vols: Vec<String> = self.usn.keys().cloned().collect();
        for vol in vols {
            let (jid, _, newer) = self.usn[&vol];
            match src.query(&vol) {
                Err(_) => {
                    self.usn.remove(&vol);
                }
                Ok((j, next)) if j != jid => {
                    self.usn.insert(vol, (j, next, next));
                }
                Ok((_, next)) => {
                    self.usn.insert(vol, (jid, newer, next));
                }
            }
        }
    }

    /// Folders touched since the safe checkpoint of the volumes holding `lost`, from the journal;
    /// None when that is not possible (no journal, no rights, too many records).
    fn replay_usn(
        &mut self,
        lost: &HashSet<PathBuf>,
        hooks: &mut dyn MonitorHooks,
    ) -> Option<HashSet<PathBuf>> {
        let src = self.opts.usn.clone()?;
        let vols: HashSet<String> = lost
            .iter()
            .map(|p| {
                let s = p.to_string_lossy();
                if s.as_bytes().get(1) == Some(&b':') {
                    s[..2].to_uppercase()
                } else {
                    String::new()
                }
            })
            .collect();
        if vols.is_empty() || !vols.iter().all(|v| self.usn.contains_key(v)) {
            return None;
        }
        let mut frn: Vec<u64> = Vec::new();
        let mut sorted: Vec<&String> = vols.iter().collect();
        sorted.sort();
        for vol in sorted {
            let (jid, safe, _) = self.usn[vol];
            match src.read(vol, safe, jid, USN_MAX_ROWS) {
                Ok(got) if !got.truncated => frn.extend(got.parent_frn),
                Ok(_) => return None,
                Err(e) => {
                    tracing::info!("USN replay on {vol} failed: {e}");
                    return None;
                }
            }
        }
        frn.sort_unstable();
        frn.dedup();
        let nodes = self.nodes_of_frn(&frn)?;
        hooks.message(crate::tr!(
            "变化通知溢出：按 USN 日志补齐 {count} 个文件夹",
            count = nodes.len()
        ));
        let r = self.store.read();
        Some(nodes.into_iter().map(|n| r.path(n)).collect())
    }

    /// Live folders whose file id (record number) is in `frn`; None when the tree carries no file
    /// ids at all.
    fn nodes_of_frn(&mut self, frn: &[u64]) -> Option<Vec<NodeId>> {
        let r = self.store.read();
        let n = r.len();
        if self.ino.as_ref().is_none_or(|c| c.0 != n) {
            let mut pairs: Vec<(u64, NodeId)> = (0..n as NodeId)
                .filter(|&i| r.kind(i) == Kind::Dir && !r.flags(i).intersects(Flags::GONE))
                .map(|i| (r.ino(i) & REF_MASK, i))
                .filter(|p| p.0 != 0)
                .collect();
            pairs.sort_unstable();
            let (keys, ids) = pairs.into_iter().unzip();
            self.ino = Some((n, keys, ids));
        }
        let (_, keys, ids) = self.ino.as_ref().unwrap();
        if keys.is_empty() {
            return None;
        }
        let mut out = Vec::new();
        for f in frn {
            let want = f & REF_MASK;
            let lo = keys.partition_point(|&k| k < want);
            let mut i = lo;
            while i < keys.len() && keys[i] == want {
                out.push(ids[i]);
                i += 1;
            }
        }
        Some(out)
    }

    // ------------------------------------------------------------- volumes, compaction

    /// Free space moves with the changes: read it again at most once every [`FREE_REFRESH`].
    /// True when a volume's free or used space changed.
    fn refresh_free(&mut self) -> bool {
        if self.free_at.is_some_and(|t| t.elapsed() < FREE_REFRESH) {
            self.free_due = true;
            return false;
        }
        self.free_at = Some(Instant::now());
        self.free_due = false;
        let mut changed = false;
        for root in self.roots.iter_mut() {
            if let (Some(old), true) = (&root.volume, root.whole_volume)
                && let Ok(fresh) = volume::volume_for(&root.path)
            {
                changed |= (fresh.free, fresh.used()) != (old.free, old.used());
                root.volume = Some(fresh);
            }
        }
        changed
    }

    /// True when the store was compacted.
    fn maybe_compact(&mut self, hooks: &mut dyn MonitorHooks, running: bool) -> bool {
        if running {
            return false;
        }
        let (version, fresh) = {
            let r = self.store.read();
            if !mutate::needs_compaction(&r) {
                return false;
            }
            match mutate::compact(&r) {
                Ok(x) => (r.version(), x),
                Err(e) => {
                    tracing::warn!("compaction failed: {e}");
                    return false;
                }
            }
        };
        let (store, remap) = fresh;
        let mut w = self.store.write();
        if w.version() != version {
            return false; // changed meanwhile: try again after the next batch
        }
        w.adopt(&store);
        hooks.compacted(&w, &remap);
        self.index.forget();
        self.ino = None;
        self.fed = w.len();
        // a stopped scan's folders still to list: their new ids
        let waiting = std::mem::take(&mut self.waiting);
        self.waiting = waiting
            .into_iter()
            .filter_map(|i| {
                remap
                    .get(i as usize)
                    .copied()
                    .filter(|&m| m >= 0)
                    .map(|m| m as NodeId)
            })
            .collect();
        tracing::info!("compacted after changes, {} rows", w.len());
        true
    }
}

impl Drop for ScanMonitor {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Default)]
struct Applied {
    flashes: HashMap<NodeId, i64>,
    pending: Vec<NodeId>,
    kept_folders: Vec<NodeId>,
    changes: i64,
    /// rows got new ids (a listing moves the folder's children, changed or not)
    moved: bool,
    /// listed at last: the scan could not (rescans)
    readable: Vec<PathBuf>,
}
