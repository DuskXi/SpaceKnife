//! Finds the known places of a scan, and keeps them found while it grows and changes.
//!
//! One question, [`State::ask`], is put to every folder: what is it by its name and where it lies,
//! what by what it holds. After a scan it is put to all of them, later only to those that were
//! listed since, and the few above them that a rule may look into. Only names are looked at.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use parking_lot::Mutex;
use rayon::prelude::*;
use sk_store::{Flags, Kind, NodeId, Nodes};

use super::rules::{Closed, Library, Pattern, SIGN_DEPTH, Seg, Sign, Signs, Top};
use crate::aside::Stop;
use crate::classtree::clues::{Clues, Words};

/// Entries of a folder looked through for one sign, at most: by a name, by a pattern.
const LOOK: usize = 20_000;
const LOOK_WILD: usize = 4096;
/// Folders of one pattern looked into.
const LOOK_IN: usize = 64;

/// A folder that is a known place, or the innermost one of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hit {
    pub rule: u16,
    /// how many folders it is, itself the last
    pub len: u8,
    /// more than its name speaks for it
    pub sure: bool,
    /// which of the rule's signs
    pub sign: u8,
    by: By,
}

/// What is known of a scan.
#[derive(Clone)]
pub struct Found {
    pub lib: Arc<Library>,
    /// another one each time something in here changes
    pub serial: u64,
    hits: HashMap<NodeId, Vec<Hit>>,
    /// looked for inside others: made anew each time
    inside: HashMap<NodeId, Vec<Hit>>,
    /// folders whose folders each are a place
    rooms: HashMap<NodeId, u16>,
    /// folders of a place above its last one → the last one
    chains: HashMap<NodeId, NodeId>,
    /// (and the first thing in it, which tells where it went when it is listed again)
    closed: HashMap<NodeId, (Closed, NodeId)>,
    closed_inside: HashMap<NodeId, Closed>,
    /// homes seen so far
    homes: HashSet<NodeId>,
    pub clues: Clues,
    /// the parts of the path of each root
    tops: HashMap<NodeId, Vec<String>>,
}

/// A folder of a path, also above the scan's root.
#[derive(Clone, Copy)]
pub struct At<'a> {
    nodes: Option<&'a Nodes>,
    tops: Option<&'a HashMap<NodeId, Vec<String>>>,
    id: NodeId,
    above: &'a [String],
}

impl<'a> At<'a> {
    fn node(nodes: &'a Nodes, tops: &'a HashMap<NodeId, Vec<String>>, id: NodeId) -> At<'a> {
        let mut at = At {
            nodes: Some(nodes),
            tops: Some(tops),
            id,
            above: &[],
        };
        at.settle();
        at
    }

    /// The last of a path's parts.
    pub fn text(parts: &'a [String]) -> At<'a> {
        At {
            nodes: None,
            tops: None,
            id: 0,
            above: parts,
        }
    }

    /// At a root it goes on by the parts of its path.
    fn settle(&mut self) {
        if let (Some(n), Some(tops)) = (self.nodes, self.tops)
            && self.id > 0
            && n.parent(self.id) <= 0
        {
            self.above = tops.get(&self.id).map_or(&[], Vec::as_slice);
            self.id = 0;
        }
    }

    fn name(&self) -> &'a [u8] {
        match self.nodes {
            Some(n) if self.id > 0 => n.name_bytes(self.id),
            _ => self.above.last().map_or(b"", |s| s.as_bytes()),
        }
    }

    /// A drive, or "/".
    fn is_top(&self) -> bool {
        self.id == 0 && self.above.len() <= 1
    }

    fn is_unix_top(&self) -> bool {
        let first = || self.above.first().map(|s| s.to_ascii_lowercase());
        self.is_top() && first().is_some_and(|s| s == "/" || s.starts_with(r"\\wsl"))
    }

    fn up(&self) -> At<'a> {
        let mut at = *self;
        if self.id > 0 {
            at.id = self.nodes.map_or(0, |n| n.parent(self.id).max(0) as NodeId);
            at.settle();
        } else {
            at.above = &self.above[..self.above.len().saturating_sub(1)];
        }
        at
    }

    fn is_home(&self) -> bool {
        if self.is_top() {
            return false;
        }
        let up = self.up();
        if up.is_top() {
            return up.is_unix_top() && self.name() == b"root";
        }
        up.name().eq_ignore_ascii_case(b"users") || up.name() == b"home"
    }

    /// The pattern ends here.
    pub fn fits(&self, p: &Pattern) -> bool {
        let mut at = *self;
        for s in p.segs.iter().rev() {
            if at.is_top() || !s.matches(at.name()) {
                return false;
            }
            at = at.up();
        }
        match p.top {
            Top::Anywhere => true,
            Top::Drive => at.is_top(),
            Top::Unix => at.is_unix_top(),
            Top::Home => at.is_home(),
        }
    }
}

