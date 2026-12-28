//! The change tree (port of the pure parts of `server/compares.py`): only what changed, as a
//! store whose sizes are the changes, plus short labels and the protocol's change items.

use std::path::MAIN_SEPARATOR;

use sk_protocol::compare::{
    ChangeItem, ChangeKind, ChangeStatus, CompareDirection, DSTAT_MOSTLY_MOVED, DSTAT_MOVED_IN,
    DSTAT_MOVED_OUT, ItemMove, MoveEnd, MoveEvidence, MoveItem, MoveWay,
};
use sk_store::{Flags, Kind, NodeId, Nodes, Store, StoreBuilder, StoreError, StoreOptions};

use super::engine::{Change, DiffTree, Status};
use super::moves::{Evidence, Move, MoveKind, MovedPair};
use super::text::text;

const DIR: u8 = Kind::Dir as u8;
const CLEAR: u32 = Flags::PENDING.0 | Flags::HARDLINK_DUP.0 | Flags::GONE.0;

/// What changed between two trees; one entry per row of its store in every array.
///
/// The store's sizes are the changes: `alloc` / `size` of a file are `|Δ|` of its allocated /
/// logical bytes, a folder's totals the sums below it, so the treemap area is the change. What
/// moved is there twice, where it was and where it is, as large as it was and is. The rows are
/// also a [`DiffTree`] ([`ChangeTree::diff`]: change units, both ends, the moves).
#[derive(Debug)]
pub struct ChangeTree {
    /// the kept rows (`diff.store` is the change store)
    pub diff: DiffTree,
    /// new files below (a file: 1 when it is new, not when it moved here)
    pub new_files: Vec<i32>,
}

