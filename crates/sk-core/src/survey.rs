//! Several questions about a whole scan, answered together (docs/plugins.md, section 5.9): which
//! folders are of a kind, by their names and by what lies in them and next to them; which of another
//! kind each belongs to; and how much is in each, leaving out what is of a third kind. What a page
//! would ask thousands of times, one folder after the other, takes three passes over the columns:
//!
//! 1. over all names, in parallel: which name conditions each meets, all of them at once ([`Hits`]);
//! 2. down the tree: of which sets each folder is, and what it lies in. A folder in the same things
//!    as its parent shares its place ([`Place`]), so there are few, whatever the size of the scan;
//! 3. over all files, in parallel: each counts for the place its folder has. What a set's member has
//!    in it is the sum of the places in it.
//!
//! Nothing here is code of whoever asks: sets and tables are data, checked and limited where they
//! come in (sk-server, tools/survey.rs).

use std::collections::{BinaryHeap, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::atomic::{AtomicBool, AtomicUsize};

use rayon::prelude::*;
use sk_protocol::filter_expr::Query;
use sk_store::{Flags, Kind, NodeId, Nodes};

use crate::aside::{self, Stop};
use crate::filter::engine::Order;
use crate::filter::{FilterContext, Glob, evaluate_query};
use crate::layout::basis::Classes;

pub const MAX_SETS: usize = 32;
pub const MAX_LISTS: usize = 128;
/// Members of all sets together.
pub const MAX_MEMBERS: usize = 1_000_000;
/// Names that meet a condition.
const MAX_HITS: usize = 4_000_000;
/// Groups of a table; bytes that all sums together may take.
const MAX_GROUPS: usize = 250_000;
const MAX_BYTES: usize = 512 << 20;
/// Pairs of a set and what is left out of it, in all tables.
pub const MAX_VIEWS: usize = 16;
const NONE: u32 = u32::MAX;
const CHUNK: usize = 1 << 15;

// ------------------------------------------------------------------ what is asked

/// Names, any of them: `node_modules`, `*.sln`; ASCII letters in either case.
#[derive(Clone, Debug, Default)]
pub struct Names {
    literal: Vec<Vec<u8>>,
    globs: Vec<Glob>,
}

impl Names {
    pub fn new<S: AsRef<str>>(all: &[S]) -> Names {
        let mut out = Names::default();
        for p in all.iter().map(AsRef::as_ref) {
            match p.contains(['*', '?', '\\']) || !p.is_ascii() {
                true => out.globs.push(Glob::new(p)),
                false => out.literal.push(p.to_ascii_lowercase().into_bytes()),
            }
        }
        out
    }

    pub fn matches(&self, name: &[u8]) -> bool {
        self.literal.iter().any(|l| name.eq_ignore_ascii_case(l))
            || self.globs.iter().any(|g| g.matches(name))
    }
}

/// Conditions on one item, all of which hold. Lists of names are numbers into [`Survey::lists`].
#[derive(Clone, Debug, Default)]
pub struct Is {
    pub name: Option<usize>,
    /// it lies in folders of these names, the last one its parent (lower case)
    pub below: Vec<Vec<u8>>,
    /// directly in it is one of these; none of these
    pub has: Option<usize>,
    pub has_none: Option<usize>,
    /// the same of the folder that it is in
    pub beside: Option<usize>,
    pub beside_none: Option<usize>,
    /// so many levels below the scope
    pub level: Option<u32>,
    /// allocated bytes, of a folder all in it
    pub least: Option<i64>,
    pub most: Option<i64>,
    /// modified, unix seconds: at or after, before
    pub after: Option<i64>,
    pub before: Option<i64>,
    pub class: Option<u8>,
    /// a file that this one of [`Survey::filters`] matches
    pub filter: Option<usize>,
}

#[derive(Clone, Debug, Default)]
pub struct Set {
    pub folders: bool,
    pub files: bool,
    pub all: Is,
    /// one of these as well, when there are any
    pub any: Vec<Is>,
    /// bits of sets: it lies in a member of one of these; of none of these (itself: only the
    /// outermost are members)
    pub within: u32,
    pub not_in: u32,
}

/// The files in something, without those in members of some sets (bits).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Measure {
    pub without: u32,
    /// only files that this filter matches
    pub filter: Option<usize>,
    /// so many of the files written last, and of the largest
    pub newest: usize,
    pub largest: usize,
    pub by_class: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Class,
    Ext,
    Year,
    Month,
    /// the nearest member of a set that it is in
    Member(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    Alloc,
    Name,
    Modified,
}

#[derive(Clone, Debug)]
pub enum Rows {
    /// a row for each member of a set, with the nearest member of others that each is in (or is)
    Members {
        of: usize,
        owners: Vec<usize>,
        measures: Vec<Measure>,
        /// only those that a member of this set belongs to
        owning: Option<usize>,
        sort: Sort,
    },
    /// a row for each value of these, over all files of the scope
    Groups {
        by: Vec<Key>,
        within: u32,
        measure: Measure,
    },
}

#[derive(Default)]
pub struct Survey {
    /// 0: all of the scan
    pub scope: NodeId,
    pub lists: Vec<Names>,
    pub sets: Vec<Set>,
    pub filters: Vec<Query>,
    pub tables: Vec<Rows>,
    /// rows kept of each table
    pub keep: usize,
}

impl Survey {
    /// The pairs of a set and what is left out of it: [`MAX_VIEWS`] at most.
    pub fn views(&self) -> usize {
        let mut v = Views::default();
        for t in &self.tables {
            match t {
                Rows::Members {
                    of,
                    owners,
                    measures,
                    owning,
                    ..
                } => {
                    for m in measures {
                        v.of(*of, m.without);
                    }
                    for o in owners {
                        v.of(*o, 0);
                    }
                    if owning.is_some() {
                        v.of(*of, 0);
                    }
                }
                Rows::Groups { by, .. } => {
                    for k in by {
                        if let Key::Member(set) = k {
                            v.of(*set, 0);
                        }
                    }
                }
            }
        }
        v.0.len()
    }
}

// ------------------------------------------------------------------ what comes of it

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sum {
    pub files: u64,
    pub size: i64,
    pub alloc: i64,
    /// folders in it that could not be read
    pub unread: u32,
    /// (modified, file) of the newest and the oldest whose time is known
    pub first: Option<(u32, NodeId)>,
    pub last: Option<(u32, NodeId)>,
    /// (modified, file), newest first; (allocated bytes, file), largest first
    pub newest: Vec<(i64, NodeId)>,
    pub largest: Vec<(i64, NodeId)>,
    /// (class, files, allocated bytes), largest first
    pub classes: Vec<(u8, u64, i64)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    /// of members; of groups [`NONE`]
    pub node: NodeId,
    /// of groups: a class, an extension's number, a year, months since year 0, a member
    pub keys: Vec<i64>,
    pub owners: Vec<Option<NodeId>>,
    pub sums: Vec<Sum>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Table {
    /// how many there are; `rows` are the first [`Survey::keep`] of them
    pub total: usize,
    pub rows: Vec<Row>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    /// more names meet a condition, or more items are of the sets, than can be worked with
    TooMany,
}

// ------------------------------------------------------------------ passes

#[derive(Default)]
struct IdHash(u64);
impl Hasher for IdHash {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.0 = (self.0 ^ u64::from(*b)).wrapping_mul(0x100_0000_01b3);
        }
    }
    fn write_u32(&mut self, n: u32) {
        self.0 = u64::from(n)
            .wrapping_mul(0x9e37_79b9_7f4a_7c15)
            .rotate_left(29);
    }
}
type ById<T> = HashMap<NodeId, T, BuildHasherDefault<IdHash>>;