fn gone(nodes: &Nodes, id: NodeId) -> bool {
    nodes.flags(id).intersects(Flags::GONE)
}

fn is_dir(nodes: &Nodes, id: NodeId) -> bool {
    nodes.kind(id) == Kind::Dir
}

/// The entry of `at` that the first of `segs` is, when the others lie in it.
fn holds(nodes: &Nodes, at: NodeId, segs: &[Seg], dir: bool) -> Option<NodeId> {
    let (seg, rest) = segs.split_first()?;
    let want = dir || !rest.is_empty();
    let look = if seg.wild { LOOK_WILD } else { LOOK };
    let mut tried = 0;
    for c in nodes.children(at).take(look) {
        if want != is_dir(nodes, c) || !seg.matches(nodes.name_bytes(c)) || gone(nodes, c) {
            continue;
        }
        if rest.is_empty() || holds(nodes, c, rest, dir).is_some() {
            return Some(c);
        }
        tried += 1;
        if !seg.wild || tried >= LOOK_IN {
            return None;
        }
    }
    None
}

fn sign(nodes: &Nodes, at: NodeId, s: &Sign) -> Option<NodeId> {
    let mut at = at;
    for _ in 0..s.up {
        let up = nodes.parent(at);
        if up <= 0 {
            return None;
        }
        at = up as NodeId;
    }
    holds(nodes, at, &s.segs, s.dir)
}

/// Two entries that are called the same but for their ends.
fn same(nodes: &Nodes, at: NodeId, ends: &[(Box<str>, bool); 2]) -> Option<[NodeId; 2]> {
    let stem = |id: NodeId, (end, dir): &(Box<str>, bool)| {
        let name = nodes.name_bytes(id);
        let cut = name.len().checked_sub(end.len()).filter(|c| *c > 0)?;
        let fits = is_dir(nodes, id) == *dir
            && name[cut..].eq_ignore_ascii_case(end.as_bytes())
            && !gone(nodes, id);
        fits.then(|| name[..cut].to_ascii_lowercase())
    };
    let kids = || nodes.children(at).take(LOOK_WILD);
    let second: HashMap<Vec<u8>, NodeId> = kids()
        .filter_map(|c| Some((stem(c, &ends[1])?, c)))
        .collect();
    if second.is_empty() {
        return None;
    }
    kids().find_map(|c| Some([c, *second.get(&stem(c, &ends[0])?)?]))
}

/// What was found of a place's signs, the first of them.
type By = [NodeId; 3];

/// Whether the signs are there, and what they are.
fn speaks(nodes: &Nodes, at: NodeId, s: &Signs) -> Option<By> {
    match s {
        Signs::Place => Some([0; 3]),
        Signs::Same(ends) => same(nodes, at, ends).map(|[a, b]| [a, b, 0]),
        Signs::All(list) => {
            let mut by = [0; 3];
            for (i, s) in list.iter().enumerate() {
                let c = sign(nodes, at, s);
                if s.not {
                    if c.is_some() {
                        return None;
                    }
                    continue;
                }
                let c = c?;
                if let Some(b) = by.get_mut(i) {
                    *b = c;
                }
            }
            Some(by)
        }
    }
}