impl ChangeTree {
    /// Keep the rows that changed (and their folders, which then changed too) plus the roots.
    pub fn of(diff: &DiffTree, opts: StoreOptions) -> Result<ChangeTree, StoreError> {
        let u = diff.store.read();
        let n = u.len();
        let mut keep: Vec<bool> = (0..n).map(|i| diff.grow[i] + diff.shrink[i] > 0).collect();
        keep[0] = true;
        for r in u.roots() {
            keep[r as usize] = true;
        }
        if !diff.pairs.is_empty() {
            for p in &diff.pairs {
                let (a, b) = (p.from as usize, p.to as usize);
                // both ends or none: one leads to the other
                if diff.delta[a] != 0 || diff.delta[b] != 0 {
                    keep[a] = true;
                    keep[b] = true;
                }
            }
            for i in (1..n).rev() {
                if keep[i] {
                    keep[u.parent(i as u32).max(0) as usize] = true;
                }
            }
        }
        let ids: Vec<u32> = (0..n as u32).filter(|&i| keep[i as usize]).collect();
        let m = ids.len();
        let mut new_of = vec![-1i32; n];
        for (k, &i) in ids.iter().enumerate() {
            new_of[i as usize] = k as i32;
        }
        let image_len: usize = ids.iter().map(|&i| u.name_len(i) as usize + 1).sum();
        let mut builder = StoreBuilder::new(m, image_len, opts);
        builder.set_ext_table(u.ext_table().iter().map(|e| e.to_string()).collect());
        {
            let c = builder.columns();
            for (k, &i) in ids.iter().enumerate() {
                let p = u.parent(i);
                c.parent[k] = if p >= 0 { new_of[p as usize] } else { -1 };
                c.depth[k] = u.depth(i);
                c.kind[k] = u.kind_raw(i);
                c.flags[k] = u.flags_raw(i) & !CLEAR;
                c.name_len[k] = u.name_len(i);
                c.ext[k] = u.ext(i);
                c.mtime[k] = u.mtime(i);
                c.ctime[k] = u.ctime(i);
                c.atime[k] = u.atime(i);
                c.ino[k] = u.ino(i);
                c.nlink[k] = u.nlink(i);
            }
            // the union is breadth first and grouped by parent in parent order: each folder's
            // kept children are one run
            c.child_start.fill(0);
            c.child_count.fill(0);
            for k in 1..m {
                let p = c.parent[k] as usize;
                if c.child_count[p] == 0 {
                    c.child_start[p] = k as i32;
                }
                c.child_count[p] += 1;
            }
            // a folder's own blocks (POSIX directories hold some) count toward the folder it is
            // in. Of a folder in one tree only they are known; what else its folder changed by is
            // in that one's own number: the blocks of folders in both trees that got more or less.
            let own = |i: u32| match (u.is_dir(i), diff.status[i as usize]) {
                (true, Status::Added) => u.alloc(i),
                (true, Status::Removed) => -u.alloc(i),
                _ => 0,
            };
            let mut below = vec![0i64; m];
            for k in 1..m {
                below[c.parent[k] as usize] += diff.delta[ids[k] as usize] + own(ids[k]);
            }
            for (k, &i) in ids.iter().enumerate() {
                let iu = i as usize;
                if c.kind[k] == DIR {
                    c.alloc[k] = own(i).abs() + (diff.delta[iu] - below[k]).abs();
                    c.size[k] = 0;
                } else {
                    c.alloc[k] = diff.delta[iu].abs();
                    c.size[k] = (diff.target_size[iu] - diff.base_size[iu]).abs();
                }
            }
            c.tot_size.fill(0);
            c.tot_alloc.fill(0);
            c.tot_files.fill(0);
            c.tot_dirs.fill(0);
            for k in (1..m).rev() {
                let p = c.parent[k] as usize;
                c.tot_size[p] += c.tot_size[k] + c.size[k];
                c.tot_alloc[p] += c.tot_alloc[k] + c.alloc[k];
                c.tot_files[p] += c.tot_files[k] + (c.kind[k] == Kind::File as u8) as i32;
                c.tot_dirs[p] += c.tot_dirs[k] + (c.kind[k] == DIR) as i32;
            }
        }
        {
            let image = builder.image();
            let mut at = 0;
            for &i in &ids {
                let name = u.name_bytes(i);
                image[at] = 0;
                image[at + 1..at + 1 + name.len()].copy_from_slice(name);
                at += 1 + name.len();
            }
        }
        let store = builder.finish()?;
        let pick_i64 = |v: &[i64]| -> Vec<i64> { ids.iter().map(|&i| v[i as usize]).collect() };
        let pick_i32 = |v: &[i32]| -> Vec<i32> { ids.iter().map(|&i| v[i as usize]).collect() };
        // the pairs and moves of the rows kept
        let mut moves = Vec::new();
        let mut moved = Vec::new();
        let mut pairs = Vec::new();
        if !diff.pairs.is_empty() {
            moved.resize(m, -1);
            for (unit, all) in diff.each_move() {
                let first = pairs.len();
                for p in all {
                    let (from, to) = (new_of[p.from as usize], new_of[p.to as usize]);
                    if from >= 0 && to >= 0 {
                        moved[from as usize] = pairs.len() as i32;
                        moved[to as usize] = pairs.len() as i32;
                        pairs.push(MovedPair {
                            from: from as NodeId,
                            to: to as NodeId,
                        });
                    }
                }
                // nothing but empty files: not a change
                if pairs.len() > first {
                    moves.push(Move {
                        from: new_of[unit.from as usize].max(0) as NodeId,
                        to: new_of[unit.to as usize].max(0) as NodeId,
                        first: first as u32,
                        ..unit.clone()
                    });
                }
            }
        }
        let pruned = DiffTree {
            store: store.clone(),
            base_id: pick_i32(&diff.base_id),
            target_id: pick_i32(&diff.target_id),
            base_alloc: pick_i64(&diff.base_alloc),
            target_alloc: pick_i64(&diff.target_alloc),
            base_size: pick_i64(&diff.base_size),
            target_size: pick_i64(&diff.target_size),
            delta: pick_i64(&diff.delta),
            status: ids.iter().map(|&i| diff.status[i as usize]).collect(),
            grow: pick_i64(&diff.grow),
            shrink: pick_i64(&diff.shrink),
            moved,
            pairs,
            moves,
            fold_case: diff.fold_case,
        };
        drop(u);
        let nodes = store.read();
        let new_leaf: Vec<i64> = (0..m)
            .map(|k| {
                let new = pruned.status[k] == Status::Added && !nodes.is_dir(k as NodeId);
                (new && pruned.pair_of(k as NodeId).is_none()) as i64
            })
            .collect();
        let new_files = subtree_sums(&nodes, &new_leaf)
            .into_iter()
            .map(|v| v as i32)
            .collect();
        drop(nodes);
        Ok(ChangeTree {
            diff: pruned,
            new_files,
        })
    }

    pub fn store(&self) -> &Store {
        &self.diff.store
    }

    pub fn len(&self) -> usize {
        self.diff.len()
    }