/// Which lists of names an item's own name is in, and what lies directly in a folder.
struct Hits {
    own: ById<u128>,
    inside: ById<u128>,
}

fn is_gone(nodes: &Nodes, i: usize) -> bool {
    nodes.flags_col()[i].load(Relaxed) & Flags::GONE.bits() != 0
}

fn hits(nodes: &Nodes, lists: &[Names], stop: &Stop) -> Result<Hits, Refused> {
    let mut exact: HashMap<&[u8], u128> = HashMap::new();
    let mut lens = 0u64; // lengths there are, so that most names are not looked up at all
    let mut globs: Vec<(&Glob, u128)> = Vec::new();
    for (i, l) in lists.iter().enumerate() {
        for name in &l.literal {
            *exact.entry(name).or_default() |= 1 << i;
            lens |= 1 << name.len().min(63);
        }
        globs.extend(l.globs.iter().map(|g| (g, 1u128 << i)));
    }
    let n = nodes.len();
    let count = AtomicUsize::new(0);
    let found: Vec<Vec<(NodeId, u128)>> = (0..n.div_ceil(CHUNK))
        .into_par_iter()
        .map(|c| {
            stop.check();
            let mut out = Vec::new();
            if count.load(Relaxed) > MAX_HITS {
                return out;
            }
            let mut low = Vec::with_capacity(64);
            for i in c * CHUNK..((c + 1) * CHUNK).min(n) {
                let name = nodes.name_bytes(i as NodeId);
                let mut bits = 0;
                if lens & (1 << name.len().min(63)) != 0 {
                    low.clear();
                    low.extend(name.iter().map(u8::to_ascii_lowercase));
                    bits = exact.get(low.as_slice()).copied().unwrap_or(0);
                }
                for (g, bit) in &globs {
                    if bits & bit == 0 && g.matches(name) {
                        bits |= bit;
                    }
                }
                if bits != 0 && !is_gone(nodes, i) {
                    out.push((i as NodeId, bits));
                }
            }
            count.fetch_add(out.len(), Relaxed);
            out
        })
        .collect();
    let count = count.into_inner();
    if count > MAX_HITS {
        return Err(Refused::TooMany);
    }
    let mut out = Hits {
        own: ById::with_capacity_and_hasher(count, Default::default()),
        inside: ById::default(),
    };
    for (i, bits) in found.into_iter().flatten() {
        out.own.insert(i, bits);
        let p = nodes.parent(i);
        if p > 0 {
            *out.inside.entry(p as NodeId).or_default() |= bits;
        }
    }
    Ok(out)
}

struct Facts<'a> {
    nodes: &'a Nodes,
    hits: Hits,
    classes: Option<&'a Classes>,
    filters: &'a [Vec<bool>],
    top: u32,
}

