//! The delete basket (docs/manage.md §2.2–2.3): what the user wants gone, held by the backend.
//!
//! Items are kept by **path**, not node id: a file change gives a relisted folder's entries new
//! ids, so [`Basket::refresh`] finds every item again by its path and recomputes it.
//!
//! Paths are compared by their key ([`path_key`]: case folded on Windows), except where a folder
//! holds two names that compare the same: case twins on Windows, names that lost different bytes
//! to U+FFFD anywhere. Such a name is kept exactly in the key, so the two are two items, each
//! covering what lies below it (merged into one, the second would stay on disk unnoticed).
//!
//! Containment: an item covers its path and everything below it (a small-item group covers
//! exactly its members). Adding a path that an item already covers merges it into that item;
//! adding an ancestor of items absorbs them. Covered paths are kept sorted, so "what lies below
//! this folder" is one range of keys with the folder's prefix.
//!
//! Freeable space (§2.3) is allocation, minus cloud placeholders (nothing stored locally), minus
//! hard links whose other names are not all in the basket (deleting one name frees nothing); a
//! group of links that is complete counts once, for the first item holding one of its names.
//! Links are found by `(volume, ino)` with the scan's `ino` / `nlink` columns.
//!
//! Every method takes the basket's lock. Methods given a store view ([`Nodes`]) read it: the
//! caller holds a reader of that store; [`Basket::refresh`] takes readers itself (call it where
//! no reader of those stores is held on the same thread).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use sk_native::columns::ino_key;
use sk_protocol::compare::ChangeKind;
use sk_protocol::ops::{BasketItemStatus, OpCode};
use sk_store::lookup::PathIndex;
use sk_store::names::encode_name;
use sk_store::subtree::subtree_ids;
use sk_store::{Flags, Kind, NodeId, Nodes, Store};

use super::names::unnameable;
use super::paths::{
    nt_dirname, nt_normcase, nt_normpath, posix_dirname, posix_normpath, protected_reason,
};
use super::text::{basket_text as text, fill};
use super::trash::{OpResult, win32_trims};

pub type ItemKind = ChangeKind;
pub type ItemStatus = BasketItemStatus;

/// One item of the basket.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BasketItem {
    /// stable: a hash of the normalised path (groups: of their folder)
    pub id: String,
    /// absolute path (a small-item group: its folder; members non-empty), as shown: names that
    /// are not valid Unicode have U+FFFD in them ([`BasketItem::os_path`] is the real one)
    pub path: String,
    /// `path` as the file system names it (lone surrogates, non-UTF-8 bytes kept): what is
    /// found again in the tree and executed
    pub os_path: PathBuf,
    pub name: String,
    pub kind: ItemKind,
    pub scan_id: String,
    /// group: member paths captured when added (as shown)
    pub members: Vec<String>,
    /// group: the members as the file system names them, parallel to `members`
    pub os_members: Vec<PathBuf>,
    /// freeable allocation (§2.3); 0 while missing or protected
    pub alloc: i64,
    pub size: i64,
    pub files: i64,
    pub dirs: i64,
    /// files in it whose contents are only online, and their bytes that are not here
    pub online_files: i64,
    pub online_bytes: i64,
    /// mount point of the volume holding it
    pub volume: String,
    /// the scan root it was found under
    pub root: String,
    pub status: ItemStatus,
    /// who holds it open, hard links, what failed …
    pub note: String,
    /// how the basket compares its path (see the module docs); filled in when handed out
    pub key: String,
    /// group: its members' keys, parallel to `members`
    pub member_keys: Vec<String>,
    /// the basket's version when what it covers last grew, or when it was added: a confirmation
    /// names it ([`Basket::confirmed_targets`]); set by the basket
    pub rev: u64,
    /// the plugin that put it there, by its id; "" for the user
    pub plugin: String,
    /// the user chose it in a picture that this plugin had changed
    pub during: String,
}

