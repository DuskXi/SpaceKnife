//! The file classes in three levels (docs/class-tree-and-places.md, section 2): the class a file
//! has always had, what that class holds, and languages and formats.
//!
//! A file's class is decided as before ([`crate::layout::Classes`]: the user's table, the folder
//! classes); below it goes by what the file itself is, its *base*: a row of [`table`]. The user's
//! own classes, and extensions moved to another class, take along the levels their files have in
//! the table. So every file is in one detail and every detail in one middle class, whatever the
//! user changed, and each level adds up to the one above.
//!
//! Details are numbered per [`Tree`], at most [`MOST`] of them, so that a byte holds one.

pub mod clues;
mod table;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};

use parking_lot::Mutex;
use sk_protocol::class_tree::{ClassTree, ClassTreeNode, NO_KIND};
use sk_protocol::classes::{OTHER, builtin_classes, english_name};
use sk_protocol::filter::FilterKindInfo;
use sk_protocol::settings::Language;
use sk_store::{NodeId, Nodes};

use crate::classes::ClassTable;
use crate::composition::material::{self, Material};
use crate::i18n;
use crate::known::rules::Leaf;
use crate::pathclass::{Folders, IN_PROJECT};
use clues::{Ask, Told};

/// Details of a tree, at most ([`NO_KIND`] is none of them).
pub const MOST: usize = 255;

/// A row of the table.
struct Base {
    top: &'static str,
    /// its place among all middle classes of the table
    mid: usize,
    id: &'static str,
    zh: &'static str,
    en: &'static str,
}

struct Bases {
    list: Vec<Base>,
    /// (class, id, Chinese name, English name)
    mids: Vec<(&'static str, &'static str, &'static str, &'static str)>,
    ext: HashMap<&'static str, u8>,
}

static BASES: LazyLock<Bases> = LazyLock::new(|| {
    let mut b = Bases {
        list: Vec::new(),
        mids: Vec::new(),
        ext: HashMap::new(),
    };
    for (top, mids) in table::TOPS {
        for (mid, mid_zh, mid_en, details) in *mids {
            b.mids.push((top, mid, mid_zh, mid_en));
            for (id, zh, en, exts) in *details {
                for e in exts.split_whitespace() {
                    b.ext.insert(e, b.list.len() as u8);
                }
                b.list.push(Base {
                    top,
                    mid: b.mids.len() - 1,
                    id,
                    zh,
                    en,
                });
            }
        }
    }
    b
});

/// The number of the row `top/id` of the table.
pub fn base(top: &str, id: &str) -> u8 {
    let at = BASES.list.iter().position(|b| b.top == top && b.id == id);
    at.unwrap_or_else(|| panic!("no {top}/{id} in the table")) as u8
}

/// The class and the id of a row of the table.
pub fn row(base: u8) -> (&'static str, &'static str) {
    let b = &BASES.list[base as usize];
    (b.top, b.id)
}

/// What a file is by its extension alone (lower case).
pub fn base_of_ext(ext: &str) -> u8 {
    static UNKNOWN: LazyLock<(u8, u8)> =
        LazyLock::new(|| (base(OTHER, "no-extension"), base(OTHER, "unknown")));
    if ext.is_empty() {
        return UNKNOWN.0;
    }
    BASES.ext.get(ext).copied().unwrap_or(UNKNOWN.1)
}

struct Node {
    id: String,
    zh: String,
    en: String,
    /// its place in the list above
    up: usize,
}

/// The levels under one class table.
pub struct Tree {
    pub version: u64,
    table: Arc<ClassTable>,
    mids: Vec<Node>,
    details: Vec<Node>,
    /// class × base → detail
    at: Vec<u8>,
    /// the class of code, and its details for what is in a folder of each [`Leaf`]
    code: Option<(u8, [u8; 4])>,
}

/// How finely what a class took over from others is told apart in it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Grain {
    Detail,
    Mid,
    Rest,
}

