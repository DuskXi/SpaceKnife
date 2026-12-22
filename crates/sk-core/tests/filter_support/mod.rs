//! Random trees and node-by-node reference evaluators for the filter tests.
#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::HashMap;

use sk_core::filter::classes::ClassMap;
use sk_core::filter::moment::resolve;
use sk_core::filter::{attr_flag, tag_bit};
use sk_protocol::filter::AgeField;
use sk_protocol::filter_expr::{Expr, NumField, Side, Text, TextKind};
use sk_store::testing::ext_of;
use sk_store::{Entry, EntryBatch, Flags, Kind, NodeId, Nodes, Store};

use crate::view_support::PyRandom;

pub const NOW: i64 = 1_800_000_000;
pub const DAY: i64 = 86_400;
pub const ROOT: &str = if cfg!(windows) {
    "C:\\Data\\Scan Root"
} else {
    "/data/Scan Root"
};

pub const STEMS: &[&str] = &[
    "a",
    "B",
    "notes",
    "Temp",
    "temp",
    "x",
    "Ä",
    "ä",
    "视频",
    "Program Files",
    "tmp",
    "abc",
    "Abc",
];
pub const EXTS: &[&str] = &[
    "", ".txt", ".TXT", ".jpg", ".mp4", ".log", ".tar.gz", ".", ".Mp3", ".zip", ".ts", ".MTS",
];
pub const ATTRS: &[Flags] = &[
    Flags::HIDDEN,
    Flags::READONLY,
    Flags::SYSTEM,
    Flags::ARCHIVE,
    Flags::COMPRESSED,
    Flags::SPARSE,
];

pub fn build_random_store(seed: u64, max_nodes: usize) -> (Store, Vec<u8>) {
    let mut rng = PyRandom::new(seed);
    let store = Store::new();
    {
        let mut app = store.appender();
        let root = app.add_root_dir(ROOT).unwrap();
        let mut queue: std::collections::VecDeque<(NodeId, u32)> = [(root, 1)].into();
        while let Some((d, depth)) = queue.pop_front() {
            if app.len() >= max_nodes {
                break;
            }
            let count = if depth < 7 {
                rng.randint(4, 12)
            } else {
                rng.randint(0, 4)
            };
            let mut b = EntryBatch::new();
            for slot in 0..count {
                let mut r = rng.random();
                if depth < 4 && slot < 2 {
                    r = 0.0;
                }
                let kind = if r < 0.35 && depth < 7 {
                    Kind::Dir
                } else if r > 0.95 {
                    Kind::Link
                } else {
                    Kind::File
                };
                let stem = *rng.choice(STEMS);
                let mut name = if kind == Kind::Dir {
                    stem.to_owned()
                } else {
                    let pre = if rng.random() < 0.05 {
                        *rng.choice(&["", "."])
                    } else {
                        ""
                    };
                    format!("{pre}{stem}")
                };
                if kind != Kind::Dir {
                    name.push_str(rng.choice(EXTS));
                }
                let mut flags = Flags::NONE;
                for &f in ATTRS {
                    if rng.random() < 0.2 {
                        flags |= f;
                    }
                }
                if kind == Kind::File && rng.random() < 0.05 {
                    flags |= Flags::HARDLINK_DUP;
                }
                let size = if kind == Kind::Dir {
                    0
                } else {
                    *rng.choice(&[0i64, 10, 4000, 4096, 5000, 1 << 20, 3 << 20, 50 << 20])
                };
                let mut times = [0u32; 3];
                for t in &mut times {
                    *t = if rng.random() < 0.05 {
                        0
                    } else {
                        (NOW - *rng.choice(&[1i64, 2, 10, 40, 400, 800]) * DAY - 7) as u32
                    };
                }
                let ext = if kind == Kind::File {
                    app.ext_id(&ext_of(&name))
                } else {
                    0
                };
                b.push(Entry {
                    flags,
                    size,
                    alloc: (size + 4095) / 4096 * 4096,
                    mtime: times[0],
                    ctime: times[1],
                    atime: times[2],
                    ext,
                    ..Entry::new(name.as_bytes(), kind)
                });
            }
            let first = app.ingest_listing(d, &b).unwrap();
            for i in 0..count as NodeId {
                if app.is_dir(first + i) {
                    queue.push_back((first + i, depth + 1));
                }
            }
        }
    }
    let n = store.len();
    let mut tags = vec![0u8; n];
    for _ in 0..40 {
        let i = 1 + rng.randrange(n as u64 - 1) as usize;
        tags[i] = *rng.choice(&[1u8, 2, 4, 8]);
    }
    (store, tags)
}

