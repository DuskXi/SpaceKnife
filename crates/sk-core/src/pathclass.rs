//! Folder classes: a recognised folder decides the class of the files in it (UI-W7-38).
//!
//! The extension says what a file *is*; some folders say more. Everything inside a game install is
//! the game's, whatever its extension. Which folders those are is known from [`crate::known`]: a
//! rule there may say that a place
//!
//! - *takes* every file in it (`takes`): games, the caches of models, the system's own folders;
//! - takes those whose extension is in no class (`rest`): installed software, the system;
//! - is a *project*, or holds what projects build, download or keep (`leaf`): build output,
//!   dependencies, version control, tools' caches.
//!
//! What being in a project means is the user's to choose ([`Projects`], the setting
//! `classes.projects`). By default a file in a project is what it is by itself; build output,
//! dependencies, version control and caches are code, and so is what has no class.
//!
//! An outer folder that takes its files wins over the folders inside it, and any that takes them
//! over one that takes the rest. A rule whose class is not in the table is off. The user's choices
//! (`class_folders.json`, [`set_folder`]) win over the rules, the deepest one inside its own
//! folder; `""` means "by extension only".
//!
//! The result is two bytes per node ([`Folders`]): `col`, 0 nothing, 1–127 the class that takes the
//! files, its index + 1, 128–255 the class that takes the rest, its index + 128; and `area`, which
//! of the kinds of folders of a project it is in ([`AREA`], [`IN_PROJECT`]). Folders that change
//! have what is below them worked out again; rows that a scan adds take their folder's values.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use rayon::prelude::*;
use sk_protocol::classes::OTHER;
use sk_store::lookup::PathIndex;
use sk_store::subtree::subtree_ids;
use sk_store::{Flags, Kind, NodeId, Nodes};

use crate::classes::ClassTable;
use crate::known::Places;
use crate::known::find::Found;
use crate::known::rules::{Library, Rule};

/// Column values 1..=127 take every file, 128..=255 the rest.
pub const SWALLOW_MAX: usize = 127;
pub const FALLBACK_BASE: u8 = 128;

/// Bits of `area`: a [`crate::known::rules::Leaf`], or 0.
pub const AREA: u8 = 7;
/// Bit of `area`: in a project.
pub const IN_PROJECT: u8 = 8;

/// What projects are the files in them ([`Projects`]).
const CODE: &str = "code";

fn t(s: &str) -> String {
    crate::i18n::t(s).to_owned()
}

/// What files in a project's folder count as.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Projects {
    /// All of them code.
    All,
    /// Each what it is by itself; code when it is in no class.
    Files,
    /// The same, and what is built, downloaded or kept by tools is code.
    #[default]
    FilesAndOutput,
}

impl Projects {
    pub const ALL: [(&str, Projects); 3] = [
        ("all", Projects::All),
        ("files", Projects::Files),
        ("files_and_output", Projects::FilesAndOutput),
    ];

    pub fn parse(s: &str) -> Projects {
        let found = Projects::ALL.iter().find(|p| p.0 == s);
        found.map_or_else(Projects::default, |p| p.1)
    }
}

static PROJECTS: AtomicU8 = AtomicU8::new(Projects::FilesAndOutput as u8);

pub fn projects() -> Projects {
    let now = PROJECTS.load(Ordering::Acquire);
    let found = Projects::ALL.iter().find(|p| p.1 as u8 == now);
    found.map_or_else(Projects::default, |p| p.1)
}

/// Whether that changed anything.
pub fn set_projects(to: Projects) -> bool {
    let changed = PROJECTS.swap(to as u8, Ordering::AcqRel) != to as u8;
    if changed {
        CHOICES_VERSION.fetch_add(1, Ordering::AcqRel);
    }
    changed
}

// --------------------------------------------------------------------------- the user's choices

struct Choices {
    /// normalised path -> (path as given, class id; "" = by extension)
    folders: HashMap<String, (String, String)>,
}

