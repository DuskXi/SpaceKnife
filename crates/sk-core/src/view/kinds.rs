//! What takes the most of each row of a frame, on every level of the class tree
//! (docs/class-tree-and-places.md, section 2.6): the class of a file, and of a folder drawn
//! closed or "N small items" the one that most of its bytes are in.
//!
//! A folder's answer stays as long as what is in it does (its size and number of files), so only
//! what changed is walked again while a scan runs or files change.

use std::collections::HashMap;

use parking_lot::Mutex;
use rayon::prelude::*;
use sk_protocol::class_tree::{ClassAt, ClassShare, NO_KIND};
use sk_store::{Flags, Kind, NodeId, Nodes};

use crate::filter::FilterResult;
use crate::layout::{Classes, DrawList, kind};

/// The class that takes the most, and its percent, per level: class, middle class, detail.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Most(pub [(u8, u8); 3]);

/// Nothing in it, or nothing that takes space.
pub const NOTHING: Most = Most([(NO_KIND, 0); 3]);

/// The columns, one value per row.
#[derive(Clone, Debug, Default)]
pub struct KindColumns {
    pub top: Vec<u8>,
    pub top_share: Vec<u8>,
    pub mid: Vec<u8>,
    pub mid_share: Vec<u8>,
    pub detail: Vec<u8>,
    pub detail_share: Vec<u8>,
}

impl KindColumns {
    fn resize(&mut self, n: usize) {
        for v in [&mut self.top, &mut self.mid, &mut self.detail] {
            v.clear();
            v.resize(n, NO_KIND);
        }
        for v in [
            &mut self.top_share,
            &mut self.mid_share,
            &mut self.detail_share,
        ] {
            v.clear();
            v.resize(n, 0);
        }
    }

    fn set(&mut self, i: usize, m: Most) {
        let [top, mid, detail] = m.0;
        (self.top[i], self.top_share[i]) = top;
        (self.mid[i], self.mid_share[i]) = mid;
        (self.detail[i], self.detail_share[i]) = detail;
    }
}

/// Bytes per detail.
struct Tally(Box<[i64; 256]>);

impl Tally {
    fn new() -> Tally {
        Tally(Box::new([0; 256]))
    }

    fn most(&self, classes: &Classes) -> Most {
        let tree = &classes.kinds.tree;
        let total: i64 = self.0.iter().sum();
        if total <= 0 {
            return NOTHING;
        }
        let (mut mids, mut tops) = ([0i64; 256], [0i64; 256]);
        for d in 0..tree.details() {
            let b = self.0[d];
            if b > 0 {
                let mid = tree.mid_of(d as u8);
                mids[mid.min(255)] += b;
                tops[tree.top_of(d as u8).min(255)] += b;
            }
        }
        let best = |v: &[i64; 256]| {
            let mut at = 0;
            for (i, b) in v.iter().enumerate() {
                if *b > v[at] {
                    at = i;
                }
            }
            // all of it is all of it, and any of it something
            let share = (v[at] as f64 * 100.0 / total as f64).round() as i64;
            let share = share.clamp(1, if v[at] == total { 100 } else { 99 });
            (at as u8, share as u8)
        };
        Most([best(&tops), best(&mids), best(&self.0)])
    }
}

/// What a file is; None: it takes no space, or a filter leaves it out.
#[inline]
fn weigh(nodes: &Nodes, id: NodeId, res: Option<&FilterResult>) -> i64 {
    if nodes.flags(id).intersects(Flags::HARDLINK_DUP) {
        return 0;
    }
    if let Some(r) = res
        && !r.count.get(id as usize).is_some_and(|c| *c > 0)
    {
        return 0;
    }
    nodes.alloc(id).max(0)
}

/// Adds what is below `from` (files themselves) to a tally, without the folders `taken` (sorted).
fn walk(
    nodes: &Nodes,
    classes: &Classes,
    from: &[NodeId],
    res: Option<&FilterResult>,
    taken: &[NodeId],
    t: &mut Tally,
) {
    let stop = crate::aside::here();
    let mut todo: Vec<(NodeId, NodeId)> = Vec::new();
    let mut seen = 0usize;
    let mut one = |id: NodeId, todo: &mut Vec<(NodeId, NodeId)>| {
        if nodes.is_dir(id) {
            if taken.binary_search(&id).is_ok() {
                return;
            }
            let (a, b) = nodes.child_range(id);
            if b > a {
                todo.push((a, b));
            }
            return;
        }
        let w = weigh(nodes, id, res);
        if w > 0 {
            t.0[classes.detail_of(nodes, id) as usize] += w;
        }
    };
    for &id in from {
        if (id as usize) < nodes.len() {
            one(id, &mut todo);
        }
    }
    while let Some((a, b)) = todo.pop() {
        for id in a..b {
            stop.check_at(seen);
            seen += 1;
            one(id, &mut todo);
        }
        if seen > nodes.len() {
            return; // cannot happen with consistent ranges
        }
    }
}

/// How many files are in a folder, with what the folder says of them: the answer for it stays as
/// long as this does.
fn files_in(nodes: &Nodes, classes: &Classes, node: NodeId) -> i64 {
    let says = i64::from(classes.said_of(node));
    i64::from(nodes.tot_files(node)) | says << 32
}