impl BasketItem {
    /// The protocol model: the path and the name as 0.3.4 sent them, a name that is not Unicode
    /// escaped ([`printable_path`]; the item keeps its shown form for comparing).
    pub fn to_protocol(&self) -> sk_protocol::ops::BasketItem {
        let path = printable_path(&self.os_path);
        let name = if !self.members.is_empty() {
            let folder = self.os_path.file_name().map(Path::new);
            group_label(
                &printable_path(folder.unwrap_or(&self.os_path)),
                self.members.len(),
            )
        } else if self.name == self.path {
            path.clone() // a scan root is named by its path
        } else {
            self.os_path
                .file_name()
                .map_or_else(|| self.name.clone(), |n| printable_path(Path::new(n)))
        };
        sk_protocol::ops::BasketItem {
            id: self.id.clone(),
            scan_id: self.scan_id.clone(),
            path,
            name,
            kind: self.kind,
            members: self.members.len() as i64,
            alloc: self.alloc,
            size: self.size,
            files: self.files,
            dirs: self.dirs,
            volume: self.volume.clone(),
            status: self.status,
            note: self.note.clone(),
            tag: None,
            rev: self.rev as i64,
            plugin: self.plugin.clone(),
            plugin_name: String::new(), // the server knows it, and the facts
            during_name: String::new(),
            facts: None,
            place: None, // the server knows this too
            hidden: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Merged {
    pub path: String,
    /// id of the item that already covers `path`
    pub into: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    pub path: String,
    pub reason: String,
}

impl Refused {
    pub fn to_protocol(&self) -> sk_protocol::ops::Refusal {
        sk_protocol::ops::Refusal {
            path: self.path.clone(),
            reason: self.reason.clone(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AddResult {
    /// ids of new items (or of a group that grew)
    pub added: Vec<String>,
    /// already covered by an item
    pub merged: Vec<Merged>,
    /// ids of items now inside a new one (gone)
    pub absorbed: Vec<String>,
    pub refused: Vec<Refused>,
}

/// Items a plugin may have in the basket at once: few enough for the user to look through.
pub const PLUGIN_ITEMS: usize = 200;

/// One path to execute: an item's path, or one member of a group.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    /// item id
    pub item: String,
    /// as shown (keys of the operation's maps, its results)
    pub path: String,
    /// as the file system names it: what the operation is given
    pub os_path: PathBuf,
    /// bytes it holds as last scanned (max of logical and allocated): trash capacity checks
    pub size: i64,
    /// its logical bytes as last scanned, what a trash records for it (None: not known, e.g. a
    /// group's member: measured when it is moved)
    pub bytes: Option<i64>,
    /// the scan root it was found under
    pub root: String,
    /// the key the basket covers it by: what [`Basket::apply_results`] matches results to
    pub key: String,
    /// a folder (Windows): the longest path below it as last scanned, in UTF-16 units after
    /// its own (None: not known, e.g. a group's member)
    pub longest: Option<usize>,
}

#[derive(Debug, thiserror::Error)]
pub enum BasketError {
    #[error("a small-item group takes exactly one folder")]
    GroupFolder,
}

#[derive(Clone, Debug, Default)]
struct Measure {
    /// freeable bytes apart from hard links
    base: i64,
    size: i64,
    files: i64,
    dirs: i64,
    ino: Vec<u64>,
    link_alloc: Vec<i64>,
    nlink: Vec<i64>,
    member_sizes: Vec<i64>,
    /// files whose contents are only online, and their bytes that are not here
    online_files: i64,
    online_bytes: i64,
    /// one item (Windows): the longest path below it, in UTF-16 units after its own
    longest: Option<usize>,
}

impl Measure {
    fn combine(a: &Measure, b: &Measure) -> Measure {
        let cat = |x: &[i64], y: &[i64]| [x, y].concat();
        Measure {
            base: a.base + b.base,
            size: a.size + b.size,
            files: a.files + b.files,
            dirs: a.dirs + b.dirs,
            ino: [a.ino.as_slice(), b.ino.as_slice()].concat(),
            link_alloc: cat(&a.link_alloc, &b.link_alloc),
            nlink: cat(&a.nlink, &b.nlink),
            member_sizes: cat(&a.member_sizes, &b.member_sizes),
            online_files: a.online_files + b.online_files,
            online_bytes: a.online_bytes + b.online_bytes,
            longest: None,
        }
    }
}

type Fingerprint = Option<[u8; 16]>;

#[derive(Clone, Debug)]
struct Entry {
    item: BasketItem,
    /// normalised path (a group: its folder)
    key: String,
    member_keys: Vec<String>,
    measure: Measure,
    /// parallel to item.members
    member_sizes: Vec<i64>,
    /// node state the measure was computed from (None: recompute)
    fingerprint: Fingerprint,
    missing_members: i64,
    lock_note: String,
    error_note: String,
    link_note: String,
}

impl Entry {
    fn new(item: BasketItem, key: String) -> Entry {
        Entry {
            item,
            key,
            member_keys: Vec::new(),
            measure: Measure::default(),
            member_sizes: Vec::new(),
            fingerprint: None,
            missing_members: 0,
            lock_note: String::new(),
            error_note: String::new(),
            link_note: String::new(),
        }
    }

    fn group(&self) -> bool {
        self.item.kind == ChangeKind::Group
    }

    fn covered(&self) -> Vec<String> {
        if self.group() {
            self.member_keys.clone()
        } else {
            vec![self.key.clone()]
        }
    }

    /// The item as handed out: with its keys.
    fn out(&self) -> BasketItem {
        let mut item = self.item.clone();
        item.key = self.key.clone();
        item.member_keys = self.member_keys.clone();
        item
    }

    /// The paths it covers as shown, compared as paths are ([`path_key`]): what lock checks name.
    fn shown_keys(&self) -> Vec<String> {
        if self.group() {
            self.item.members.iter().map(|m| path_key(m)).collect()
        } else {
            vec![path_key(&self.item.path)]
        }
    }
}

// --------------------------------------------------------------------------- keys

/// A path as the basket compares it (`normcase(normpath(path))` of this system).
pub fn path_key(path: &str) -> String {
    if cfg!(windows) {
        nt_normcase(&nt_normpath(path))
    } else {
        posix_normpath(path)
    }
}

const SEP: char = std::path::MAIN_SEPARATOR;

/// A path as shown: the lossy form of the path the file system knows (the one file operations
/// report back, so results find their items).
fn shown(os: &Path) -> String {
    os.to_string_lossy().into_owned()
}

/// A path as the protocol writes it: what is not Unicode escaped as 0.3.4 sent it
/// ([`sk_store::names::printable`]); for the front ends only, never compared.
pub fn printable_path(os: &Path) -> String {
    sk_store::names::printable(encode_name(os.as_os_str())).into_owned()
}

/// A group's members as the file system names them (items made without them: from the shown).
fn os_members_of(item: &BasketItem) -> Vec<PathBuf> {
    if item.os_members.len() == item.members.len() {
        item.os_members.clone()
    } else {
        item.members.iter().map(PathBuf::from).collect()
    }
}

fn prefix(key: &str) -> String {
    if key.ends_with(SEP) {
        key.to_string()
    } else {
        format!("{key}{SEP}")
    }
}

fn dirname(key: &str) -> String {
    if cfg!(windows) {
        nt_dirname(key)
    } else {
        posix_dirname(key)
    }
}

fn ancestors_or_self(key: &str) -> Vec<String> {
    let mut out = vec![key.to_string()];
    let mut cur = key.to_string();
    loop {
        let up = dirname(&cur);
        if up == cur || up.is_empty() {
            return out;
        }
        out.push(up.clone());
        cur = up;
    }
}

/// One name as [`path_key`] compares it.
fn fold_name(name: &str) -> String {
    if cfg!(windows) {
        nt_normcase(name)
    } else {
        name.to_string()
    }
}

/// A name kept exactly in a key: NUL (no name holds one) and its bytes in hex.
fn exact_name(raw: &[u8]) -> String {
    let mut out = String::with_capacity(1 + raw.len() * 2);
    out.push('\0');
    for b in raw {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// `key` followed by one more name.
fn push_name(key: &mut String, part: &str) {
    if !key.ends_with(SEP) {
        key.push(SEP);
    }
    key.push_str(part);
}

fn item_id(key: &str, group: bool) -> String {
    let mut h = Sha256::new();
    h.update(if group {
        b"group:".as_slice()
    } else {
        b"path:".as_slice()
    });
    h.update(key.as_bytes());
    h.finalize()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn anchor(path: &str) -> String {
    let abs = super::paths::absolute(Path::new(path));
    let s = abs.to_string_lossy();
    if cfg!(windows) && s.as_bytes().get(1) == Some(&b':') {
        return format!("{}{SEP}", &s[..2]);
    }
    SEP.to_string()
}

/// Mount point of the volume holding a scan root (falls back to the path's drive or `/`).
pub fn default_volume_of(root_path: &str) -> String {
    match crate::volume::volume_for(Path::new(root_path)) {
        Ok(v) if !v.mount_point.is_empty() => v.mount_point,
        _ => anchor(root_path),
    }
}

fn kind_name(kind: Kind) -> ItemKind {
    match kind {
        Kind::File => ChangeKind::File,
        Kind::Dir => ChangeKind::Dir,
        Kind::Link => ChangeKind::Link,
        Kind::Other => ChangeKind::Other,
    }
}

fn group_name(folder_path: &str, count: usize) -> String {
    let norm = if cfg!(windows) {
        nt_normpath(folder_path)
    } else {
        posix_normpath(folder_path)
    };
    let base = norm.rsplit(['\\', '/']).next().unwrap_or("");
    let folder = if base.is_empty() { folder_path } else { base };
    group_label(folder, count)
}

/// 「<folder> 里的 <count> 个小项」 for the folder's name as shown.
fn group_label(folder: &str, count: usize) -> String {
    fill(
        text("group_name"),
        &[("folder", folder.into()), ("count", count.into())],
    )
}

// --------------------------------------------------------------------------- measuring

/// Digest of the node state a measure depends on (store, ids, ranges, totals, own size, flags).
fn fingerprint(nodes: &Nodes, ids: &[NodeId]) -> [u8; 16] {
    let mut h = Sha256::new();
    h.update((nodes.parents().as_ptr() as usize).to_le_bytes());
    h.update((nodes.len() as u64).to_le_bytes());
    for &i in ids {
        h.update(i.to_le_bytes());
    }
    for &i in ids {
        h.update(nodes.child_start(i).to_le_bytes());
        h.update(nodes.child_count(i).to_le_bytes());
        h.update(nodes.tot_size(i).to_le_bytes());
        h.update(nodes.tot_alloc(i).to_le_bytes());
        h.update(nodes.tot_files(i).to_le_bytes());
        h.update(nodes.tot_dirs(i).to_le_bytes());
        h.update(nodes.size(i).to_le_bytes());
        h.update(nodes.alloc(i).to_le_bytes());
        h.update(nodes.flags_raw(i).to_le_bytes());
        h.update(nodes.nlink(i).to_le_bytes());
    }
    h.finalize()[..16].try_into().unwrap()
}

/// The longest path below `top` (its subtree `below`, parents before children: breadth first),
/// in UTF-16 units after `top`'s own path.
fn longest_below(nodes: &Nodes, top: NodeId, below: &[NodeId]) -> usize {
    let mut rel: HashMap<NodeId, usize> = HashMap::from([(top, 0)]);
    let mut best = 0;
    for &n in below {
        let parent = nodes.parent(n);
        let Some(&at) = (parent >= 0)
            .then(|| rel.get(&(parent as NodeId)))
            .flatten()
        else {
            continue;
        };
        let len = at + 1 + nodes.name(n).encode_utf16().count();
        if nodes.is_dir(n) {
            rel.insert(n, len);
        }
        best = best.max(len);
    }
    best
}

/// Size, counts and freeable bytes of `ids` (each with its subtree), §2.3. `members`: the
/// nodes are a group's members, so a member folder counts as a folder itself.
fn measure(nodes: &Nodes, ids: &[NodeId], members: bool) -> Measure {
    let mut out = Measure::default();
    let mut covered: Vec<NodeId> = Vec::new();
    for &node in ids {
        let dup = nodes.flags(node).intersects(Flags::HARDLINK_DUP);
        if nodes.is_dir(node) {
            let below = subtree_ids(nodes, node).unwrap_or_default();
            if cfg!(windows) && !members && ids.len() == 1 {
                out.longest = Some(longest_below(nodes, node, &below));
            }
            covered.extend(below);
            let (size, alloc) = (nodes.tot_size(node), nodes.tot_alloc(node));
            out.files += nodes.tot_files(node) as i64;
            out.dirs += nodes.tot_dirs(node) as i64 + members as i64;
            out.member_sizes.push(size.max(alloc));
            out.size += size;
            out.base += alloc;
            continue;
        }
        if !members && ids.len() == 1 {
            out.longest = Some(0);
        }
        covered.push(node);
        let size = nodes.size(node);
        out.size += size;
        out.base += if dup { 0 } else { nodes.alloc(node) };
        out.files += (nodes.kind(node) == Kind::File) as i64;
        out.member_sizes.push(size.max(nodes.alloc(node)));
    }
    for &i in &covered {
        let flags = nodes.flags(i);
        let kind = nodes.kind(i);
        let counted = !flags.intersects(Flags::HARDLINK_DUP);
        let cloud = flags.intersects(Flags::CLOUD) && kind != Kind::Dir;
        let nlink = nodes.nlink(i) as i64;
        // a monitored MFT tree holds ids with and without the record's reuse count
        let ino = ino_key(nodes.ino(i));
        let linked = kind == Kind::File && nlink > 1 && ino != 0 && !cloud;
        let alloc = nodes.alloc(i);
        if cloud && kind == Kind::File {
            out.online_files += 1;
            out.online_bytes += (nodes.size(i) - alloc).max(0);
        }
        if counted && (cloud || linked) {
            // a placeholder frees nothing locally; links are counted by the basket-wide pass
            out.base -= alloc;
        }
        if linked {
            out.ino.push(ino);
            out.link_alloc.push(alloc);
            out.nlink.push(nlink);
        }
    }
    out.base = out.base.max(0);
    out
}

// --------------------------------------------------------------------------- the basket

/// Mount point of the volume holding a scan root.
pub type VolumeOf = Box<dyn Fn(&str) -> String + Send + Sync>;

struct Inner {
    entries: Vec<Entry>,
    /// covered key → item id, sorted
    cover: BTreeMap<String, String>,
    /// folder key → id of its group
    groups: HashMap<String, String>,
    volume_of: VolumeOf,
    /// scan root path → mount point
    volumes: HashMap<String, String>,
    /// during one add(): absorbed id → its path and key
    absorbed_paths: HashMap<String, (String, String)>,
    /// during one add(): folder → names it holds twice
    shared: HashMap<NodeId, HashSet<Vec<u8>>>,
    /// during one add(): folder → its names that compare the same as another one's
    twins: HashMap<NodeId, HashSet<String>>,
    /// during one add(): the plugin that adds, "" for the user
    plugin: String,
    version: u64,
}

/// The delete basket.
pub struct Basket {
    inner: Mutex<Inner>,
}

impl Default for Basket {
    fn default() -> Self {
        Basket::new(None)
    }
}

impl Basket {
    /// `volume_of`: scan root path → mount point (default: [`default_volume_of`]).
    pub fn new(volume_of: Option<VolumeOf>) -> Basket {
        Basket {
            inner: Mutex::new(Inner {
                entries: Vec::new(),
                cover: BTreeMap::new(),
                groups: HashMap::new(),
                volume_of: volume_of.unwrap_or_else(|| Box::new(default_volume_of)),
                volumes: HashMap::new(),
                absorbed_paths: HashMap::new(),
                shared: HashMap::new(),
                plugin: String::new(),
                twins: HashMap::new(),
                version: 0,
            }),
        }
    }

    // ------------------------------------------------------------------ queries

    pub fn len(&self) -> usize {
        self.inner.lock().entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Bumped by every change (pushes compare it).
    pub fn version(&self) -> u64 {
        self.inner.lock().version
    }

    /// Copies of the items, in the order they were added.
    pub fn items(&self) -> Vec<BasketItem> {
        self.inner.lock().entries.iter().map(Entry::out).collect()
    }

    pub fn get(&self, id: &str) -> Option<BasketItem> {
        let g = self.inner.lock();
        g.entries.iter().find(|e| e.item.id == id).map(Entry::out)
    }

    /// How many of the folders `inside` go with each item, by the item's id. One that is an item
    /// itself is not in it; one that is a member of a group is.
    pub fn holding(&self, nodes: &Nodes, inside: &[NodeId]) -> HashMap<String, i64> {
        let mut g = self.inner.lock();
        let mut out = HashMap::new();
        for &id in inside {
            let key = g.node_key(nodes, id);
            let Some(item) = g.covering(&key) else {
                continue;
            };
            if !g.entries.iter().any(|e| !e.group() && e.key == key) {
                *out.entry(item).or_insert(0) += 1;
            }
        }
        g.twins.clear();
        out
    }

    /// Id of the item that covers `path` (it or an ancestor is in the basket), else None. By the
    /// path alone: an item kept apart from a case twin is found by its key only.
    pub fn contains(&self, path: &str) -> Option<String> {
        self.inner.lock().covering(&path_key(path))
    }

    /// Volume mount point → bytes the basket would free (ready and locked items).
    pub fn freeable(&self) -> HashMap<String, i64> {
        let g = self.inner.lock();
        let mut out = HashMap::new();
        for e in &g.entries {
            if matches!(e.item.status, ItemStatus::Ready | ItemStatus::Locked) {
                *out.entry(e.item.volume.clone()).or_insert(0) += e.item.alloc;
            }
        }
        out
    }

    /// What executing `ids` (default: everything) touches: item paths and group members.
    /// Missing and protected items are left out.
    pub fn targets(&self, ids: Option<&[String]>) -> Vec<Target> {
        let g = self.inner.lock();
        let chosen: Vec<&Entry> = match ids {
            None => g.entries.iter().collect(),
            Some(ids) => ids
                .iter()
                .filter_map(|id| g.entries.iter().find(|e| e.item.id == *id))
                .collect(),
        };
        Self::targets_of(chosen)
    }

    /// What executing exactly the items the user confirmed runs (`(id, rev)` as they were
    /// shown), as [`Basket::targets`]; or, when one of them left the basket or its `rev` moved
    /// since (it covers more now, or was added anew), the ids of those, and nothing runs.
    /// Items added beside the confirmed ones are not part of it. One step under the lock.
    pub fn confirmed_targets(
        &self,
        confirmed: &[(String, u64)],
    ) -> Result<Vec<Target>, Vec<String>> {
        let g = self.inner.lock();
        let by_id: HashMap<&str, &Entry> =
            g.entries.iter().map(|e| (e.item.id.as_str(), e)).collect();
        let mut chosen: Vec<&Entry> = Vec::with_capacity(confirmed.len());
        let mut seen: HashSet<&str> = HashSet::new();
        let mut changed: Vec<String> = Vec::new();
        for (id, rev) in confirmed {
            match by_id.get(id.as_str()) {
                Some(e) if e.item.rev == *rev => {
                    if seen.insert(id.as_str()) {
                        chosen.push(e); // once, however often it is named
                    }
                }
                _ => changed.push(id.clone()),
            }
        }
        if !changed.is_empty() {
            return Err(changed);
        }
        Ok(Self::targets_of(chosen))
    }

    fn targets_of(chosen: Vec<&Entry>) -> Vec<Target> {
        let mut out = Vec::new();
        for e in chosen {
            if matches!(e.item.status, ItemStatus::Missing | ItemStatus::Protected) {
                continue;
            }
            if e.group() {
                let n = e.item.members.len();
                let sizes = if e.member_sizes.len() == n {
                    e.member_sizes.clone()
                } else {
                    vec![0; n]
                };
                let members = e.item.members.iter().zip(os_members_of(&e.item));
                for (((p, os), s), k) in members.zip(sizes).zip(&e.member_keys) {
                    out.push(Target {
                        item: e.item.id.clone(),
                        path: p.clone(),
                        os_path: os,
                        size: s,
                        bytes: None,
                        root: e.item.root.clone(),
                        key: k.clone(),
                        longest: None,
                    });
                }
            } else {
                out.push(Target {
                    item: e.item.id.clone(),
                    path: e.item.path.clone(),
                    os_path: e.item.os_path.clone(),
                    size: e.item.size.max(e.measure.base).max(e.item.alloc),
                    // what the scan measured (an item put back by an undo: as it was then)
                    bytes: Some(e.item.size),
                    root: e.item.root.clone(),
                    key: e.key.clone(),
                    longest: e.measure.longest,
                });
            }
        }
        out
    }

    /// Paths to hand to [`super::locks::find_lockers`] (item paths; members of groups).
    pub fn lock_targets(&self) -> Vec<String> {
        self.targets(None).into_iter().map(|t| t.path).collect()
    }

    // ------------------------------------------------------------------ changes

    /// Add nodes of one scan (`nodes`: a reader's view of its store). With `members`, `nodes`
    /// is one folder and the members (its direct children) become one small-item group.
    pub fn add(
        &self,
        nodes: &Nodes,
        scan_id: &str,
        ids: &[i64],
        members: Option<&[i64]>,
    ) -> Result<AddResult, BasketError> {
        self.add_for(nodes, scan_id, ids, members, "")
    }

    /// These were chosen in a picture that a plugin had changed.
    pub fn chosen_during(&self, ids: &[String], plugin: &str) {
        let mut g = self.inner.lock();
        for e in g.entries.iter_mut().filter(|e| ids.contains(&e.item.id)) {
            e.item.during = plugin.to_owned();
        }
    }

    /// The plugins whose pictures items were chosen in, by the item's id.
    pub fn during(&self) -> HashMap<String, String> {
        let g = self.inner.lock();
        let some = g.entries.iter().filter(|e| !e.item.during.is_empty());
        some.map(|e| (e.item.id.clone(), e.item.during.clone()))
            .collect()
    }

    /// How many items a plugin has here, and how much space they take.
    pub fn of_plugin(&self, plugin: &str) -> (i64, i64) {
        let g = self.inner.lock();
        let own = g.entries.iter().filter(|e| e.item.plugin == plugin);
        own.fold((0, 0), |a, e| (a.0 + 1, a.1 + e.item.alloc))
    }

    /// What would come of [`Basket::add_for`], one item after the other: why it is refused; None:
    /// it would be in the basket (or is).
    pub fn refuses(&self, nodes: &Nodes, ids: &[i64], plugin: &str) -> Vec<Option<String>> {
        let mut g = self.inner.lock();
        g.plugin = plugin.to_owned();
        let one = |g: &mut Inner, node: i64| {
            if let Some(bad) = g.check_node(nodes, node) {
                return Some(bad.to_string());
            }
            if let Some(reason) = protected_reason(&Inner::node_path(nodes, node).0) {
                return Some(reason);
            }
            let key = g.node_key(nodes, node as NodeId);
            match g.covering(&key) {
                Some(_) => None,
                None => g.not_for_a_plugin(&key),
            }
        };
        let out = ids.iter().map(|&n| one(&mut g, n)).collect();
        g.plugin.clear();
        g.shared.clear();
        g.twins.clear();
        out
    }

    /// As [`Basket::add`], for a plugin (its id): what is new is marked as its. What the user had
    /// there already stays the user's.
    pub fn add_for(
        &self,
        nodes: &Nodes,
        scan_id: &str,
        ids: &[i64],
        members: Option<&[i64]>,
        plugin: &str,
    ) -> Result<AddResult, BasketError> {
        let mut g = self.inner.lock();
        let mut result = AddResult::default();
        match members {
            Some(members) => {
                if ids.len() != 1 {
                    return Err(BasketError::GroupFolder);
                }
                g.add_group(nodes, scan_id, ids[0], members, &mut result);
            }
            None => {
                g.plugin = plugin.to_owned();
                for &node in ids {
                    g.add_node(nodes, scan_id, node, &mut result);
                }
                g.plugin.clear();
            }
        }
        // an item added and absorbed within this call is simply merged into its absorber
        let gone: HashSet<String> = result
            .absorbed
            .iter()
            .filter(|a| result.added.contains(a))
            .cloned()
            .collect();
        if !gone.is_empty() {
            result.added.retain(|i| !gone.contains(i));
            result.absorbed.retain(|i| !gone.contains(i));
            let mut gone: Vec<&String> = gone.iter().collect();
            gone.sort();
            for id in gone {
                let (path, key) = g.absorbed_paths.get(id).cloned().unwrap_or_default();
                if !path.is_empty()
                    && let Some(into) = g.covering(&key)
                {
                    result.merged.push(Merged { path, into });
                }
            }
        }
        g.absorbed_paths.clear();
        g.shared.clear();
        g.twins.clear();
        g.settle();
        Ok(result)
    }

    pub fn remove(&self, ids: &[String]) {
        let mut g = self.inner.lock();
        for id in ids {
            if let Some(pos) = g.pos(id) {
                g.drop_at(pos);
            }
        }
        g.settle();
    }

    pub fn clear(&self) {
        let mut g = self.inner.lock();
        g.entries.clear();
        g.cover.clear();
        g.groups.clear();
        g.version += 1;
    }

    /// Find every item again in its scan's tree; recompute what changed (after tree changes).
    ///
    /// Items whose scan is closed (`store_of` returns None) keep what is known. Returns the ids
    /// of items that are newly missing (the service removes them and tells the user, UI-W5-48).
    pub fn refresh(&self, store_of: &mut dyn FnMut(&str) -> Option<Store>) -> Vec<String> {
        // The items' scans first; then each store is read before the basket is locked again: the
        // order `add` takes them in (its caller reads the store, then adds). Locking the basket and
        // then reading a store, with a file change's write waiting for that store, could leave
        // this, an add and the change waiting for one another for ever.
        let scans: Vec<String> = {
            let g = self.inner.lock();
            let mut ids: Vec<String> = g.entries.iter().map(|e| e.item.scan_id.clone()).collect();
            ids.sort();
            ids.dedup();
            ids
        };
        // the store of each scan, grouped (scans can share one)
        let mut stores: Vec<(Store, Vec<String>)> = Vec::new();
        for id in scans {
            let Some(s) = store_of(&id) else { continue };
            match stores.iter_mut().find(|(k, _)| k.ptr_eq(&s)) {
                Some((_, ids)) => ids.push(id),
                None => stores.push((s, vec![id])),
            }
        }
        let mut newly_missing: Vec<String> = Vec::new();
        for (store, ids) in &stores {
            let nodes = store.read();
            let mut g = self.inner.lock();
            let mut index = PathIndex::new();
            for e in g
                .entries
                .iter_mut()
                .filter(|e| ids.contains(&e.item.scan_id))
            {
                // found by the names the file system has (the shown ones may have lost some)
                let paths: Vec<PathBuf> = if e.group() {
                    os_members_of(&e.item)
                } else {
                    vec![e.item.os_path.clone()]
                };
                let found_at: Vec<Option<NodeId>> = paths
                    .iter()
                    .map(|p| index.locate(&nodes, encode_name(p.as_os_str())).0)
                    .collect();
                let found: Vec<NodeId> = found_at.iter().flatten().copied().collect();
                let was = e.item.status;
                if found.is_empty() {
                    e.missing_members = if e.group() { paths.len() as i64 } else { 0 };
                    e.measure = Measure::default();
                    e.fingerprint = None;
                    e.item.status = ItemStatus::Missing;
                    if was != ItemStatus::Missing {
                        newly_missing.push(e.item.id.clone());
                    }
                    continue;
                }
                e.missing_members = if e.group() {
                    (paths.len() - found.len()) as i64
                } else {
                    0
                };
                if e.group() {
                    e.item.name = group_name(&e.item.path, found.len());
                }
                let mark = Some(fingerprint(&nodes, &found));
                if mark != e.fingerprint {
                    e.measure = measure(&nodes, &found, e.group());
                    e.fingerprint = mark;
                    if e.group() {
                        let sizes: HashMap<NodeId, i64> = found
                            .iter()
                            .copied()
                            .zip(e.measure.member_sizes.iter().copied())
                            .collect();
                        e.member_sizes = found_at
                            .iter()
                            .map(|n| n.and_then(|n| sizes.get(&n).copied()).unwrap_or(0))
                            .collect();
                    }
                }
                e.item.status = Inner::status(e, true);
            }
        }
        let mut g = self.inner.lock();
        g.settle();
        // in the basket's order
        let at: HashMap<&str, usize> = g
            .entries
            .iter()
            .enumerate()
            .map(|(i, e)| (e.item.id.as_str(), i))
            .collect();
        newly_missing.sort_by_key(|id| at.get(id.as_str()).copied().unwrap_or(usize::MAX));
        newly_missing
    }

    /// Apply [`super::locks::find_lockers`] results: items (or members) held open become `locked`.
    pub fn set_lockers(&self, lockers: &HashMap<String, Vec<String>>) {
        self.apply_lockers(None, lockers);
    }

    /// [`Basket::set_lockers`] for the items covering the paths `checked` only (what one check
    /// asked about, e.g. the items just added); the others keep what they had.
    pub fn set_lockers_for(&self, checked: &[String], lockers: &HashMap<String, Vec<String>>) {
        let asked: HashSet<String> = checked.iter().map(|p| path_key(p)).collect();
        self.apply_lockers(Some(&asked), lockers);
    }

    fn apply_lockers(
        &self,
        only: Option<&HashSet<String>>,
        lockers: &HashMap<String, Vec<String>>,
    ) {
        let mut g = self.inner.lock();
        let held: HashMap<String, &Vec<String>> = lockers
            .iter()
            .filter(|(_, n)| !n.is_empty())
            .map(|(p, n)| (path_key(p), n))
            .collect();
        for e in g.entries.iter_mut() {
            if let Some(only) = only
                && !e.shown_keys().iter().any(|k| only.contains(k))
            {
                continue;
            }
            let mut names: Vec<String> = Vec::new();
            for k in e.shown_keys() {
                for n in held.get(&k).map(|v| v.as_slice()).unwrap_or(&[]) {
                    if !names.contains(n) {
                        names.push(n.clone());
                    }
                }
            }
            e.lock_note = if names.is_empty() {
                String::new()
            } else {
                fill(
                    text("locked"),
                    &[("names", names.join(text("list_sep")).into())],
                )
            };
            if matches!(e.item.status, ItemStatus::Ready | ItemStatus::Locked) {
                e.item.status = Inner::status(e, false);
            }
        }
        g.settle();
    }

    /// Take executed paths out of the basket: done items leave it, groups lose done members,
    /// failures stay with their reason (UI-W5-43). Each result comes with the [`Target`] it is
    /// for (by its key: two targets can show the same path). Returns what left (for undo:
    /// [`Basket::reinstate`]).
    pub fn apply_results<'r>(
        &self,
        results: impl IntoIterator<Item = (&'r Target, &'r OpResult)>,
    ) -> Vec<BasketItem> {
        let mut g = self.inner.lock();
        let by_key: HashMap<String, &OpResult> = results
            .into_iter()
            .map(|(t, r)| (t.key.clone(), r))
            .collect();
        let mut left = Vec::new();
        let ids: Vec<String> = g.entries.iter().map(|e| e.item.id.clone()).collect();
        for id in ids {
            let Some(pos) = g.pos(&id) else { continue };
            {
                let e = &mut g.entries[pos];
                if e.covered().iter().any(|k| by_key.contains_key(k)) {
                    e.error_note.clear();
                }
            }
            if g.entries[pos].group() {
                g.apply_group(pos, &by_key, &mut left);
                continue;
            }
            let Some(res) = by_key.get(&g.entries[pos].key) else {
                continue;
            };
            if res.ok {
                let mut item = g.entries[pos].out();
                item.members.clear();
                item.os_members.clear();
                item.member_keys.clear();
                left.push(item);
                g.drop_at(pos);
                continue;
            }
            let e = &mut g.entries[pos];
            e.error_note = fill(text("failed"), &[("message", res.message.clone().into())]);
            if res.code == OpCode::Missing {
                e.item.status = ItemStatus::Missing;
            } else if res.code == OpCode::Locked {
                e.lock_note = res.message.clone();
                e.item.status = ItemStatus::Locked;
            }
        }
        g.settle();
        left
    }

    /// Put items back (undo of a move to the trash); numbers are recomputed by [`Basket::refresh`].
    pub fn reinstate(&self, items: &[BasketItem]) -> AddResult {
        let mut g = self.inner.lock();
        let mut result = AddResult::default();
        for item in items {
            let mut known = Measure {
                base: item.alloc,
                size: item.size,
                files: item.files,
                dirs: item.dirs,
                ..Measure::default()
            };
            if item.kind == ChangeKind::Group {
                let keys: Vec<String> = if item.member_keys.len() == item.members.len() {
                    item.member_keys.clone()
                } else {
                    item.members.iter().map(|m| path_key(m)).collect()
                };
                known.member_sizes = vec![0; keys.len()];
                let folder_key = if item.key.is_empty() {
                    path_key(&item.path)
                } else {
                    item.key.clone()
                };
                g.insert_group(
                    (&item.path, &item.os_path, &folder_key),
                    &item.scan_id,
                    &item.volume,
                    &item.root,
                    item.members.clone(),
                    os_members_of(item),
                    keys,
                    known,
                    None,
                    &mut result,
                );
                continue;
            }
            let mut copy = item.clone();
            copy.status = ItemStatus::Ready;
            copy.note.clear();
            let key = if item.key.is_empty() {
                path_key(&item.path)
            } else {
                item.key.clone()
            };
            let mut entry = Entry::new(copy, key);
            entry.measure = known;
            g.insert(entry, &mut result, true);
        }
        g.settle();
        result
    }
}

impl Inner {
    fn pos(&self, id: &str) -> Option<usize> {
        self.entries.iter().position(|e| e.item.id == id)
    }

    fn covering(&self, key: &str) -> Option<String> {
        ancestors_or_self(key)
            .into_iter()
            .find_map(|k| self.cover.get(&k).cloned())
    }

    /// Ids of items with a covered key strictly below `key`.
    fn below(&self, key: &str) -> Vec<String> {
        let p = prefix(key);
        let mut ids: Vec<String> = Vec::new();
        for (k, id) in self.cover.range(p.clone()..) {
            if !k.starts_with(&p) {
                break;
            }
            if !ids.contains(id) {
                ids.push(id.clone());
            }
        }
        ids
    }

    fn index_add(&mut self, id: &str, keys: &[String]) {
        for k in keys {
            self.cover.insert(k.clone(), id.to_string());
        }
    }

    fn index_remove(&mut self, keys: &[String]) {
        for k in keys {
            self.cover.remove(k);
        }
    }

    fn drop_at(&mut self, pos: usize) {
        let e = self.entries.remove(pos);
        self.index_remove(&e.covered());
        if e.group() && self.groups.get(&e.key) == Some(&e.item.id) {
            self.groups.remove(&e.key);
        }
        self.version += 1;
    }

    fn drop_id(&mut self, id: &str) {
        if let Some(pos) = self.pos(id) {
            self.drop_at(pos);
        }
    }

    fn volume(&mut self, nodes: &Nodes, node: NodeId) -> String {
        let root_path = root_path(nodes, node);
        if let Some(v) = self.volumes.get(&root_path) {
            return v.clone();
        }
        let v = (self.volume_of)(&root_path);
        self.volumes.insert(root_path, v.clone());
        v
    }

    /// Names more than one entry of `folder` has (cached for one add).
    fn shared_names(&mut self, nodes: &Nodes, folder: NodeId) -> &HashSet<Vec<u8>> {
        self.shared.entry(folder).or_insert_with(|| {
            let mut seen: HashSet<&[u8]> = HashSet::new();
            let mut twice: HashSet<Vec<u8>> = HashSet::new();
            for c in nodes.children(folder) {
                let name = nodes.name_bytes(c);
                if !seen.insert(name) {
                    twice.insert(name.to_vec());
                }
            }
            twice
        })
    }

    /// Names of `folder` that compare the same as another of its names (folded as paths are,
    /// shown with U+FFFD for what is not Unicode) without being the same bytes (cached for one
    /// add).
    fn twin_names(&mut self, nodes: &Nodes, folder: NodeId) -> &HashSet<String> {
        self.twins.entry(folder).or_insert_with(|| {
            let mut first: HashMap<String, &[u8]> = HashMap::new();
            let mut twins: HashSet<String> = HashSet::new();
            for c in nodes.children(folder) {
                let folded = fold_name(&nodes.name(c));
                let raw = nodes.name_bytes(c);
                match first.get(&folded) {
                    Some(seen) if *seen != raw => {
                        twins.insert(folded);
                    }
                    Some(_) => {}
                    None => {
                        first.insert(folded, raw);
                    }
                }
            }
            twins
        })
    }

    /// The key of a node (module docs): its path as [`path_key`] compares it, with each name its
    /// folder holds in another spelling that compares the same kept exactly.
    fn node_key(&mut self, nodes: &Nodes, node: NodeId) -> String {
        let mut line: Vec<NodeId> = std::iter::once(node).chain(nodes.ancestors(node)).collect();
        line.reverse();
        // the scan root's own name is a path
        let mut key = path_key(&nodes.name(line[0]));
        for &n in &line[1..] {
            let name = nodes.name(n);
            let folded = fold_name(&name);
            let parent = nodes.parent(n);
            let twin = parent >= 0 && self.twin_names(nodes, parent as NodeId).contains(&folded);
            if twin {
                push_name(&mut key, &exact_name(nodes.name_bytes(n)));
            } else {
                push_name(&mut key, &folded);
            }
        }
        key
    }

    fn check_node(&mut self, nodes: &Nodes, node: i64) -> Option<&'static str> {
        if node <= 0
            || node as usize >= nodes.len()
            || nodes.flags(node as NodeId).intersects(Flags::GONE)
        {
            return Some(text("bad_node"));
        }
        let node = node as NodeId;
        let line: Vec<NodeId> = std::iter::once(node).chain(nodes.ancestors(node)).collect();
        if line
            .iter()
            .any(|&n| nodes.flags(n).intersects(Flags::VIRTUAL))
        {
            return Some(text("virtual"));
        }
        // the scan root's own name is a path
        let below: Vec<NodeId> = line
            .iter()
            .copied()
            .filter(|&n| nodes.depth(n) > 1)
            .collect();
        // a name no path can hold: its path names something else, or nothing
        if below.iter().any(|&n| unnameable(&nodes.name(n))) {
            return Some(text("bad_name"));
        }
        // the very same name twice in one folder: the path opens one of them
        for &n in &below {
            let parent = nodes.parent(n);
            if parent >= 0
                && self
                    .shared_names(nodes, parent as NodeId)
                    .contains(nodes.name_bytes(n))
            {
                return Some(text("dup_name"));
            }
        }
        if win32_trims(&nodes.path_lossy(node)) {
            return Some(text("trailing_name"));
        }
        None
    }

    /// (shown, as the file system names it) of a node; a bad node: its number.
    fn node_path(nodes: &Nodes, node: i64) -> (String, PathBuf) {
        if node > 0 && (node as usize) < nodes.len() {
            let os = nodes.path(node as NodeId);
            (shown(&os), os)
        } else {
            (node.to_string(), PathBuf::from(node.to_string()))
        }
    }

    fn add_node(&mut self, nodes: &Nodes, scan_id: &str, node: i64, result: &mut AddResult) {
        let bad = self.check_node(nodes, node);
        let (path, os_path) = Self::node_path(nodes, node);
        if let Some(bad) = bad {
            result.refused.push(Refused {
                path: printable_path(&os_path),
                reason: bad.to_string(),
            });
            return;
        }
        if let Some(reason) = protected_reason(&path) {
            result.refused.push(Refused {
                path: printable_path(&os_path),
                reason,
            });
            return;
        }
        let id = node as NodeId;
        let key = self.node_key(nodes, id);
        if let Some(into) = self.covering(&key) {
            result.merged.push(Merged { path, into });
            return;
        }
        if let Some(reason) = self.not_for_a_plugin(&key) {
            result.refused.push(Refused {
                path: printable_path(&os_path),
                reason,
            });
            return;
        }
        let item = BasketItem {
            id: item_id(&key, false),
            path: path.clone(),
            os_path,
            name: if nodes.depth(id) > 1 {
                nodes.name(id).into_owned()
            } else {
                path.clone()
            },
            kind: kind_name(nodes.kind(id)),
            scan_id: scan_id.to_string(),
            members: Vec::new(),
            os_members: Vec::new(),
            alloc: 0,
            size: 0,
            files: 0,
            dirs: 0,
            online_files: 0,
            online_bytes: 0,
            volume: self.volume(nodes, id),
            root: root_path(nodes, id),
            status: ItemStatus::Ready,
            note: String::new(),
            key: String::new(),
            member_keys: Vec::new(),
            rev: 0,
            plugin: self.plugin.clone(),
            during: String::new(),
        };
        let mut entry = Entry::new(item, key);
        entry.measure = measure(nodes, &[id], false);
        entry.fingerprint = Some(fingerprint(nodes, &[id]));
        self.insert(entry, result, false);
    }

    /// Why the plugin that adds may not put an item here; None for the user. What the user (or
    /// another plugin) put there must not vanish into a plugin's larger item: it would be taken out
    /// with that one, and be counted as the plugin's.
    fn not_for_a_plugin(&self, key: &str) -> Option<String> {
        if self.plugin.is_empty() {
            return None;
        }
        let entry = |id: &String| self.pos(id).map(|p| &self.entries[p].item);
        if let Some(other) = self
            .below(key)
            .iter()
            .filter_map(entry)
            .find(|i| i.plugin != self.plugin)
        {
            return Some(crate::tr!(
                "里面的 {path} 已经在删除篮里，不是这个插件放的：要放整个文件夹，由你自己来",
                path = other.path.as_str()
            ));
        }
        let own = self.entries.iter().filter(|e| e.item.plugin == self.plugin);
        (own.count() >= PLUGIN_ITEMS)
            .then(|| crate::tr!("一个插件最多往删除篮里放 {n} 项", n = PLUGIN_ITEMS))
    }

    fn add_group(
        &mut self,
        nodes: &Nodes,
        scan_id: &str,
        folder: i64,
        members: &[i64],
        result: &mut AddResult,
    ) {
        let mut bad = self.check_node(nodes, folder);
        let (folder_path, folder_os) = Self::node_path(nodes, folder);
        if bad.is_none() && !nodes.is_dir(folder as NodeId) {
            bad = Some(text("not_folder"));
        }
        if let Some(bad) = bad {
            result.refused.push(Refused {
                path: printable_path(&folder_os),
                reason: bad.to_string(),
            });
            return;
        }
        let folder_key = self.node_key(nodes, folder as NodeId);
        if let Some(into) = self.covering(&folder_key) {
            result.merged.push(Merged {
                path: folder_path,
                into,
            });
            return;
        }
        let mut paths = Vec::new();
        let mut os_paths = Vec::new();
        let mut keys = Vec::new();
        let mut ids: Vec<NodeId> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for &m in members {
            let mut bad = self.check_node(nodes, m).map(str::to_string);
            let (path, os) = Self::node_path(nodes, m);
            if bad.is_none() && nodes.parent(m as NodeId) as i64 != folder {
                bad = Some(text("not_member").to_string());
            }
            if let Some(reason) = bad.or_else(|| protected_reason(&path)) {
                result.refused.push(Refused {
                    path: printable_path(&os),
                    reason,
                });
                continue;
            }
            let key = self.node_key(nodes, m as NodeId);
            if !seen.insert(key.clone()) {
                continue;
            }
            if let Some(into) = self.covering(&key) {
                result.merged.push(Merged { path, into });
                continue;
            }
            paths.push(path);
            os_paths.push(os);
            keys.push(key);
            ids.push(m as NodeId);
        }
        if paths.is_empty() {
            return;
        }
        let f = folder as NodeId;
        let volume = self.volume(nodes, f);
        let m = measure(nodes, &ids, true);
        let fp = fingerprint(nodes, &ids);
        self.insert_group(
            (&folder_path, &folder_os, &folder_key),
            scan_id,
            &volume,
            &root_path(nodes, f),
            paths,
            os_paths,
            keys,
            m,
            Some(fp),
            result,
        );
    }

    /// Add members to the group of `folder` (shown, as the file system names it, its key; made if
    /// needed). `os_paths` and `keys` parallel to `paths`. `measure` covers the given members;
    /// `fp` is None when they are not known in a store right now.
    #[allow(clippy::too_many_arguments)]
    fn insert_group(
        &mut self,
        folder: (&str, &Path, &str),
        scan_id: &str,
        volume: &str,
        root: &str,
        paths: Vec<String>,
        os_paths: Vec<PathBuf>,
        keys: Vec<String>,
        measure: Measure,
        fp: Fingerprint,
        result: &mut AddResult,
    ) {
        let sizes = if measure.member_sizes.len() == paths.len() {
            measure.member_sizes.clone()
        } else {
            vec![0; paths.len()]
        };
        let (folder_path, folder_os, folder_key) = folder;
        let folder_key = folder_key.to_string();
        if let Some(into) = self.covering(&folder_key) {
            result.merged.extend(paths.iter().map(|p| Merged {
                path: p.clone(),
                into: into.clone(),
            }));
            return;
        }
        let mut fresh: Vec<(String, String, i64, PathBuf)> = Vec::new();
        for (((p, k), s), os) in paths.iter().zip(&keys).zip(&sizes).zip(os_paths) {
            match self.covering(k) {
                Some(hit) => result.merged.push(Merged {
                    path: p.clone(),
                    into: hit,
                }),
                None => fresh.push((p.clone(), k.clone(), *s, os)),
            }
        }
        if fresh.is_empty() {
            return;
        }
        for (_, k, _, _) in &fresh {
            // whatever lies below a new member is now inside the group
            for below in self.below(k) {
                if let Some(pos) = self.pos(&below)
                    && self.entries[pos].key != folder_key
                {
                    result.absorbed.push(below.clone());
                    let e = &self.entries[pos];
                    let gone = (e.item.path.clone(), e.key.clone());
                    self.absorbed_paths.insert(below.clone(), gone);
                    self.drop_at(pos);
                }
            }
        }
        let existing = self.groups.get(&folder_key).cloned();
        let pos = match existing.as_ref().and_then(|id| self.pos(id)) {
            Some(pos) => pos,
            None => {
                let item = BasketItem {
                    id: item_id(&folder_key, true),
                    path: folder_path.to_string(),
                    os_path: folder_os.to_path_buf(),
                    name: String::new(),
                    kind: ChangeKind::Group,
                    scan_id: scan_id.to_string(),
                    members: Vec::new(),
                    os_members: Vec::new(),
                    alloc: 0,
                    size: 0,
                    files: 0,
                    dirs: 0,
                    online_files: 0,
                    online_bytes: 0,
                    volume: volume.to_string(),
                    root: root.to_string(),
                    status: ItemStatus::Ready,
                    note: String::new(),
                    key: String::new(),
                    member_keys: Vec::new(),
                    rev: 0,
                    plugin: self.plugin.clone(),
                    during: String::new(),
                };
                self.groups.insert(folder_key.clone(), item.id.clone());
                self.entries.push(Entry::new(item, folder_key.clone()));
                self.entries.len() - 1
            }
        };
        let was_existing = existing.is_some();
        let fresh_keys: Vec<String> = fresh.iter().map(|f| f.1.clone()).collect();
        let id = {
            let e = &mut self.entries[pos];
            let before = e.item.members.len();
            let mut os_members = os_members_of(&e.item);
            os_members.extend(fresh.iter().map(|f| f.3.clone()));
            e.item.os_members = os_members;
            e.item.members.extend(fresh.iter().map(|f| f.0.clone()));
            e.member_keys.extend(fresh_keys.iter().cloned());
            if e.member_sizes.len() != before {
                e.member_sizes = vec![0; before];
            }
            e.member_sizes.extend(fresh.iter().map(|f| f.2));
            e.item.name = group_name(folder_path, e.item.members.len());
            if !was_existing && fp.is_some() && fresh.len() == paths.len() {
                e.measure = measure;
                e.fingerprint = fp;
            } else {
                // grown, or partly known: the next refresh measures the whole group again
                e.measure = if was_existing {
                    Measure::combine(&e.measure, &measure)
                } else {
                    measure
                };
                e.fingerprint = None;
            }
            e.item.status = Inner::status(e, false);
            e.item.id.clone()
        };
        self.index_add(&id, &fresh_keys);
        result.added.push(id);
        self.version += 1;
        // it covers more than before: a confirmation of what it was is not one of this
        self.entries[pos].item.rev = self.version;
    }

    fn insert(&mut self, mut entry: Entry, result: &mut AddResult, check: bool) {
        if let Some(into) = self.covering(&entry.key) {
            result.merged.push(Merged {
                path: entry.item.path.clone(),
                into,
            });
            return;
        }
        for below in self.below(&entry.key) {
            if let Some(pos) = self.pos(&below) {
                result.absorbed.push(below.clone());
                let e = &self.entries[pos];
                let gone = (e.item.path.clone(), e.key.clone());
                self.absorbed_paths.insert(below, gone);
                self.drop_at(pos);
            }
        }
        entry.item.status = Inner::status(&entry, check);
        self.version += 1;
        entry.item.rev = self.version;
        let id = entry.item.id.clone();
        let key = entry.key.clone();
        self.entries.push(entry);
        self.index_add(&id, &[key]);
        result.added.push(id);
    }

    fn apply_group(
        &mut self,
        pos: usize,
        by_key: &HashMap<String, &OpResult>,
        left: &mut Vec<BasketItem>,
    ) {
        let mut done: Vec<usize> = Vec::new();
        let mut failed: Vec<&OpResult> = Vec::new();
        for (i, k) in self.entries[pos].member_keys.iter().enumerate() {
            if let Some(res) = by_key.get(k) {
                if res.ok {
                    done.push(i);
                } else {
                    failed.push(res);
                }
            }
        }
        if !done.is_empty() {
            let e = &self.entries[pos];
            let os_members = os_members_of(&e.item);
            let moved: Vec<String> = done.iter().map(|&i| e.item.members[i].clone()).collect();
            let mut gone_item = e.out();
            gone_item.name = group_name(&e.item.path, moved.len());
            gone_item.members = moved;
            gone_item.os_members = done.iter().map(|&i| os_members[i].clone()).collect();
            gone_item.member_keys = done.iter().map(|&i| e.member_keys[i].clone()).collect();
            left.push(gone_item);
            let n = e.member_keys.len();
            let sizes = if e.member_sizes.len() == n {
                e.member_sizes.clone()
            } else {
                vec![0; n]
            };
            let done_set: HashSet<usize> = done.iter().copied().collect();
            let gone_keys: Vec<String> = done.iter().map(|&i| e.member_keys[i].clone()).collect();
            let freed: i64 = done.iter().map(|&i| sizes[i]).sum();
            let keep: Vec<usize> = (0..n).filter(|i| !done_set.contains(i)).collect();
            let members: Vec<String> = keep.iter().map(|&i| e.item.members[i].clone()).collect();
            let kept_os: Vec<PathBuf> = keep.iter().map(|&i| os_members[i].clone()).collect();
            let keys: Vec<String> = keep.iter().map(|&i| e.member_keys[i].clone()).collect();
            let kept_sizes: Vec<i64> = keep.iter().map(|&i| sizes[i]).collect();
            self.index_remove(&gone_keys);
            let e = &mut self.entries[pos];
            e.item.members = members;
            e.item.os_members = kept_os;
            e.member_keys = keys;
            e.member_sizes = kept_sizes;
            if e.item.members.is_empty() {
                let id = e.item.id.clone();
                self.drop_id(&id);
                return;
            }
            e.measure.base = (e.measure.base - freed).max(0);
            e.measure.size = (e.measure.size - freed).max(0);
            e.fingerprint = None;
            e.item.name = group_name(&e.item.path, e.item.members.len());
            self.version += 1;
        }
        if let Some(first) = failed.first() {
            self.entries[pos].error_note = fill(
                text("members_failed"),
                &[
                    ("count", failed.len().into()),
                    ("message", first.message.clone().into()),
                ],
            );
            self.version += 1;
        }
    }

    /// Status of an item that exists; `check`: ask [`protected_reason`] again (disk).
    fn status(e: &Entry, check: bool) -> ItemStatus {
        if check && !e.group() && protected_reason(&e.item.path).is_some() {
            return ItemStatus::Protected;
        }
        if !check && e.item.status == ItemStatus::Protected {
            return ItemStatus::Protected;
        }
        if e.lock_note.is_empty() {
            ItemStatus::Ready
        } else {
            ItemStatus::Locked
        }
    }

    /// Hard links across the basket, freeable bytes and notes of every item.
    fn settle(&mut self) {
        let n = self.entries.len();
        let mut gain = vec![0i64; n];
        let mut short = vec![0i64; n]; // names of incomplete link groups per item
        let mut lacking = vec![0i64; n]; // file items: other names not in the basket
        let mut by_volume: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (i, e) in self.entries.iter().enumerate() {
            if matches!(e.item.status, ItemStatus::Ready | ItemStatus::Locked)
                && !e.measure.ino.is_empty()
            {
                by_volume.entry(e.item.volume.as_str()).or_default().push(i);
            }
        }
        for idx in by_volume.values() {
            // (ino, owner, alloc, nlink), within a link group: items in the order added
            let mut links: Vec<(u64, usize, i64, i64)> = Vec::new();
            for &i in idx {
                let m = &self.entries[i].measure;
                for k in 0..m.ino.len() {
                    links.push((m.ino[k], i, m.link_alloc[k], m.nlink[k]));
                }
            }
            links.sort_by_key(|l| l.0); // stable
            let mut start = 0;
            while start < links.len() {
                let mut stop = start;
                while stop < links.len() && links[stop].0 == links[start].0 {
                    stop += 1;
                }
                let group = &links[start..stop];
                let count = group.len() as i64;
                let alloc = group.iter().map(|l| l.2).max().unwrap_or(0);
                let nlink = group.iter().map(|l| l.3).max().unwrap_or(0);
                if count >= nlink {
                    gain[group[0].1] += alloc;
                } else {
                    for l in group {
                        short[l.1] += 1;
                        lacking[l.1] = lacking[l.1].max(nlink - count);
                    }
                }
                start = stop;
            }
        }
        for (i, e) in self.entries.iter_mut().enumerate() {
            let live = matches!(e.item.status, ItemStatus::Ready | ItemStatus::Locked);
            e.item.alloc = if live { e.measure.base + gain[i] } else { 0 };
            e.item.size = e.measure.size;
            e.item.files = e.measure.files;
            e.item.dirs = e.measure.dirs;
            e.item.online_files = e.measure.online_files;
            e.item.online_bytes = e.measure.online_bytes;
            e.link_note = if short[i] > 0 && live {
                if e.item.kind == ChangeKind::File {
                    fill(text("links_file"), &[("count", lacking[i].into())])
                } else {
                    fill(text("links_dir"), &[("count", short[i].into())])
                }
            } else {
                String::new()
            };
            let missing = e.item.status == ItemStatus::Missing;
            let notes = [
                if missing {
                    text("missing").to_string()
                } else {
                    String::new()
                },
                if e.missing_members > 0 && !missing {
                    fill(
                        text("members_missing"),
                        &[("count", e.missing_members.into())],
                    )
                } else {
                    String::new()
                },
                e.lock_note.clone(),
                e.error_note.clone(),
                e.link_note.clone(),
            ];
            e.item.note = notes
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(text("note_sep"));
        }
        self.version += 1;
    }
}

/// The path of the scan root above `node` (its name).
fn root_path(nodes: &Nodes, node: NodeId) -> String {
    let mut n = node;
    while nodes.parent(n) > 0 {
        n = nodes.parent(n) as NodeId;
    }
    nodes.name(n).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Without twins a node's key is its path's key (ids stay what they were); a case twin (on
    /// Windows) and a name that lost other bytes than its sibling are kept exactly.
    #[test]
    fn node_keys() {
        use sk_store::testing::{build_with, d, f};
        let root = if cfg!(windows) { "C:\\r" } else { "/r" };
        let store = build_with(
            &d([
                ("Docs", d([("A.txt", f(1)), ("b", d([("c", f(2))]))])),
                ("x", d([("X", f(1)), ("x", d([("in", f(1))]))])),
            ]),
            root,
            1,
            &[],
        );
        let nodes = store.read();
        let b = Basket::default();
        let mut g = b.inner.lock();
        for id in 1..nodes.len() as NodeId {
            let key = g.node_key(&nodes, id);
            let path = nodes.path(id).to_string_lossy().into_owned();
            let in_twins = path.contains(&format!("x{SEP}"));
            if !cfg!(windows) || !in_twins {
                assert_eq!(key, path_key(&path), "{path}");
            } else {
                assert!(key.contains('\0'), "{path} {key:?}");
            }
        }
    }

    #[test]
    fn keys_and_ids() {
        let k = path_key(if cfg!(windows) {
            "C:\\A\\b\\..\\C"
        } else {
            "/A/b/../C"
        });
        assert_eq!(k, if cfg!(windows) { "c:\\a\\c" } else { "/A/C" });
        assert_eq!(item_id(&k, false).len(), 16);
        assert_ne!(item_id(&k, false), item_id(&k, true));
        let up = ancestors_or_self(&k);
        assert_eq!(up.len(), 3);
    }
}
