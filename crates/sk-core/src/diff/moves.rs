//! What of the items that are gone and new is one item in another place: moved or renamed.
//!
//! The merge by path leaves rows on one side only: gone (the base's) and new (the target's), and
//! rows on both sides whose file ids say that two different files stand at one path. [`find`]
//! pairs them. Its unit is one file: a gone file and a new file are the same, or not; a folder
//! moved as a whole is one [`Move`] over the pairs below it. Evidence, the most reliable first:
//!
//! 1. **Folder ids** ([`Evidence::Id`]). The same id and, where both sides know it, the same
//!    reuse count (NTFS, a scan that lists folders) and the same creation time. Then what is
//!    below the folder is matched by name, as if it had not moved, and no file is looked up.
//!    Without a creation time (Linux: a freed inode number is given to the next file), more than
//!    half of its files must still be the same.
//! 2. **File ids**, for what is left. The same id is not enough either: the creation time, or the
//!    size and the modified time must agree (see [`Finder::same_file`]). Files that say the same
//!    pair of folders make that folder a unit, if more than half of its files are there (ReFS and
//!    Btrfs on Windows have ids for files only).
//! 3. **Name, size and modified time** ([`Evidence::Content`]): old snapshots, file systems
//!    without lasting ids, and what was copied before the original was deleted. A folder needs more
//!    than half of its files (and of their bytes), and enough of them must tell something: not a
//!    few small ones, nor `package.json`, nor files with a date every copy has. A single file
//!    must be large ([`LARGE`]).
//!
//! What stays in doubt is not a move: a folder said to be elsewhere that was deleted is worse
//! than a move shown as gone and new.
//!
//! Memory: two bits per row and side, a few bytes per folder that is gone or new, and 12 bytes
//! per pair found. File ids are looked up [`PASS`] at a time, so the tables stay small however
//! many files moved; everything is freed before the union tree is built, which needs more.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};

use rayon::prelude::*;
use sk_native::columns::ino_key;
use sk_store::{Kind, NodeId, Nodes};

use super::engine::{Pairs, Scratch, Side, fold_name};

/// Files (or seeds) looked up in one pass over the other side.
const PASS: usize = 1 << 20;
/// A single file is recognised by name, size and time from this size on.
pub const LARGE: i64 = 1 << 20;
/// A file of a folder counts as evidence by name, size and time from this size on.
const TELLING: i64 = 4096;
/// So many of them say something about a folder, or one [`LARGE`] file.
const TELLING_FILES: u64 = 3;
/// More files of one name, size and time than this say nothing.
const COMMON_COPIES: usize = 16;
/// Files moved between the same two folders are listed one by one up to this many.
const ONE_BY_ONE: usize = 3;
/// Files unchanged at their path that say whether ids can be trusted, at least.
const TRUST_SAMPLE: u64 = 16;
/// Folder pairs looked at before what was found is kept.
const FOLDERS_AT_ONCE: usize = 1 << 12;
/// Folder pairs of a level per parallel task of a walk.
const PAIRS_PER_TASK: usize = 16;

/// Where moves are looked for.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MoveScope {
    /// Not at all: every item is compared at its path only.
    Off,
    /// Within one volume (a scan root of the comparison and its counterpart).
    #[default]
    SameVolume,
}

/// What says that two items are one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Evidence {
    /// the file system's id of the file or the folder
    Id,
    /// name, size and modified time
    Content,
}

/// What moved together.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MoveKind {
    /// one file
    File,
    /// a folder with what is in it
    Folder,
    /// some files of one folder that are in another one now (the unit's ends are the folders)
    Files,
}

/// One move. The rows are those of the base and of the target; in a [`super::DiffTree`] both are
/// rows of the union.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: NodeId,
    pub to: NodeId,
    pub kind: MoveKind,
    pub by: Evidence,
    /// files paired
    pub files: u64,
    /// files the folder had where it was (not a folder: `files`)
    pub of: u64,
    /// of `files`: known to be the same one by one (id, or name, size and time)
    pub known: u64,
    /// of `files`: another size or modified time than before the move
    pub changed: u64,
    /// allocated bytes of the paired files and folders, before and now (every file as it counts
    /// toward its folder: a further hard link 0)
    pub base_alloc: i64,
    pub target_alloc: i64,
    /// logical size, likewise
    pub base_size: i64,
    pub target_size: i64,
    /// how much the paired files grew or shrank since, each by its own logical size (a hard link
    /// that counts at another of its names now didn't change)
    pub grown: i64,
    /// its first pair; the next move's pairs follow its own
    pub first: u32,
}

/// The same item in both trees.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MovedPair {
    pub from: NodeId,
    pub to: NodeId,
}

/// What was found.
#[derive(Clone, Debug, Default)]
pub struct Moves {
    /// move by move; every row is one end at most once
    pub pairs: Vec<MovedPair>,
    pub units: Vec<Move>,
}

/// The move that this pair is part of.
pub(super) fn move_of(units: &[Move], pair: usize) -> &Move {
    &units[units.partition_point(|m| m.first as usize <= pair) - 1]
}

/// One bit per row, set from several threads. (`Rows::new(0)`: no row is in it.)
pub struct Rows(Vec<AtomicU64>);

impl Clone for Rows {
    fn clone(&self) -> Rows {
        let word = |w: &AtomicU64| AtomicU64::new(w.load(Ordering::Relaxed));
        Rows(self.0.iter().map(word).collect())
    }
}

impl Rows {
    pub fn new(rows: usize) -> Rows {
        let mut v = Vec::new();
        v.resize_with(rows.div_ceil(64), AtomicU64::default);
        Rows(v)
    }

    #[inline]
    pub fn set(&self, row: u32) {
        self.0[row as usize / 64].fetch_or(1 << (row % 64), Ordering::Relaxed);
    }

    #[inline]
    pub fn get(&self, row: u32) -> bool {
        let word = self.0.get(row as usize / 64);
        word.is_some_and(|w| w.load(Ordering::Relaxed) >> (row % 64) & 1 != 0)
    }

    #[inline]
    fn word(&self, w: usize) -> u64 {
        self.0[w].load(Ordering::Relaxed)
    }

    fn any(&self) -> bool {
        self.0.iter().any(|w| w.load(Ordering::Relaxed) != 0)
    }