pub fn random_store(seed: u64) -> &'static (Store, Vec<u8>) {
    use std::sync::OnceLock;
    static S: [OnceLock<(Store, Vec<u8>)>; 4] = [const { OnceLock::new() }; 4];
    S[seed as usize].get_or_init(|| {
        let s = build_random_store(seed, 2500);
        {
            let r = s.0.read();
            assert!(r.len() > 1500 && r.depths().iter().copied().max().unwrap() >= 5);
        }
        s
    })
}

// --------------------------------------------------------------------------- globs

pub fn variants(c: char) -> Vec<char> {
    let mut out = vec![c];
    let one = |mut it: std::iter::Peekable<std::vec::IntoIter<char>>| {
        let x = it.next()?;
        it.peek().is_none().then_some(x)
    };
    for v in [
        one(c.to_lowercase().collect::<Vec<_>>().into_iter().peekable()),
        one(c.to_uppercase().collect::<Vec<_>>().into_iter().peekable()),
    ]
    .into_iter()
    .flatten()
    {
        if !out.contains(&v) {
            out.push(v);
        }
    }
    out
}

pub fn ref_glob(pattern: &str, name: &str) -> bool {
    // None = '*', Some(None) = '?', Some(Some(c)) = literal
    let p: Vec<char> = pattern.chars().collect();
    let mut toks: Vec<Option<Option<char>>> = Vec::new();
    let mut i = 0;
    while i < p.len() {
        if p[i] == '\\' && i + 1 < p.len() {
            toks.push(Some(Some(p[i + 1])));
            i += 2;
            continue;
        }
        toks.push(match p[i] {
            '*' => None,
            '?' => Some(None),
            c => Some(Some(c)),
        });
        i += 1;
    }
    let s: Vec<char> = name.chars().collect();
    let mut memo = HashMap::new();
    fn go(
        t: usize,
        k: usize,
        toks: &[Option<Option<char>>],
        s: &[char],
        memo: &mut HashMap<(usize, usize), bool>,
    ) -> bool {
        if let Some(&v) = memo.get(&(t, k)) {
            return v;
        }
        let v = if t == toks.len() {
            k == s.len()
        } else {
            match toks[t] {
                None => go(t + 1, k, toks, s, memo) || (k < s.len() && go(t, k + 1, toks, s, memo)),
                Some(_) if k == s.len() => false,
                Some(None) => go(t + 1, k + 1, toks, s, memo),
                Some(Some(c)) => variants(c).contains(&s[k]) && go(t + 1, k + 1, toks, s, memo),
            }
        };
        memo.insert((t, k), v);
        v
    }
    go(0, 0, &toks, &s, &mut memo)
}

pub fn base_name(raw: &str) -> String {
    let t = raw.trim_end_matches(['\\', '/']);
    t.rsplit(|c| c == '/' || (cfg!(windows) && c == '\\'))
        .next()
        .unwrap_or("")
        .to_owned()
}

/// A path pattern against a path with `/` separators.
pub fn ref_path_glob(pattern: &str, path: &str, case: bool) -> bool {
    if let Some(rest) = pattern.strip_prefix("**/")
        && ref_path_run(rest, path, case)
    {
        return true;
    }
    ref_path_run(pattern, path, case)
}

fn ref_path_run(pattern: &str, path: &str, case: bool) -> bool {
    #[derive(Clone, Copy)]
    enum T {
        All,
        Part,
        One,
        Is(char),
    }
    let p: Vec<char> = pattern.chars().collect();
    let mut toks = Vec::new();
    let mut i = 0;
    while i < p.len() {
        match p[i] {
            '*' if p.get(i + 1) == Some(&'*') => {
                toks.push(T::All);
                i += 1;
            }
            '*' => toks.push(T::Part),
            '?' => toks.push(T::One),
            '\\' if i + 1 < p.len() => {
                toks.push(T::Is(p[i + 1]));
                i += 1;
            }
            c => toks.push(T::Is(c)),
        }
        i += 1;
    }
    // the set of token positions reachable after each character
    let close = |on: &mut Vec<bool>| {
        for k in 0..toks.len() {
            if on[k] && matches!(toks[k], T::All | T::Part) {
                on[k + 1] = true;
            }
        }
    };
    let mut on = vec![false; toks.len() + 1];
    on[0] = true;
    close(&mut on);
    for c in path.chars() {
        let mut next = vec![false; toks.len() + 1];
        for k in 0..toks.len() {
            if !on[k] {
                continue;
            }
            match toks[k] {
                T::All => next[k] = true,
                T::Part if c != '/' => next[k] = true,
                T::One if c != '/' => next[k + 1] = true,
                T::Is(x) if x == c || (!case && variants(x).contains(&c)) => next[k + 1] = true,
                _ => {}
            }
        }
        close(&mut next);
        on = next;
    }
    on[toks.len()]
}