impl Tree {
    /// `chosen`: the classes the user gave to folders.
    fn build(table: &Arc<ClassTable>, chosen: &HashSet<String>, version: u64) -> Tree {
        let bases = &*BASES;
        let n = table.classes().len();
        let mut t = Tree {
            version,
            table: table.clone(),
            mids: Vec::new(),
            details: Vec::new(),
            at: vec![NO_KIND; n * bases.list.len()],
            code: None,
        };
        // what each class holds of its own
        for (c, class) in table.classes().iter().enumerate() {
            let mut last = None;
            for (b, row) in bases.list.iter().enumerate() {
                if row.top != class.id {
                    continue;
                }
                if last != Some(row.mid) {
                    let (_, id, zh, en) = bases.mids[row.mid];
                    t.mid(c, id, zh, en);
                    last = Some(row.mid);
                }
                let d = t.detail(row.id, row.zh, row.en);
                t.at[c * bases.list.len() + b] = d;
            }
        }
        // what it took over: extensions that are another class's in the table
        let mut taken: Vec<Vec<u8>> = vec![Vec::new(); n];
        for (c, class) in table.classes().iter().enumerate() {
            let mut all: Vec<u8> = class
                .extensions
                .iter()
                .filter(|e| table.color_class(e) == class.id)
                .map(|e| base_of_ext(&e.to_lowercase()))
                .filter(|&b| bases.list[b as usize].top != class.id)
                .filter(|&b| bases.list[b as usize].id != "unknown")
                .collect();
            all.sort_unstable();
            all.dedup();
            taken[c] = all;
        }
        // classes that take whole folders say what their files would be elsewhere
        let whole = |id: &str| matches!(id, "exec" | "data") || chosen.contains(id);
        let mut takes: Vec<bool> = table
            .classes()
            .iter()
            .map(|c| whole(&c.id) && !matches!(c.id.as_str(), "game" | "code"))
            .collect();
        let mids_of = |v: &[u8]| {
            let all: HashSet<usize> = v.iter().map(|&b| bases.list[b as usize].mid).collect();
            all.len()
        };
        // finer than there are numbers for: the last classes first are told less finely
        let mut grain = vec![Grain::Detail; n];
        let cost = |c: usize, g: Grain| match g {
            Grain::Detail => taken[c].len(),
            Grain::Mid => mids_of(&taken[c]),
            Grain::Rest => 0,
        };
        // one for the rest of each class: with as many classes as there may be, just enough
        let rests = table.classes().iter();
        let rests = rests.filter(|c| !matches!(c.id.as_str(), "game" | "code" | OTHER));
        let mut room = MOST.saturating_sub(t.details.len() + rests.count());
        for t in takes.iter_mut().filter(|t| **t) {
            *t = room >= table::TOPS.len();
            room -= if *t { table::TOPS.len() } else { 0 };
        }
        for g in [Grain::Mid, Grain::Rest] {
            for c in (0..n).rev() {
                let all: usize = (0..n).map(|c| cost(c, grain[c])).sum();
                if all <= room {
                    break;
                }
                grain[c] = g;
            }
        }
        for (c, class) in table.classes().iter().enumerate() {
            let mut mids: BTreeMap<usize, Vec<u8>> = BTreeMap::new();
            if grain[c] != Grain::Rest {
                for &b in &taken[c] {
                    mids.entry(bases.list[b as usize].mid).or_default().push(b);
                }
            }
            for (m, list) in mids {
                let (top, id, zh, en) = bases.mids[m];
                let first = t.details.len();
                t.mid(c, &t.free_id(c, id, top), zh, en);
                if grain[c] == Grain::Mid {
                    let d = t.detail(&t.free_id(c, id, top), zh, en);
                    for b in list {
                        t.at[c * bases.list.len() + b as usize] = d;
                    }
                    continue;
                }
                for b in list {
                    let row = &bases.list[b as usize];
                    let d = t.detail(&t.free_id(c, row.id, top), row.zh, row.en);
                    t.at[c * bases.list.len() + b as usize] = d;
                }
                debug_assert!(t.details.len() > first);
            }
            t.others(c, &class.id, takes[c]);
        }
        let code = table.index_of("code").map(|c| c as u8);
        t.code = code.map(|c| (c, Leaf::ALL.map(|(id, _)| t.detail_at(c, base("code", id)))));
        t
    }