    /// Takes out what is in `other`.
    fn remove(&self, other: &Rows) {
        for (a, b) in self.0.iter().zip(&other.0) {
            a.fetch_and(!b.load(Ordering::Relaxed), Ordering::Relaxed);
        }
    }

    /// Adds what is in `other`.
    fn add(&self, other: &Rows) {
        for (a, b) in self.0.iter().zip(&other.0) {
            a.fetch_or(b.load(Ordering::Relaxed), Ordering::Relaxed);
        }
    }

    /// The row and everything below it.
    pub fn set_below(&self, nodes: &Nodes, row: NodeId) {
        let mut todo = vec![row];
        while let Some(n) = todo.pop() {
            self.set(n);
            if nodes.is_dir(n) {
                let (lo, hi) = nodes.child_range(n);
                for c in lo..hi {
                    if nodes.is_dir(c) {
                        todo.push(c);
                    } else {
                        self.set(c);
                    }
                }
            }
        }
    }
}

/// Do two rows at one path have ids of different files? None: at least one has no id.
#[inline]
pub fn other_id(base: u64, target: u64) -> Option<bool> {
    let (kb, kt) = (ino_key(base), ino_key(target));
    if kb == 0 || kt == 0 {
        return None;
    }
    // the reuse count (NTFS, the upper 16 bits) is in the rows of a scan that lists folders, not
    // in those of an $MFT scan
    Some(kb != kt || (kb != base && kt != target && base != target))
}

/// Whether the ids of both sides mean the same files: counted over the files that did not change
/// at their path (`same`: the same id, `other`: another one). Another drive under the letter, a
/// copy of a folder, or a file system that numbers its files anew each time: no.
pub fn ids_hold(same: u64, other: u64) -> bool {
    same + other < TRUST_SAMPLE || same > other
}

/// What the merge left over.
pub struct Leftovers {
    /// base rows that are not in the target at their path
    pub gone: Rows,
    /// target rows that are not in the base at their path
    pub new: Rows,
    /// rows of both that are at one path with different ids ([`other_id`]); empty when the ids
    /// are not to be trusted
    pub replaced_base: Rows,
    pub replaced_target: Rows,
    /// the ids of the two sides can be compared ([`ids_hold`])
    pub ids: bool,
}

/// One side with its leftovers.
struct Half<'a> {
    side: &'a Side<'a>,
    /// what may be one end of a move
    cand: Rows,
    /// what is one already
    used: Rows,
    /// there at the same path in the other tree, but as another file or folder
    replaced: Rows,
    /// for several scan roots: each root's volume
    volumes: Vec<(NodeId, u32)>,
}

impl Half<'_> {
    #[inline]
    fn free(&self, row: u32) -> bool {
        self.cand.get(row) && !self.used.get(row)
    }

    #[inline]
    fn free_word(&self, w: usize) -> u64 {
        self.cand.word(w) & !self.used.word(w)
    }

    fn nodes(&self) -> &Nodes {
        self.side.nodes
    }

    /// `f` of every free row of the words, in row order.
    fn collect<T: Send>(
        &self,
        words: std::ops::Range<usize>,
        f: impl Fn(u32) -> Option<T> + Sync,
    ) -> Vec<T> {
        let parts: Vec<Vec<T>> = words
            .into_par_iter()
            .with_min_len(256)
            .fold(Vec::new, |mut out, w| {
                let mut left = self.free_word(w);
                while left != 0 {
                    let row = (w * 64) as u32 + left.trailing_zeros();
                    left &= left - 1;
                    if let Some(x) = f(row) {
                        out.push(x);
                    }
                }
                out
            })
            .collect();
        let mut out = Vec::with_capacity(parts.iter().map(Vec::len).sum());
        for p in parts {
            out.extend(p);
        }
        out
    }

    fn words(&self) -> usize {
        self.cand.0.len()
    }

    #[inline]
    fn is_file(&self, row: u32) -> bool {
        self.side.kind[row as usize] == Kind::File as u8
    }

    fn volume(&self, row: u32) -> u32 {
        if self.volumes.len() < 2 {
            return 0;
        }
        let nodes = self.nodes();
        let mut at = row;
        while nodes.depth(at) > 1 {
            at = nodes.parent(at).max(0) as u32;
        }
        self.volumes
            .iter()
            .find(|v| v.0 == at)
            .map_or(u32::MAX, |v| v.1)
    }
}

/// A folder pair looked into: what of the base folder is in the target folder.
#[derive(Default)]
struct Walk {
    pairs: Vec<(u32, u32)>,
    /// folders that are the same, but whose path has a folder in both trees: they stay one row of
    /// the union, only what is in them moves
    kept: Vec<(u32, u32)>,
    /// files of one name with other ids and another content: written anew under their name most
    /// likely, unless one of them turns out to be elsewhere
    later: Vec<(u32, u32)>,
    /// files the base folder had, those not found included
    files_base: u64,
    bytes_base: i64,
    /// new files in the target folder
    files_target: u64,
    files: u64,
    known: u64,
    known_bytes: i64,
    telling: u64,
    telling_large: bool,
    changed: u64,
    sums: Sums,
}

#[derive(Clone, Copy, Default)]
struct Sums {
    base_alloc: i64,
    target_alloc: i64,
    base_size: i64,
    target_size: i64,
    grown: i64,
}

impl Sums {
    fn add(&mut self, o: &Sums) {
        self.base_alloc += o.base_alloc;
        self.target_alloc += o.target_alloc;
        self.base_size += o.base_size;
        self.target_size += o.target_size;
        self.grown += o.grown;
    }
}

impl Walk {
    fn add(&mut self, o: Walk) {
        self.pairs.extend(o.pairs);
        self.kept.extend(o.kept);
        self.later.extend(o.later);
        self.files_base += o.files_base;
        self.bytes_base += o.bytes_base;
        self.files_target += o.files_target;
        self.files += o.files;
        self.known += o.known;
        self.known_bytes += o.known_bytes;
        self.telling += o.telling;
        self.telling_large |= o.telling_large;
        self.changed += o.changed;
        self.sums.add(&o.sums);
    }
}

