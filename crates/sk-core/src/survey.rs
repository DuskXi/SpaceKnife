//! Several questions about a whole scan, answered together (docs/plugins.md, section 5.9): which
//! folders are of a kind, by their names and by what lies in them and next to them; which of another
//! kind each belongs to; and how much is in each, leaving out what is of a third kind. What a page
//! would ask thousands of times, one folder after the other, takes three passes over the columns:
//!
//! 1. over all names, in parallel: which name conditions each meets, all of them at once ([`Hits`]).
//!    Below one folder only what can matter to it is looked at ([`around`]);
//! 2. down the tree: of which sets each folder is, and what it lies in. A folder in the same things
//!    as its parent shares its place ([`Place`]), so there are few, whatever the size of the scan;
//! 3. over all files, in parallel: each counts for the place its folder has. What a set's member has
//!    in it is the sum of the places in it.
//!
//! Nothing here is code of whoever asks: sets and tables are data, checked and limited where they
//! come in (sk-server, tools/survey.rs).

use std::cell::OnceCell;
use std::collections::{BinaryHeap, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::Arc;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::atomic::{AtomicBool, AtomicUsize};

use rayon::prelude::*;
use sk_protocol::filter_expr::Query;
use sk_store::{Flags, Kind, NodeId, Nodes};

use crate::aside::{self, Stop};
use crate::filter::engine::Order;
use crate::filter::{FilterContext, Glob, evaluate_query, glob_of_ext};
use crate::insights::RuleSet;
use crate::layout::basis::Classes;

pub const MAX_SETS: usize = 32;
pub const MAX_LISTS: usize = 256;
/// Members of all sets together, in the scope: what `within`, `not_in` and `directly_in` leave.
pub const MAX_MEMBERS: usize = if cfg!(test) { 20_000 } else { 1_000_000 };
/// So many of them are paid for at a time.
const GROW: usize = 10_000;
/// Groups of a table.
const MAX_GROUPS: usize = 250_000;
/// Bytes that a question may take in all for what it finds and adds up, taken from one purse as it
/// goes ([`Room`]): so no number in the question counts for more than it may. (A few bytes for each
/// item of the scan, whatever is asked, are not in it.)
pub const MAX_BYTES: usize = 512 << 20;
/// Of these, the rows of the answer: they are kept till the last page is fetched.
pub const MAX_ROW_BYTES: usize = 128 << 20;
/// Pairs of a set and what is left out of it, in all tables.
pub const MAX_VIEWS: usize = 24;
const NONE: u32 = u32::MAX;
const CHUNK: usize = 1 << 15;
/// Names compared with patterns, or conditions looked at, between two looks whether to stop.
const LOOK: usize = 1 << 19;

// ------------------------------------------------------------------ what is asked

/// Names, any of them: `node_modules`, `*.sln`; `CMakeFiles/` is a folder's only.
#[derive(Clone, Debug, Default)]
pub struct Names {
    literal: Vec<(Vec<u8>, bool)>,
    /// of `*.sln`: `sln`
    exts: Vec<(Vec<u8>, bool)>,
    globs: Vec<(Glob, bool)>,
    /// the letters count as they are (else ASCII letters in either case)
    exact: bool,
}

impl Names {
    pub fn new<S: AsRef<str>>(all: &[S], exact: bool) -> Names {
        let mut out = Names {
            exact,
            ..Names::default()
        };
        for p in all.iter().map(AsRef::as_ref) {
            let (p, folder) = p.strip_suffix('/').map_or((p, false), |p| (p, true));
            if let Some(ext) = glob_of_ext(p).filter(|x| exact || x.is_ascii()) {
                out.exts.push((folded(ext.as_bytes(), exact), folder));
            } else if p.contains(['*', '?', '\\']) || !exact && !p.is_ascii() {
                out.globs.push((Glob::name(p, exact), folder));
            } else {
                out.literal.push((folded(p.as_bytes(), exact), folder));
            }
        }
        out
    }

    pub fn matches(&self, name: &[u8], folder: bool) -> bool {
        let is = |l: &[u8]| match self.exact {
            true => name == l,
            false => name.eq_ignore_ascii_case(l),
        };
        let is_ext = |l: &[u8]| match self.exact {
            true => ext_of(name) == Some(l),
            false => ext_of(name).is_some_and(|x| x.eq_ignore_ascii_case(l)),
        };
        self.literal.iter().any(|(l, f)| (folder || !f) && is(l))
            || self.exts.iter().any(|(l, f)| (folder || !f) && is_ext(l))
            || self
                .globs
                .iter()
                .any(|(g, f)| (folder || !f) && g.matches(name))
    }

    pub fn is_empty(&self) -> bool {
        self.literal.is_empty() && self.exts.is_empty() && self.globs.is_empty()
    }
}

/// What is after the last dot.
fn ext_of(name: &[u8]) -> Option<&[u8]> {
    let dot = name.iter().rposition(|b| *b == b'.')?;
    Some(&name[dot + 1..])
}

fn folded(name: &[u8], exact: bool) -> Vec<u8> {
    match exact {
        true => name.to_vec(),
        false => name.to_ascii_lowercase(),
    }
}

/// Whether the names of a scan are told apart by the case of their letters: those of a system
/// whose paths start with `/`.
pub fn is_exact(nodes: &Nodes) -> bool {
    let mut roots = nodes.roots();
    roots
        .next()
        .is_some_and(|r| nodes.name_bytes(r).starts_with(b"/"))
}

/// The end of a path, or all of it below the drive: a name for each folder and the item.
#[derive(Clone, Debug, Default)]
pub struct Path {
    pub whole: bool,
    pub parts: Vec<Names>,
}

/// What a file or folder has to be; what is not given doesn't matter. Lists are numbers in
/// [`Survey::lists`], `*_set` are bits of sets, of which only what they say of the item itself
/// counts, not `within`, `not_in` and `directly_in`.
#[derive(Clone, Debug, Default)]
pub struct Is {
    pub name: Option<usize>,
    pub name_none: Option<usize>,
    /// one of these
    pub path: Vec<Path>,
    /// none of these
    pub path_none: Vec<Path>,
    /// directly in it: one of the names, each of them, none of them, a member of one of the sets
    pub has: Option<usize>,
    pub has_all: Vec<usize>,
    pub has_none: Option<usize>,
    pub has_set: u32,
    /// the same for what lies in the same folder as it
    pub beside: Option<usize>,
    pub beside_all: Vec<usize>,
    pub beside_none: Option<usize>,
    pub beside_set: u32,
    /// levels below the scope
    pub level: Option<u32>,
    /// bytes on disk
    pub least: Option<i64>,
    pub most: Option<i64>,
    /// modified at or after, before (unix seconds)
    pub after: Option<i64>,
    pub before: Option<i64>,
    pub class: Option<u8>,
    /// a file that one of [`Survey::filters`] matches
    pub filter: Option<usize>,
    /// bits of [`crate::insights::Word`]; 0: it doesn't matter
    pub rule: u8,
    pub rule_none: u8,
}

#[derive(Clone, Debug, Default)]
pub struct Set {
    pub folders: bool,
    pub files: bool,
    pub all: Is,
    /// one of these as well, when there are any
    pub any: Vec<Is>,
    /// bits of sets: it lies in a member of one of these; of none of these (itself: only the
    /// outermost are members); directly in a member of one of these
    pub within: u32,
    pub not_in: u32,
    pub directly_in: u32,
}

impl Set {
    /// The sets that have to be known before this one.
    pub fn needs(&self) -> u32 {
        let of = |is: &Is| is.has_set | is.beside_set;
        self.any.iter().fold(of(&self.all), |b, is| b | of(is))
    }
}

/// The files in something, without those in members of some sets (bits).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Measure {
    pub without: u32,
    /// only files in members of one of these sets
    pub within: u32,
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Sort {
    #[default]
    Alloc,
    Name,
    Modified,
}

/// A row for each member of a set.
#[derive(Clone, Debug, Default)]
pub struct Members {
    pub of: usize,
    /// the nearest member of these that each is in (or is)
    pub owners: Vec<usize>,
    pub measures: Vec<Measure>,
    /// how many members of these lie in each, at any depth, and which is the first
    pub holding: Vec<usize>,
    /// only those that a member of this set lies in; that none lies in
    pub owning: Option<usize>,
    pub owning_none: Option<usize>,
    pub sort: Sort,
}

#[derive(Clone, Debug)]
pub enum Rows {
    Members(Members),
    /// a row for each value of these, over all files of the scope
    Groups {
        by: Vec<Key>,
        within: u32,
        measure: Measure,
    },
}

#[derive(Default)]
pub struct Survey {
    /// 0: all of the scan. What it lies in counts for `owners`, `within` and `not_in`, and is in no
    /// row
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
            v.of_table(t);
        }
        v.0.len()
    }

    /// The sets in the order in which they can be worked out, those that need no other of a round
    /// together; None: they need each other in a circle.
    pub fn rounds(&self) -> Option<Vec<u32>> {
        let all = ((1u64 << self.sets.len()) - 1) as u32;
        let (mut known, mut out) = (0u32, Vec::new());
        while known != all {
            let sets = self.sets.iter().enumerate();
            let next = sets
                .filter(|(k, s)| known & (1 << k) == 0 && s.needs() & !known == 0)
                .fold(0, |b, (k, _)| b | 1 << k);
            if next == 0 {
                return None;
            }
            known |= next;
            out.push(next);
        }
        Some(out)
    }
}