    /// Where files go that a class holds only because of the folder they lie in, or whose
    /// extension the table doesn't have.
    fn others(&mut self, c: usize, class: &str, by_top: bool) {
        let bases = &*BASES;
        let own = |id: &str| self.at[c * bases.list.len() + base(class, id) as usize];
        let to: Box<dyn Fn(&str) -> u8> = match class {
            "game" => {
                let [video, picture, sound, packs, program] =
                    ["video", "picture", "sound", "packs", "program"].map(own);
                Box::new(move |top| match top {
                    "video" => video,
                    "image" => picture,
                    "audio" => sound,
                    OTHER => packs,
                    _ => program,
                })
            }
            "code" => {
                let [media, data, rest] = ["media", "data", "rest"].map(own);
                Box::new(move |top| match top {
                    "video" | "image" | "audio" => media,
                    "data" => data,
                    _ => rest,
                })
            }
            OTHER => {
                let unknown = own("unknown");
                Box::new(move |_| unknown)
            }
            _ if by_top => {
                self.mid(
                    c,
                    "by-folder",
                    "按文件夹归进来的",
                    "Taken in with their folder",
                );
                let mut map = HashMap::new();
                for (top, _) in table::TOPS.iter().filter(|t| t.0 != class) {
                    let name = builtin_classes().iter().find(|b| b.id == *top);
                    let zh = name.map_or(*top, |b| b.name.as_str());
                    let id = format!("in-{top}");
                    map.insert(*top, self.detail(&id, zh, english_name(top).unwrap_or(top)));
                }
                let rest = map[OTHER];
                Box::new(move |top| map.get(top).copied().unwrap_or(rest))
            }
            _ => {
                self.mid(c, "rest", "其余的", "The rest");
                let rest = self.detail("rest", "其余的", "The rest");
                Box::new(move |_| rest)
            }
        };
        for (b, row) in bases.list.iter().enumerate() {
            let at = c * bases.list.len() + b;
            if self.at[at] == NO_KIND {
                self.at[at] = to(row.top);
            }
        }
    }

    fn mid(&mut self, class: usize, id: &str, zh: &str, en: &str) {
        self.mids.push(Node {
            id: id.to_owned(),
            zh: zh.to_owned(),
            en: en.to_owned(),
            up: class,
        });
    }

    /// Below the last middle class.
    fn detail(&mut self, id: &str, zh: &str, en: &str) -> u8 {
        self.details.push(Node {
            id: id.to_owned(),
            zh: zh.to_owned(),
            en: en.to_owned(),
            up: self.mids.len() - 1,
        });
        assert!(self.details.len() <= MOST, "too many details");
        (self.details.len() - 1) as u8
    }

    /// `id`, or with the class it comes from when the class has another one called that.
    fn free_id(&self, class: usize, id: &str, from: &str) -> String {
        let mids = self.mids.iter().any(|m| m.up == class && m.id == id);
        let details = self.details.iter();
        let details = details
            .filter(|d| self.mids[d.up].up == class)
            .any(|d| d.id == id);
        if mids || details {
            format!("{from}-{id}")
        } else {
            id.to_owned()
        }
    }

    /// The detail of a file of the class `class` that is a `base`.
    #[inline]
    pub fn detail_at(&self, class: u8, base: u8) -> u8 {
        self.at
            .get(class as usize * BASES.list.len() + base as usize)
            .copied()
            .unwrap_or(NO_KIND)
    }

    /// The same in a folder of the [`Leaf`] `area` (0: in none): what is code there is all one
    /// thing.
    #[inline]
    pub fn detail_in(&self, class: u8, base: u8, area: u8) -> u8 {
        match self.code {
            Some((code, of)) if area != 0 && class == code => of[(area as usize - 1).min(3)],
            _ => self.detail_at(class, base),
        }
    }

    pub fn details(&self) -> usize {
        self.details.len()
    }
    pub fn mids(&self) -> usize {
        self.mids.len()
    }
    pub fn tops(&self) -> usize {
        self.table.classes().len()
    }
    pub fn mid_of(&self, detail: u8) -> usize {
        self.details[detail as usize].up
    }
    pub fn top_of(&self, detail: u8) -> usize {
        self.mids[self.mid_of(detail)].up
    }

    /// Which details are in the class inside a class that `id` names.
    pub fn details_of(&self, id: &str) -> Vec<bool> {
        let is = |d: usize| self.detail_id(d) == id || self.mid_id(self.details[d].up) == id;
        (0..self.details.len()).map(is).collect()
    }