static CHOICES: LazyLock<Mutex<Choices>> = LazyLock::new(|| {
    Mutex::new(Choices {
        folders: HashMap::new(),
    })
});
static CHOICES_VERSION: AtomicU64 = AtomicU64::new(0);

fn norm(path: &str) -> String {
    let n = sk_store::names::normpath(path.as_bytes());
    String::from_utf8_lossy(&sk_store::names::normcase(&n)).into_owned()
}

/// The user's choices, `(path, class id)`, sorted by path.
pub fn folders() -> Vec<(String, String)> {
    let mut v: Vec<_> = CHOICES.lock().unwrap().folders.values().cloned().collect();
    v.sort();
    v
}

pub fn folders_version() -> u64 {
    CHOICES_VERSION.load(Ordering::Acquire)
}

/// Replaces every choice.
pub fn replace_folders(items: impl IntoIterator<Item = (String, String)>) {
    let mut c = CHOICES.lock().unwrap();
    c.folders = items
        .into_iter()
        .map(|(p, cid)| (norm(&p), (p, cid)))
        .collect();
    CHOICES_VERSION.fetch_add(1, Ordering::AcqRel);
}

/// Chooses a folder's class (`Some("")`: by extension only), or forgets the choice (None).
pub fn set_folder(path: &str, class_id: Option<&str>) {
    let mut items: HashMap<String, (String, String)> = CHOICES.lock().unwrap().folders.clone();
    match class_id {
        None => {
            items.remove(&norm(path));
        }
        Some(cid) => {
            items.insert(norm(path), (path.to_owned(), cid.to_owned()));
        }
    }
    replace_folders(items.into_values());
}

pub fn user_file() -> PathBuf {
    crate::paths::config_dir().join("class_folders.json")
}

/// The choices of a `class_folders.json` text; None when it is not one (not JSON, no `folders`
/// list). An entry without a text `path` and `class` is left out on its own: one bad entry
/// costs that entry, not the others.
fn parse_folders(text: &str) -> Option<Vec<(String, String)>> {
    let v = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let items = v.get("folders")?.as_array()?;
    Some(
        items
            .iter()
            .filter_map(|f| {
                Some((
                    f.get("path")?.as_str()?.to_owned(),
                    f.get("class")?.as_str()?.to_owned(),
                ))
            })
            .collect(),
    )
}

/// The choices in a `class_folders.json` (none when it is missing or unreadable).
pub fn load(path: &Path) -> Vec<(String, String)> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(e) => {
            tracing::warn!(
                "{}",
                crate::tr!(
                    "文件夹归类 {path} 读不出来，已忽略：{error}",
                    path = path.display().to_string(),
                    error = e.to_string()
                )
            );
            return Vec::new();
        }
    };
    parse_folders(&text).unwrap_or_else(|| {
        tracing::warn!(
            "{}",
            crate::tr!(
                "文件夹归类 {path} 读不出来，已忽略：{error}",
                path = path.display().to_string(),
                error = "invalid"
            )
        );
        Vec::new()
    })
}

pub fn load_user() {
    replace_folders(load(&user_file()));
}

/// Writes the choices atomically; none removes the file. A file there that cannot be read (so
/// [`load`] found no choices in it) is moved aside first, never written over or removed.
pub fn save(path: &Path) -> std::io::Result<()> {
    crate::userfile::keep_if_unreadable(path, |text| parse_folders(text).is_some())?;
    let items = folders();
    if items.is_empty() {
        match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => return Ok(()),
        }
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let doc = serde_json::json!({
        "version": 1,
        "folders": items.iter().map(|(p, c)| serde_json::json!({"path": p, "class": c})).collect::<Vec<_>>(),
    });
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&doc).unwrap_or_default())?;
    std::fs::rename(&tmp, path)
}

// --------------------------------------------------------------------------- the columns

/// What a folder says of the files in it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Own {
    col: u8,
    area: u8,
}