/// Folders remembered, at most.
const KEEP: usize = 100_000;

#[derive(Default)]
struct Known {
    /// the tree the numbers are of, and the filter they were made under
    of: (u64, u64),
    /// row key and size, files → the answer
    map: HashMap<u32, (i64, i64, Most)>,
}

/// The answers so far, for one scan.
#[derive(Default)]
pub struct KindCache(Mutex<Known>);

impl KindCache {
    /// A folder's (or a file's) class on every level.
    pub fn at(&self, nodes: &Nodes, classes: &Classes, node: NodeId) -> Option<ClassAt> {
        let m = if nodes.kind(node) == Kind::Dir {
            let key = (nodes.tot_alloc(node), files_in(nodes, classes, node));
            let of = (classes.kinds.tree.version, 0);
            let known = {
                let g = self.0.lock();
                let hit = g.map.get(&node).filter(|_| g.of == of).copied();
                hit.filter(|h| (h.0, h.1) == key).map(|h| h.2)
            };
            known.unwrap_or_else(|| {
                let mut t = Tally::new();
                walk(nodes, classes, &[node], None, &[], &mut t);
                let m = t.most(classes);
                self.keep(of, [(node, key.0, key.1, m)]);
                m
            })
        } else {
            of_file(classes, classes.detail_of(nodes, node))
        };
        if m == NOTHING {
            return None;
        }
        let share = |(index, percent): (u8, u8)| ClassShare {
            index: index.into(),
            percent,
        };
        let [top, mid, detail] = m.0.map(share);
        Some(ClassAt {
            version: classes.kinds.tree.version,
            top,
            mid,
            detail,
        })
    }

    fn keep(&self, of: (u64, u64), new: impl IntoIterator<Item = (u32, i64, i64, Most)>) {
        let mut g = self.0.lock();
        if g.of != of || g.map.len() >= KEEP {
            g.of = of;
            g.map.clear();
        }
        for (key, size, files, m) in new {
            g.map.insert(key, (size, files, m));
        }
    }

    /// Fills the columns of a frame. `res`: only what a filter matches is drawn; `taken`: the
    /// subtrees that aren't (hidden folders, the recycle bins), sorted, none inside another.
    pub fn columns(
        &self,
        nodes: &Nodes,
        classes: &Classes,
        draw: &DrawList,
        res: Option<&FilterResult>,
        taken: &[NodeId],
        out: &mut KindColumns,
    ) {
        out.resize(draw.len());
        // a folder with some of it taken out has another answer than as a whole: which is part of
        // what the answer is kept by
        let mut less: HashMap<NodeId, i64> = HashMap::new();
        for &id in taken {
            let mark = (i64::from(id) + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15_u64 as i64);
            for a in nodes.ancestors(id) {
                *less.entry(a).or_default() ^= mark;
            }
        }
        let less = |id: NodeId| less.get(&id).copied().unwrap_or(0);
        let salt = res.map_or(0, |r| std::ptr::from_ref(r) as u64 ^ (r.n as u64) << 48);
        let of = (classes.kinds.tree.version, salt);
        // (row, key, size, files) not known yet
        let mut open: Vec<(usize, u32, i64, i64)> = Vec::new();
        {
            let g = self.0.lock();
            let known = (g.of == of).then_some(&g.map);
            for i in 0..draw.len() {
                let node = draw.node[i];
                let files = match draw.kind[i] {
                    _ if node < 0 => continue,
                    kind::FILE => {
                        let d = classes.detail_of(nodes, node as NodeId);
                        out.set(i, of_file(classes, d));
                        continue;
                    }
                    kind::COLLAPSED => {
                        files_in(nodes, classes, node as NodeId) ^ less(node as NodeId)
                    }
                    kind::SMALL | kind::MORE => i64::from(draw.count[i]),
                    _ => continue,
                };
                let (key, size) = (draw.key[i], draw.size[i]);
                match known.and_then(|k| k.get(&key)) {
                    Some(h) if (h.0, h.1) == (size, files) => out.set(i, h.2),
                    _ => open.push((i, key, size, files)),
                }
            }
        }
        if open.is_empty() {
            return;
        }
        // the largest first, so that no thread is left with it at the end
        open.sort_unstable_by_key(|o| std::cmp::Reverse(o.3));
        let answer = |&(i, key, ..): &(usize, u32, i64, i64)| {
            let mut t = Tally::new();
            match draw.members.get(&key) {
                Some(m) => walk(nodes, classes, m, res, taken, &mut t),
                None => walk(
                    nodes,
                    classes,
                    &[draw.node[i] as NodeId],
                    res,
                    taken,
                    &mut t,
                ),
            }
            t.most(classes)
        };
        let most: Vec<Most> = open.par_iter().with_max_len(1).map(answer).collect();
        for (o, m) in open.iter().zip(&most) {
            out.set(o.0, *m);
        }
        let new = open.iter().zip(most).map(|(o, m)| (o.1, o.2, o.3, m));
        self.keep(of, new);
    }
}

fn of_file(classes: &Classes, detail: u8) -> Most {
    if detail == NO_KIND {
        return NOTHING;
    }
    let tree = &classes.kinds.tree;
    let (mid, top) = (tree.mid_of(detail), tree.top_of(detail));
    Most([(top as u8, 100), (mid as u8, 100), (detail, 100)])
}