/// The names a home has that no project is called.
const USERS_OWN: &[&str] = &[
    "desktop",
    "documents",
    "downloads",
    "pictures",
    "videos",
    "music",
    "movies",
    "public",
    "dropbox",
    "icloud drive",
    "saved games",
    "favorites",
    "links",
    "contacts",
    "searches",
    "3d objects",
];

/// A folder that every home has.
fn users_own(name: &[u8]) -> bool {
    let name = String::from_utf8_lossy(name).to_lowercase();
    USERS_OWN.contains(&name.as_str()) || name.starts_with("onedrive")
}

/// No project is a drive, a home, the folder of the homes, or one that every user has.
fn may_be_project(at: At) -> bool {
    if at.is_top() || at.is_home() {
        return false;
    }
    let name = String::from_utf8_lossy(at.name()).to_lowercase();
    !(users_own(at.name()) && at.up().is_home())
        && !(at.up().is_top() && matches!(name.as_str(), "users" | "home"))
}

struct Answer {
    folder: NodeId,
    hits: Vec<Hit>,
    clues: u16,
}

fn next_serial() -> u64 {
    static LAST: AtomicU64 = AtomicU64::new(0);
    LAST.fetch_add(1, Ordering::Relaxed)
}

impl Found {
    fn new(lib: Arc<Library>) -> Found {
        Found {
            lib,
            serial: next_serial(),
            hits: HashMap::new(),
            inside: HashMap::new(),
            rooms: HashMap::new(),
            chains: HashMap::new(),
            closed: HashMap::new(),
            closed_inside: HashMap::new(),
            homes: HashSet::new(),
            clues: Clues::default(),
            tops: HashMap::new(),
        }
    }

    pub fn at<'a>(&'a self, nodes: &'a Nodes, id: NodeId) -> At<'a> {
        At::node(nodes, &self.tops, id)
    }

    /// How many parts of an item's path come before its scan's root.
    pub fn parts_above(&self, root: NodeId) -> usize {
        self.tops
            .get(&root)
            .map_or(0, |t| t.len().saturating_sub(1))
    }

    /// The places that end at a folder.
    pub fn ending(&self, id: NodeId) -> impl Iterator<Item = &Hit> {
        let all = [&self.hits, &self.inside].into_iter();
        all.filter_map(move |m| m.get(&id)).flatten()
    }

    /// The rule that every folder in `id` is a place by.
    pub fn room(&self, id: NodeId) -> Option<u16> {
        self.rooms.get(&id).copied()
    }

    pub fn rooms(&self) -> impl Iterator<Item = (NodeId, u16)> {
        self.rooms.iter().map(|(k, v)| (*k, *v))
    }

    /// The last folder of the place that `id` is part of without being its last.
    pub fn chain(&self, id: NodeId) -> Option<NodeId> {
        self.chains.get(&id).copied()
    }

    /// Every known place with something to speak for it.
    pub fn sure(&self) -> impl Iterator<Item = (NodeId, &Hit)> {
        let all = self.hits.iter().chain(&self.inside);
        all.flat_map(|(k, v)| v.iter().map(move |h| (*k, h)))
            .filter(|(_, h)| h.sure)
    }

    /// How far what is in `id` is closed by a folder above it.
    fn shut(&self, nodes: &Nodes, id: NodeId) -> Closed {
        let mut most = Closed::No;
        let mut at = nodes.parent(id);
        while at > 0 && most != Closed::All {
            let at_ = at as NodeId;
            if let Some(c) = self.closed.get(&at_) {
                most = most.max(c.0);
            }
            if let Some(c) = self.closed_inside.get(&at_) {
                most = most.max(*c);
            }
            at = nodes.parent(at as NodeId);
        }
        most
    }