    /// `code/rust`
    pub fn detail_id(&self, detail: usize) -> String {
        let d = &self.details[detail];
        format!("{}/{}", self.table.ids()[self.mids[d.up].up], d.id)
    }
    /// `code/source`
    pub fn mid_id(&self, mid: usize) -> String {
        let m = &self.mids[mid];
        format!("{}/{}", self.table.ids()[m.up], m.id)
    }

    /// As the interface has it, in its language.
    pub fn shown(&self) -> ClassTree {
        let zh = i18n::language() == Language::ZhCn;
        let name = |n: &Node| if zh { n.zh.clone() } else { n.en.clone() };
        let list = |of: &[Node], id: &dyn Fn(usize) -> String| {
            of.iter()
                .enumerate()
                .map(|(i, n)| ClassTreeNode {
                    id: id(i),
                    name: name(n),
                    up: n.up as u32,
                })
                .collect()
        };
        ClassTree {
            version: self.version,
            tops: crate::classes::shown(&self.table)
                .into_iter()
                .map(|c| ClassTreeNode {
                    id: c.id,
                    name: c.name,
                    up: 0,
                })
                .collect(),
            mids: list(&self.mids, &|i| self.mid_id(i)),
            details: list(&self.details, &|i| self.detail_id(i)),
        }
    }

    /// For the filter's words, in `language`.
    pub fn words(&self, zh: bool) -> Vec<FilterKindInfo> {
        let one = |n: &Node, id: String, class: usize, up: Option<String>| FilterKindInfo {
            id,
            name: if zh { n.zh.clone() } else { n.en.clone() },
            class_id: self.table.ids()[class].clone(),
            level: if up.is_some() { 3 } else { 2 },
            up,
            aliases: vec![if zh { n.en.clone() } else { n.zh.clone() }],
        };
        let mids = self.mids.iter().enumerate();
        let details = self.details.iter().enumerate();
        mids.map(|(i, m)| one(m, self.mid_id(i), m.up, None))
            .chain(details.map(|(i, d)| {
                let up = Some(self.mid_id(d.up));
                one(d, self.detail_id(i), self.mids[d.up].up, up)
            }))
            .collect()
    }
}

/// The tree of a class table under the folder choices and the language of now; the same one until
/// one of them changes.
pub fn of(table: &Arc<ClassTable>) -> Arc<Tree> {
    type Key = (usize, u64, bool);
    static MADE: Mutex<Vec<(Key, Arc<Tree>)>> = Mutex::new(Vec::new());
    static VERSION: AtomicU64 = AtomicU64::new(1);
    let key = (
        Arc::as_ptr(table) as usize,
        crate::pathclass::folders_version(),
        i18n::language() == Language::ZhCn,
    );
    let mut made = MADE.lock();
    if let Some(i) = made.iter().position(|(k, _)| *k == key) {
        return made[i].1.clone();
    }
    let chosen = crate::pathclass::folders()
        .into_iter()
        .map(|(_, class)| class)
        .collect();
    let version = VERSION.fetch_add(1, Ordering::Relaxed);
    let tree = Arc::new(Tree::build(table, &chosen, version));
    // (a tree keeps its table: no other can come to lie at its address)
    if made.len() >= 8 {
        made.remove(0);
    }
    made.push((key, tree.clone()));
    tree
}

/// How the files of one extension are told.
#[derive(Clone, Copy)]
enum Telling {
    /// all the same
    Plain,
    /// by their size (that of a packet, and what a recording is), then like [`Telling::Ask`]
    Stream(i64, u8, Ask),
    /// several languages share it: by what lies beside them
    Ask(Ask),
    /// a model's weights, or what a training run saved to go on from: by names
    Weights,
    /// `.bin`: weights by the names that libraries give them
    Bin,
}

/// Tells what the files of one store are.
pub struct Kinds {
    pub tree: Arc<Tree>,
    /// per extension of the store
    ext: Vec<(u8, Telling)>,
    /// the classes of code, data and nothing
    classes: [Option<u8>; 3],
}