// ------------------------------------------------------------------ what comes of it

/// How much is in something.
#[derive(Clone, Debug, Default)]
pub struct Sum {
    pub files: u64,
    /// a file with several hard links counts once
    pub size: i64,
    pub alloc: i64,
    /// folders in it that could not be read
    pub unread: u32,
    /// when the files in it were modified: the first and the last, with the file
    pub first: Option<(u32, NodeId)>,
    pub last: Option<(u32, NodeId)>,
    /// (time, file), (bytes on disk, file)
    pub newest: Vec<(i64, NodeId)>,
    pub largest: Vec<(i64, NodeId)>,
    /// (class, files, bytes on disk), the largest first
    pub classes: Vec<(u8, u64, i64)>,
}

#[derive(Clone, Debug)]
pub struct Row {
    /// of a table of members
    pub node: NodeId,
    /// the first of [`Set::any`] that it is
    pub alternative: Option<usize>,
    pub owners: Vec<Option<NodeId>>,
    /// how many lie in it, and the first
    pub holding: Vec<(u32, Option<NodeId>)>,
    /// of a table of groups
    pub keys: Vec<i64>,
    /// one for each measure
    pub sums: Vec<Sum>,
}

#[derive(Clone, Debug, Default)]
pub struct Table {
    /// with those beyond [`Survey::keep`]
    pub total: usize,
    pub rows: Vec<Row>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// more than [`MAX_MEMBERS`]: the set that has the most of them
    Members(usize),
    /// more than [`MAX_GROUPS`] of a table
    Groups,
    /// more than [`MAX_BYTES`]
    Room,
}

/// What is left of the bytes a question may take.
struct Room(AtomicUsize);

impl Room {
    fn take(&self, bytes: usize) -> Result<(), Refused> {
        let less = |left: usize| left.checked_sub(bytes);
        let taken = self.0.try_update(Relaxed, Relaxed, less);
        taken.map(drop).map_err(|_| Refused::Room)
    }

    fn give(&self, bytes: usize) {
        self.0.fetch_add(bytes, Relaxed);
    }

    fn left(&self) -> usize {
        self.0.load(Relaxed)
    }
}

/// Bytes of a hash map with so many entries of this size.
fn map_bytes(entries: usize, of: usize) -> usize {
    (entries.saturating_mul(8) / 7 + 1).next_power_of_two() * (of + 1)
}

// ------------------------------------------------------------------ names

/// Hashes the numbers of nodes: they are spread well enough by one multiplication.
#[derive(Default)]
struct IdHash(u64);
impl Hasher for IdHash {
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|b| self.write_u32(u32::from(*b)));
    }
    fn write_u32(&mut self, v: u32) {
        self.0 = (self.0 ^ u64::from(v)).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 32)
    }
}
type ById<T> = HashMap<NodeId, T, BuildHasherDefault<IdHash>>;

/// Numbers of lists.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Bits([u64; MAX_LISTS / 64]);
impl Bits {
    fn one(i: usize) -> Bits {
        let mut b = Bits::default();
        b.0[i / 64] = 1 << (i % 64);
        b
    }
    fn add(&mut self, o: Bits) {
        for (a, b) in self.0.iter_mut().zip(o.0) {
            *a |= b;
        }
    }
    fn has(&self, i: usize) -> bool {
        self.0[i / 64] & (1 << (i % 64)) != 0
    }
    fn none(&self) -> bool {
        self.0 == [0; MAX_LISTS / 64]
    }
}

/// What is known of some of the items: a bit for each item of the scan, and what is known one after
/// the other, in their order. Less than half of what a map takes.
struct Few<T> {
    there: Vec<u64>,
    /// values before each word of `there`
    before: Vec<u32>,
    values: Vec<T>,
}

impl<T: Copy + Default> Few<T> {
    /// Of `n` items; what is said of one several times is put together with `add`.
    fn new(
        n: usize,
        all: impl Iterator<Item = (NodeId, T)> + Clone,
        add: impl Fn(&mut T, T),
        room: &Room,
    ) -> Result<Few<T>, Refused> {
        let mut there = vec![0u64; n.div_ceil(64)];
        for (i, _) in all.clone() {
            there[i as usize / 64] |= 1 << (i % 64);
        }
        let mut count = 0;
        let before = there.iter().map(|w| {
            let had = count;
            count += w.count_ones();
            had
        });
        let before = before.collect();
        room.take(count as usize * size_of::<T>())?;
        let mut out = Few {
            there,
            before,
            values: vec![T::default(); count as usize],
        };
        for (i, v) in all {
            let at = out.at(i).expect("its bit was set just now");
            add(&mut out.values[at], v);
        }
        Ok(out)
    }

    fn at(&self, i: NodeId) -> Option<usize> {
        let (w, bit) = (i as usize / 64, 1u64 << (i % 64));
        let word = self.there[w];
        let before = (word & (bit - 1)).count_ones();
        (word & bit != 0).then(|| (self.before[w] + before) as usize)
    }

    fn get(&self, i: NodeId) -> Option<T> {
        self.at(i).map(|at| self.values[at])
    }
}

/// Which lists have the name of an item, and the name of something directly in it.
struct Hits {
    own: Few<Bits>,
    inside: Few<Bits>,
}

/// What matters to a question about one folder, a bit for each item: all that is in it, what it lies
/// in, and next to those as many levels down as the sets can ask (each that asks for another in it or
/// beside it, one more). None: everything.
fn around(nodes: &Nodes, scope: usize, levels: usize, stop: &Stop) -> Option<Vec<u64>> {
    const IN: u8 = 0;
    const ABOVE: u8 = 1; // and what is in those: one more each level
    const OUT: u8 = u8::MAX;
    let (n, parents) = (nodes.len(), nodes.parents());
    if scope == 0 || scope >= n {
        return None;
    }
    let mut far = vec![OUT; n];
    let mut up = parents[scope];
    while up > 0 {
        far[up as usize] = ABOVE;
        up = parents[up as usize];
    }
    far[scope] = IN;
    let mut round = 0usize;
    Order::of(nodes, n).down(n, |i| {
        stop.check_at(round);
        round += 1;
        if far[i] == OUT && parents[i] > 0 {
            far[i] = match far[parents[i] as usize] {
                IN => IN,
                p if usize::from(p) <= levels => p + 1,
                _ => OUT,
            };
        }
    });
    let mut out = vec![0u64; n.div_ceil(64)];
    for (word, far) in out.iter_mut().zip(far.chunks(64)) {
        for (k, _) in far.iter().enumerate().filter(|x| *x.1 != OUT) {
            *word |= 1 << k;
        }
    }
    Some(out)
}

fn has_bit(bits: Option<&[u64]>, i: usize) -> bool {
    bits.is_none_or(|b| b[i / 64] & (1 << (i % 64)) != 0)
}

fn is_gone(nodes: &Nodes, i: usize) -> bool {
    nodes.flags_col()[i].load(Relaxed) & Flags::GONE.bits() != 0
}

/// The names of an item and of the folders it is in, from the item up, to the drive.
struct Up<'a> {
    nodes: &'a Nodes,
    at: Option<NodeId>,
    /// of the name of the scan's root, which is a path
    rest: &'a [u8],
}

impl<'a> Up<'a> {
    fn from(nodes: &'a Nodes, i: NodeId) -> Up<'a> {
        Up {
            nodes,
            at: Some(i),
            rest: &[],
        }
    }
}

impl<'a> Iterator for Up<'a> {
    type Item = &'a [u8];
    fn next(&mut self) -> Option<&'a [u8]> {
        if let Some(i) = self.at {
            let name = self.nodes.name_bytes(i);
            let p = self.nodes.parent(i);
            if p > 0 {
                self.at = Some(p as NodeId);
                return Some(name);
            }
            (self.at, self.rest) = (None, name);
        }
        let posix = self.rest.starts_with(b"/");
        let sep = |b: &u8| *b == b'/' || !posix && *b == b'\\';
        let end = self.rest.iter().rposition(|b| !sep(b))? + 1;
        let start = self.rest[..end].iter().rposition(sep).map_or(0, |k| k + 1);
        let name = &self.rest[start..end];
        // (the first one keeps the `/`: what is left still tells which system it is of)
        self.rest = &self.rest[..start];
        Some(name)
    }
}