    /// Not looked for where it is.
    fn shut_out(&self, nodes: &Nodes, id: NodeId, h: &Hit) -> bool {
        let rule = &self.lib.rules[h.rule as usize];
        // somebody's home, wherever it was copied to, is no project; nor are the folders everybody has
        if rule.project && self.lib.home.is_some() {
            let is_home = |id: NodeId| {
                let hits = self.hits.get(&id).into_iter().flatten();
                hits.clone()
                    .any(|h| h.sure && Some(h.rule) == self.lib.home)
            };
            let up = nodes.parent(id);
            if is_home(id) || up > 0 && users_own(nodes.name_bytes(id)) && is_home(up as NodeId) {
                return true;
            }
        }
        // what is only known by what lies beside it (a `dist` beside a package.json) is as much a
        // project's as that is
        let beside = || match rule.sign(h.sign as usize) {
            Some(Signs::All(l)) => l.iter().all(|s| s.up > 0),
            _ => false,
        };
        match rule.of_project() {
            Closed::No => false,
            Closed::All if beside() => self.shut(nodes, id) >= Closed::Projects,
            c => self.shut(nodes, id) >= c,
        }
    }

    /// What a folder is, not minding what it lies in.
    fn ask(&self, nodes: &Nodes, words: &Words, id: NodeId, buf: &mut Vec<u8>) -> Answer {
        let lib = &*self.lib;
        let mut out = Answer {
            folder: id,
            hits: Vec::new(),
            clues: 0,
        };
        let at = self.at(nodes, id);
        let mut try_one = |(r, k): (u16, u8)| {
            let rule = &lib.rules[r as usize];
            let p = &rule.patterns[k as usize];
            if !at.fits(p) {
                return;
            }
            let mut signs = rule.signs.iter().enumerate();
            let by = signs.find_map(|(i, s)| Some((i, speaks(nodes, id, s)?)));
            if by.is_none() && rule.quiet {
                return;
            }
            let (sign, by) = by.unwrap_or((0, [0; 3]));
            let hit = Hit {
                rule: r,
                len: p.own,
                sure: by != [0; 3] || matches!(rule.signs.get(sign), Some(Signs::Place)),
                sign: sign as u8,
                by,
            };
            match out.hits.iter_mut().find(|h| h.rule == r) {
                // the same rule by another way to write it: the longer one says more
                Some(h) if h.len < hit.len => *h = hit,
                Some(_) => {}
                None => out.hits.push(hit),
            }
        };
        if !at.is_top() {
            lib.last.look(at.name(), buf, &mut try_one);
            let up = at.up();
            if !up.is_top() {
                lib.above_last.look(up.name(), buf, &mut try_one);
            }
        }
        // by what is in it
        let mut by_what: Vec<u16> = Vec::new();
        for c in nodes.children(id) {
            if gone(nodes, c) {
                continue;
            }
            let dir = is_dir(nodes, c);
            if !dir {
                out.clues |= words.of(nodes.ext(c));
            }
            lib.holds.look(nodes.name_bytes(c), buf, |(r, d)| {
                if d == dir && !by_what.contains(&r) {
                    by_what.push(r);
                }
            });
        }
        for r in by_what {
            let rule = &lib.rules[r as usize];
            if at.is_top() || rule.project && !may_be_project(at) {
                continue;
            }
            // (known by its place already, by this rule or as the same kind of thing)
            let same = |h: &Hit| {
                h.rule == r || !rule.project && lib.rules[h.rule as usize].kind == rule.kind
            };
            if out.hits.iter().any(|h| h.sure && same(h)) {
                continue;
            }
            let mut signs = rule.holds.iter().enumerate();
            if let Some((i, by)) = signs.find_map(|(i, s)| Some((i, speaks(nodes, id, s)?))) {
                out.hits.retain(|h| h.rule != r);
                out.hits.push(Hit {
                    rule: r,
                    len: 1,
                    sure: true,
                    sign: (rule.signs.len() + i) as u8,
                    by,
                });
            }
        }
        out
    }