impl Kinds {
    /// For a store with these extensions.
    pub fn new(tree: Arc<Tree>, exts: &[Arc<str>]) -> Kinds {
        let weights = base("data", "weights");
        let one = |e: &Arc<str>| {
            let e = e.to_lowercase();
            let by = match (e.as_str(), Ask::of(&e)) {
                ("ts", Some(a)) => Telling::Stream(188, base("video", "disc"), a),
                ("mts", Some(a)) => Telling::Stream(192, base("video", "camera"), a),
                ("bin", _) => Telling::Bin,
                (_, Some(a)) => Telling::Ask(a),
                (e, None) if base_of_ext(e) == weights => Telling::Weights,
                _ => Telling::Plain,
            };
            let own = match e.as_str() {
                "ts" | "mts" => base("code", "typescript"),
                "m" | "pl" | "fs" => base("code", "other-code"),
                e => base_of_ext(e),
            };
            (own, by)
        };
        Kinds {
            ext: exts.iter().map(one).collect(),
            classes: ["code", "data", OTHER].map(|c| tree.table.index_of(c).map(|i| i as u8)),
            tree,
        }
    }

    /// What a file of a shared extension is as far as its neighbours tell.
    fn told(nodes: &Nodes, id: NodeId, ask: Ask, folders: Option<&Folders>) -> Option<Told> {
        let f = folders?;
        let folder = nodes.parent(id);
        let project = |at: NodeId| {
            let area = f.area.get(at as usize).copied();
            area.unwrap_or(0) & IN_PROJECT != 0
        };
        (folder > 0).then(|| f.found.clues.told(nodes, folder as NodeId, ask, project))?
    }

    /// Weights that are a model's, or a checkpoint's: by the step of a run in their name or in that
    /// of the folder they lie in, or the one around it.
    fn weights(nodes: &Nodes, id: NodeId) -> u8 {
        static ROWS: LazyLock<[u8; 2]> =
            LazyLock::new(|| ["weights", "checkpoint"].map(|id| base("data", id)));
        let name = nodes.name_bytes(id);
        let mut folders = nodes.ancestors(id).take(2);
        let saved = material::optimizer(name)
            || material::numbered_step(name)
            || folders.any(|f| material::numbered_step(nodes.name_bytes(f)));
        ROWS[usize::from(saved)]
    }

    /// What a `.bin` is that a library named.
    fn bin(nodes: &Nodes, id: NodeId) -> Option<u8> {
        let m = material::How::Bin.tell(nodes.size(id), nodes.name_bytes(id));
        matches!(m, Material::Weights | Material::Checkpoint).then(|| Kinds::weights(nodes, id))
    }

    /// The class of a file that isn't in the one of its extension, and that one: a drawing in three
    /// dimensions that is an `obj` like a compiler's, a model that is a `.bin`.
    #[inline]
    pub fn moved(&self, nodes: &Nodes, id: NodeId, folders: Option<&Folders>) -> Option<(u8, u8)> {
        let [code, data, other] = self.classes;
        match self.ext.get(nodes.ext(id) as usize)?.1 {
            Telling::Ask(Ask::Obj)
                if Kinds::told(nodes, id, Ask::Obj, folders) == Some(Told::Mesh) =>
            {
                Some((code?, other?))
            }
            Telling::Bin if Kinds::bin(nodes, id).is_some() => Some((other?, data?)),
            _ => None,
        }
    }

    /// What the file is by itself, by its name, and by what lies beside it.
    #[inline]
    pub fn base_of(&self, nodes: &Nodes, id: NodeId, folders: Option<&Folders>) -> u8 {
        static TOLD: LazyLock<[u8; 10]> = LazyLock::new(Told::bases);
        let Some(&(own, by)) = self.ext.get(nodes.ext(id) as usize) else {
            return 0;
        };
        let asked = |a| Kinds::told(nodes, id, a, folders).map(|t| TOLD[t as usize]);
        match by {
            Telling::Plain => own,
            Telling::Stream(packet, recording, ask) => {
                if crate::classes::looks_like_stream(nodes.size(id), packet) {
                    recording
                } else {
                    asked(ask).unwrap_or(own)
                }
            }
            Telling::Ask(ask) => asked(ask).unwrap_or(own),
            Telling::Weights => Kinds::weights(nodes, id),
            Telling::Bin => Kinds::bin(nodes, id).unwrap_or(own),
        }
    }
}

#[cfg(test)]
mod tests;