/// Names as they are written, each with the lists it is in: for files and folders, for folders only.
#[derive(Default)]
struct Lookup<'a> {
    all: HashMap<&'a [u8], [Bits; 2]>,
    /// lengths there are, so that most names are not looked up at all
    lens: u64,
}

impl<'a> Lookup<'a> {
    fn put(&mut self, name: &'a [u8], folder: bool, list: usize) {
        self.all.entry(name).or_default()[usize::from(folder)].add(Bits::one(list));
        self.lens |= 1 << name.len().min(63);
    }

    fn find(&self, name: &[u8], exact: bool, folder: bool, low: &mut Vec<u8>, to: &mut Bits) {
        if self.lens & (1 << name.len().min(63)) == 0 {
            return;
        }
        low.clear();
        low.extend_from_slice(name);
        if !exact {
            low.make_ascii_lowercase();
        }
        if let Some([any, folders]) = self.all.get(low.as_slice()) {
            to.add(*any);
            if folder {
                to.add(*folders);
            }
        }
    }
}

fn hits(
    nodes: &Nodes,
    lists: &[Names],
    only: Option<&[u64]>,
    room: &Room,
    stop: &Stop,
) -> Result<Hits, Refused> {
    let mut names = Lookup::default();
    let mut exts = Lookup::default();
    let mut globs: Vec<(&Glob, bool, usize)> = Vec::new();
    for (i, l) in lists.iter().enumerate() {
        l.literal.iter().for_each(|(x, f)| names.put(x, *f, i));
        l.exts.iter().for_each(|(x, f)| exts.put(x, *f, i));
        globs.extend(l.globs.iter().map(|(g, folder)| (g, *folder, i)));
    }
    // (names that are hard to match take their time, many of them more: so often one looks whether it
    // is still wanted)
    let every = (LOOK / (1 + globs.len())).max(1);
    let exact = lists.first().is_some_and(|l| l.exact);
    let n = nodes.len();
    let found: Result<Vec<Vec<(NodeId, Bits)>>, Refused> = (0..n.div_ceil(CHUNK))
        .into_par_iter()
        .map(|c| {
            stop.check();
            let mut out = Vec::new();
            let mut low = Vec::with_capacity(64);
            for i in (c * CHUNK).max(1)..((c + 1) * CHUNK).min(n) {
                if i % every == 0 {
                    stop.check();
                }
                if !has_bit(only, i) {
                    continue;
                }
                let mut name = nodes.name_bytes(i as NodeId);
                if nodes.parent(i as NodeId) == 0 {
                    name = Up::from(nodes, i as NodeId).next().unwrap_or(name);
                }
                let folder = nodes.is_dir(i as NodeId);
                let mut bits = Bits::default();
                names.find(name, exact, folder, &mut low, &mut bits);
                if let Some(ext) = ext_of(name) {
                    exts.find(ext, exact, folder, &mut low, &mut bits);
                }
                for (g, folders, list) in &globs {
                    if (folder || !folders) && !bits.has(*list) && g.matches(name) {
                        bits.add(Bits::one(*list));
                    }
                }
                if !bits.none() && !is_gone(nodes, i) {
                    out.push((i as NodeId, bits));
                }
            }
            out.shrink_to_fit();
            room.take(bytes_in(&out))?;
            Ok(out)
        })
        .collect();
    let found = found?;
    let all = found.iter().flatten().copied();
    let own = Few::new(n, all.clone(), Bits::add, room)?;
    stop.check();
    let up = |(i, bits): (NodeId, Bits)| {
        let p = nodes.parent(i);
        (p > 0).then_some((p as NodeId, bits))
    };
    let inside = Few::new(n, all.filter_map(up), Bits::add, room)?;
    room.give(found.iter().map(bytes_in).sum());
    Ok(Hits { own, inside })
}

fn bytes_in<T>(v: &Vec<T>) -> usize {
    v.capacity() * size_of::<T>()
}

// ------------------------------------------------------------------ what each is

struct Facts<'a> {
    nodes: &'a Nodes,
    hits: Hits,
    /// for each folder: the sets that something directly in it may be of
    sets_in: ById<u32>,
    classes: Option<&'a Classes>,
    filters: &'a [Vec<bool>],
    rules: Option<Arc<RuleSet>>,
    top: u32,
}

/// What is looked up of an item once for all conditions.
struct Seen {
    own: Bits,
    inside: Bits,
    beside: Bits,
    sets_in: u32,
    sets_beside: u32,
    word: OnceCell<u8>,
}

impl Facts<'_> {
    fn see(&self, i: NodeId) -> Seen {
        let up = self.nodes.parent(i).max(0) as NodeId;
        let of = |few: &Few<Bits>, id| few.get(id).unwrap_or_default();
        Seen {
            own: of(&self.hits.own, i),
            inside: of(&self.hits.inside, i),
            beside: of(&self.hits.inside, up),
            sets_in: self.sets_in.get(&i).copied().unwrap_or(0),
            sets_beside: self.sets_in.get(&up).copied().unwrap_or(0),
            word: OnceCell::new(),
        }
    }

    fn holds(&self, is: &Is, i: NodeId, seen: &Seen) -> bool {
        let n = self.nodes;
        let time = || i64::from(n.mtime(i));
        let word = || {
            let of = |r: &Arc<RuleSet>| r.word_on(n, i).map_or(0, |w| w as u8);
            *seen.word.get_or_init(|| self.rules.as_ref().map_or(0, of))
        };
        let path = |p: &Path| {
            let mut up = Up::from(n, i);
            let mut parts = p.parts.iter().rev();
            // (of a file only its own name can be one)
            let own = parts.next().zip(up.next());
            own.is_none_or(|(p, name)| p.matches(name, n.is_dir(i)))
                && parts.all(|p| up.next().is_some_and(|name| p.matches(name, true)))
                && (!p.whole
                    || up
                        .next()
                        .is_none_or(|x| x.ends_with(b":") && up.next().is_none()))
        };
        is.name.is_none_or(|l| seen.own.has(l))
            && !is.name_none.is_some_and(|l| seen.own.has(l))
            && is.has.is_none_or(|l| seen.inside.has(l))
            && is.has_all.iter().all(|l| seen.inside.has(*l))
            && !is.has_none.is_some_and(|l| seen.inside.has(l))
            && (is.has_set == 0 || is.has_set & seen.sets_in != 0)
            && is.beside.is_none_or(|l| seen.beside.has(l))
            && is.beside_all.iter().all(|l| seen.beside.has(*l))
            && !is.beside_none.is_some_and(|l| seen.beside.has(l))
            && (is.beside_set == 0 || is.beside_set & seen.sets_beside != 0)
            && is
                .level
                .is_none_or(|l| u32::from(n.depth(i)).checked_sub(self.top) == Some(l))
            && is.least.is_none_or(|b| n.effective_size(i).1 >= b)
            && is.most.is_none_or(|b| n.effective_size(i).1 <= b)
            && is.after.is_none_or(|t| time() >= t && time() > 0)
            && is.before.is_none_or(|t| time() < t && time() > 0)
            && is
                .class
                .is_none_or(|c| self.classes.is_some_and(|k| k.cls_of(n, i) == c))
            && is
                .filter
                .is_none_or(|f| self.filters[f].get(i as usize) == Some(&true))
            && (is.path.is_empty() || is.path.iter().any(path))
            && !is.path_none.iter().any(path)
            && (is.rule == 0 || is.rule & word() != 0)
            && (is.rule_none == 0 || is.rule_none & word() == 0)
    }

    /// As far as the item itself tells.
    fn is_one(&self, s: &Set, i: NodeId, seen: &Seen) -> bool {
        let fits = if self.nodes.is_dir(i) {
            s.folders
        } else {
            s.files
        };
        fits && self.holds(&s.all, i, seen)
            && (s.any.is_empty() || s.any.iter().any(|a| self.holds(a, i, seen)))
    }

    /// The first of a set's alternatives that a member is.
    fn alternative(&self, s: &Set, i: NodeId) -> Option<usize> {
        let seen = self.see(i);
        s.any.iter().position(|a| self.holds(a, i, &seen))
    }

    /// Bits of the sets that an item may be of, for all that may be of any: by what they are
    /// themselves. How many there are doesn't matter yet, only their bytes: most may lie where they
    /// don't count.
    fn candidates(
        &mut self,
        sets: &[Set],
        rounds: &[u32],
        only: Option<&[u64]>,
        room: &Room,
        stop: &Stop,
    ) -> Result<Few<u32>, Refused> {
        // (an item is held against each way to be of a set, and those with paths take longer)
        let cost = |is: &Is| 1 + 8 * (is.path.len() + is.path_none.len()) + is.has_all.len();
        let costs = sets.iter().flat_map(|s| s.any.iter().chain([&s.all]));
        let every = (LOOK / costs.map(cost).sum::<usize>().max(1)).clamp(1, CHUNK);
        // the names, or what lies in it, lead to those of most sets; the others look at everything
        let led_by = |is: &Is| {
            is.name.is_some() || is.has.is_some() || !is.has_all.is_empty() || is.has_set != 0
        };
        let led = |s: &Set| led_by(&s.all) || !s.any.is_empty() && s.any.iter().all(led_by);
        let needed = sets.iter().fold(0, |b, s| b | s.needs());
        let n = self.nodes.len();
        let mut out: Vec<Vec<(NodeId, u32)>> = Vec::new();
        for round in rounds {
            let (mut near, mut far) = (Vec::new(), Vec::new());
            for (k, s) in sets.iter().enumerate() {
                if round & (1 << k) != 0 {
                    let to = if led(s) { &mut near } else { &mut far };
                    to.push((1u32 << k, s));
                }
            }
            let test = |i: NodeId, of: &[(u32, &Set)]| -> u32 {
                let seen = self.see(i);
                let all = of.iter().filter(|(_, s)| self.is_one(s, i, &seen));
                all.fold(0, |b, (bit, _)| b | bit)
            };
            type Found = Result<Vec<(NodeId, u32)>, Refused>;
            let some = |ids: &mut dyn Iterator<Item = usize>, of: &[(u32, &Set)]| -> Found {
                stop.check();
                let look = |(k, i): (usize, usize)| {
                    if k % every == 0 {
                        stop.check();
                    }
                    (i as NodeId, test(i as NodeId, of))
                };
                let mut found: Vec<_> = ids.enumerate().map(look).filter(|x| x.1 != 0).collect();
                found.shrink_to_fit();
                room.take(bytes_in(&found))?;
                Ok(found)
            };
            let first = out.len();
            let chunks = (0..n.div_ceil(CHUNK)).into_par_iter();
            if !near.is_empty() {
                let mut asked = vec![0u64; n.div_ceil(64)];
                for i in self.sets_in.keys() {
                    asked[*i as usize / 64] |= 1 << (i % 64);
                }
                let (own, inside) = (&self.hits.own.there, &self.hits.inside.there);
                let known = |i: &usize| {
                    let w = i / 64;
                    (own[w] | inside[w] | asked[w]) & (1 << (i % 64)) != 0
                };
                let parts = chunks.clone().map(|c| {
                    let all = c * CHUNK..((c + 1) * CHUNK).min(n);
                    some(&mut all.filter(known), &near)
                });
                out.extend(parts.collect::<Result<Vec<_>, _>>()?);
            }
            if !far.is_empty() {
                let parts = chunks.map(|c| {
                    let all = (c * CHUNK).max(1)..((c + 1) * CHUNK).min(n);
                    let there = |i: &usize| has_bit(only, *i) && !is_gone(self.nodes, *i);
                    some(&mut all.filter(there), &far)
                });
                out.extend(parts.collect::<Result<Vec<_>, _>>()?);
            }
            let asked = out[first..].iter().flatten();
            let asked = asked.filter(|x| x.1 & needed != 0);
            room.take(map_bytes(asked.clone().count(), size_of::<(NodeId, u32)>()))?;
            for (i, bits) in asked {
                let p = self.nodes.parent(*i);
                if p > 0 {
                    *self.sets_in.entry(p as NodeId).or_default() |= bits & needed;
                }
            }
        }
        let all = out.iter().flatten().copied();
        let few = Few::new(n, all, |a, b| *a |= b, room)?;
        room.give(out.iter().map(bytes_in).sum());
        Ok(few)
    }
}