impl Facts<'_> {
    fn holds(&self, is: &Is, i: NodeId) -> bool {
        let n = self.nodes;
        let of = |map: &ById<u128>, id: NodeId, list: usize| {
            map.get(&id).is_some_and(|b| b & (1 << list) != 0)
        };
        let up = n.parent(i).max(0) as NodeId;
        let time = i64::from(n.mtime(i));
        is.name.is_none_or(|l| of(&self.hits.own, i, l))
            && is.has.is_none_or(|l| of(&self.hits.inside, i, l))
            && !is.has_none.is_some_and(|l| of(&self.hits.inside, i, l))
            && is.beside.is_none_or(|l| of(&self.hits.inside, up, l))
            && !is.beside_none.is_some_and(|l| of(&self.hits.inside, up, l))
            && is
                .level
                .is_none_or(|l| u32::from(n.depth(i)).checked_sub(self.top) == Some(l))
            && is.least.is_none_or(|b| n.effective_size(i).1 >= b)
            && is.most.is_none_or(|b| n.effective_size(i).1 <= b)
            && is.after.is_none_or(|t| time >= t && time > 0)
            && is.before.is_none_or(|t| time < t && time > 0)
            && is
                .class
                .is_none_or(|c| self.classes.is_some_and(|k| k.cls_of(n, i) == c))
            && is
                .filter
                .is_none_or(|f| self.filters[f].get(i as usize).copied().unwrap_or(false))
            && self.is_below(&is.below, i)
    }

    fn is_below(&self, names: &[Vec<u8>], i: NodeId) -> bool {
        let mut at = i;
        names.iter().rev().all(|name| {
            let p = self.nodes.parent(at);
            if p <= 0 {
                return false;
            }
            at = p as NodeId;
            self.nodes.name_bytes(at).eq_ignore_ascii_case(name)
        })
    }

    /// As far as the item itself tells.
    fn is_one(&self, s: &Set, i: NodeId) -> bool {
        let fits = if self.nodes.is_dir(i) {
            s.folders
        } else {
            s.files
        };
        fits && self.holds(&s.all, i)
            && (s.any.is_empty() || s.any.iter().any(|a| self.holds(a, i)))
    }

    /// Bits of the sets that an item may be of, for all that may be of any.
    fn candidates(&self, sets: &[Set], stop: &Stop) -> Result<ById<u32>, Refused> {
        // the names, or what lies in it, lead to those of most sets; the others look at everything
        let by_name = |is: &Is| is.name.is_some() || is.has.is_some();
        let led = |s: &Set| by_name(&s.all) || !s.any.is_empty() && s.any.iter().all(by_name);
        let (mut near, mut far) = (0u32, 0u32);
        for (k, s) in sets.iter().enumerate() {
            *(if led(s) { &mut near } else { &mut far }) |= 1 << k;
        }
        let test = |i: NodeId, of: u32| -> u32 {
            let bits = (0..sets.len()).filter(|k| of & (1 << k) != 0);
            bits.filter(|k| self.is_one(&sets[*k], i))
                .fold(0, |b, k| b | 1 << k)
        };
        let mut out: ById<u32> = ById::default();
        let mut put = |i: NodeId, bits: u32| {
            if bits != 0 {
                *out.entry(i).or_default() |= bits;
            }
            out.len() <= MAX_MEMBERS
        };
        if near != 0 {
            for (round, i) in self
                .hits
                .own
                .keys()
                .chain(self.hits.inside.keys())
                .enumerate()
            {
                stop.check_at(round);
                if !put(*i, test(*i, near)) {
                    return Err(Refused::TooMany);
                }
            }
        }
        if far != 0 {
            let n = self.nodes.len();
            let found: Vec<Vec<(NodeId, u32)>> = (0..n.div_ceil(CHUNK))
                .into_par_iter()
                .map(|c| {
                    stop.check();
                    (c * CHUNK..((c + 1) * CHUNK).min(n))
                        .filter(|i| *i > 0 && !is_gone(self.nodes, *i))
                        .map(|i| (i as NodeId, test(i as NodeId, far)))
                        .filter(|x| x.1 != 0)
                        .collect()
                })
                .collect();
            for (i, bits) in found.into_iter().flatten() {
                if !put(i, bits) {
                    return Err(Refused::TooMany);
                }
            }
        }
        Ok(out)
    }
}

/// Where a folder is, the same for all that lie in the same things.
#[derive(Clone)]
struct Place {
    /// the sets with a member that it is in, or is
    in_sets: u32,
    /// for each view: the nearest member (a number in [`Down::members`]) with nothing left out
    /// between; [`NONE`]
    near: [u32; MAX_VIEWS],
}

struct Member {
    node: NodeId,
    sets: u32,
    /// the place it lies in
    at: u32,
}

/// Every set that somebody asks the nearest member of, with what is left out on the way.
#[derive(Default)]
struct Views(Vec<(usize, u32)>);
impl Views {
    fn of(&mut self, set: usize, without: u32) -> usize {
        let v = (set, without);
        self.0.iter().position(|x| *x == v).unwrap_or_else(|| {
            self.0.push(v);
            self.0.len() - 1
        })
    }
}

/// The way down the tree.
struct Down<'a> {
    sets: &'a [Set],
    cand: &'a ById<u32>,
    /// a bit for every candidate
    may: Vec<u64>,
    views: &'a [(usize, u32)],
    /// what is above comes first
    members: Vec<Member>,
    places: Vec<Place>,
    /// of a folder: its place; [`NONE`] outside of the scope
    at: Vec<u32>,
}

