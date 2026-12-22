//! Which name of a hard-linked file counts, on a tree whose rows are all there.
//!
//! A scan marks every further name it meets (`HARDLINK_DUP`), in the order the listings came in,
//! so which name counts would differ from scan to scan: a comparison of two of them would show
//! gigabytes moving between folders nothing happened in. [`settle`] decides it by the names
//! alone: the path that sorts first counts (compared folder by folder, byte by byte), whatever
//! listed the tree. It also puts the flags right after the tree changed: a new name of a file
//! that is counted already, a counted name that is gone, a name that is another file now.
//!
//! Rows are matched by their file id ([`sk_native::columns::ino_key`]) within one device; the
//! store keeps no device per row, so the caller names each scan root's.

use std::collections::HashMap;
use std::ops::Range;
use std::sync::Mutex;
use std::sync::atomic::Ordering;

use sk_native::columns::ino_key;

use crate::store::{Nodes, Writer};
use crate::types::*;

/// How [`settle`] matches rows and what it writes.
#[derive(Clone, Copy, Debug, Default)]
pub struct LinkRules<'a> {
    /// The scan roots' nodes and the devices they lie on (any number that differs between
    /// devices). Roots that are not named are taken as one device.
    pub devices: &'a [(NodeId, u64)],
    /// The roots were scanned across mount points (POSIX): rows below one root may belong to
    /// other devices, whose ids mean other files. Rows that count next to each other are then
    /// left as they are: only the scan, which saw the devices, could tell them apart.
    pub mixed: bool,
    /// The listings did not say how many names a file has (Windows): `nlink` becomes the number of
    /// names in the tree. Else it becomes the highest any of the file's rows has, that number at
    /// least.
    pub count_names: bool,
}

/// Ids taken in one pass over the tree (bounds the memory for trees made of links).
const PASS: usize = 1 << 20;
/// Rows of the tree a thread is worth.
const SHARE: usize = 1 << 19;
const MAX_THREADS: usize = 16;

/// Lets exactly one name of every file in `inos` ([`ino_key`]s, any order, repeats allowed) count
/// and marks the others `HARDLINK_DUP`; every ancestor's totals follow. Returns the files whose
/// flag changed and by how much their folder's allocation did (bytes, signed).
///
/// One pass over the tree's kinds and ids for every million ids, then only the rows found; big
/// trees on threads of their own (never a shared pool: the caller holds the writer, and a pool's
/// thread may be waiting for a reader of this store).
pub fn settle(w: &mut Writer<'_>, inos: Vec<u64>, rules: &LinkRules<'_>) -> Vec<(NodeId, i64)> {
    let threads = sk_native::cpus::usable().min(MAX_THREADS);
    let threads = threads.min(w.len() / SHARE + 1);
    settle_on(w, inos, rules, threads)
}

/// [`settle`] on this many threads (tests).
#[doc(hidden)]
pub fn settle_on(
    w: &mut Writer<'_>,
    mut inos: Vec<u64>,
    rules: &LinkRules<'_>,
    threads: usize,
) -> Vec<(NodeId, i64)> {
    inos.sort_unstable();
    inos.dedup();
    if inos.first() == Some(&0) {
        inos.remove(0); // no id
    }
    let mut out = Vec::new();
    let mut renumbered = false;
    // what changes below each folder, added up before it goes to the folders above
    let mut folders: HashMap<i32, [i64; 2]> = HashMap::new();
    for part in inos.chunks(PASS) {
        for found in decide(w, part, rules, threads) {
            for (id, n) in found.numbers {
                w.set_raw::<u16>(Col::Nlink, id, n);
                renumbered = true;
            }
            for (id, counts) in found.flips {
                let f = w.flags_raw(id) ^ Flags::HARDLINK_DUP.0;
                w.set_raw::<u32>(Col::Flags, id, f);
                let (mut size, mut alloc) = (w.size(id), w.alloc(id));
                if !counts {
                    (size, alloc) = (size.wrapping_neg(), alloc.wrapping_neg());
                }
                let sum = folders.entry(w.parent(id)).or_default();
                *sum = [sum[0].wrapping_add(size), sum[1].wrapping_add(alloc)];
                out.push((id, alloc));
            }
        }
    }
    for (folder, [size, alloc]) in folders {
        if size != 0 || alloc != 0 {
            w.propagate(folder, [size, alloc, 0, 0]);
        }
    }
    if renumbered || !out.is_empty() {
        w.touch();
    }
    out
}