// ------------------------------------------------------------------ what is in what

/// Where a folder is, the same for all that lie in the same things. A file has one only when it is a
/// member itself.
#[derive(Clone)]
struct Place {
    /// the sets with a member that it is in, or is
    in_sets: u32,
    /// the member that this place is of, and its sets
    node: NodeId,
    sets: u32,
    /// for each view: the nearest member (a number in [`Down::members`]) with nothing left out
    /// between; [`NONE`]
    near: [u32; MAX_VIEWS],
}

struct Member {
    node: NodeId,
    sets: u32,
    /// the place it lies in
    at: u32,
    /// the scope lies in it: what is in it was not all looked at
    above: bool,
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

    /// Those of a table: of each measure, each owner, and of the set itself.
    fn of_table(&mut self, t: &Rows) -> (Vec<usize>, Vec<usize>, usize) {
        match t {
            Rows::Members(t) => {
                let measures = t
                    .measures
                    .iter()
                    .map(|m| self.of(t.of, m.without))
                    .collect();
                let owners = t.owners.iter().map(|o| self.of(*o, 0)).collect();
                let holds = !t.holding.is_empty() || t.owning.or(t.owning_none).is_some();
                (measures, owners, if holds { self.of(t.of, 0) } else { 0 })
            }
            Rows::Groups { by, .. } => {
                let of = |k: &Key| match k {
                    Key::Member(set) => self.of(*set, 0),
                    _ => 0,
                };
                (Vec::new(), by.iter().map(of).collect(), 0)
            }
        }
    }
}

/// The way down the tree.
struct Down<'a> {
    sets: &'a [Set],
    cand: &'a Few<u32>,
    room: &'a Room,
    /// there is no more room: nothing goes on
    refused: Option<Refused>,
    views: &'a [(usize, u32)],
    /// what is above comes first
    members: Vec<Member>,
    places: Vec<Place>,
    /// of a folder, and of a file that is a member: its place; [`NONE`] outside of the scope
    at: Vec<u32>,
}