impl Down<'_> {
    /// `i` lies in the place `p`.
    fn visit(&mut self, i: usize, p: u32, dir: bool) {
        let mut mine = p;
        if self.may[i / 64] & (1 << (i % 64)) != 0 {
            let place = &self.places[p as usize];
            let cand = self.cand[&(i as NodeId)];
            let mut is = 0u32;
            for (k, s) in self.sets.iter().enumerate() {
                if cand & (1 << k) != 0
                    && (s.within == 0 || place.in_sets & s.within != 0)
                    && place.in_sets & s.not_in == 0
                {
                    is |= 1 << k;
                }
            }
            if is != 0 {
                let me = self.members.len() as u32;
                if dir {
                    let mut place = place.clone();
                    place.in_sets |= is;
                    for (near, (set, without)) in place.near.iter_mut().zip(self.views) {
                        if is & (1 << set) != 0 {
                            *near = me; // (left out itself, it still has what is in it)
                        } else if is & without != 0 {
                            *near = NONE;
                        }
                    }
                    mine = self.places.len() as u32;
                    self.places.push(place);
                }
                self.members.push(Member {
                    node: i as NodeId,
                    sets: is,
                    at: p,
                });
            }
        }
        if dir {
            self.at[i] = mine;
        }
    }

    fn go(&mut self, nodes: &Nodes, scope: usize, stop: &Stop) {
        let n = nodes.len();
        if scope >= n {
            return;
        }
        let (parents, kinds) = (nodes.parents(), nodes.kinds_raw());
        let is_dir = |i: usize| kinds[i] == Kind::Dir as u8;
        if scope == 0 {
            self.at[0] = 0; // above the roots of the scan: no folder of its own
        } else {
            self.visit(scope, 0, is_dir(scope));
        }
        let mut round = 0usize;
        Order::of(nodes, n).down(n, |i| {
            stop.check_at(round);
            round += 1;
            if parents[i] >= 0 && i != scope && i != 0 {
                let up = self.at[parents[i] as usize];
                if up != NONE {
                    self.visit(i, up, is_dir(i));
                }
            }
        });
    }
}

// ------------------------------------------------------------------ sums

/// The largest few.
#[derive(Clone, Default)]
struct Top {
    most: usize,
    heap: BinaryHeap<std::cmp::Reverse<(i64, NodeId)>>,
}

impl Top {
    fn put(&mut self, x: (i64, NodeId)) {
        if self.heap.len() < self.most {
            self.heap.push(std::cmp::Reverse(x));
        } else if self.heap.peek().is_some_and(|l| l.0 < x) {
            self.heap.pop();
            self.heap.push(std::cmp::Reverse(x));
        }
    }

    fn done(self) -> Vec<(i64, NodeId)> {
        self.heap
            .into_sorted_vec()
            .into_iter()
            .map(|x| x.0)
            .collect()
    }
}

/// What the measures of one filter want to know.
#[derive(Clone, Copy, Default)]
struct Wants {
    newest: usize,
    largest: usize,
    classes: usize,
}

impl Wants {
    /// Bytes that one sum may take.
    fn bytes(self) -> usize {
        size_of::<Acc>() + 16 * (self.classes + self.newest + self.largest)
    }
}

#[derive(Clone, Default)]
struct Acc {
    files: u64,
    size: i64,
    alloc: i64,
    unread: u32,
    first: Option<(u32, NodeId)>,
    last: Option<(u32, NodeId)>,
    newest: Top,
    largest: Top,
    classes: Vec<(u64, i64)>,
}

impl Acc {
    fn new(w: Wants) -> Acc {
        let top = |most| Top {
            most,
            heap: BinaryHeap::new(),
        };
        Acc {
            newest: top(w.newest),
            largest: top(w.largest),
            classes: vec![(0, 0); w.classes],
            ..Acc::default()
        }
    }

    fn file(&mut self, nodes: &Nodes, classes: Option<&Classes>, i: NodeId) {
        self.files += 1;
        let once = !nodes.flags(i).intersects(Flags::HARDLINK_DUP);
        let (size, alloc) = if once {
            (nodes.size(i), nodes.alloc(i))
        } else {
            (0, 0)
        };
        self.size += size;
        self.alloc += alloc;
        self.largest.put((alloc, i));
        let t = nodes.mtime(i);
        if t > 0 {
            let x = (t, i);
            self.first = Some(self.first.map_or(x, |f| f.min(x)));
            self.last = Some(self.last.map_or(x, |l| l.max(x)));
            self.newest.put((i64::from(t), i));
        }
        if let (false, Some(c)) = (self.classes.is_empty(), classes) {
            let at = (c.cls_of(nodes, i) as usize).min(self.classes.len() - 1);
            self.classes[at].0 += 1;
            self.classes[at].1 += alloc;
        }
    }

    fn add(&mut self, o: &Acc) {
        self.files += o.files;
        self.size += o.size;
        self.alloc += o.alloc;
        self.unread += o.unread;
        self.first = self.first.into_iter().chain(o.first).min();
        self.last = self.last.max(o.last);
        o.newest.heap.iter().for_each(|x| self.newest.put(x.0));
        o.largest.heap.iter().for_each(|x| self.largest.put(x.0));
        for (a, b) in self.classes.iter_mut().zip(&o.classes) {
            *a = (a.0 + b.0, a.1 + b.1);
        }
    }