/// Column value of a class that takes every file, or the rest; 0 when the table lacks it.
fn value(table: &ClassTable, class: &str, all: bool) -> u8 {
    if class == OTHER {
        return 0;
    }
    match table.index_of(class) {
        Some(i) if i < SWALLOW_MAX && all => i as u8 + 1,
        Some(i) if i < SWALLOW_MAX => FALLBACK_BASE + i as u8,
        _ => 0,
    }
}

/// Column value of a user's choice: taken by `cid`; 0 for "by extension only".
fn value_of(table: &ClassTable, cid: &str) -> u8 {
    if cid.is_empty() {
        0
    } else {
        value(table, cid, true)
    }
}

/// What a rule says of the files in the place, in the present way of [`projects`].
fn says(table: &ClassTable, r: &Rule, mode: Projects) -> Own {
    let leaf = r.leaf.map_or(0, |l| l as u8);
    let code_all = r.project && mode == Projects::All || leaf != 0 && mode != Projects::Files;
    let col = if let Some(c) = &r.takes {
        value(table, c, true)
    } else if code_all {
        value(table, CODE, true)
    } else if r.project {
        value(table, CODE, false)
    } else if let Some(c) = &r.rest {
        value(table, c, false)
    } else {
        0
    };
    Own {
        col,
        area: leaf | if r.project { IN_PROJECT } else { 0 },
    }
}

fn takes_all(col: u8) -> bool {
    col > 0 && col < FALLBACK_BASE
}

/// Of two values the one that counts: taking every file before taking the rest.
fn stronger(a: u8, b: u8) -> u8 {
    match (a, b) {
        (0, b) => b,
        (a, b) if takes_all(b) && !takes_all(a) => b,
        (a, _) => a,
    }
}

/// What every known folder says.
fn all_say(found: &Found, table: &ClassTable, mode: Projects) -> HashMap<NodeId, Own> {
    let rules: Vec<Own> = found
        .lib
        .rules
        .iter()
        .map(|r| says(table, r, mode))
        .collect();
    let mut out: HashMap<NodeId, Own> = HashMap::new();
    let places = found.sure().map(|(f, h)| (f, h.rule));
    for (folder, rule) in places.chain(found.rooms()) {
        let new = rules[rule as usize];
        if new == Own::default() {
            continue;
        }
        let own = out.entry(folder).or_default();
        own.col = stronger(own.col, new.col);
        own.area = if own.area & AREA != 0 {
            own.area | new.area & IN_PROJECT
        } else {
            own.area | new.area
        };
    }
    out
}

fn is_gone(nodes: &Nodes, i: NodeId) -> bool {
    nodes.flags(i).intersects(Flags::GONE)
}

/// Folders grouped by depth, shallow first.
fn levels(nodes: &Nodes, dirs: &[NodeId]) -> Vec<Vec<NodeId>> {
    let mut out: Vec<Vec<NodeId>> = Vec::new();
    for &d in dirs {
        let depth = nodes.depth(d) as usize;
        if out.len() <= depth {
            out.resize_with(depth + 1, Vec::new);
        }
        out[depth].push(d);
    }
    out
}

/// What is known of the folders of a store: the class each gives the files in it, and why.
#[derive(Clone)]
pub struct Folders {
    /// one value per node, see the module's text
    pub col: Arc<Vec<u8>>,
    pub area: Arc<Vec<u8>>,
    pub found: Arc<Found>,
}

#[derive(Default)]
struct Entry {
    key: Option<(usize, u64)>,
    version: u64,
    n: usize,
    col: Arc<Vec<u8>>,
    area: Arc<Vec<u8>>,
    own: HashMap<NodeId, Own>,
    user: HashMap<NodeId, String>,
    /// the known places it was made by ([`Found::serial`]), and their rules. Not the places: who
    /// keeps them makes each change of them a copy.
    by: Option<(Arc<Library>, u64)>,
}