    /// `stop`: looked at between folders.
    fn ask_all(
        &self,
        nodes: &Nodes,
        words: &Words,
        folders: &[NodeId],
        stop: &Stop,
    ) -> Vec<Answer> {
        let some = |a: &Answer| !a.hits.is_empty() || a.clues != 0;
        if folders.len() < 512 {
            let mut buf = Vec::new();
            let ask = folders.iter().map(|&f| self.ask(nodes, words, f, &mut buf));
            return ask.filter(some).collect();
        }
        folders
            .par_chunks(256)
            .flat_map_iter(|list| {
                stop.check();
                let mut buf = Vec::new();
                let ask = |&f: &NodeId| self.ask(nodes, words, f, &mut buf);
                list.iter().map(ask).filter(some).collect::<Vec<_>>()
            })
            .collect()
    }

    /// Keeps the answers, but for what lies where it isn't looked for.
    fn keep(&mut self, nodes: &Nodes, answers: Vec<Answer>) {
        let mut newly = false;
        let mut fresh: Vec<NodeId> = Vec::new();
        for a in answers {
            self.clues.put(nodes, a.folder, a.clues);
            let closes = a.hits.iter().filter(|h| h.sure);
            let closes = closes.map(|h| self.lib.rules[h.rule as usize].closed);
            let c = closes.max().unwrap_or_default();
            if c != Closed::No {
                let old = self
                    .closed
                    .insert(a.folder, (c, nodes.child_range(a.folder).0));
                newly |= old.is_none_or(|o| o.0 != c);
            }
            // (what lies in a home is no project, as closed as that is to it)
            if a.hits.iter().any(|h| Some(h.rule) == self.lib.home) {
                newly |= self.homes.insert(a.folder);
            }
            if !a.hits.is_empty() {
                fresh.push(a.folder);
                self.hits.insert(a.folder, a.hits);
            }
        }
        let before = std::mem::take(&mut self.closed_inside);
        self.look_inside(nodes);
        let now = &self.closed_inside;
        newly |= now.iter().any(|(k, v)| before.get(k) != Some(v));
        if newly {
            // something found before may lie in what is closed only now
            fresh = self.hits.keys().copied().collect();
        }
        let left = |f: &NodeId| {
            let hits = self.hits.get(f)?;
            let stays = |h: &&Hit| !self.shut_out(nodes, *f, h);
            let left: Vec<Hit> = hits.iter().filter(stays).copied().collect();
            (left.len() < hits.len()).then_some((*f, left))
        };
        // (all of them are asked before any goes: some go by what others are)
        let left: Vec<(NodeId, Vec<Hit>)> = fresh
            .par_iter()
            .with_min_len(1024)
            .filter_map(left)
            .collect();
        for (f, hits) in left {
            if hits.is_empty() {
                self.hits.remove(&f);
            } else {
                self.hits.insert(f, hits);
            }
        }
        self.join(nodes);
    }

    /// Finds what is only looked for inside others.
    fn look_inside(&mut self, nodes: &Nodes) {
        let lib = self.lib.clone();
        self.inside.clear();
        self.rooms.clear();
        self.closed_inside.clear();
        let mut homes: HashMap<u16, Vec<NodeId>> = HashMap::new();
        for &r in &lib.inside {
            homes.extend(lib.rules[r as usize].within.map(|w| (w, Vec::new())));
        }
        for (&f, hits) in &self.hits {
            for h in hits.iter().filter(|h| h.sure) {
                if let Some(v) = homes.get_mut(&h.rule) {
                    v.push(f);
                }
            }
        }
        for &r in &lib.inside {
            let rule = &lib.rules[r as usize];
            let Some(all) = rule.within.and_then(|w| homes.get(&w)) else {
                continue;
            };
            let mut found: Vec<NodeId> = Vec::new();
            for (&home, p) in all
                .iter()
                .flat_map(|h| rule.patterns.iter().map(move |p| (h, p)))
            {
                let segs = &p.segs[..p.segs.len() - usize::from(rule.each())];
                let mut at = Some(home);
                for s in segs {
                    let mut kids = at.map_or(0..0, |a| nodes.children(a)).take(LOOK);
                    at = kids.find(|&c| {
                        s.matches(nodes.name_bytes(c)) && is_dir(nodes, c) && !gone(nodes, c)
                    });
                }
                let Some(at) = at else { continue };
                if rule.closed != Closed::No {
                    self.closed_inside.insert(at, rule.closed);
                }
                if rule.each() {
                    self.rooms.insert(at, r);
                    continue;
                }
                let hit = Hit {
                    rule: r,
                    len: p.own,
                    sure: true,
                    sign: 0,
                    by: [home, 0, 0],
                };
                let v = self.inside.entry(at).or_default();
                if !v.iter().any(|h| h.rule == r) {
                    v.push(hit);
                    found.push(at);
                }
            }
            // (it may be what others are looked for in)
            if let Some(v) = homes.get_mut(&r) {
                v.extend(found);
            }
        }
    }