// --------------------------------------------------------------------------- items

/// What the reference evaluator knows of one file or folder.
#[derive(Clone, Debug, Default)]
pub struct Item {
    pub name: String,
    /// `/` separators
    pub path: String,
    pub parent: Option<usize>,
    pub dir: bool,
    pub link: bool,
    pub size: i64,
    pub alloc: i64,
    pub times: [i64; 3],
    pub flags: Flags,
    /// own tags
    pub tags: u8,
    pub classes: Vec<String>,
}

/// How a condition tree is read.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reading {
    /// SpaceKnife's: is this file selected?
    Files,
    /// Everything's: is this item listed? Folder conditions are about the item itself, and names
    /// are never lent by the folders above.
    Items,
    /// inside a folder condition of [`Reading::Items`]
    Folder,
}

/// The path of a condition that names one folder in full.
fn full_path(e: &Expr) -> Option<String> {
    match e {
        Expr::Text(t) if t.path && t.is_exact() && !t.case => Some(t.pattern.replace('\\', "")),
        _ => None,
    }
}

pub struct Table {
    pub items: Vec<Item>,
    /// the entries of each folder
    kids: Vec<Vec<usize>>,
    /// what each text says of each item, once asked
    texts: RefCell<HashMap<Text, Vec<bool>>>,
    pub now: i64,
}

impl Table {
    pub fn new(items: Vec<Item>, now: i64) -> Table {
        let mut kids = vec![Vec::new(); items.len()];
        for (i, it) in items.iter().enumerate() {
            if let Some(p) = it.parent {
                kids[p].push(i);
            }
        }
        Table {
            items,
            kids,
            texts: RefCell::default(),
            now,
        }
    }

    pub fn of(nodes: &Nodes, tags: &[u8], now: i64) -> Table {
        let map = ClassMap::builtin();
        let table = nodes.ext_table();
        let items = (0..nodes.len() as NodeId)
            .map(|i| {
                let root = nodes.depth(i) == 1;
                let name = nodes.name(i).into_owned();
                let mut path = nodes.path_lossy(i);
                if cfg!(windows) {
                    path = path.replace('\\', "/");
                }
                let dir = nodes.is_dir(i);
                let (size, alloc) = if dir {
                    (nodes.tot_size(i), nodes.tot_alloc(i))
                } else {
                    (nodes.size(i), nodes.alloc(i))
                };
                let ext = &table[nodes.ext(i) as usize];
                let mut classes: Vec<String> = map
                    .file_classes(ext, nodes.size(i))
                    .into_iter()
                    .map(|c| map.ids()[c].clone())
                    .collect();
                if classes.is_empty() {
                    classes.push("other".into());
                }
                Item {
                    name: if root { base_name(&name) } else { name },
                    path,
                    parent: (nodes.parent(i) > 0).then(|| nodes.parent(i) as usize),
                    dir,
                    link: nodes.kind(i) == Kind::Link,
                    size,
                    alloc,
                    times: [nodes.mtime(i), nodes.ctime(i), nodes.atime(i)].map(i64::from),
                    flags: nodes.flags(i),
                    tags: tags.get(i as usize).copied().unwrap_or(0),
                    classes,
                }
            })
            .collect();
        Table::new(items, now)
    }