    /// Only what this measure asked for.
    fn done(mut self, m: &Measure) -> Sum {
        let few = |t: Top, n: usize| {
            let mut v = t.done();
            v.truncate(n);
            v
        };
        let mut classes: Vec<(u8, u64, i64)> = std::mem::take(&mut self.classes)
            .into_iter()
            .enumerate()
            .filter(|(_, c)| m.by_class && c.0 > 0)
            .map(|(i, c)| (i as u8, c.0, c.1))
            .collect();
        classes.sort_by_key(|c| std::cmp::Reverse(c.2));
        Sum {
            files: self.files,
            size: self.size,
            alloc: self.alloc,
            unread: self.unread,
            first: self.first,
            last: self.last,
            newest: few(self.newest, m.newest),
            largest: few(self.largest, m.largest),
            classes,
        }
    }
}

type GroupKey = [i64; 2];

/// The starts of the months from 1970 on, in local time.
fn months() -> Vec<i64> {
    use chrono::{Local, TimeZone};
    let start = |k: i32| {
        let at = Local.with_ymd_and_hms(1970 + k / 12, k as u32 % 12 + 1, 1, 0, 0, 0);
        at.earliest().map_or(i64::MAX, |t| t.timestamp())
    };
    (0..12 * 140).map(start).collect()
}

/// Months since January of year 0; -1 when the time isn't known.
fn month_of(starts: &[i64], t: u32) -> i64 {
    if t == 0 {
        return -1;
    }
    let k = starts.partition_point(|s| *s <= i64::from(t));
    1970 * 12 + (k.max(1) as i64 - 1)
}

/// A table of groups with what it takes to put a file into one.
struct Grouping<'a> {
    by: &'a [Key],
    within: u32,
    measure: Measure,
    /// for a key that is a member: its view
    views: Vec<usize>,
}