/// How sure a folder pair already is before its files are looked at.
#[derive(Clone, Copy, PartialEq)]
enum Trust {
    /// the folder's own id with the reuse count
    Certain,
    /// the folder's own id, and it was made in the same second
    Dated,
    /// the folder's own id alone, or the ids of files in it
    Id,
    /// names, sizes and times of files in it
    Content,
}

struct Finder<'a> {
    pairs: Pairs<'a, 'a>,
    b: Half<'a>,
    t: Half<'a>,
    ids: bool,
    /// folders with the same id: by base row, and by target row
    dirs: Vec<(u32, u32)>,
    dirs_by_target: Vec<(u32, u32)>,
    /// rows walks may still look at: folder pairs that fail are looked into again further down
    budget: u64,
    out: Moves,
    /// files of folders that moved ([`Walk::later`]), with the place of the move
    later: Vec<(u32, u32, u32)>,
}

/// What became of a folder pair.
#[derive(Clone, Copy, PartialEq)]
enum Tried {
    Taken,
    /// too little of the folder is there
    Refused,
    /// something in it was paired otherwise meanwhile: it has to be looked at again
    Clash,
}

/// Polled between steps, on the calling thread; true: stop.
type Stop<'c> = Option<&'c dyn Fn() -> bool>;

fn check(stop: Stop<'_>) -> Result<(), Cancelled> {
    match stop {
        Some(c) if c() => Err(Cancelled),
        _ => Ok(()),
    }
}

/// The computation was cancelled.
pub(super) struct Cancelled;

/// Pairs what a comparison of two trees by path left over: which of the rows that are gone and new
/// are one item in another place. Everything in the two trees is taken to be on one volume.
pub fn find_moves(base: &Nodes, target: &Nodes, fold_case: bool, left: Leftovers) -> Moves {
    let (b, t) = (Side::new(base), Side::new(target));
    let aside = crate::aside::here();
    let poll = || {
        aside.check(); // (leaves by itself when it was stopped)
        false
    };
    find(&b, &t, fold_case, left, Default::default(), Some(&poll)).unwrap_or_default()
}

/// Pairs the leftovers of a merge. `volumes`: per side, each scan root's node and the volume it is
/// on (any numbers; a move is looked for within one). `cancel` is polled between steps.
pub(super) fn find<'a>(
    b: &'a Side<'a>,
    t: &'a Side<'a>,
    fold: bool,
    left: Leftovers,
    volumes: [Vec<(NodeId, u32)>; 2],
    cancel: Stop<'_>,
) -> Result<Moves, Cancelled> {
    let Leftovers {
        gone,
        new,
        replaced_base,
        replaced_target,
        ids,
    } = left;
    gone.add(&replaced_base);
    new.add(&replaced_target);
    if !gone.any() || !new.any() {
        return Ok(Moves::default());
    }
    let [vb, vt] = volumes;
    let half = |side, cand: Rows, replaced, volumes| Half {
        used: Rows::new(cand.0.len() * 64),
        side,
        cand,
        replaced,
        volumes,
    };
    let mut f = Finder {
        pairs: Pairs { b, t, fold },
        b: half(b, gone, replaced_base, vb),
        t: half(t, new, replaced_target, vt),
        ids,
        dirs: Vec::new(),
        dirs_by_target: Vec::new(),
        budget: 4 * (b.n + t.n) as u64,
        out: Moves::default(),
        later: Vec::new(),
    };
    if ids {
        f.folders_by_id(cancel)?;
        f.files_by_id(cancel)?;
        f.settle_later();
        // a file replaced at its path (written anew under its name) whose old content is
        // elsewhere under another id is a copy that was made, not a move
        f.b.cand.remove(&f.b.replaced);
        f.t.cand.remove(&f.t.replaced);
        f.dirs = Vec::new();
        f.dirs_by_target = Vec::new();
    }
    f.by_content(cancel)?;
    f.settle_later();
    Ok(f.out)
}

/// Hash of two numbers for the filters below.
#[inline]
fn mix(a: u64, b: u64) -> u64 {
    let z = (a ^ b.rotate_left(32)).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    (z ^ (z >> 29)).wrapping_mul(0xBF58_476D_1CE4_E5B9)
}

fn hash_bytes(seed: u64, bytes: &[u8]) -> u64 {
    let mut h = seed ^ (bytes.len() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    for chunk in bytes.chunks(8) {
        let mut w = [0u8; 8];
        w[..chunk.len()].copy_from_slice(chunk);
        h = mix(h, u64::from_le_bytes(w));
    }
    h ^ (h >> 32)
}

/// Answers "not among them" for nearly every key that isn't.
struct Sieve {
    bits: Vec<u64>,
    shift: u32,
}

impl Sieve {
    fn new(keys: impl Iterator<Item = u64>, n: usize) -> Sieve {
        let bits = (n * 16).next_power_of_two().max(1 << 12);
        let mut s = Sieve {
            bits: vec![0; bits / 64],
            shift: 64 - bits.trailing_zeros(),
        };
        for k in keys {
            let at = s.at(k);
            s.bits[at / 64] |= 1 << (at % 64);
        }
        s
    }
    #[inline]
    fn at(&self, key: u64) -> usize {
        (key.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> self.shift) as usize
    }
    #[inline]
    fn maybe(&self, key: u64) -> bool {
        let at = self.at(key);
        self.bits[at / 64] >> (at % 64) & 1 != 0
    }
}

/// The entries of a list sorted by key that have this key.
fn run<T>(sorted: &[(u64, T)], key: u64) -> &[(u64, T)] {
    let lo = sorted.partition_point(|e| e.0 < key);
    let n = sorted[lo..].partition_point(|e| e.0 == key);
    &sorted[lo..lo + n]
}

fn partner(sorted: &[(u32, u32)], row: u32) -> Option<u32> {
    let i = sorted.binary_search_by_key(&row, |p| p.0).ok()?;
    Some(sorted[i].1)
}

/// A modified time that tells files apart: not unknown, and none of the dates that tools stamp on
/// everything they unpack (npm and zip files without a date: before 1990; cargo: 2006-07-24).
fn telling_time(mtime: u32) -> bool {
    const YEAR_1990: u32 = 631_152_000;
    const CARGO: u32 = 1_153_704_088;
    mtime > YEAR_1990 && mtime != CARGO
}

/// Names that every other folder has.
fn common_name(name: &[u8]) -> bool {
    const COMMON: &[&str] = &[
        "__init__.py",
        "__main__.py",
        "py.typed",
        "setup.py",
        "package.json",
        "package-lock.json",
        "tsconfig.json",
        "manifest.json",
        "config.json",
        "settings.json",
        "index.js",
        "index.d.ts",
        "index.ts",
        "index.html",
        "readme",
        "readme.md",
        "readme.txt",
        "changelog.md",
        "license",
        "license.md",
        "license.txt",
        "notice",
        "makefile",
        "cmakelists.txt",
        "cargo.toml",
        "cargo.lock",
        "mod.rs",
        "lib.rs",
        "main.rs",
        "metadata",
        "record",
        "wheel",
        "head",
        "config",
        "index",
        "description",
        "desktop.ini",
        "thumbs.db",
        ".ds_store",
        ".gitignore",
        ".gitattributes",
    ];
    let lower = fold_name(name);
    COMMON.iter().any(|c| c.as_bytes() == &*lower)
}

impl Moves {
    /// Every move with its pairs.
    pub fn each(&self) -> impl Iterator<Item = (&Move, &[MovedPair])> {
        each_move(&self.units, &self.pairs)
    }
}

pub(super) fn each_move<'a>(
    units: &'a [Move],
    pairs: &'a [MovedPair],
) -> impl Iterator<Item = (&'a Move, &'a [MovedPair])> {
    units.iter().enumerate().map(move |(i, m)| {
        let end = units.get(i + 1).map_or(pairs.len(), |n| n.first as usize);
        (m, &pairs[m.first as usize..end])
    })
}