    pub fn is_empty(&self) -> bool {
        self.diff.is_empty()
    }

    pub fn memory_bytes(&self) -> usize {
        self.diff.memory_bytes() + self.new_files.len() * 4
    }

    /// The moved bytes of a file, or of everything below a folder: (away from there, to there).
    pub fn moved_below(&self, nodes: &Nodes, node: NodeId) -> (i64, i64) {
        let (mut out, mut into) = (0, 0);
        if self.diff.pairs.is_empty() {
            return (out, into);
        }
        let mut todo = vec![node];
        while let Some(n) = todo.pop() {
            // a folder's own blocks count toward the folder it is in
            if let Some(p) = self
                .diff
                .pair_of(n)
                .filter(|_| n != node || !nodes.is_dir(n))
            {
                let bytes = nodes.alloc(p.from).min(nodes.alloc(p.to));
                if p.from == n {
                    out += bytes;
                } else {
                    into += bytes;
                }
            }
            if nodes.is_dir(n) {
                todo.extend(nodes.children(n));
            }
        }
        (out, into)
    }

    /// The `dstat` value of every row: its path status, or that it moved away or here, or that
    /// most of what changed below it only moved.
    pub fn marks(&self) -> Vec<u8> {
        let mut marks: Vec<u8> = self.diff.status.iter().map(|s| *s as u8).collect();
        if self.diff.pairs.is_empty() {
            return marks;
        }
        let (out, into) = self.moved_amounts(None);
        let nodes = self.diff.store.read();
        for (i, mark) in marks.iter_mut().enumerate() {
            let moved = out[i] + into[i];
            if nodes.is_dir(i as NodeId) && moved * 2 > nodes.effective_size(i as NodeId).1 {
                *mark = DSTAT_MOSTLY_MOVED;
            }
        }
        for p in &self.diff.pairs {
            marks[p.from as usize] = DSTAT_MOVED_OUT;
            marks[p.to as usize] = DSTAT_MOVED_IN;
        }
        marks
    }

    /// The moved bytes per row, summed over the subtree: (away from it, into it). What moved
    /// inside a folder is in both. With `matched`, only the matching files.
    pub fn moved_amounts(&self, matched: Option<&[bool]>) -> (Vec<i64>, Vec<i64>) {
        let nodes = self.diff.store.read();
        let n = nodes.len();
        let (mut out, mut into) = (vec![0i64; n], vec![0i64; n]);
        for p in &self.diff.pairs {
            let bytes = nodes.alloc(p.from).min(nodes.alloc(p.to));
            for (row, side) in [(p.from, &mut out), (p.to, &mut into)] {
                if nodes.is_dir(row) {
                    // its own blocks count toward the folder it is in
                    if matched.is_none() {
                        side[nodes.parent(row).max(0) as usize] += bytes;
                    }
                } else if matched.is_none_or(|m| m.get(row as usize).copied().unwrap_or(false)) {
                    side[row as usize] += bytes;
                }
            }
        }
        (subtree_sums(&nodes, &out), subtree_sums(&nodes, &into))
    }

    /// Area basis per row: growth, shrinkage, what moved (out of and into the row), or all of it
    /// (the change store's own sizes); with `matched` (a filter's matches per row), only the
    /// matching files, summed up.
    pub fn amounts(&self, direction: CompareDirection, matched: Option<&[bool]>) -> Vec<i64> {
        let d = &self.diff;
        if direction == CompareDirection::Moved {
            let (mut out, into) = self.moved_amounts(matched);
            out.iter_mut().zip(into).for_each(|(a, b)| *a += b);
            return out;
        }
        let nodes = d.store.read();
        let n = nodes.len();
        let Some(matched) = matched else {
            return match direction {
                CompareDirection::Grow => d.grow.clone(),
                CompareDirection::Shrink => d.shrink.clone(),
                _ => (0..n as NodeId)
                    .map(|i| nodes.effective_size(i).1)
                    .collect(),
            };
        };
        let leaf: Vec<i64> = (0..n)
            .map(|i| {
                let sel = matched.get(i).copied().unwrap_or(false) && !nodes.is_dir(i as NodeId);
                match direction {
                    _ if !sel => 0,
                    CompareDirection::Grow => d.grow[i],
                    CompareDirection::Shrink => d.shrink[i],
                    _ => nodes.alloc(i as NodeId),
                }
            })
            .collect();
        subtree_sums(&nodes, &leaf)
    }
}