pub fn run(
    nodes: &Nodes,
    s: &Survey,
    ctx: &FilterContext,
    classes: Option<&Classes>,
) -> Result<Vec<Table>, Refused> {
    let stop = aside::here();
    let n = nodes.len();
    let hits = hits(nodes, &s.lists, &stop)?;
    let filters: Vec<Vec<bool>> = s
        .filters
        .iter()
        .map(|q| evaluate_query(nodes, q, ctx).matched)
        .collect();
    let facts = Facts {
        nodes,
        hits,
        classes,
        filters: &filters,
        top: u32::from(nodes.depth(s.scope.min(n.max(1) as NodeId - 1))),
    };
    let cand = facts.candidates(&s.sets, &stop)?;

    let mut views = Views::default();
    let mut slots: Vec<(Option<usize>, Wants)> = Vec::new();
    let class_count = classes.map_or(0, Classes::len);
    let mut slot_of = |m: &Measure| {
        let at = slots
            .iter()
            .position(|x| x.0 == m.filter)
            .unwrap_or_else(|| {
                slots.push((m.filter, Wants::default()));
                slots.len() - 1
            });
        let w = &mut slots[at].1;
        w.newest = w.newest.max(m.newest);
        w.largest = w.largest.max(m.largest);
        w.classes = w.classes.max(if m.by_class { class_count } else { 0 });
        at
    };
    /// What a table of members is made from: per measure its view and slot; the owners' views.
    struct Plan {
        measures: Vec<(usize, usize)>,
        owners: Vec<usize>,
        owning: Option<usize>,
    }
    let mut plans: Vec<Option<Plan>> = Vec::new();
    let mut groupings: Vec<Grouping<'_>> = Vec::new();
    for t in &s.tables {
        match t {
            Rows::Members {
                of,
                owners,
                measures,
                owning,
                ..
            } => plans.push(Some(Plan {
                measures: measures
                    .iter()
                    .map(|m| (views.of(*of, m.without), slot_of(m)))
                    .collect(),
                owners: owners.iter().map(|o| views.of(*o, 0)).collect(),
                owning: owning.map(|_| views.of(*of, 0)),
            })),
            Rows::Groups {
                by,
                within,
                measure,
            } => {
                plans.push(None);
                groupings.push(Grouping {
                    by,
                    within: *within,
                    measure: *measure,
                    views: by
                        .iter()
                        .map(|k| match k {
                            Key::Member(set) => views.of(*set, 0),
                            _ => 0,
                        })
                        .collect(),
                });
            }
        }
    }
    let views = views.0;
    assert!(
        views.len() <= MAX_VIEWS,
        "checked where the question came in"
    );

    let mut may = vec![0u64; n.div_ceil(64)];
    for i in cand.keys() {
        may[*i as usize / 64] |= 1 << (i % 64);
    }
    let mut d = Down {
        sets: &s.sets,
        cand: &cand,
        may,
        views: &views,
        members: Vec::new(),
        places: vec![Place {
            in_sets: 0,
            near: [NONE; MAX_VIEWS],
        }],
        at: vec![NONE; n],
    };
    d.go(nodes, s.scope as usize, &stop);
    drop(d.may);
    let (members, places, at) = (d.members, d.places, d.at);
    let measured = plans.iter().flatten().flat_map(|p| &p.measures);
    let bytes = places.len() * slots.iter().map(|s| s.1.bytes()).sum::<usize>()
        + members.len() * measured.map(|m| slots[m.1].1.bytes()).sum::<usize>();
    if bytes > MAX_BYTES {
        return Err(Refused::TooMany);
    }

    // the files, each for the place that its folder has
    let (parents, kinds) = (nodes.parents(), nodes.kinds_raw());
    let starts = if groupings
        .iter()
        .any(|g| g.by.iter().any(|k| matches!(k, Key::Year | Key::Month)))
    {
        months()
    } else {
        Vec::new()
    };
    type Part = (Vec<ById<Acc>>, Vec<HashMap<GroupKey, Acc>>);
    let blank = || -> Part {
        (
            slots.iter().map(|_| ById::default()).collect(),
            groupings.iter().map(|_| HashMap::new()).collect(),
        )
    };
    let wants = |m: &Measure| Wants {
        newest: m.newest,
        largest: m.largest,
        classes: if m.by_class { class_count } else { 0 },
    };
    let unread = Flags::ACCESS_DENIED | Flags::ERROR;
    let group_most = |g: &Grouping<'_>| MAX_GROUPS.min(MAX_BYTES / 4 / wants(&g.measure).bytes());
    let over = AtomicBool::new(false);
    let parts = (0..n.div_ceil(CHUNK)).into_par_iter().map(|c| {
        stop.check();
        let mut out = blank();
        if over.load(Relaxed) {
            return out;
        }
        for i in (c * CHUNK).max(1)..((c + 1) * CHUNK).min(n) {
            let id = i as NodeId;
            if kinds[i] == Kind::Dir as u8 {
                let p = at[i];
                if p != NONE && nodes.flags(id).intersects(unread) && !is_gone(nodes, i) {
                    for (map, (_, w)) in out.0.iter_mut().zip(&slots) {
                        map.entry(p).or_insert_with(|| Acc::new(*w)).unread += 1;
                    }
                }
                continue;
            }
            if parents[i] < 0 || is_gone(nodes, i) {
                continue;
            }
            let p = if id == s.scope {
                0
            } else {
                at[parents[i] as usize]
            };
            if p == NONE {
                continue;
            }
            let passes = |f: Option<usize>| f.is_none_or(|f| filters[f].get(i) == Some(&true));
            if !places[p as usize].near[..views.len()]
                .iter()
                .all(|x| *x == NONE)
            {
                for (map, (f, w)) in out.0.iter_mut().zip(&slots) {
                    if passes(*f) {
                        let acc = map.entry(p).or_insert_with(|| Acc::new(*w));
                        acc.file(nodes, classes, id);
                    }
                }
            }
            for (map, g) in out.1.iter_mut().zip(&groupings) {
                let place = &places[p as usize];
                if g.within != 0 && place.in_sets & g.within == 0
                    || place.in_sets & g.measure.without != 0
                    || !passes(g.measure.filter)
                {
                    continue;
                }
                let mut key = [0i64; 2];
                for ((to, k), v) in key.iter_mut().zip(g.by).zip(&g.views) {
                    *to = match k {
                        Key::Class => classes.map_or(0, |c| i64::from(c.cls_of(nodes, id))),
                        Key::Ext => i64::from(nodes.ext(id)),
                        Key::Month => month_of(&starts, nodes.mtime(id)),
                        Key::Year => month_of(&starts, nodes.mtime(id)).div_euclid(12),
                        Key::Member(_) => match place.near[*v] {
                            NONE => -1,
                            m => i64::from(members[m as usize].node),
                        },
                    };
                }
                let acc = map
                    .entry(key)
                    .or_insert_with(|| Acc::new(wants(&g.measure)));
                acc.file(nodes, classes, id);
            }
        }
        out
    });
    let (mut by_place, mut by_group) = parts.reduce(blank, |mut a, b| {
        stop.check();
        for (to, from) in a.0.iter_mut().zip(b.0) {
            merge(to, from);
        }
        for ((to, from), g) in a.1.iter_mut().zip(b.1).zip(&groupings) {
            merge(to, from);
            if to.len() > group_most(g) {
                over.store(true, Relaxed);
            }
        }
        a
    });
    if over.into_inner() {
        return Err(Refused::TooMany);
    }

    // what is in each member: the places next to it, and what is in the members in it
    let mut done: HashMap<(usize, usize), Vec<Option<Box<Acc>>>> = HashMap::new();
    for (v, slot) in plans.iter().flatten().flat_map(|p| &p.measures) {
        if done.contains_key(&(*v, *slot)) {
            continue;
        }
        let (set, without) = views[*v];
        let mut sums: Vec<Option<Box<Acc>>> = Vec::new();
        sums.resize_with(members.len(), || None);
        let mut give = |to: usize, what: &Acc| match &mut sums[to] {
            Some(a) => a.add(what),
            none => *none = Some(Box::new(what.clone())),
        };
        for (p, acc) in &by_place[*slot] {
            let m = places[*p as usize].near[*v];
            if m != NONE {
                give(m as usize, acc);
            }
        }
        let (f, w) = slots[*slot];
        for (k, m) in members.iter().enumerate().rev() {
            stop.check_at(k);
            if m.sets & (1 << set) == 0 {
                continue;
            }
            let i = m.node;
            if !nodes.is_dir(i) && f.is_none_or(|f| filters[f].get(i as usize) == Some(&true)) {
                let mut own = Acc::new(w);
                own.file(nodes, classes, i);
                sums[k] = Some(Box::new(own));
                continue; // (a file is counted in what it lies in already)
            }
            let up = places[m.at as usize].near[*v];
            if up != NONE && m.sets & without == 0 && nodes.is_dir(i) {
                let (above, me) = sums.split_at_mut(k);
                if let Some(a) = me[0].as_deref() {
                    match &mut above[up as usize] {
                        Some(to) => to.add(a),
                        none => *none = Some(Box::new(a.clone())),
                    }
                }
            }
        }
        done.insert((*v, *slot), sums);
    }
    by_place.clear();

    let mut groups = by_group.drain(..);
    let mut out = Vec::new();
    for (t, plan) in s.tables.iter().zip(&plans) {
        stop.check();
        out.push(match (t, plan) {
            (
                Rows::Members {
                    of,
                    owners,
                    measures,
                    owning,
                    sort,
                },
                Some(plan),
            ) => {
                let mut owns = vec![owning.is_none(); members.len()];
                if let (Some(set), Some(v)) = (owning, plan.owning) {
                    for m in members.iter().filter(|m| m.sets & (1 << set) != 0) {
                        let near = places[m.at as usize].near[v];
                        if near != NONE {
                            owns[near as usize] = true;
                        }
                    }
                }
                let mut all: Vec<usize> = (0..members.len())
                    .filter(|k| members[*k].sets & (1 << of) != 0 && owns[*k])
                    .collect();
                let total = all.len();
                let id = |k: usize| members[k].node;
                match sort {
                    Sort::Alloc => all
                        .sort_by_cached_key(|k| std::cmp::Reverse(nodes.effective_size(id(*k)).1)),
                    Sort::Modified => {
                        all.sort_by_cached_key(|k| std::cmp::Reverse(nodes.mtime(id(*k))));
                    }
                    Sort::Name => all.sort_by_cached_key(|k| nodes.name(id(*k)).to_lowercase()),
                }
                all.truncate(s.keep);
                let rows = all.into_iter().map(|k| {
                    let m = &members[k];
                    let owner = |(set, v): (&usize, &usize)| {
                        if set != of && m.sets & (1 << set) != 0 {
                            return Some(m.node);
                        }
                        match places[m.at as usize].near[*v] {
                            NONE => None,
                            o => Some(members[o as usize].node),
                        }
                    };
                    let sum = |(m, at): (&Measure, &(usize, usize))| {
                        let acc = done[at][k].as_deref().cloned().unwrap_or_default();
                        acc.done(m)
                    };
                    Row {
                        node: m.node,
                        keys: Vec::new(),
                        owners: owners.iter().zip(&plan.owners).map(owner).collect(),
                        sums: measures.iter().zip(&plan.measures).map(sum).collect(),
                    }
                });
                Table {
                    total,
                    rows: rows.collect(),
                }
            }
            (Rows::Groups { by, measure, .. }, _) => {
                let g = groups.next().unwrap_or_default();
                let total = g.len();
                let mut all: Vec<(GroupKey, Acc)> = g.into_iter().collect();
                all.sort_by(|a, b| (b.1.alloc, a.0).cmp(&(a.1.alloc, b.0)));
                all.truncate(s.keep);
                let rows = all.into_iter().map(|(k, acc)| Row {
                    node: NONE,
                    keys: k[..by.len()].to_vec(),
                    owners: Vec::new(),
                    sums: vec![acc.done(measure)],
                });
                Table {
                    total,
                    rows: rows.collect(),
                }
            }
            (Rows::Members { .. }, None) => Table::default(),
        });
    }
    Ok(out)
}