    /// The folders of a place that several are: each of the upper ones goes with the longest, as
    /// long as they don't part below it.
    fn join(&mut self, nodes: &Nodes) {
        let mut chains: HashMap<NodeId, (u8, NodeId)> = HashMap::new();
        for (end, h) in self.sure().filter(|(_, h)| h.len > 1) {
            let mut at = nodes.parent(end);
            for step in 1..h.len {
                if at <= 0 {
                    break;
                }
                let e = chains.entry(at as NodeId).or_insert((step, end));
                let (short, long) = if e.0 < step { (e.1, end) } else { (end, e.1) };
                if e.1 != 0 {
                    let one_line = in_or_at(nodes, long, short);
                    *e = (e.0.max(step), if one_line { long } else { 0 });
                }
                at = nodes.parent(at as NodeId);
            }
        }
        chains.retain(|_, (_, end)| *end != 0);
        self.chains = chains.into_iter().map(|(k, (_, end))| (k, end)).collect();
    }
}

fn in_or_at(nodes: &Nodes, id: NodeId, above: NodeId) -> bool {
    let mut at = id as i32;
    while at > 0 {
        if at as NodeId == above {
            return true;
        }
        at = nodes.parent(at as NodeId);
    }
    false
}

struct State {
    found: Arc<Found>,
    words: (usize, Arc<Words>),
    version: u64,
    n: usize,
}

/// The known places of one store: keep one beside each.
#[derive(Default)]
pub struct Places {
    state: Mutex<Option<State>>,
    /// None: the rules in use
    lib: Option<Arc<Library>>,
}

impl Places {
    /// With other rules than those in use.
    pub fn with(lib: Arc<Library>) -> Places {
        Places {
            lib: Some(lib),
            ..Places::default()
        }
    }

    /// What is known as the store is now.
    pub fn now(&self, nodes: &Nodes) -> Arc<Found> {
        let lib = self.lib.clone().unwrap_or_else(super::rules::active);
        let mut state = self.state.lock();
        let n = nodes.len();
        let version = nodes.version();
        match &mut *state {
            // (mostly new, as when a whole drive comes in at once: all of it anew, on all threads)
            Some(s)
                if s.n <= n && n - s.n <= s.n.max(1 << 20) && Arc::ptr_eq(&s.found.lib, &lib) =>
            {
                if s.n < n || s.version != version {
                    s.update(nodes, n);
                    s.version = version;
                }
                s.found.clone()
            }
            old => {
                // (stopped half-way it leaves what was known as it is)
                let s = State::new(nodes, lib, n, version, &crate::aside::here());
                old.insert(s).found.clone()
            }
        }
    }
}

fn tops(nodes: &Nodes) -> HashMap<NodeId, Vec<String>> {
    nodes
        .roots()
        .map(|r| (r, super::parts(&nodes.path_lossy(r))))
        .collect()
}