impl Entry {
    fn grow(&mut self, n: usize) {
        if self.col.len() >= n {
            return;
        }
        let cap = n.max(self.col.len() * 5 / 4 + 4096);
        Arc::make_mut(&mut self.col).resize(cap, 0);
        Arc::make_mut(&mut self.area).resize(cap, 0);
    }

    /// Folders `dirs`, outer before inner: what is above and takes every file wins, then the
    /// folder's own word, then what is above and takes the rest.
    fn propagate(&mut self, nodes: &Nodes, dirs: &[NodeId]) {
        let col = Arc::make_mut(&mut self.col);
        let area = Arc::make_mut(&mut self.area);
        for d in levels(nodes, dirs).into_iter().flatten() {
            let (i, up) = (d as usize, nodes.parent(d).max(0) as usize);
            let own = self.own.get(&d).copied().unwrap_or_default();
            let above = (col[up], area[up]);
            col[i] = if takes_all(above.0) || own.col == 0 {
                above.0
            } else {
                own.col
            };
            area[i] = if above.1 & AREA != 0 {
                above.1 | own.area & IN_PROJECT
            } else {
                above.1 | own.area
            };
        }
    }

    /// Rows other than folders take their folder's values.
    fn fill(&mut self, nodes: &Nodes, ids: impl Iterator<Item = NodeId>) {
        let kinds = nodes.kinds_raw();
        let col = Arc::make_mut(&mut self.col);
        let area = Arc::make_mut(&mut self.area);
        let (mut last, mut value) = (0, (col[0], area[0]));
        for i in ids {
            if kinds[i as usize] == Kind::Dir as u8 {
                continue;
            }
            // (those of one folder are in a row)
            let up = nodes.parent(i).max(0) as usize;
            if up != last {
                last = up;
                value = (col[up], area[up]);
            }
            (col[i as usize], area[i as usize]) = value;
        }
    }

    fn build(&mut self, nodes: &Nodes, table: &ClassTable, found: &Found, n: usize) {
        self.col = Arc::new(vec![0; n]);
        self.area = Arc::new(vec![0; n]);
        self.own = all_say(found, table, projects());
        self.by = Some((found.lib.clone(), found.serial));
        let dirs: Vec<NodeId> = (1..n as NodeId)
            .into_par_iter()
            .with_min_len(1 << 14)
            .filter(|&i| nodes.kind(i) == Kind::Dir && !is_gone(nodes, i))
            .collect();
        self.propagate(nodes, &dirs);
        self.fill(nodes, 1..n as NodeId);
        self.apply_user(nodes, table, n);
        self.n = n;
    }

    fn update(&mut self, nodes: &Nodes, table: &ClassTable, found: &Found, n: usize) {
        self.grow(n);
        let old_n = self.n;
        let mut dirty: HashSet<NodeId> = HashSet::new();
        if self.by.as_ref().is_none_or(|b| b.1 != found.serial) {
            let own = all_say(found, table, projects());
            // (folders that are gone need nothing)
            let changed = |a: &HashMap<NodeId, Own>, b: &HashMap<NodeId, Own>| {
                let differ = a.iter().filter(|(k, v)| b.get(*k) != Some(v));
                differ.map(|(k, _)| *k).collect::<Vec<_>>()
            };
            dirty.extend(changed(&own, &self.own));
            dirty.extend(changed(&self.own, &own));
            dirty.retain(|&f| (f as usize) < old_n && !is_gone(nodes, f));
            self.own = own;
            self.by = Some((found.lib.clone(), found.serial));
        }
        if n > old_n {
            let new: Vec<NodeId> = (old_n as NodeId..n as NodeId)
                .filter(|&i| nodes.kind(i) == Kind::Dir && !is_gone(nodes, i))
                .collect();
            self.propagate(nodes, &new);
            self.fill(nodes, old_n as NodeId..n as NodeId);
            // a folder that was listed again has what was below it before
            let moved = new.into_iter().filter(|&d| {
                let (a, b) = nodes.child_range(d);
                b > a && (a as usize) < old_n
            });
            dirty.extend(moved);
        }
        for folder in outermost(nodes, &dirty) {
            let below = below(nodes, folder, n);
            let mut dirs = vec![folder];
            let kids = below.iter().copied();
            dirs.extend(kids.filter(|&i| nodes.kind(i) == Kind::Dir));
            self.propagate(nodes, &dirs);
            self.fill(nodes, below.into_iter());
        }
        if !self.user.is_empty() || (n > old_n && !CHOICES.lock().unwrap().folders.is_empty()) {
            self.apply_user(nodes, table, n);
        }
        self.n = n;
    }