fn merge<K: std::hash::Hash + Eq, H: std::hash::BuildHasher>(
    to: &mut HashMap<K, Acc, H>,
    from: HashMap<K, Acc, H>,
) {
    if to.is_empty() {
        *to = from;
        return;
    }
    for (k, acc) in from {
        match to.entry(k) {
            std::collections::hash_map::Entry::Occupied(mut e) => e.get_mut().add(&acc),
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(acc);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use sk_store::testing::{build, d, f, find};

    use super::*;

    fn set(name: &[usize], has: Option<usize>) -> Set {
        Set {
            folders: true,
            all: Is {
                name: name.first().copied(),
                has,
                ..Is::default()
            },
            ..Set::default()
        }
    }

    /// Two projects, one in the other's `node_modules` and one that has a repository around it.
    #[test]
    fn what_belongs_to_what() {
        let store = build(&d([(
            "code",
            d([
                (".git", d([("pack", f(1000))])),
                (
                    "site",
                    d([
                        ("package.json", f(10)),
                        ("main.js", f(20)),
                        (
                            "node_modules",
                            d([(
                                "left-pad",
                                d([
                                    ("package.json", f(3)),
                                    ("index.js", f(4)),
                                    ("node_modules", d([("x.js", f(5))])),
                                ]),
                            )]),
                        ),
                    ]),
                ),
                ("notes.txt", f(7)),
            ]),
        )]));
        let nodes = store.read();
        let at = |p: &str| find(&nodes, p);
        let lists = [
            Names::new(&["node_modules"]),
            Names::new(&["Package.json", "*.sln"]),
            Names::new(&[".git"]),
        ];
        const MADE: usize = 0;
        const PROJECT: usize = 1;
        const REPO: usize = 2;
        const GIT: usize = 3;
        let mut made = set(&[0], None);
        made.not_in = 1 << MADE; // the outermost
        let survey = |tables: Vec<Rows>| Survey {
            lists: lists.to_vec(),
            sets: vec![
                made.clone(),
                set(&[], Some(1)),
                set(&[], Some(2)),
                set(&[2], None),
            ],
            tables,
            keep: 100,
            ..Survey::default()
        };
        let members = |of, owners: &[usize], measures: &[Measure], owning| Rows::Members {
            of,
            owners: owners.to_vec(),
            measures: measures.to_vec(),
            owning,
            sort: Sort::Alloc,
        };
        let without = |sets: &[usize]| Measure {
            without: sets.iter().fold(0, |b, s| b | 1 << s),
            newest: 2,
            ..Measure::default()
        };
        let ask = survey(vec![
            members(MADE, &[PROJECT, REPO], &[Measure::default()], None),
            members(
                PROJECT,
                &[REPO, PROJECT],
                &[without(&[]), without(&[MADE])],
                Some(MADE),
            ),
            members(REPO, &[], &[without(&[]), without(&[GIT, MADE])], None),
            Rows::Groups {
                by: vec![Key::Member(PROJECT)],
                within: 0,
                measure: without(&[GIT]),
            },
        ]);
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        let sizes = |r: &Row| r.sums.iter().map(|s| s.size).collect::<Vec<_>>();
        // only the outermost; it belongs to the project next to it
        assert_eq!(
            (t[0].total, t[0].rows[0].node),
            (1, at("code/site/node_modules"))
        );
        assert_eq!(
            t[0].rows[0].owners,
            [Some(at("code/site")), Some(at("code"))]
        );
        assert_eq!(sizes(&t[0].rows[0]), [12]);
        // the project that has one of them: all in it, and without what was made
        assert_eq!((t[1].total, t[1].rows[0].node), (1, at("code/site")));
        assert_eq!(t[1].rows[0].owners, [Some(at("code")), None]);
        assert_eq!(sizes(&t[1].rows[0]), [42, 30]);
        assert_eq!(t[1].rows[0].sums[1].files, 2);
        assert_eq!(sizes(&t[2].rows[0]), [1049, 37]);
        // every file once, for the nearest project
        let groups: Vec<_> = t[3]
            .rows
            .iter()
            .map(|r| (r.keys[0], r.sums[0].size))
            .collect();
        let pad = at("code/site/node_modules/left-pad");
        assert_eq!(
            groups,
            [
                (i64::from(at("code/site")), 30),
                (i64::from(pad), 12),
                (-1, 7)
            ]
        );
        // below a folder only
        let mut ask = survey(vec![members(MADE, &[PROJECT], &[], None)]);
        ask.scope = at("code/site/node_modules/left-pad");
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        assert_eq!(
            t[0].rows[0].node,
            at("code/site/node_modules/left-pad/node_modules")
        );
        assert_eq!(t[0].rows[0].owners, [Some(ask.scope)]);
    }

    #[test]
    fn names_and_neighbours() {
        let n = Names::new(&["target", "*.sln", "合同*"]);
        assert!(n.matches(b"Target") && n.matches(b"a.SLN"));
        assert!(n.matches("合同一.txt".as_bytes()) && !n.matches(b"targets"));
        let store = build(&d([
            ("a", d([("Cargo.toml", f(1)), ("target", d([("x", f(9))]))])),
            ("b", d([("target", d([("y", f(9))]))])),
            ("c", d([("App", d([("Cache", d([("z", f(9))]))]))])),
        ]));
        let nodes = store.read();
        let mut beside = set(&[0], None);
        beside.all.beside = Some(1);
        let mut alone = set(&[0], None);
        alone.all.beside_none = Some(1);
        let mut ends = set(&[2], None);
        ends.all.below = vec![b"app".to_vec()];
        let mut level = set(&[], None);
        level.all.level = Some(1);
        let rows = |of| Rows::Members {
            of,
            owners: vec![],
            measures: vec![],
            owning: None,
            sort: Sort::Name,
        };
        let ask = Survey {
            lists: vec![
                Names::new(&["target"]),
                Names::new(&["cargo.toml"]),
                Names::new(&["cache"]),
            ],
            sets: vec![beside, alone, ends, level],
            tables: (0..4).map(rows).collect(),
            keep: 2,
            ..Survey::default()
        };
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        let of = |k: usize| t[k].rows.iter().map(|r| r.node).collect::<Vec<_>>();
        assert_eq!(of(0), [find(&nodes, "a/target")]);
        assert_eq!(of(1), [find(&nodes, "b/target")]);
        assert_eq!(of(2), [find(&nodes, "c/App/Cache")]);
        assert_eq!((t[3].total, t[3].rows.len()), (1, 1));
    }

    #[test]
    fn months_are_local() {
        let s = months();
        assert!(s.windows(2).all(|w| w[0] < w[1]));
        let t = 1_798_000_000u32; // the end of December 2026
        let m = month_of(&s, t);
        assert_eq!((m.div_euclid(12), m.rem_euclid(12)), (2026, 11));
        assert_eq!(month_of(&s, 0), -1);
    }
}