impl Down<'_> {
    /// `i` lies in the place `p`; its own, which is that of what is in it.
    fn visit(&mut self, i: usize, p: u32, up: i32, above: bool) -> u32 {
        let Some(cand) = self.cand.get(i as NodeId) else {
            return p;
        };
        if self.refused.is_some() {
            return p;
        }
        let place = &self.places[p as usize];
        let directly = if i64::from(place.node) == i64::from(up) {
            place.sets
        } else {
            0
        };
        let mut is = 0u32;
        for (k, s) in self.sets.iter().enumerate() {
            if cand & (1 << k) != 0
                && (s.within == 0 || place.in_sets & s.within != 0)
                && (s.directly_in == 0 || directly & s.directly_in != 0)
                && place.in_sets & s.not_in == 0
            {
                is |= 1 << k;
            }
        }
        if is == 0 {
            return p;
        }
        if self.members.len().is_multiple_of(GROW)
            && let Err(e) = self.grow()
        {
            self.refused = Some(e);
            return p;
        }
        let place = &self.places[p as usize];
        let me = self.members.len() as u32;
        self.members.push(Member {
            node: i as NodeId,
            sets: is,
            at: p,
            above,
        });
        let mut place = place.clone();
        place.in_sets |= is;
        (place.node, place.sets) = (i as NodeId, is);
        for (near, (set, without)) in place.near.iter_mut().zip(self.views) {
            if is & (1 << set) != 0 {
                *near = me; // (left out itself, it still has what is in it)
            } else if is & without != 0 {
                *near = NONE;
            }
        }
        self.places.push(place);
        self.places.len() as u32 - 1
    }

    /// Room for [`GROW`] more members.
    fn grow(&self) -> Result<(), Refused> {
        if self.members.len() >= MAX_MEMBERS {
            let of = |k: &usize| {
                let its = self.members.iter().filter(|m| m.sets & (1 << k) != 0);
                its.count()
            };
            let most = (0..self.sets.len()).max_by_key(of);
            return Err(Refused::Members(most.unwrap_or(0)));
        }
        // (vectors that grow may have twice of what is in them)
        let each = 2 * (size_of::<Member>() + size_of::<Place>());
        self.room.take(GROW * each)
    }

    fn go(&mut self, nodes: &Nodes, scope: usize, stop: &Stop) -> Result<(), Refused> {
        let n = nodes.len();
        if scope >= n {
            return Ok(());
        }
        let (parents, kinds) = (nodes.parents(), nodes.kinds_raw());
        let mut p = 0; // above the roots of the scan: no folder of its own
        if scope != 0 {
            let mut above = Vec::new();
            let mut up = parents[scope];
            while up > 0 {
                above.push(up as usize);
                up = parents[up as usize];
            }
            for i in above.into_iter().rev() {
                p = self.visit(i, p, parents[i], true);
            }
            p = self.visit(scope, p, parents[scope], false);
        }
        self.at[scope] = p;
        let mut round = 0usize;
        Order::of(nodes, n).down(n, |i| {
            stop.check_at(round);
            round += 1;
            if parents[i] >= 0 && i != scope && i != 0 {
                let up = self.at[parents[i] as usize];
                if up != NONE {
                    let place = self.visit(i, up, parents[i], false);
                    if place != up || kinds[i] == Kind::Dir as u8 {
                        self.at[i] = place;
                    }
                }
            }
        });
        self.refused.take().map_or(Ok(()), Err)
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

/// What is added up apart from other files: of a filter, of what lies in some sets.
#[derive(Clone, Copy)]
struct Slot {
    filter: Option<usize>,
    within: u32,
    wants: Wants,
}

/// What a table of members is made from.
#[derive(Default)]
struct Plan {
    /// view and slot
    measures: Vec<(usize, usize)>,
    owners: Vec<usize>,
    /// the view of its set, with nothing left out
    own: usize,
}

/// For each member of `of` (its view: `view`): how many members of `set` lie in it, at any depth,
/// and the first, as a number of `members`.
fn holding(
    members: &[Member],
    places: &[Place],
    of: usize,
    set: usize,
    view: usize,
) -> Vec<(u32, u32)> {
    let mut out = vec![(0u32, NONE); members.len()];
    for (k, m) in members.iter().enumerate().rev() {
        let up = places[m.at as usize].near[view];
        if up == NONE {
            continue;
        }
        let mut add = (0, NONE);
        if m.sets & (1 << set) != 0 {
            add = (1, k as u32);
        }
        if m.sets & (1 << of) != 0 {
            add = (add.0 + out[k].0, add.1.min(out[k].1));
        }
        let to = &mut out[up as usize];
        *to = (to.0 + add.0, to.1.min(add.1));
    }
    out
}

pub fn run(
    nodes: &Nodes,
    s: &Survey,
    ctx: &FilterContext,
    classes: Option<&Classes>,
) -> Result<Vec<Table>, Refused> {
    let stop = aside::here();
    let n = nodes.len();
    let room = Room(MAX_BYTES.into());
    let rounds = s.rounds().expect("checked where the question came in");
    let only = around(nodes, s.scope as usize, rounds.len(), &stop);
    let only = only.as_deref();
    let hits = hits(nodes, &s.lists, only, &room, &stop)?;
    let filters: Vec<Vec<bool>> = s
        .filters
        .iter()
        .map(|q| evaluate_query(nodes, q, ctx).matched)
        .collect();
    let asks = |is: &Is| is.rule | is.rule_none != 0;
    let ruled = |s: &Set| asks(&s.all) || s.any.iter().any(asks);
    let mut facts = Facts {
        nodes,
        hits,
        sets_in: ById::default(),
        classes,
        filters: &filters,
        rules: s.sets.iter().any(ruled).then(crate::insights::active_rules),
        top: u32::from(nodes.depth(s.scope.min(n.max(1) as NodeId - 1))),
    };
    let cand = facts.candidates(&s.sets, &rounds, only, &room, &stop)?;

    let class_count = classes.map_or(0, Classes::len);
    let wants = |m: &Measure| Wants {
        newest: m.newest,
        largest: m.largest,
        classes: if m.by_class { class_count } else { 0 },
    };
    let mut slots: Vec<Slot> = Vec::new();
    let mut slot_of = |m: &Measure| {
        let same = |x: &Slot| x.filter == m.filter && x.within == m.within;
        let at = slots.iter().position(same).unwrap_or_else(|| {
            slots.push(Slot {
                filter: m.filter,
                within: m.within,
                wants: Wants::default(),
            });
            slots.len() - 1
        });
        let (w, more) = (&mut slots[at].wants, wants(m));
        w.newest = w.newest.max(more.newest);
        w.largest = w.largest.max(more.largest);
        w.classes = w.classes.max(more.classes);
        at
    };
    let mut views = Views::default();
    let mut plans: Vec<Plan> = Vec::new();
    let mut groupings: Vec<Grouping<'_>> = Vec::new();
    for t in &s.tables {
        let (measured, owners, own) = views.of_table(t);
        match t {
            Rows::Members(t) => {
                let slots = t.measures.iter().map(&mut slot_of);
                plans.push(Plan {
                    measures: measured.into_iter().zip(slots).collect(),
                    owners,
                    own,
                });
            }
            Rows::Groups {
                by,
                within,
                measure,
            } => {
                plans.push(Plan::default());
                groupings.push(Grouping {
                    by,
                    within: *within,
                    measure: *measure,
                    views: owners,
                });
            }
        }
    }
    let views = views.0;
    assert!(
        views.len() <= MAX_VIEWS,
        "checked where the question came in"
    );

    let mut d = Down {
        sets: &s.sets,
        cand: &cand,
        room: &room,
        refused: None,
        views: &views,
        members: Vec::new(),
        places: vec![Place {
            in_sets: 0,
            node: NONE,
            sets: 0,
            near: [NONE; MAX_VIEWS],
        }],
        at: vec![NONE; n],
    };
    d.go(nodes, s.scope as usize, &stop)?;
    let (members, places, at) = (d.members, d.places, d.at);
    room.give(bytes_in(&cand.values));
    drop(cand);
    // the files, each for the place that its folder has, or its own when it is a member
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
    let unread = Flags::ACCESS_DENIED | Flags::ERROR;
    let over = AtomicBool::new(false);
    let many = AtomicBool::new(false);
    // what the threads have in their hands, all of them together
    let bytes_of = |p: &Part| {
        let places = p.0.iter().zip(&slots);
        let places = places.map(|(m, s)| m.len() * s.wants.bytes());
        let groups = p.1.iter().zip(&groupings);
        let groups = groups.map(|(m, g)| m.len() * wants(&g.measure).bytes());
        places.chain(groups).sum::<usize>()
    };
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
                    let of = places[p as usize].in_sets;
                    for (map, s) in out.0.iter_mut().zip(&slots) {
                        if s.within == 0 || s.within & of != 0 {
                            map.entry(p).or_insert_with(|| Acc::new(s.wants)).unread += 1;
                        }
                    }
                }
                continue;
            }
            if parents[i] < 0 || is_gone(nodes, i) {
                continue;
            }
            let p = match at[i] {
                NONE => at[parents[i] as usize],
                own => own,
            };
            if p == NONE {
                continue;
            }
            let passes = |f: Option<usize>| f.is_none_or(|f| filters[f].get(i) == Some(&true));
            if !places[p as usize].near[..views.len()]
                .iter()
                .all(|x| *x == NONE)
            {
                let of = places[p as usize].in_sets;
                for (map, s) in out.0.iter_mut().zip(&slots) {
                    if (s.within == 0 || s.within & of != 0) && passes(s.filter) {
                        let acc = map.entry(p).or_insert_with(|| Acc::new(s.wants));
                        acc.file(nodes, classes, id);
                    }
                }
            }
            for (map, g) in out.1.iter_mut().zip(&groupings) {
                let place = &places[p as usize];
                if g.within != 0 && place.in_sets & g.within == 0
                    || place.in_sets & g.measure.without != 0
                    || g.measure.within != 0 && place.in_sets & g.measure.within == 0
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
        if room.take(bytes_of(&out)).is_err() {
            over.store(true, Relaxed);
            return blank();
        }
        out
    });
    let (by_place, mut by_group) = parts.reduce(blank, |mut a, b| {
        stop.check();
        let had = bytes_of(&a) + bytes_of(&b);
        for (to, from) in a.0.iter_mut().zip(b.0) {
            merge(to, from);
        }
        for (to, from) in a.1.iter_mut().zip(b.1) {
            merge(to, from);
            if to.len() > MAX_GROUPS {
                many.store(true, Relaxed);
                over.store(true, Relaxed);
            }
        }
        room.give(had - bytes_of(&a));
        a
    });
    if many.into_inner() {
        return Err(Refused::Groups);
    }
    if over.into_inner() {
        return Err(Refused::Room);
    }

    // what is in each member: the places next to it, and what is in the members in it
    let mut done: HashMap<(usize, usize), Vec<Option<Box<Acc>>>> = HashMap::new();
    for (v, slot) in plans.iter().flat_map(|p| &p.measures) {
        if done.contains_key(&(*v, *slot)) {
            continue;
        }
        let (set, without) = views[*v];
        let of_it = members.iter().filter(|m| m.sets & (1 << set) != 0).count();
        room.take(members.len() * 8 + of_it * slots[*slot].wants.bytes())?;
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
        for (k, m) in members.iter().enumerate().rev() {
            stop.check_at(k);
            if m.sets & (1 << set) == 0 {
                continue;
            }
            let up = places[m.at as usize].near[*v];
            if up != NONE && m.sets & without == 0 {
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
    let used = by_place.iter().zip(&slots);
    room.give(used.map(|(m, s)| m.len() * s.wants.bytes()).sum());
    drop(by_place);

    let mut groups = by_group.drain(..);
    let mut out = Vec::new();
    // the rows: as many of each table as there is room for, a fair part of what is left for each
    let mut rows_left = MAX_ROW_BYTES;
    for (k, (t, plan)) in s.tables.iter().zip(&plans).enumerate() {
        stop.check();
        let share = rows_left.min(room.left() / 2) / (s.tables.len() - k);
        let bytes = row_bytes(t, class_count);
        let keep = s.keep.min(share / bytes);
        if keep == 0 {
            return Err(Refused::Room);
        }
        out.push(match t {
            Rows::Members(t) => {
                let lists = t.holding.len() + 2; // (and what is in it, and is not)
                let lists = lists * members.len() * size_of::<(u32, u32)>();
                room.take(lists)?;
                let held = |set: usize| {
                    stop.check();
                    holding(&members, &places, t.of, set, plan.own)
                };
                let with = t.owning.map(held);
                let but = t.owning_none.map(held);
                let holds: Vec<Vec<(u32, u32)>> = t.holding.iter().map(|x| held(*x)).collect();
                let mut all: Vec<usize> = (0..members.len())
                    .filter(|k| members[*k].sets & (1 << t.of) != 0 && !members[*k].above)
                    .filter(|k| with.as_ref().is_none_or(|h| h[*k].0 > 0))
                    .filter(|k| but.as_ref().is_none_or(|h| h[*k].0 == 0))
                    .collect();
                let total = all.len();
                let id = |k: usize| members[k].node;
                match t.sort {
                    Sort::Alloc => all
                        .sort_by_cached_key(|k| std::cmp::Reverse(nodes.effective_size(id(*k)).1)),
                    Sort::Modified => {
                        all.sort_by_cached_key(|k| std::cmp::Reverse(nodes.mtime(id(*k))));
                    }
                    Sort::Name => all.sort_by_cached_key(|k| nodes.name(id(*k)).to_lowercase()),
                }
                all.truncate(keep);
                let rows = all.into_iter().enumerate().map(|(at, k)| {
                    if at % ROWS_AT_ONCE == 0 {
                        stop.check();
                    }
                    let m = &members[k];
                    let owner = |(set, v): (&usize, &usize)| {
                        if *set != t.of && m.sets & (1 << set) != 0 {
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
                    let first = |h: &Vec<(u32, u32)>| {
                        let (count, first) = h[k];
                        (count, (count > 0).then(|| id(first as usize)))
                    };
                    Row {
                        node: m.node,
                        alternative: facts.alternative(&s.sets[t.of], m.node),
                        owners: t.owners.iter().zip(&plan.owners).map(owner).collect(),
                        holding: holds.iter().map(first).collect(),
                        keys: Vec::new(),
                        sums: t.measures.iter().zip(&plan.measures).map(sum).collect(),
                    }
                });
                let rows: Vec<Row> = rows.collect();
                room.give(lists);
                Table { total, rows }
            }
            Rows::Groups { by, measure, .. } => {
                let g = groups.next().unwrap_or_default();
                let total = g.len();
                let mut all: Vec<(GroupKey, Acc)> = g.into_iter().collect();
                all.sort_by(|a, b| (b.1.alloc, a.0).cmp(&(a.1.alloc, b.0)));
                all.truncate(keep);
                let rows = all.into_iter().map(|(k, acc)| Row {
                    node: NONE,
                    alternative: None,
                    owners: Vec::new(),
                    holding: Vec::new(),
                    keys: k[..by.len()].to_vec(),
                    sums: vec![acc.done(measure)],
                });
                Table {
                    total,
                    rows: rows.collect(),
                }
            }
        });
        let made = out.last().map_or(0, |t: &Table| t.rows.len()) * bytes;
        rows_left = rows_left.saturating_sub(made);
        room.take(made)?;
    }
    Ok(out)
}

/// Rows made between two looks whether to stop.
const ROWS_AT_ONCE: usize = 64;

/// Bytes that a row of such a table takes, at most.
pub fn row_bytes(t: &Rows, classes: usize) -> usize {
    let sum = |m: &Measure| {
        let lists = 16 * (m.newest + m.largest) + if m.by_class { 24 * classes } else { 0 };
        size_of::<Sum>() + lists
    };
    let more = match t {
        Rows::Members(t) => {
            let ids = 8 * t.owners.len() + size_of::<(u32, Option<NodeId>)>() * t.holding.len();
            ids + t.measures.iter().map(sum).sum::<usize>()
        }
        Rows::Groups { by, measure, .. } => 8 * by.len() + sum(measure),
    };
    size_of::<Row>() + more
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
    use sk_store::Store;
    use sk_store::testing::{Spec, build, build_with, d, f, find};

    use super::*;
    use crate::insights::Word;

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
            Names::new(&["node_modules"], false),
            Names::new(&["Package.json", "*.sln"], false),
            Names::new(&[".git"], false),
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
        let members = |of, owners: &[usize], measures: &[Measure], owning| {
            Rows::Members(Members {
                of,
                owners: owners.to_vec(),
                measures: measures.to_vec(),
                owning,
                ..Members::default()
            })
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
        // below a folder only: what that lies in still counts, and is in no row
        let mut ask = survey(vec![
            members(MADE, &[PROJECT, REPO], &[Measure::default()], None),
            members(PROJECT, &[REPO], &[], None),
            members(REPO, &[], &[], None),
        ]);
        ask.scope = at("code/site");
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        let of = |t: &Table| t.rows.iter().map(|r| r.node).collect::<Vec<_>>();
        assert_eq!(of(&t[0]), [at("code/site/node_modules")]);
        assert_eq!(t[0].rows[0].owners, [Some(ask.scope), Some(at("code"))]);
        assert_eq!((of(&t[1]), of(&t[2])), (vec![ask.scope, pad], vec![]));
        ask.scope = pad; // in a member: another in it is not the outermost
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        assert_eq!((t[0].total, t[1].total), (0, 1));
    }

    /// A scan of a root with this name, and where things are in it.
    fn scan(root: &str, tree: Spec) -> (Store, impl Fn(&str) -> NodeId) {
        let store = build_with(&tree, root, 1, &[]);
        let same = store.clone();
        (store, move |rel: &str| find(&same.read(), rel))
    }

    fn found(store: &Store, lists: &[Names], sets: Vec<Set>) -> Vec<Vec<NodeId>> {
        let rows = |of| {
            Rows::Members(Members {
                of,
                ..Members::default()
            })
        };
        let ask = Survey {
            lists: lists.to_vec(),
            tables: (0..sets.len()).map(rows).collect(),
            sets,
            keep: 100,
            ..Survey::default()
        };
        let t = run(&store.read(), &ask, &FilterContext::current(), None).unwrap();
        t.iter()
            .map(|t| {
                let mut v: Vec<_> = t.rows.iter().map(|r| r.node).collect();
                v.sort();
                v
            })
            .collect()
    }

    #[test]
    fn proof_a_level_deeper_and_what_lies_in_it() {
        let (store, at) = scan(
            "D:\\src",
            d([
                (
                    "app",
                    d([
                        ("app.csproj", f(1)),
                        ("obj", d([("x64", d([("Debug", d([("a", f(9))]))]))])),
                        (
                            "bin",
                            d([
                                ("notes", d([("Debug", d([("b", f(9))]))])),
                                ("sub", d([(".git", f(1))])),
                            ]),
                        ),
                    ]),
                ),
                ("odd", d([("obj", d([("x64", d([("c", f(9))]))]))])),
                (
                    "cmake",
                    d([
                        ("CMakeCache.txt", f(1)),
                        ("CMakeFiles", d([("d", f(1))])),
                        ("_deps", d([("lib", d([(".git", d([("e", f(5))]))]))])),
                        ("mine", d([(".git", d([("g", f(7))]))])),
                    ]),
                ),
                ("half", d([("CMakeCache.txt", f(1)), ("CMakeFiles", f(1))])),
            ]),
        );
        let name = |n: &[&str]| Names::new(n, false);
        let lists = [
            name(&["obj", "bin"]),
            name(&["x64", "AnyCPU"]),
            name(&["Debug/", "Release/"]),
            name(&["*.csproj"]),
            name(&["CMakeCache.txt"]),
            name(&["CMakeFiles/"]),
            name(&[".git"]),
            name(&["_deps"]),
        ];
        let folders = |all: Is| Set {
            folders: true,
            all,
            ..Set::default()
        };
        let (platform, made, vcs, deps, theirs) = (0, 1, 2, 3, 4);
        let sets = vec![
            folders(Is {
                name: Some(1),
                has: Some(2),
                ..Is::default()
            }),
            Set {
                any: vec![
                    Is {
                        name: Some(0),
                        beside: Some(3),
                        has_set: 1 << platform,
                        ..Is::default()
                    },
                    Is {
                        has_all: vec![4, 5],
                        ..Is::default()
                    },
                    Is {
                        name: Some(0),
                        beside: Some(3),
                        ..Is::default()
                    },
                ],
                ..folders(Is::default())
            },
            Set {
                files: true,
                not_in: 1 << deps,
                ..folders(Is {
                    name: Some(6),
                    ..Is::default()
                })
            },
            Set {
                directly_in: 1 << made,
                ..folders(Is {
                    name: Some(7),
                    ..Is::default()
                })
            },
            Set {
                directly_in: 1 << made,
                ..folders(Is {
                    has: Some(6),
                    name_none: Some(7),
                    ..Is::default()
                })
            },
        ];
        let got = found(&store, &lists, sets.clone());
        assert_eq!(got[platform], [at("app/obj/x64")]);
        let mut all = [at("app/obj"), at("app/bin"), at("cmake")];
        all.sort();
        assert_eq!(got[made], all);
        assert_eq!(got[deps], [at("cmake/_deps")]);
        let mut own = [at("app/bin/sub"), at("cmake/mine")];
        own.sort();
        assert_eq!(got[theirs], own);

        // by which of the ways it was recognised, and what of others' lies in it, however deep
        let nodes = store.read();
        let table = |owning, owning_none| {
            Rows::Members(Members {
                of: made,
                holding: vec![vcs],
                owning,
                owning_none,
                sort: Sort::Name,
                measures: vec![Measure {
                    within: 1 << vcs,
                    ..Measure::default()
                }],
                ..Members::default()
            })
        };
        let ask = Survey {
            lists: lists.to_vec(),
            sets,
            keep: 100,
            tables: vec![
                table(None, None),
                table(Some(vcs), None),
                table(None, Some(vcs)),
            ],
            ..Survey::default()
        };
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        let of = |k: usize| t[k].rows.iter().map(|r| r.node).collect::<Vec<_>>();
        assert_eq!(of(0), [at("app/bin"), at("cmake"), at("app/obj")]);
        assert_eq!(
            (of(1), of(2)),
            (vec![at("app/bin"), at("cmake")], vec![at("app/obj")])
        );
        let ways: Vec<_> = t[0].rows.iter().map(|r| r.alternative).collect();
        assert_eq!(ways, [Some(2), Some(1), Some(0)]);
        let held: Vec<_> = t[0].rows.iter().map(|r| r.holding[0]).collect();
        // (the one in `_deps` is the tool's own)
        assert_eq!(
            held,
            [
                (1, Some(at("app/bin/sub/.git"))),
                (1, Some(at("cmake/mine/.git"))),
                (0, None)
            ]
        );
        // only what is in version control
        assert_eq!(t[0].rows[1].sums[0].size, 7);
    }

    #[test]
    fn paths_and_letters() {
        let tree = || {
            d([(
                "lenny",
                d([
                    ("package.json", f(1)),
                    (".app", d([("extensions", d([("x", f(1))]))])),
                    (
                        "code",
                        d([
                            ("Users", d([("me", d([("y", f(1))]))])),
                            ("Obj", d([("z", f(1))])),
                        ]),
                    ),
                ]),
            )])
        };
        let path = |whole, parts: &[&str], exact| Path {
            whole,
            parts: parts.iter().map(|p| Names::new(&[p], exact)).collect(),
        };
        let sets = |users: &str, exact| {
            let of = |path: Path| Set {
                folders: true,
                all: Is {
                    path: vec![path],
                    ..Is::default()
                },
                ..Set::default()
            };
            let mut not_home = of(path(false, &["*"], exact));
            not_home.all.path_none = vec![path(true, &[users, "*"], exact)];
            not_home.all.level = Some(3); // (the roots are 1)
            vec![
                of(path(true, &[users, "*"], exact)),
                of(path(false, &[".*", "extensions"], exact)),
                of(path(false, &["obj"], exact)),
                of(path(false, &[users], exact)),
                not_home,
            ]
        };
        let (store, at) = scan("C:\\Users", tree());
        let got = found(&store, &[], sets("users", false));
        assert_eq!(got[0], [at("lenny")]);
        assert_eq!(got[1], [at("lenny/.app/extensions")]);
        assert_eq!(got[2], [at("lenny/code/Obj")]);
        assert_eq!(got[3], [at(""), at("lenny/code/Users")]);
        let mut all = [at("lenny/.app"), at("lenny/code")];
        all.sort();
        assert_eq!(got[4], all);

        let (store, at) = scan("/Users", tree());
        assert!(is_exact(&store.read()));
        let got = found(&store, &[], sets("Users", true));
        assert_eq!((got[0].as_slice(), got[2].len()), (&[at("lenny")][..], 0));
        assert_eq!(got[3], [at(""), at("lenny/code/Users")]);
    }

    #[test]
    fn what_the_rules_say() {
        // where installed programs are, by the rules: a folder of its own on each system
        let (root, programs) = match cfg!(windows) {
            true => ("C:\\", "Program Files"),
            false => ("/", "opt"),
        };
        let (store, at) = scan(
            root,
            d([
                (
                    programs,
                    d([("tool", d([("node_modules", d([("a", f(1))]))]))]),
                ),
                (
                    "code",
                    d([
                        ("node_modules", d([("b", f(1))])),
                        ("src", d([("c", f(1))])),
                    ]),
                ),
                (
                    "Users",
                    d([(
                        "lenny",
                        d([(".cargo", d([("registry", d([("d", f(1))]))]))]),
                    )]),
                ),
            ]),
        );
        let of = |word: Word| Set {
            folders: true,
            all: Is {
                rule: word as u8,
                ..Is::default()
            },
            ..Set::default()
        };
        let got = found(
            &store,
            &[],
            vec![of(Word::Clean), of(Word::CleanByName), of(Word::LeftOut)],
        );
        assert_eq!(got[0], [at("Users/lenny/.cargo/registry")]);
        assert_eq!(got[1], [at("code/node_modules")]);
        assert_eq!(got[2], [at(&format!("{programs}/tool/node_modules"))]);
    }

    /// What lies in something that a set leaves out, or outside of the folder in question, isn't
    /// counted: a disk full of packages can still be asked about (the security review, DC-66).
    #[test]
    fn only_what_is_left_counts() {
        let package = || d([("package.json", f(1))]);
        let site = || {
            let all: Vec<(String, Spec)> = (0..600).map(|i| (format!("p{i}"), package())).collect();
            let all = d(all.iter().map(|(n, s)| (n.as_str(), s.clone())));
            d([("package.json", f(2)), ("node_modules", all)])
        };
        let sites: Vec<(String, Spec)> = (0..40).map(|i| (format!("s{i}"), site())).collect();
        let store = build(&d(sites.iter().map(|(n, s)| (n.as_str(), s.clone()))));
        let nodes = store.read();
        let lists = [
            Names::new(&["node_modules"], false),
            Names::new(&["package.json"], false),
        ];
        let (made, mut project) = (set(&[0], None), set(&[], Some(1)));
        let ask = |project: &Set, scope| {
            let ask = Survey {
                scope,
                lists: lists.to_vec(),
                sets: vec![made.clone(), project.clone()],
                tables: vec![Rows::Members(Members {
                    of: 1,
                    ..Members::default()
                })],
                keep: 10,
                ..Survey::default()
            };
            let t = run(&nodes, &ask, &FilterContext::current(), None);
            t.map(|t| t[0].total)
        };
        assert_eq!(ask(&project, 0), Err(Refused::Members(1)));
        // (one of them: 600 packages and itself)
        assert_eq!(ask(&project, find(&nodes, "s7")), Ok(601));
        project.not_in = 1;
        assert_eq!(ask(&project, 0), Ok(40));
        // every folder may be one until it is seen where it lies
        let in_made = Set {
            directly_in: 1,
            ..set(&[], None)
        };
        assert_eq!(ask(&in_made, 0), Err(Refused::Members(1)));
        let direct = Set {
            not_in: 1,
            ..set(&[], None)
        };
        // the drive, the sites and their node_modules, not what is in those
        assert_eq!(ask(&direct, 0), Ok(1 + 40 + 40));
    }

    /// Below one folder only what can matter to it is looked at: what comes out is the same as of
    /// that part of the whole.
    #[test]
    fn one_folder_as_part_of_the_whole() {
        let (store, at) = scan(
            "D:\\src",
            d([(
                "repo",
                d([
                    (".git", d([("HEAD", f(1))])),
                    // a level more for each set that asks for another
                    ("next", d([("mark", d([("deep", d([("sign", f(1))]))]))])),
                    ("work", d([("a", d([("b", f(5))])), ("sign", f(3))])),
                    ("other", d([("sign", f(3))])),
                ]),
            )]),
        );
        let lists = [
            Names::new(&["sign"], false),
            Names::new(&[".git"], false),
            Names::new(&["a"], false),
        ];
        let any = |all: Is| Set {
            folders: true,
            all,
            ..Set::default()
        };
        let sets = vec![
            set(&[], Some(0)), // work, other, deep
            any(Is {
                has_set: 1,
                ..Is::default()
            }), // mark, repo
            any(Is {
                has_set: 1 << 1,
                ..Is::default()
            }), // next, the root
            any(Is {
                name: None,
                beside_set: 1 << 2,
                ..Is::default()
            }), // what is next to `next`: work
            set(&[], Some(1)), // repo
            Set {
                within: 1 << 3 | 1 << 4,
                ..set(&[2], None)
            }, // a
        ];
        let nodes = store.read();
        let members = |of| {
            Rows::Members(Members {
                of,
                owners: vec![1, 3, 4],
                measures: vec![Measure::default()],
                ..Members::default()
            })
        };
        let ask = |scope| {
            let ask = Survey {
                scope,
                lists: lists.to_vec(),
                sets: sets.clone(),
                tables: (0..6).map(members).collect(),
                keep: 100,
                ..Survey::default()
            };
            run(&nodes, &ask, &FilterContext::current(), None).unwrap()
        };
        let whole = ask(0);
        for scope in ["repo", "repo/work", "repo/work/a", "repo/next/mark"].map(&at) {
            let below = |i: NodeId| {
                let mut up = i as i32;
                while up > 0 && up != scope as i32 {
                    up = nodes.parent(up as NodeId);
                }
                up == scope as i32
            };
            for (a, b) in whole.iter().zip(ask(scope)) {
                let of = |rows: &[Row]| -> Vec<String> {
                    let rows = rows.iter().filter(|r| below(r.node));
                    let mut all: Vec<_> = rows.map(|r| format!("{r:?}")).collect();
                    all.sort();
                    all
                };
                assert_eq!(of(&a.rows), of(&b.rows));
                assert_eq!(b.total, b.rows.len());
            }
        }
        let a = &ask(at("repo/work"))[5].rows[0];
        let owners = [Some(at("repo")), Some(at("repo/work")), Some(at("repo"))];
        assert_eq!((a.node, &a.owners[..]), (at("repo/work/a"), &owners[..]));
    }

    /// A file can be a member as well: `.git` of a submodule or a work tree. Left out, it is not
    /// counted; asked for, it is (the security review, DC-64).
    #[test]
    fn files_that_are_members() {
        let store = build(&d([(
            "app",
            d([
                ("main.c", f(10)),
                ("sub", d([(".git", f(1)), ("x.c", f(20))])),
                (".git", d([("pack", f(1000))])),
            ]),
        )]));
        let nodes = store.read();
        let at = |p: &str| find(&nodes, p);
        let mut vcs = set(&[0], None);
        vcs.files = true;
        let measure = |without, within| Measure {
            without,
            within,
            newest: 5,
            ..Measure::default()
        };
        let table = |of, measures| {
            Rows::Members(Members {
                of,
                measures,
                sort: Sort::Name,
                ..Members::default()
            })
        };
        let by = |without, within| Rows::Groups {
            by: vec![Key::Member(0)],
            within: 0,
            measure: measure(without, within),
        };
        let ask = Survey {
            lists: vec![Names::new(&[".git"], false), Names::new(&["app"], false)],
            sets: vec![vcs, set(&[1], None)],
            keep: 100,
            tables: vec![
                table(1, vec![measure(0, 0), measure(1, 0), measure(0, 1)]),
                table(0, vec![measure(0, 0), measure(1, 0)]),
                by(0, 0),
                by(1, 0),
            ],
            ..Survey::default()
        };
        let t = run(&nodes, &ask, &FilterContext::current(), None).unwrap();
        let sums = |r: &Row| -> Vec<_> { r.sums.iter().map(|s| (s.files, s.size)).collect() };
        assert_eq!(sums(&t[0].rows[0]), [(4, 1031), (2, 30), (2, 1001)]);
        let newest: Vec<_> = t[0].rows[0].sums[1].newest.iter().map(|x| x.1).collect();
        assert!(!newest.contains(&at("app/sub/.git")), "{newest:?}");
        // of the set itself: each with what is its own
        let own: Vec<_> = t[1].rows.iter().map(|r| (r.node, sums(r))).collect();
        assert_eq!(own.len(), 2);
        assert!(own.contains(&(at("app/sub/.git"), vec![(1, 1), (1, 1)])));
        assert!(own.contains(&(at("app/.git"), vec![(1, 1000), (1, 1000)])));
        let groups = |t: &Table| -> Vec<_> {
            let rows = t.rows.iter().map(|r| (r.keys[0], r.sums[0].size));
            rows.collect()
        };
        let (dir, file) = (at("app/.git").into(), at("app/sub/.git").into());
        assert_eq!(groups(&t[2]), [(dir, 1000), (-1, 30), (file, 1)]);
        assert_eq!(groups(&t[3]), [(-1, 30)]);
        // of a question about that file alone
        let only = Survey {
            scope: at("app/sub/.git"),
            ..ask
        };
        let t = run(&nodes, &only, &FilterContext::current(), None).unwrap();
        assert_eq!(sums(&t[1].rows[0]), [(1, 1), (1, 1)]);
        assert_eq!(groups(&t[2]), [(file, 1)]);
    }

    #[test]
    fn one_purse_for_all() {
        let room = Room(1000.into());
        room.take(600).unwrap();
        assert_eq!(room.take(500), Err(Refused::Room));
        room.give(200);
        room.take(500).unwrap();
        assert_eq!(room.left(), 100);
        assert!(map_bytes(1_000_000, 36) >= 1_000_000 * 37);
        // rows with much in them: fewer are kept, and it is said how many there are
        let t = Rows::Members(Members {
            owners: vec![0; 32],
            holding: vec![0; 32],
            measures: vec![
                Measure {
                    newest: 20,
                    largest: 20,
                    by_class: true,
                    ..Measure::default()
                };
                6
            ],
            ..Members::default()
        });
        assert!(row_bytes(&t, 20) > 6 * (40 * 16 + 20 * 24));
        assert!(MAX_ROW_BYTES / row_bytes(&t, 20) < 100_000);
    }

    /// Nobody wants it any more: names that are hard to match don't go on for seconds
    /// (the security review, 29-04).
    #[test]
    fn hard_names_stop_soon() {
        let folder: Vec<(String, Spec)> = (0..60_000)
            .map(|i| (format!("{i}1a2b0c3d{i}"), f(1)))
            .collect();
        let store = build(&d(folder.iter().map(|(n, s)| (n.as_str(), s.clone()))));
        let hard: Vec<String> = (0..1900).map(|i| format!("*1*2*0*3*z{i}*")).collect();
        let mut set = set(&[0], None);
        set.files = true;
        let ask = Survey {
            lists: vec![Names::new(&hard, false)],
            sets: vec![set],
            tables: vec![Rows::Members(Members::default())],
            keep: 10,
            ..Survey::default()
        };
        let longest = std::time::Duration::from_millis(100);
        let t = std::time::Instant::now();
        let work = || run(&store.read(), &ask, &FilterContext::current(), None);
        let (done, _) = aside::run(&Stop::within(longest), work);
        assert!(done.is_err(), "it was over before");
        assert!(
            t.elapsed() < std::time::Duration::from_secs(3),
            "{:?}",
            t.elapsed()
        );
    }

    #[test]
    fn sets_that_need_each_other() {
        let needs = |of: &[u32]| Survey {
            sets: of
                .iter()
                .map(|b| Set {
                    all: Is {
                        has_set: *b,
                        ..Is::default()
                    },
                    ..Set::default()
                })
                .collect(),
            ..Survey::default()
        };
        assert_eq!(
            needs(&[0b10, 0b100, 0, 0]).rounds(),
            Some(vec![0b1100, 0b10, 0b1])
        );
        assert_eq!(needs(&[0b10, 0b01]).rounds(), None);
        assert_eq!(needs(&[]).rounds(), Some(vec![]));
        assert_eq!(needs(&[0; 32]).rounds(), Some(vec![u32::MAX]));
    }

    #[test]
    fn names_and_neighbours() {
        let n = Names::new(&["target", "*.sln", "合同*"], false);
        assert!(n.matches(b"Target", false) && n.matches(b"a.SLN", false));
        assert!(n.matches(b"a.b.sln", true) && !n.matches(b"sln", false));
        assert!(n.matches("合同一.txt".as_bytes(), true) && !n.matches(b"targets", true));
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
        ends.all.path = vec![Path {
            whole: false,
            parts: vec![Names::new(&["app"], false), Names::new(&["cache"], false)],
        }];
        let mut level = set(&[], None);
        level.all.level = Some(1);
        let rows = |of| {
            Rows::Members(Members {
                of,
                sort: Sort::Name,
                ..Members::default()
            })
        };
        let ask = Survey {
            lists: vec![
                Names::new(&["target"], false),
                Names::new(&["cargo.toml"], false),
                Names::new(&["cache"], false),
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