    fn apply_user(&mut self, nodes: &Nodes, table: &ClassTable, n: usize) {
        self.user.clear();
        let chosen = folders();
        if chosen.is_empty() {
            return;
        }
        let mut index = PathIndex::new();
        let mut located = Vec::new();
        for (path, cid) in chosen {
            if let (Some(node), _) = index.locate(nodes, path.as_bytes())
                && (node as usize) < n
                && nodes.kind(node) == Kind::Dir
            {
                located.push((nodes.depth(node), node, cid));
            }
        }
        located.sort();
        let col = Arc::make_mut(&mut self.col);
        for (_, node, cid) in located {
            let value = value_of(table, &cid);
            col[node as usize] = value;
            for b in below(nodes, node, n) {
                col[b as usize] = value;
            }
            self.user.insert(node, cid);
        }
    }
}

/// Subtree ids of rows below `n` (a scan may have folded more since).
fn below(nodes: &Nodes, folder: NodeId, n: usize) -> Vec<NodeId> {
    let mut ids = subtree_ids(nodes, folder).unwrap_or_default();
    ids.retain(|&i| (i as usize) < n && i != folder);
    ids
}

/// The folders of a set with no ancestor in it.
fn outermost(nodes: &Nodes, set: &HashSet<NodeId>) -> Vec<NodeId> {
    let mut out: Vec<NodeId> = set
        .iter()
        .copied()
        .filter(|&f| {
            let mut p = nodes.parent(f);
            let mut steps = 0;
            while p > 0 && !set.contains(&(p as NodeId)) && steps <= nodes.len() {
                p = nodes.parent(p as NodeId);
                steps += 1;
            }
            p <= 0
        })
        .collect();
    out.sort_unstable();
    out
}

/// Why a node takes a folder class.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reason {
    pub class_id: String,
    pub reason: String,
    /// the folder that decided
    pub folder: NodeId,
    /// the user's choice
    pub user: bool,
    /// only files whose extension is in no class take it
    pub fallback: bool,
}

impl Reason {
    pub fn to_protocol(&self, nodes: &Nodes) -> sk_protocol::scan::FolderClassInfo {
        sk_protocol::scan::FolderClassInfo {
            class_id: self.class_id.clone(),
            reason: self.reason.clone(),
            folder: nodes.path_printable(self.folder),
            user: self.user,
            fallback: self.fallback,
        }
    }
}

/// The folder classes of one store, kept up to date as the store grows and changes. Keep one
/// beside each store; every call takes the store's current view (`&Nodes` under a reader guard).
#[derive(Default)]
pub struct FolderClasses {
    entry: Mutex<Entry>,
    places: Places,
}

impl FolderClasses {
    pub fn new() -> Self {
        Self::default()
    }

    /// With other rules than those in use.
    pub fn with(places: Places) -> Self {
        FolderClasses {
            places,
            ..Self::default()
        }
    }

    /// The known places of the store as it is now.
    pub fn found(&self, nodes: &Nodes) -> Arc<Found> {
        self.places.now(nodes)
    }