    fn above(&self, i: usize) -> impl Iterator<Item = usize> + '_ {
        std::iter::successors(self.items[i].parent, |&p| self.items[p].parent)
    }

    fn own_text(&self, t: &Text, i: usize) -> bool {
        if let Some(v) = self.texts.borrow().get(t) {
            return v[i];
        }
        let regex = (t.kind == TextKind::Regex).then(|| {
            regex::RegexBuilder::new(&t.pattern)
                .case_insensitive(!t.case)
                .build()
                .unwrap()
        });
        let v: Vec<bool> = (self.items.iter())
            .map(|it| Self::text_holds(t, it, &regex))
            .collect();
        let found = v[i];
        self.texts.borrow_mut().insert(t.clone(), v);
        found
    }

    fn text_holds(t: &Text, it: &Item, regex: &Option<regex::Regex>) -> bool {
        match t.kind {
            TextKind::Glob if t.path => ref_path_glob(&t.pattern, &it.path, t.case),
            // names hold no separators: a path pattern reads the same
            TextKind::Glob if t.case => ref_path_run(&t.pattern, &it.name, true),
            TextKind::Glob => ref_glob(&t.pattern, &it.name),
            TextKind::Word => {
                let s: Vec<char> = if t.path { &it.path } else { &it.name }.chars().collect();
                let w: Vec<char> = t.pattern.chars().collect();
                let word = |c: &char| c.is_alphanumeric() || *c == '_';
                (0..s.len().saturating_sub(w.len() - 1)).any(|k| {
                    let same = w.iter().zip(&s[k..]).all(|(a, b)| {
                        if t.case {
                            a == b
                        } else {
                            variants(*a).contains(b)
                        }
                    });
                    same && !k.checked_sub(1).is_some_and(|k| word(&s[k]))
                        && !s.get(k + w.len()).is_some_and(word)
                })
            }
            TextKind::Regex => {
                // a regular expression sees the separators of the system the path is from
                let windows = it.path.as_bytes().get(1) == Some(&b':');
                let native = it.path.replace('/', if windows { "\\" } else { "/" });
                regex
                    .as_ref()
                    .unwrap()
                    .is_match(if t.path { &native } else { &it.name })
            }
        }
    }

    fn number(&self, f: NumField, i: usize) -> Option<i64> {
        let it = &self.items[i];
        let inside = |want: &dyn Fn(&Item) -> bool| {
            let n = self.kids[i].iter().filter(|&&k| want(&self.items[k]));
            // a folder that was not listed holds nobody knows what
            let known = it.dir && !it.flags.intersects(Flags::PENDING);
            known.then(|| n.count() as i64)
        };
        match f {
            NumField::Size => Some(it.size),
            NumField::Disk => Some(it.alloc),
            NumField::Len => Some(it.name.encode_utf16().count() as i64),
            NumField::Depth => {
                let parts = it.path.split('/').filter(|p| !p.is_empty()).count() as i64;
                Some(parts - i64::from(it.path.as_bytes().get(1) == Some(&b':')))
            }
            NumField::Children => inside(&|_| true),
            NumField::ChildFiles => inside(&|x| !x.dir),
            NumField::ChildFolders => inside(&|x| x.dir),
        }
    }

    pub fn holds(&self, e: &Expr, i: usize, how: Reading) -> bool {
        let it = &self.items[i];
        let time = |f: AgeField| it.times[f as usize];
        match e {
            Expr::All => true,
            Expr::None => false,
            Expr::And(l) => l.iter().all(|e| self.holds(e, i, how)),
            Expr::Or(l) => l.iter().any(|e| self.holds(e, i, how)),
            Expr::Not(e) => !self.holds(e, i, how),
            // only a file's own name: no folder has one
            Expr::Text(t) if t.own && it.dir && how == Reading::Items => false,
            Expr::Text(t) => {
                self.own_text(t, i)
                    || (!t.own
                        && how == Reading::Files
                        && self.above(i).any(|a| self.own_text(t, a)))
            }
            Expr::Class(c) => it.classes.contains(c),
            Expr::Tag(c) => {
                it.tags & tag_bit(*c) != 0
                    || self.above(i).any(|a| self.items[a].tags & tag_bit(*c) != 0)
            }
            Expr::Attr(a) => it.flags.intersects(attr_flag(*a)),
            Expr::Reparse => it.link || it.flags.intersects(Flags::REPARSE),
            Expr::Num { field, lo, hi } => self
                .number(*field, i)
                .is_some_and(|v| lo.is_none_or(|lo| v >= lo) && hi.is_none_or(|hi| v <= hi)),
            Expr::Time { field, side, at } => {
                let (t, at) = (time(*field), resolve(*at, self.now));
                t != 0 && (t >= at) == (*side == Side::From)
            }
            Expr::NoTime(f) => time(*f) == 0,
            Expr::Parent(p) => it
                .path
                .rsplit_once('/')
                .is_some_and(|(up, _)| up.to_lowercase() == p.to_lowercase()),
            Expr::Child(t) => self.kids[i].iter().any(|&c| self.own_text(t, c)),
            // one folder by its full path, which may be above the scan root
            Expr::InFolder(e) if how == Reading::Files && full_path(e).is_some() => {
                let folder = full_path(e).unwrap();
                let path = it.path.to_lowercase();
                path != folder
                    && path.starts_with(&folder)
                    && (folder.ends_with('/') || path[folder.len()..].starts_with('/'))
            }
            Expr::InFolder(e) => match how {
                Reading::Items => it.dir && self.holds(e, i, Reading::Folder),
                Reading::Folder => self.holds(e, i, how),
                Reading::Files => self.above(i).any(|a| self.holds(e, a, how)),
            },
        }
    }
}