impl Finder<'_> {
    fn same_name(&self, b: u32, t: u32) -> bool {
        let (x, y) = (self.b.side.name(b), self.t.side.name(t));
        x == y || (self.pairs.fold && fold_name(x) == fold_name(y))
    }

    /// Size and modified time are the same (and the time is known).
    #[inline]
    fn same_content(&self, b: u32, t: u32) -> bool {
        let (nb, nt) = (self.b.nodes(), self.t.nodes());
        let time = nb.mtime(b);
        time != 0 && time == nt.mtime(t) && nb.size(b) == nt.size(t)
    }

    /// The same id: does the rest agree? None: these are two files that had the same number one
    /// after the other.
    #[inline]
    fn id_agrees(&self, b: u32, t: u32) -> Option<Trust> {
        let (nb, nt) = (self.b.nodes(), self.t.nodes());
        let (ib, it) = (nb.ino(b), nt.ino(t));
        if other_id(ib, it) != Some(false) {
            return None;
        }
        // the creation time stays when a file is moved on its volume; one that got the number
        // later was made later
        let (cb, ct) = (nb.ctime(b), nt.ctime(t));
        if cb != 0 && ct != 0 && cb != ct {
            return None;
        }
        if ino_key(ib) != ib && ino_key(it) != it {
            return Some(Trust::Certain);
        }
        Some(match cb != 0 && ct != 0 {
            true => Trust::Dated,
            false => Trust::Id,
        })
    }

    /// Are two files with the same id the same file? With NTFS's reuse count: yes. With the
    /// creation time: if the name or the content (size and modified time) stayed, too. Without
    /// (Linux): if the content did. Some(false): it did, but not the name, so only if no other
    /// file could be meant.
    fn same_file(&self, b: u32, t: u32) -> Option<bool> {
        let trust = self.id_agrees(b, t)?;
        if trust == Trust::Certain {
            return Some(true);
        }
        let content = self.same_content(b, t);
        let name = self.same_name(b, t);
        match trust == Trust::Dated {
            true => (content || name).then_some(true),
            false if content && name => Some(true),
            false => (content && self.b.nodes().size(b) > 0).then_some(false),
        }
    }

    fn same_volume(&self, b: u32, t: u32) -> bool {
        (self.b.volumes.len() < 2 && self.t.volumes.len() < 2)
            || self.b.volume(b) == self.t.volume(t)
    }

    // ------------------------------------------------------------------ a folder pair

    /// What of the base folder `b` is below the target folder `t`, matched by name. Reads only.
    fn walk(&self, b: u32, t: u32, trust: Trust) -> Walk {
        let mut all = Walk::default();
        let mut level = vec![(b, t)];
        // several folders became one, or the folder was there: only what is in it is paired
        if self.t.free(t) && self.b.free(b) {
            self.pair_folders(b, t, &mut all);
        }
        while !level.is_empty() {
            let look = |chunk: &[(u32, u32)]| {
                let mut s = Scratch::default();
                let (mut w, mut next) = (Walk::default(), Vec::new());
                for &(b, t) in chunk {
                    self.walk_folder((b, t), trust, &mut s, &mut w, &mut next);
                }
                (w, next)
            };
            let parts: Vec<(Walk, Vec<(u32, u32)>)> = if level.len() <= PAIRS_PER_TASK {
                vec![look(&level)]
            } else {
                level.par_chunks(PAIRS_PER_TASK).map(look).collect()
            };
            level = Vec::new();
            for (w, next) in parts {
                all.add(w);
                level.extend(next);
            }
        }
        all
    }

    fn pair_folders(&self, b: u32, t: u32, w: &mut Walk) {
        if self.b.replaced.get(b) || self.t.replaced.get(t) {
            w.kept.push((b, t));
        } else {
            w.pairs.push((b, t));
            w.sums.add(&self.own(b, t));
        }
    }

    fn own(&self, b: u32, t: u32) -> Sums {
        let (eb, et) = (self.b.side.own(b), self.t.side.own(t));
        Sums {
            base_alloc: eb.0,
            target_alloc: et.0,
            base_size: eb.1,
            target_size: et.1,
            grown: 0,
        }
    }

    fn walk_folder(
        &self,
        (b, t): (u32, u32),
        trust: Trust,
        s: &mut Scratch,
        w: &mut Walk,
        next: &mut Vec<(u32, u32)>,
    ) {
        let (nb, nt) = (self.b.nodes(), self.t.nodes());
        let kids = |half: &Half<'_>, row: u32, out: &mut Vec<u32>| {
            out.clear();
            let (lo, hi) = half.nodes().child_range(row);
            out.extend((lo..hi).filter(|&c| half.free(c)));
        };
        kids(&self.b, b, &mut s.kb);
        kids(&self.t, t, &mut s.kt);
        s.reset();
        if !s.kb.is_empty() && !s.kt.is_empty() {
            self.pairs.match_children(s);
        }
        for i in 0..s.kb.len() {
            let cb = s.kb[i];
            let ct = match s.mb[i] {
                -1 => None,
                j => Some(s.kt[j as usize]).filter(|&ct| self.may_pair(cb, ct)),
            };
            let Some(ct) = ct else {
                if s.mb[i] >= 0 {
                    s.mt[s.mb[i] as usize] = -1;
                }
                if nb.is_dir(cb) {
                    w.files_base += nb.tot_files(cb) as u64;
                    w.bytes_base += nb.tot_size(cb);
                } else if self.b.is_file(cb) {
                    w.files_base += 1;
                    w.bytes_base += nb.size(cb);
                }
                continue;
            };
            if nb.is_dir(cb) {
                self.pair_folders(cb, ct, w);
                next.push((cb, ct));
                continue;
            }
            if !self.b.is_file(cb) || !self.t.is_file(ct) {
                w.pairs.push((cb, ct));
                w.sums.add(&self.own(cb, ct));
                continue;
            }
            let size = nb.size(cb);
            w.files_base += 1;
            w.files_target += 1;
            w.bytes_base += size;
            let same = self.same_content(cb, ct);
            if !same && self.ids && other_id(nb.ino(cb), nt.ino(ct)) == Some(true) {
                w.later.push((cb, ct));
                continue;
            }
            w.pairs.push((cb, ct));
            w.sums.add(&self.own(cb, ct));
            w.files += 1;
            if !same {
                w.changed += 1;
                w.sums.grown += nt.size(ct) - size;
            }
            if same || (self.ids && self.id_agrees(cb, ct).is_some()) {
                w.known += 1;
                w.known_bytes += size;
                if trust == Trust::Content
                    && size >= TELLING
                    && (w.telling < TELLING_FILES || (size >= LARGE && !w.telling_large))
                    && telling_time(nb.mtime(cb))
                    && !common_name(self.b.side.name(cb))
                {
                    w.telling += 1;
                    w.telling_large |= size >= LARGE;
                }
            }
        }
        for (j, &ct) in s.kt.iter().enumerate() {
            if s.mt[j] < 0 {
                if nt.is_dir(ct) {
                    w.files_target += nt.tot_files(ct) as u64;
                } else if self.t.is_file(ct) {
                    w.files_target += 1;
                }
            }
        }
    }

    /// Two folders of the same name in a moved folder: not when their ids say one of them went
    /// to, or came from, elsewhere.
    fn may_pair(&self, b: u32, t: u32) -> bool {
        if !self.ids || self.dirs.is_empty() || !self.b.nodes().is_dir(b) {
            return true;
        }
        partner(&self.dirs, b).is_none_or(|p| p == t)
            && partner(&self.dirs_by_target, t).is_none_or(|p| p == b)
    }

    /// Is a base folder this target folder, by what was found of it?
    fn holds(&self, b: u32, t: u32, trust: Trust, w: &Walk) -> bool {
        if w.files == 0 || w.known == 0 {
            return false; // nothing in it says so (an empty folder: nothing is lost)
        }
        let most = w.known * 2 > w.files_base;
        match trust {
            Trust::Certain => true,
            // folders put back from a backup keep their creation times and get each other's
            // numbers: something in it must agree
            Trust::Dated => w.known * 4 >= w.files_base,
            // two folders by their numbers, with two names: files that went from one into the
            // other
            Trust::Id => {
                let (ib, it) = (self.b.nodes().ino(b), self.t.nodes().ino(t));
                most && (other_id(ib, it) != Some(true) || self.same_name(b, t))
            }
            Trust::Content => {
                most && w.known_bytes * 2 > w.bytes_base
                    && (w.telling >= TELLING_FILES || w.telling_large)
                    // renamed: what is in the new folder must be this one's, not one of many
                    && (w.known * 2 > w.files_target || self.same_name(b, t))
            }
        }
    }

    /// Looks at folder pairs at the same time and makes those that hold units, in this order.
    /// `clash`: two of them may lead to the same item; then the later one is left out. What
    /// became of each.
    fn try_folders(&mut self, tries: &[(u32, u32, Trust)], clash: bool) -> Vec<Tried> {
        let walks: Vec<Option<Walk>> = tries
            .par_iter()
            .with_max_len(1)
            .map(|&(b, t, trust)| {
                let w = self.walk(b, t, trust);
                self.holds(b, t, trust, &w).then_some(w)
            })
            .collect();
        let mut out = Vec::with_capacity(tries.len());
        for (&(b, t, trust), w) in tries.iter().zip(walks) {
            let Some(w) = w else {
                out.push(Tried::Refused);
                continue;
            };
            if clash
                && !w
                    .pairs
                    .iter()
                    .chain(&w.kept)
                    .all(|&(b, t)| self.b.free(b) && self.t.free(t))
            {
                out.push(Tried::Clash);
                continue;
            }
            let unit = Move {
                from: b,
                to: t,
                kind: MoveKind::Folder,
                by: match trust {
                    Trust::Content => Evidence::Content,
                    _ => Evidence::Id,
                },
                files: w.files,
                of: w.files_base,
                known: w.known,
                changed: w.changed,
                base_alloc: w.sums.base_alloc,
                target_alloc: w.sums.target_alloc,
                base_size: w.sums.base_size,
                target_size: w.sums.target_size,
                grown: w.sums.grown,
                first: 0,
            };
            let at = self.out.units.len() as u32;
            self.later.extend(w.later.iter().map(|&(b, t)| (at, b, t)));
            self.take(unit, &w.pairs);
            for (b, t) in w.kept {
                self.b.used.set(b);
                self.t.used.set(t);
            }
            out.push(Tried::Taken);
        }
        out
    }

    /// The files of moved folders that were left open: what is not elsewhere is what the name
    /// says, as it would be had the folder not moved.
    fn settle_later(&mut self) {
        let mut later = std::mem::take(&mut self.later);
        later.retain(|&(_, b, t)| self.b.free(b) && self.t.free(t));
        if later.is_empty() {
            return;
        }
        later.sort_unstable();
        // the pairs of a move are one run
        let old = std::mem::take(&mut self.out.pairs);
        let mut pairs = Vec::with_capacity(old.len() + later.len());
        let ends: Vec<usize> = each_move(&self.out.units, &old)
            .map(|(m, pairs)| m.first as usize + pairs.len())
            .collect();
        let mut at = 0;
        for (i, end) in ends.into_iter().enumerate() {
            let first = self.out.units[i].first as usize;
            self.out.units[i].first = pairs.len() as u32;
            pairs.extend_from_slice(&old[first..end]);
            while let Some(&(_, b, t)) = later.get(at).filter(|l| l.0 as usize == i) {
                at += 1;
                self.b.used.set(b);
                self.t.used.set(t);
                pairs.push(MovedPair { from: b, to: t });
                let own = self.own(b, t);
                let unit = &mut self.out.units[i];
                unit.files += 1;
                unit.changed += 1;
                unit.base_alloc += own.base_alloc;
                unit.target_alloc += own.target_alloc;
                unit.base_size += own.base_size;
                unit.target_size += own.target_size;
                unit.grown += self.t.nodes().size(t) - self.b.nodes().size(b);
            }
        }
        self.out.pairs = pairs;
    }

    fn take(&mut self, mut unit: Move, pairs: &[(u32, u32)]) {
        unit.first = self.out.pairs.len() as u32;
        self.out.units.push(unit);
        pairs
            .par_iter()
            .with_min_len(1 << 14)
            .for_each(|&(from, to)| {
                debug_assert!(self.b.free(from) && self.t.free(to));
                self.b.used.set(from);
                self.t.used.set(to);
            });
        let new = pairs.iter().map(|&(from, to)| MovedPair { from, to });
        self.out.pairs.extend(new);
    }

    // ------------------------------------------------------------------ 1. folder ids

    fn folders_by_id(&mut self, stop: Stop<'_>) -> Result<(), Cancelled> {
        check(stop)?;
        let list = |half: &Half<'_>| {
            let nodes = half.nodes();
            let mut v: Vec<(u64, u32)> = half.collect(0..half.words(), |row| {
                let key = ino_key(nodes.ino(row));
                (nodes.is_dir(row) && key != 0).then_some((key, row))
            });
            v.par_sort_unstable();
            v
        };
        let (lb, lt) = (list(&self.b), list(&self.t));
        let mut dirs: Vec<(u32, u32)> = Vec::new();
        let mut j = 0;
        for run in lb.chunk_by(|a, b| a.0 == b.0) {
            while j < lt.len() && lt[j].0 < run[0].0 {
                j += 1;
            }
            let n = lt[j..].iter().take_while(|e| e.0 == run[0].0).count();
            // a folder has one name; several rows with its number are of different volumes
            for &(_, b) in run {
                let mut fits = lt[j..j + n]
                    .iter()
                    .filter(|e| self.id_agrees(b, e.1).is_some() && self.same_volume(b, e.1));
                if let (Some(&(_, t)), None) = (fits.next(), fits.next())
                    && run.iter().all(|o| o.1 == b || !self.same_volume(o.1, t))
                {
                    dirs.push((b, t));
                }
            }
        }
        drop((lb, lt));
        dirs.sort_unstable();
        self.dirs_by_target = dirs.iter().map(|&(b, t)| (t, b)).collect();
        self.dirs_by_target.sort_unstable();
        self.dirs = dirs.clone();
        // a folder before those in it: what goes along with it is no move of its own. Two
        // folders of one depth have nothing in common, and a folder in both of the folders they
        // moved to is paired by its own id only, so they can be looked at together
        dirs.sort_unstable_by_key(|&(b, _)| (self.b.nodes().depth(b), b));
        let mut at = 0;
        while at < dirs.len() {
            check(stop)?;
            let depth = self.b.nodes().depth(dirs[at].0);
            let n = dirs[at..].partition_point(|d| self.b.nodes().depth(d.0) == depth);
            for part in dirs[at..at + n].chunks(FOLDERS_AT_ONCE) {
                let tries: Vec<(u32, u32, Trust)> = part
                    .iter()
                    .filter(|&&(b, t)| self.b.free(b) && self.t.free(t))
                    .filter_map(|&(b, t)| Some((b, t, self.id_agrees(b, t)?)))
                    .collect();
                self.try_folders(&tries, false);
            }
            at += n;
        }
        Ok(())
    }

    // ------------------------------------------------------------------ 2. file ids

    fn files_by_id(&mut self, stop: Stop<'_>) -> Result<(), Cancelled> {
        let mut found: Vec<(u32, u32)> = Vec::new();
        // renamed files that only size and time speak for
        let mut weak: Vec<(i64, u32, u32, u32)> = Vec::new();
        let any_left = |h: &Half<'_>| {
            (0..h.words())
                .into_par_iter()
                .with_min_len(4096)
                .any(|w| h.free_word(w) != 0)
        };
        if !any_left(&self.t) {
            return Ok(());
        }
        for words in passes(&self.b) {
            check(stop)?;
            let (nb, nt) = (self.b.nodes(), self.t.nodes());
            let mut index: Vec<(u64, u32)> = self.b.collect(words, |row| {
                let key = ino_key(nb.ino(row));
                (key != 0 && self.b.is_file(row)).then_some((key, row))
            });
            if index.is_empty() {
                continue;
            }
            index.par_sort_unstable();
            let sieve = Sieve::new(index.iter().map(|e| e.0), index.len());
            let mut hits: Vec<(u64, u32)> = self.t.collect(0..self.t.words(), |row| {
                let key = ino_key(nt.ino(row));
                (key != 0
                    && sieve.maybe(key)
                    && self.t.is_file(row)
                    && !run(&index, key).is_empty())
                .then_some((key, row))
            });
            hits.par_sort_unstable();
            for names in hits.chunk_by(|a, b| a.0 == b.0) {
                self.names_of_one(run(&index, names[0].0), names, &mut found, &mut weak);
            }
        }
        // a renamed file without a creation time: one of several files of that size and time could
        // have got the number of another of them (unpacked again, say)
        weak.sort_unstable();
        for same in weak.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)) {
            if let &[(_, _, b, t)] = same {
                found.push((b, t));
            }
        }
        found.par_sort_unstable();
        self.folders_of(&found, Trust::Id, stop)?;
        found.retain(|&(b, t)| self.b.free(b) && self.t.free(t));
        self.single_files(found, Evidence::Id);
        Ok(())
    }

    /// The rows of one file number on both sides, one pair per name (a file has several with hard
    /// links): first those that kept their name, those that count toward their folder first.
    fn names_of_one(
        &self,
        base: &[(u64, u32)],
        target: &[(u64, u32)],
        found: &mut Vec<(u32, u32)>,
        weak: &mut Vec<(i64, u32, u32, u32)>,
    ) {
        if let (&[(_, b)], &[(_, t)]) = (base, target) {
            if self.same_volume(b, t) {
                match self.same_file(b, t) {
                    Some(true) => found.push((b, t)),
                    Some(false) => {
                        let nb = self.b.nodes();
                        weak.push((nb.size(b), nb.mtime(b), b, t));
                    }
                    None => {}
                }
            }
            return;
        }
        if base.len() * target.len() > 1 << 16 {
            return; // one file under hundreds of names here and there
        }
        let mut fits: Vec<(bool, bool, u32, u32)> = Vec::new();
        for &(_, b) in base {
            for &(_, t) in target {
                if self.same_volume(b, t) && self.same_file(b, t) == Some(true) {
                    let counts = self.b.side.counts(b) == self.t.side.counts(t);
                    fits.push((!self.same_name(b, t), !counts, b, t));
                }
            }
        }
        fits.sort_unstable();
        let (mut ub, mut ut) = (HashSet::new(), HashSet::new());
        for (_, _, b, t) in fits {
            if !ub.contains(&b) && !ut.contains(&t) {
                ub.insert(b);
                ut.insert(t);
                found.push((b, t));
            }
        }
    }

    // ------------------------------------------------------------------ folders of files found

    /// Files found one by one say which folders to look at: the pair they are in, and those above
    /// as long as the names are the same. The highest pair that holds is a unit.
    fn folders_of(
        &mut self,
        found: &[(u32, u32)],
        trust: Trust,
        stop: Stop<'_>,
    ) -> Result<(), Cancelled> {
        let mut leaves: Vec<(u32, u32)> = found
            .par_iter()
            .filter_map(|&(b, t)| {
                let pb = self.b.nodes().parent(b);
                let pt = self.t.nodes().parent(t);
                // a folder that is still where it was did not move
                (pb > 0 && pt > 0 && self.b.free(pb as u32)).then_some((pb as u32, pt as u32))
            })
            .collect();
        leaves.par_sort_unstable();
        let mut votes: Vec<(usize, u32, u32)> = leaves
            .chunk_by(|a, b| a == b)
            .map(|run| (run.len(), run[0].0, run[0].1))
            .collect();
        drop(leaves);
        votes.sort_unstable_by_key(|&(n, b, t)| (Reverse(n), b, t));
        let mut left: Vec<(u32, u32)> = votes.into_iter().map(|(_, b, t)| (b, t)).collect();
        let mut refused: HashSet<(u32, u32)> = HashSet::new();
        while !left.is_empty() {
            check(stop)?;
            // the highest pair above each that was not refused yet, those with the most files
            // first; of two places for one folder the second waits
            let next: Vec<Option<(u32, u32)>> = left
                .par_iter()
                .with_min_len(256)
                .map(|&(b, t)| self.highest(b, t, &refused))
                .collect();
            left = left
                .into_iter()
                .zip(&next)
                .filter_map(|(leaf, n)| n.map(|_| leaf))
                .collect();
            let mut tries: Vec<(u32, u32, Trust)> = Vec::new();
            let mut taken: HashSet<u32> = HashSet::new();
            for (b, t) in next.into_iter().flatten() {
                if tries.len() == FOLDERS_AT_ONCE {
                    break;
                }
                if taken.insert(b) {
                    tries.push((b, t, trust));
                }
            }
            let rows = |n: &Nodes, r: u32| (n.tot_files(r) + n.tot_dirs(r)) as u64;
            let cost: u64 = tries
                .iter()
                .map(|&(b, t, _)| rows(self.b.nodes(), b) + rows(self.t.nodes(), t))
                .sum();
            if cost > self.budget {
                tracing::debug!("compare: too many folder pairs to look at, the rest by file");
                break;
            }
            self.budget -= cost;
            for (tried, &(b, t, _)) in self.try_folders(&tries, true).iter().zip(&tries) {
                if *tried == Tried::Refused {
                    refused.insert((b, t));
                }
            }
        }
        Ok(())
    }

    /// From the folders two files are in up to those the move may have started from, as long as
    /// the names are the same: the highest pair that was not refused. None: nothing left to try.
    fn highest(&self, b: u32, t: u32, refused: &HashSet<(u32, u32)>) -> Option<(u32, u32)> {
        let (mut b, mut t) = (b, t);
        let mut best = None;
        while self.b.free(b) {
            if !refused.contains(&(b, t)) {
                best = Some((b, t));
            }
            let (pb, pt) = (self.b.nodes().parent(b), self.t.nodes().parent(t));
            if pb <= 0 || pt <= 0 || !self.t.cand.get(t) || !self.same_name(b, t) {
                break;
            }
            (b, t) = (pb as u32, pt as u32);
        }
        best
    }

    /// The files that moved without their folder: some of one folder in the same other folder are
    /// one unit together, a few are one each.
    fn single_files(&mut self, found: Vec<(u32, u32)>, by: Evidence) {
        let mut list: Vec<(i32, i32, u32, u32)> = found
            .into_iter()
            .map(|(b, t)| {
                let (pb, pt) = (self.b.nodes().parent(b), self.t.nodes().parent(t));
                (pb, pt, b, t)
            })
            .collect();
        list.par_sort_unstable();
        let mut at = 0;
        while at < list.len() {
            let (pb, pt) = (list[at].0, list[at].1);
            let n = list[at..]
                .iter()
                .take_while(|e| (e.0, e.1) == (pb, pt))
                .count();
            let group: Vec<(u32, u32)> = list[at..at + n].iter().map(|e| (e.2, e.3)).collect();
            at += n;
            // in one folder each is a rename of its own
            let together = n > ONE_BY_ONE && pb > 0 && pt > 0;
            for part in group.chunks(if together { n } else { 1 }) {
                let mut sums = Sums::default();
                let mut changed = 0;
                for &(b, t) in part {
                    sums.add(&self.own(b, t));
                    if !self.same_content(b, t) {
                        changed += 1;
                        sums.grown += self.t.nodes().size(t) - self.b.nodes().size(b);
                    }
                }
                let files = part.len() as u64;
                let unit = Move {
                    from: if together { pb as u32 } else { part[0].0 },
                    to: if together { pt as u32 } else { part[0].1 },
                    kind: match together {
                        true => MoveKind::Files,
                        false => MoveKind::File,
                    },
                    by,
                    files,
                    of: files,
                    known: files,
                    changed,
                    base_alloc: sums.base_alloc,
                    target_alloc: sums.target_alloc,
                    base_size: sums.base_size,
                    target_size: sums.target_size,
                    grown: sums.grown,
                    first: 0,
                };
                self.take(unit, part);
            }
        }
    }

    // ------------------------------------------------------------------ 3. name, size and time

    /// The files that stand for the rest: the largest two of every folder that is gone, and every
    /// large file. They are looked for among the new files; the folders they are in are then
    /// looked at as a whole.
    fn by_content(&mut self, stop: Stop<'_>) -> Result<(), Cancelled> {
        check(stop)?;
        let mut found: Vec<(u32, u32)> = Vec::new();
        {
            let (nb, nt) = (self.b.nodes(), self.t.nodes());
            let telling = |row: u32| {
                telling_time(nb.mtime(row))
                    && nb.size(row) > 0
                    && !common_name(self.b.side.name(row))
            };
            let key_of = |side: &Side<'_>, row: u32, first: u64| {
                let name = side.name(row);
                match self.pairs.fold {
                    true => hash_bytes(first, &fold_name(name)),
                    false => hash_bytes(first, name),
                }
            };
            let first =
                |nodes: &Nodes, row: u32| mix(nodes.size(row) as u64, u64::from(nodes.mtime(row)));
            let mut seeds: Vec<u32> = self.b.collect(0..self.b.words(), |row| {
                (self.b.is_file(row) && nb.size(row) >= LARGE && telling(row)).then_some(row)
            });
            let two: Vec<[u32; 2]> = self.b.collect(0..self.b.words(), |row| {
                if !nb.is_dir(row) {
                    return None;
                }
                let mut best = [(0i64, u32::MAX); 2];
                let (lo, hi) = nb.child_range(row);
                for c in lo..hi {
                    let size = nb.size(c);
                    if size > best[1].0
                        && size < LARGE
                        && self.b.is_file(c)
                        && self.b.free(c)
                        && telling(c)
                    {
                        best[1] = (size, c);
                        if best[1].0 > best[0].0 {
                            best.swap(0, 1);
                        }
                    }
                }
                (best[0].1 != u32::MAX).then_some([best[0].1, best[1].1])
            });
            seeds.extend(two.into_iter().flatten().filter(|&r| r != u32::MAX));
            for part in seeds.chunks(PASS) {
                check(stop)?;
                let sieve = Sieve::new(part.iter().map(|&r| first(nb, r)), part.len());
                let mut index: Vec<(u64, u32)> = part
                    .par_iter()
                    .map(|&r| (key_of(self.b.side, r, first(nb, r)), r))
                    .collect();
                index.par_sort_unstable();
                let mut hits: Vec<(u64, u32)> = self.t.collect(0..self.t.words(), |row| {
                    if !self.t.is_file(row) {
                        return None;
                    }
                    let f = first(nt, row);
                    if !sieve.maybe(f) {
                        return None;
                    }
                    let key = key_of(self.t.side, row, f);
                    (!run(&index, key).is_empty()).then_some((key, row))
                });
                hits.par_sort_unstable();
                found.par_extend(
                    hits.par_chunk_by(|a, b| a.0 == b.0)
                        .flat_map_iter(|copies| {
                            let were = run(&index, copies[0].0);
                            let few = copies.len() <= COMMON_COPIES && were.len() <= COMMON_COPIES;
                            let pairs = were
                                .iter()
                                .take(if few { were.len() } else { 0 })
                                .flat_map(|&(_, b)| copies.iter().map(move |&(_, t)| (b, t)));
                            pairs.filter(|&(b, t)| {
                                self.same_content(b, t)
                                    && self.same_name(b, t)
                                    && self.same_volume(b, t)
                            })
                        }),
                );
            }
        }
        if found.is_empty() {
            return Ok(());
        }
        found.par_sort_unstable();
        self.folders_of(&found, Trust::Content, stop)?;
        // large files that went alone; of several copies the one whose folder has the same name
        let mut alone: Vec<(bool, u32, u32)> = found
            .into_iter()
            .filter(|&(b, t)| self.b.nodes().size(b) >= LARGE && self.b.free(b) && self.t.free(t))
            .map(|(b, t)| {
                let up = |n: &Nodes, r: u32| n.parent(r).max(0) as u32;
                let near = self.same_name(up(self.b.nodes(), b), up(self.t.nodes(), t));
                (!near, b, t)
            })
            .collect();
        alone.sort_unstable();
        let (mut ub, mut ut): (HashMap<u32, ()>, HashMap<u32, ()>) = Default::default();
        alone.retain(|&(_, b, t)| {
            if ub.contains_key(&b) || ut.contains_key(&t) {
                return false;
            }
            ub.insert(b, ());
            ut.insert(t, ());
            true
        });
        let alone = alone.into_iter().map(|(_, b, t)| (b, t)).collect();
        self.single_files(alone, Evidence::Content);
        Ok(())
    }
}

/// Ranges of words that hold about [`PASS`] free rows each.
fn passes(h: &Half<'_>) -> Vec<std::ops::Range<usize>> {
    let mut out = Vec::new();
    let (mut start, mut n) = (0, 0usize);
    for w in 0..h.words() {
        n += h.free_word(w).count_ones() as usize;
        if n >= PASS {
            out.push(start..w + 1);
            (start, n) = (w + 1, 0);
        }
    }
    if n > 0 {
        out.push(start..h.words());
    }
    out
}