/// Per-row values summed over every subtree, a row's own included. Relies on parents having
/// lower ids than their children (true of compare and change trees; a scanned tree after a
/// relist is not, compact it first).
pub fn subtree_sums(nodes: &Nodes, leaf: &[i64]) -> Vec<i64> {
    let n = nodes.len();
    let mut sub: Vec<i64> = (0..n).map(|i| leaf.get(i).copied().unwrap_or(0)).collect();
    let parent = nodes.parents();
    let ascending = (1..n).all(|i| (parent[i] as i64) < i as i64);
    if ascending {
        for i in (1..n).rev() {
            if parent[i] >= 0 {
                sub[parent[i] as usize] += sub[i];
            }
        }
        return sub;
    }
    // any order: by depth, deepest first
    let depth = nodes.depths();
    let mut order: Vec<usize> = (1..n).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(depth[i]));
    for i in order {
        if parent[i] >= 0 {
            sub[parent[i] as usize] += sub[i];
        }
    }
    sub
}

// --------------------------------------------------------------------------- short labels (W6-32)

const GENERIC: &[&str] = &[
    "data",
    "cache",
    "caches",
    "download",
    "downloads",
    "video",
    "videos",
    "file",
    "files",
    "image",
    "images",
    "temp",
    "tmp",
    "bin",
    "lib",
    "lib64",
    "src",
    "local",
    "roaming",
    "appdata",
    "default",
    "user",
    "users",
    "storage",
    "filestorage",
    "share",
    "shared",
    "misc",
    "store",
    "backup",
    "backups",
    "content",
    "contents",
    "resources",
    "assets",
    "logs",
    "log",
    "db",
    "database",
    "packages",
    "package",
    "modules",
    "node_modules",
    "build",
    "dist",
    "out",
    "output",
    "target",
    "release",
    "debug",
    "x64",
    "x86",
    "win64",
    "amd64",
    "common",
    "program",
    "programs",
    "app",
    "apps",
];

/// An id-like name: letters and digits (both) of 8+ characters, or hex of 12+.
fn id_like(name: &str) -> bool {
    let n = name.chars().count();
    let word = |c: char| c.is_ascii_alphanumeric() || "_-.{}".contains(c);
    if n >= 8
        && name.chars().all(word)
        && name.chars().any(|c| c.is_ascii_digit())
        && name.chars().any(|c| c.is_ascii_alphabetic())
    {
        return true;
    }
    n >= 12
        && name
            .chars()
            .all(|c| c.is_ascii_hexdigit() || "-{}".contains(c))
}

fn generic(name: &str) -> bool {
    GENERIC.contains(&name.to_lowercase().as_str()) || id_like(name)
}

/// A file: its name. A folder with a generic name: the nearest distinctive folder above it in
/// front — 「SoftwareDistribution\Download」, 「WeChat Files\…\Video」 (UI-W6-32).
pub fn short_label(nodes: &Nodes, node: NodeId, scope: NodeId) -> String {
    let name = nodes.name_printable(node).into_owned();
    if !nodes.is_dir(node) || !generic(&name) {
        return name;
    }
    let mut p = nodes.parent(node);
    let mut skipped = false;
    // never the root itself (a whole path)
    while p > 0 && p as NodeId != scope && nodes.parent(p as NodeId) > 0 {
        let pn = nodes.name_printable(p as NodeId);
        if !generic(&pn) {
            let mid = if skipped {
                format!("…{MAIN_SEPARATOR}")
            } else {
                String::new()
            };
            return format!("{pn}{MAIN_SEPARATOR}{mid}{name}");
        }
        skipped = true;
        p = nodes.parent(p as NodeId);
    }
    name
}

// --------------------------------------------------------------------------- change items

pub fn change_kind(kind: Kind) -> ChangeKind {
    match kind {
        Kind::File => ChangeKind::File,
        Kind::Dir => ChangeKind::Dir,
        Kind::Link => ChangeKind::Link,
        Kind::Other => ChangeKind::Other,
    }
}

pub fn change_status(status: Status) -> ChangeStatus {
    match status {
        Status::Unchanged => ChangeStatus::Same,
        Status::Added => ChangeStatus::New,
        Status::Removed => ChangeStatus::Deleted,
        Status::Changed => ChangeStatus::Changed,
    }
}