/// [`settle`] for every file a build marked a further name of (an `$MFT` build marks by the order
/// of the records' names).
pub fn settle_marked(w: &mut Writer<'_>, rules: &LinkRules<'_>) -> Vec<(NodeId, i64)> {
    let inos = w
        .flags_col()
        .iter()
        .zip(w.inos())
        .filter(|(f, _)| f.load(Ordering::Relaxed) & Flags::HARDLINK_DUP.0 != 0)
        .map(|(_, &ino)| ino_key(ino))
        .collect();
    settle(w, inos, rules)
}

/// A name of a file: device, [`ino_key`], the row's whole id, the node.
type Name = (u64, u64, u64, NodeId);

/// What is to be written for some files.
#[derive(Default)]
struct Found {
    /// files whose flag is to change, and whether they count from now on
    flips: Vec<(NodeId, bool)>,
    /// `nlink` values
    numbers: Vec<(NodeId, u16)>,
}

#[inline]
fn hash(key: u64) -> u64 {
    key.wrapping_mul(0x9E37_79B9_7F4A_7C15)
}

/// Finds the names of `inos` (sorted, not empty) and decides which of each file's counts.
fn decide(nodes: &Nodes, inos: &[u64], rules: &LinkRules<'_>, threads: usize) -> Vec<Found> {
    // most rows are none of them: a bit per hash value answers for nearly all
    let bits = (inos.len() * 16).next_power_of_two().max(1 << 16);
    let shift = 64 - bits.trailing_zeros();
    let mut maybe = vec![0u64; bits / 64];
    for &key in inos {
        let s = (hash(key) >> shift) as usize;
        maybe[s / 64] |= 1 << (s % 64);
    }
    let wanted = |key: u64| {
        let s = (hash(key) >> shift) as usize;
        maybe[s / 64] >> (s % 64) & 1 != 0 && inos.binary_search(&key).is_ok()
    };
    // every thread its share of the rows, the names sorted out by file: one share per thread
    let n = nodes.len();
    let share = n.div_ceil(threads).max(1);
    let mut names: Vec<Vec<Vec<Name>>> = on_threads(threads, |t| {
        let rows = (t * share).min(n)..((t + 1) * share).min(n);
        named(nodes, rows, &wanted, rules.devices, threads)
    });
    let mut shares: Vec<Vec<Name>> = (0..threads)
        .map(|t| {
            let mut all = std::mem::take(&mut names[0][t]);
            for other in &mut names[1..] {
                all.append(&mut other[t]);
            }
            all
        })
        .collect();
    drop(names);
    let shares: Vec<Mutex<Vec<Name>>> = shares.drain(..).map(Mutex::new).collect();
    on_threads(threads, |t| {
        let mut rows = std::mem::take(&mut *shares[t].lock().expect("one thread a share"));
        rows.sort_unstable();
        let mut out = Found::default();
        for group in rows.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)) {
            // ids with the record's reuse count in every row: different counts, different files
            // (a record given to a new file while the tree still has the old one)
            if group[0].2 != group[0].1 {
                for same in group.chunk_by(|a, b| a.2 == b.2) {
                    decide_one(nodes, same, rules, &mut out);
                }
            } else {
                decide_one(nodes, group, rules, &mut out);
            }
        }
        out
    })
}