    fn entry<'a>(
        &'a self,
        nodes: &Nodes,
        table: &Arc<ClassTable>,
    ) -> (std::sync::MutexGuard<'a, Entry>, Arc<Found>) {
        let mut e = self.entry.lock().unwrap_or_else(|p| p.into_inner());
        let key = (Arc::as_ptr(table) as usize, folders_version());
        let version = nodes.version();
        let n = nodes.len();
        let found = self.places.now(nodes);
        let by = e.by.as_ref();
        let same_rules = by.is_some_and(|b| Arc::ptr_eq(&b.0, &found.lib));
        if e.key != Some(key) || n < e.n || !same_rules {
            e.build(nodes, table, &found, n);
            e.key = Some(key);
        } else if e.version != version || n > e.n {
            e.update(nodes, table, &found, n);
        }
        e.version = version;
        (e, found)
    }

    /// What the folders say (see the module's text): the first `nodes.len()` values. The columns
    /// are shared (copy-on-write): holding them never blocks the next update.
    pub fn folders(&self, nodes: &Nodes, table: &Arc<ClassTable>) -> Folders {
        let (e, found) = self.entry(nodes, table);
        Folders {
            col: e.col.clone(),
            area: e.area.clone(),
            found,
        }
    }

    pub fn column(&self, nodes: &Nodes, table: &Arc<ClassTable>) -> Arc<Vec<u8>> {
        self.folders(nodes, table).col
    }

    /// Why `node` (a folder, or a file's folder) takes a folder class, if it does.
    pub fn explain(&self, nodes: &Nodes, node: NodeId, table: &Arc<ClassTable>) -> Option<Reason> {
        let (e, found) = self.entry(nodes, table);
        let node = if nodes.kind(node) != Kind::Dir {
            nodes.parent(node).max(0) as NodeId
        } else {
            node
        };
        let mut chain = Vec::new();
        let mut p = node as i64;
        while p > 0 && chain.len() <= nodes.len() {
            chain.push(p as NodeId);
            p = nodes.parent(p as NodeId) as i64;
        }
        for &f in &chain {
            // the deepest choice of the user wins
            if let Some(cid) = e.user.get(&f) {
                return (!cid.is_empty() && table.index_of(cid).is_some()).then(|| Reason {
                    class_id: cid.clone(),
                    reason: t("你的设置"),
                    folder: f,
                    user: true,
                    fallback: false,
                });
            }
        }
        // the outermost folder that takes every file; else the nearest that takes the rest
        let mut pick: Option<(NodeId, u8)> = None;
        for &f in chain.iter().rev() {
            if let Some(own) = e.own.get(&f).filter(|o| o.col != 0) {
                pick = Some((f, own.col));
                if takes_all(own.col) {
                    break;
                }
            }
        }
        let (folder, col) = pick?;
        let fallback = !takes_all(col);
        let index = if fallback {
            col - FALLBACK_BASE
        } else {
            col - 1
        };
        let mode = projects();
        let mut rules: Vec<u16> = found
            .ending(folder)
            .filter(|h| h.sure)
            .map(|h| h.rule)
            .collect();
        rules.extend(found.room(folder));
        // (the rules are in order: 「一个项目」 comes after the ones that know what sort of)
        rules.sort_unstable();
        let rules = rules.iter().map(|&r| &found.lib.rules[r as usize]);
        let rule = rules
            .filter(|r| says(table, r, mode).col == col)
            .min_by_key(|r| r.generic)?;
        Some(Reason {
            class_id: table.ids()[index as usize].clone(),
            reason: rule.name().to_owned(),
            folder,
            user: false,
            fallback,
        })
    }
}

/// Class index of a row: `base` (by extension) under the column's folder classes.
#[inline]
pub fn resolve(col: u8, base: u8, other: u8) -> u8 {
    if col > 0 && col < FALLBACK_BASE {
        col - 1
    } else if col >= FALLBACK_BASE && base == other {
        col - FALLBACK_BASE
    } else {
        base
    }
}

/// [`resolve`] over slices (`out[i]` for `col[i]`, `base[i]`).
pub fn resolve_all(col: &[u8], base: &[u8], other: u8, out: &mut [u8]) {
    for ((o, &c), &b) in out.iter_mut().zip(col).zip(base) {
        *o = resolve(c, b, other);
    }
}