/// The change item of a row of a change tree. `reason`: the insight note (insights rules),
/// `on_disk`: the target is the live tree and the row was not deleted.
pub fn change_item(
    tree: &ChangeTree,
    node: NodeId,
    scope: NodeId,
    reason: String,
    on_disk: bool,
) -> ChangeItem {
    let nodes = tree.diff.store.read();
    let i = node as usize;
    let (moved_out, moved_in) = tree.moved_below(&nodes, node);
    ChangeItem {
        node,
        path: nodes.path_printable(node),
        label: short_label(&nodes, node, scope),
        kind: change_kind(nodes.kind(node)),
        delta: tree.diff.delta[i],
        base: tree.diff.base_alloc[i],
        target: tree.diff.target_alloc[i],
        status: change_status(tree.diff.status[i]),
        new_files: tree.new_files[i] as i64,
        members: 0,
        reason,
        on_disk,
        // `on_disk` says so for the new end only
        moved: item_move(tree, &nodes, node, scope, on_disk),
        moved_in,
        moved_out,
    }
}

fn move_end(nodes: &Nodes, node: NodeId, scope: NodeId) -> MoveEnd {
    MoveEnd {
        node,
        path: nodes.path_printable(node),
        label: short_label(nodes, node, scope),
    }
}

/// A move for the lists. `on_disk`: the target is the live tree.
pub fn move_item(nodes: &Nodes, unit: &Move, scope: NodeId, on_disk: bool) -> MoveItem {
    use sk_protocol::compare::MoveKind as Kind;
    MoveItem {
        from: move_end(nodes, unit.from, scope),
        to: move_end(nodes, unit.to, scope),
        kind: match unit.kind {
            MoveKind::File => Kind::File,
            MoveKind::Folder => Kind::Folder,
            MoveKind::Files => Kind::Files,
        },
        renamed: nodes.parent(unit.from) == nodes.parent(unit.to),
        base: unit.base_alloc,
        target: unit.target_alloc,
        files: unit.files as i64,
        of: unit.of as i64,
        known: unit.known as i64,
        changed: unit.changed as i64,
        grown: unit.grown,
        evidence: match unit.by {
            Evidence::Id => MoveEvidence::FileId,
            Evidence::Content => MoveEvidence::NameSizeTime,
        },
        on_disk,
    }
}

fn item_move(
    tree: &ChangeTree,
    nodes: &Nodes,
    node: NodeId,
    scope: NodeId,
    on_disk: bool,
) -> Option<ItemMove> {
    let (other, unit) = tree.diff.moved_with(node)?;
    let away = tree.diff.status[node as usize] == Status::Removed;
    Some(ItemMove {
        way: if away { MoveWay::Out } else { MoveWay::In },
        other: move_end(nodes, other, scope),
        part_of: move_item(nodes, unit, scope, on_disk),
    })
}

/// The item of a change unit: [`change_item`], or for a rest unit (the other changed entries of
/// a broken-down folder together) a `group` item 「{label} 中其余 {n} 项」.
pub fn rest_item(item: ChangeItem, unit: &Change) -> ChangeItem {
    if !unit.rest {
        return item;
    }
    let label = crate::i18n::format(
        text("rest"),
        &[
            ("label", item.label.as_str().into()),
            ("n", unit.members.into()),
        ],
    );
    ChangeItem {
        kind: ChangeKind::Group,
        label,
        delta: unit.delta,
        base: unit.base_alloc,
        target: unit.target_alloc,
        status: ChangeStatus::Changed,
        members: unit.members,
        on_disk: false,
        moved: None,
        moved_in: 0,
        moved_out: 0,
        ..item
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rest_of_a_folder_is_counted_in_both_languages() {
        use crate::i18n::{Language, format, t_in};
        let label = |lang, n: i64| {
            let fields = [("label", "Paks".into()), ("n", n.into())];
            format(t_in(lang, "{label} 中其余 {n} 项"), &fields)
        };
        assert_eq!(label(Language::En, 3), "3 other items in Paks");
        assert_eq!(label(Language::En, 1), "1 other item in Paks");
        assert_eq!(label(Language::ZhCn, 3), "Paks 中其余 3 项");
    }

    #[test]
    fn generic_names() {
        assert!(generic("Download"));
        assert!(generic("a1b2c3d4"));
        assert!(generic("0123456789abcdef"));
        assert!(!generic("WeChat Files"));
        assert!(!generic("abcdefgh"));
    }
}