/// `work(0..threads)`, each on a thread of its own (the first on this one).
fn on_threads<T: Send>(threads: usize, work: impl Fn(usize) -> T + Sync) -> Vec<T> {
    std::thread::scope(|s| {
        let work = &work;
        let others: Vec<_> = (1..threads).map(|t| s.spawn(move || work(t))).collect();
        let mut out = vec![work(0)];
        for o in others {
            out.push(o.join().unwrap_or_else(|e| std::panic::resume_unwind(e)));
        }
        out
    })
}

fn decide_one(nodes: &Nodes, names: &[Name], rules: &LinkRules<'_>, out: &mut Found) {
    let counts = |id: NodeId| !nodes.flags(id).intersects(Flags::HARDLINK_DUP);
    if rules.mixed && names.iter().filter(|n| counts(n.3)).count() > 1 {
        return;
    }
    // how many names there are, the same in every row: a name listed before another was made still
    // says there is only one, and its going would not be taken for one of several
    let mut n = names.len().min(u16::MAX as usize) as u16;
    if !rules.count_names {
        n = names.iter().map(|x| nodes.nlink(x.3)).fold(n, u16::max);
    }
    let wrong = names.iter().filter(|name| nodes.nlink(name.3) != n);
    out.numbers.extend(wrong.map(|name| (name.3, n)));
    let owner = names
        .iter()
        .map(|n| n.3)
        .min_by(|&a, &b| path_order(nodes, a, b))
        .expect("a group has a row");
    let ids = names.iter().map(|n| n.3);
    out.flips.extend(
        ids.filter(|&id| counts(id) != (id == owner))
            .map(|id| (id, id == owner)),
    );
}

/// The files of `rows` whose id is `wanted`, in `shares` lists by id.
fn named(
    nodes: &Nodes,
    rows: Range<usize>,
    wanted: &(impl Fn(u64) -> bool + Sync),
    devices: &[(NodeId, u64)],
    shares: usize,
) -> Vec<Vec<Name>> {
    let several = devices.iter().any(|d| d.1 != devices[0].1);
    let mut out = vec![Vec::new(); shares];
    let (kinds, ids) = (
        &nodes.kinds_raw()[rows.clone()],
        &nodes.inos()[rows.clone()],
    );
    for (i, (&kind, &ino)) in kinds.iter().zip(ids).enumerate() {
        // GONE rows are kind `Other`
        if kind != Kind::File as u8 || !wanted(ino_key(ino)) {
            continue;
        }
        let (key, id) = (ino_key(ino), (rows.start + i) as NodeId);
        let dev = if several {
            device(nodes, id, devices)
        } else {
            0
        };
        out[(hash(key) >> 32) as usize % shares].push((dev, key, ino, id));
    }
    out
}

fn device(nodes: &Nodes, id: NodeId, devices: &[(NodeId, u64)]) -> u64 {
    let root = nodes.ancestors(id).find(|&a| nodes.depth(a) <= 1);
    devices
        .iter()
        .find(|d| Some(d.0) == root)
        .map_or(0, |d| d.1)
}

/// The order of two different nodes' paths: by the first folder (or name) they differ in; a
/// folder no path leads to (an MFT scan's pseudo folders) comes after the real ones.
fn path_order(nodes: &Nodes, a: NodeId, b: NodeId) -> std::cmp::Ordering {
    let up = |id: NodeId| nodes.parent(id).max(0) as NodeId;
    let (mut x, mut y) = (a, b);
    while nodes.depth(x) > nodes.depth(y) {
        x = up(x);
    }
    while nodes.depth(y) > nodes.depth(x) {
        y = up(y);
    }
    while nodes.parent(x) != nodes.parent(y) {
        (x, y) = (up(x), up(y));
    }
    let key = |id: NodeId| {
        let pseudo = nodes.flags(id).intersects(Flags::VIRTUAL);
        (pseudo, nodes.name_bytes(id))
    };
    // the same name twice in a folder (WinBtrfs shows invalid UTF-8 as U+FFFD): the first listed
    key(x).cmp(&key(y)).then(x.cmp(&y))
}