impl State {
    fn new(nodes: &Nodes, lib: Arc<Library>, n: usize, version: u64, stop: &Stop) -> State {
        let table = nodes.ext_table();
        let words = Arc::new(Words::new(&table));
        let mut found = Found::new(lib);
        found.tops = tops(nodes);
        let folders: Vec<NodeId> = (1..n as NodeId)
            .into_par_iter()
            .with_min_len(1 << 14)
            .filter(|&i| {
                stop.check_at(i as usize);
                is_dir(nodes, i) && !gone(nodes, i)
            })
            .collect();
        let answers = found.ask_all(nodes, &words, &folders, stop);
        stop.check();
        found.keep(nodes, answers);
        State {
            found: Arc::new(found),
            words: (table.len(), words),
            version,
            n,
        }
    }

    fn update(&mut self, nodes: &Nodes, n: usize) {
        let table = nodes.ext_table();
        if table.len() != self.words.0 {
            self.words = (table.len(), Arc::new(Words::new(&table)));
        }
        let old = self.n;
        self.n = n;
        // new folders, the ones they lie in, and as far up as a sign looks down
        let mut again: HashSet<NodeId> = HashSet::new();
        // (folders that have a new row because the one they lie in was listed again)
        let mut anew: Vec<NodeId> = Vec::new();
        let mut last = -1;
        for i in old as NodeId..n as NodeId {
            if gone(nodes, i) {
                continue;
            }
            if is_dir(nodes, i) {
                again.insert(i);
                let (a, b) = nodes.child_range(i);
                if b > a && (a as usize) < old {
                    anew.push(i);
                }
            }
            let p = nodes.parent(i);
            if p != last {
                last = p;
                let mut at = p;
                for _ in 0..SIGN_DEPTH {
                    if at <= 0 {
                        break;
                    }
                    again.insert(at as NodeId);
                    at = nodes.parent(at as NodeId);
                }
            }
        }
        // what spoke for a place may have gone
        let mut lost: Vec<NodeId> = Vec::new();
        for (&f, hits) in &self.found.hits {
            if gone(nodes, f) {
                lost.push(f);
            } else if hits
                .iter()
                .flat_map(|h| h.by)
                .any(|b| b != 0 && gone(nodes, b))
            {
                again.insert(f);
            }
        }
        if again.is_empty() && lost.is_empty() {
            return;
        }
        // (in place, unless somebody draws by it just now)
        let found = Arc::make_mut(&mut self.found);
        found.serial = next_serial();
        let mut moved: Vec<NodeId> = Vec::new();
        for f in lost {
            found.hits.remove(&f);
            found.clues.forget(f);
            if let Some((_, child)) = found.closed.remove(&f)
                && child > 0
                && !gone(nodes, child)
            {
                moved.push(nodes.parent(child).max(0) as NodeId);
            }
        }
        if old == 0 || found.tops.len() != nodes.roots().len() {
            found.tops = tops(nodes);
        }
        let again: Vec<NodeId> = again.into_iter().filter(|&f| !gone(nodes, f)).collect();
        // (never stopped: what is changed in place has to be changed to its end)
        let never = Stop::default();
        let answers = found.ask_all(nodes, &self.words.1, &again, &never);
        let closing: HashSet<NodeId> = answers
            .iter()
            .filter(|a| {
                let closes =
                    |h: &Hit| h.sure && found.lib.rules[h.rule as usize].closed != Closed::No;
                a.hits.iter().any(closes)
            })
            .map(|a| a.folder)
            .collect();
        let mut opened = moved.iter().any(|f| !closing.contains(f));
        for f in &again {
            found.hits.remove(f);
            found.clues.ask_again(*f);
            opened |= !closing.contains(f) && found.closed.remove(f).is_some();
        }
        if opened {
            // what it kept out was never looked at
            let (lib, version) = (found.lib.clone(), self.version);
            *self = State::new(nodes, lib, n, version, &never);
            return;
        }
        found.keep(nodes, answers);
        for f in anew {
            found.clues.gather(nodes, f);
        }
    }
}
