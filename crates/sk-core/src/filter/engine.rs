//! Evaluation of a filter's condition tree over the store's columns.
//!
//! Both filter languages compile to one tree ([`Expr`]); an SKF 1 normal form goes through
//! [`Expr::from_normal`]. Candidates are the non-directory entries: the tree holds or does not
//! hold for each file, and folders get the per-subtree match counts and bytes, aggregated
//! bottom-up. Conditions about folders ([`Expr::InFolder`]) are evaluated for the folders first and
//! passed down.
//!
//! [`evaluate`] reads the rows of one [`Nodes`] view, so it runs while a scan keeps appending.
//! A tree is first planned: names, paths, classes and folder conditions become columns (one bool
//! per node; the members of an "or" share one), everything else is read from the store's columns
//! in one parallel pass (rayon). The propagation up and down the tree is one sequential pass in id
//! order (ids grow away from the roots while a scan builds the tree), or in depth order after a
//! relist moved folders.

use std::sync::Arc;
use std::sync::atomic::Ordering::Relaxed;
use std::time::Instant;

use rayon::prelude::*;
use sk_protocol::classes::OTHER;
use sk_protocol::filter::{AgeField, AttrName, FilterNormal, FilterSyntax, TagColor};
use sk_protocol::filter_expr::{Expr, NumField, Query, Side, Text, TextKind};
use sk_protocol::filter_syntax::{GlobPart, glob_parts};
use sk_store::{Flags, Kind, NodeId, Nodes};

use super::classes::{ClassMap, FALLBACK_BASE, FolderClasses, looks_like_stream};
use super::moment::resolve;
use super::names::{NameIndex, glob_of_ext};
use super::text::Matcher;
use crate::aside::Stop;
use crate::layout::{Basis, Classes};

/// Store flag of each attribute.
pub fn attr_flag(a: AttrName) -> Flags {
    match a {
        AttrName::Archive => Flags::ARCHIVE,
        AttrName::System => Flags::SYSTEM,
        AttrName::Readonly => Flags::READONLY,
        AttrName::Hidden => Flags::HIDDEN,
        AttrName::Compressed => Flags::COMPRESSED,
        AttrName::Encrypted => Flags::ENCRYPTED,
        AttrName::Offline => Flags::OFFLINE,
        AttrName::Temporary => Flags::TEMPORARY,
        AttrName::Notindexed => Flags::NOT_INDEXED,
        AttrName::Sparse => Flags::SPARSE,
        AttrName::Ads => Flags::ADS,
        AttrName::Cloud => Flags::CLOUD,
    }
}

/// Own tag bits of a colour (the tags column of [`FilterContext::tags`]).
pub const fn tag_bit(c: TagColor) -> u8 {
    match c {
        TagColor::Red => 1,
        TagColor::Yellow => 2,
        TagColor::Green => 4,
        TagColor::Blue => 8,
    }
}

/// What an evaluation needs besides the store and the expression.
#[derive(Clone)]
pub struct FilterContext {
    /// unix seconds the ages are measured from
    pub now: i64,
    /// the class table (`:class:`)
    pub classes: Arc<ClassMap>,
    /// folder classes (a game install's files are 「游戏」 whatever their extension)
    pub folder_classes: Option<Arc<dyn FolderClasses>>,
    /// own tag bits per node ([`tag_bit`]); inherited downwards
    pub tags: Option<Arc<[u8]>>,
    /// the store's name index (None: a temporary one)
    pub names: Option<Arc<NameIndex>>,
}

impl FilterContext {
    /// A context at `now` with the built-in classes and nothing else.
    pub fn at(now: i64) -> FilterContext {
        FilterContext {
            now,
            classes: ClassMap::active(),
            folder_classes: None,
            tags: None,
            names: None,
        }
    }

    /// [`FilterContext::at`] the current time.
    pub fn current() -> FilterContext {
        FilterContext::at(unix_now())
    }
}

/// Seconds since the epoch.
pub fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// The outcome of one evaluation: per node of the view it ran on.
#[derive(Clone, Debug, Default)]
pub struct FilterResult {
    /// nodes evaluated (ids < n)
    pub n: usize,
    /// this file matches
    pub matched: Vec<bool>,
    /// matching files in the subtree (1/0 for a file)
    pub count: Vec<u32>,
    /// allocated bytes of the matching files in the subtree (hard-link duplicates add none)
    pub alloc: Vec<i64>,
    /// logical bytes of the matching files in the subtree
    pub size: Vec<i64>,
    /// a folder that matches a positive folder mask or a name condition (bold)
    pub folder_hit: Vec<bool>,
    /// folders of `folder_hit` in the subtree, the folder itself included; empty for SKF 1, which
    /// counts files only
    pub folders: Vec<u32>,
    /// a folder of `folder_hit` with nothing left out: every file in it matches, or it holds none
    /// (empty for SKF 1)
    whole: Vec<bool>,
    pub elapsed_s: f64,
}

impl FilterResult {
    /// (matching files, allocated bytes, logical bytes) below `node`.
    pub fn totals(&self, node: NodeId) -> (i64, i64, i64) {
        let i = node as usize;
        if i >= self.n {
            return (0, 0, 0);
        }
        (self.count[i] as i64, self.alloc[i], self.size[i])
    }

    /// Matching folders in `node` and below (0 for SKF 1).
    pub fn folder_total(&self, node: NodeId) -> i64 {
        self.folders.get(node as usize).copied().unwrap_or(0) as i64
    }

    /// What an export shows: the matching files, and the matching folders that hold none.
    pub fn export_mask(&self) -> std::borrow::Cow<'_, [bool]> {
        if self.folders.is_empty() {
            return self.matched.as_slice().into();
        }
        let mut mask = self.matched.clone();
        for (i, m) in mask.iter_mut().enumerate() {
            *m |= self.folder_hit[i] && self.count[i] == 0;
        }
        mask.into()
    }

    /// `node` is a matching folder and every file in it matches (an empty one too): the folder as
    /// a whole is the match.
    pub fn whole_folder(&self, node: NodeId) -> bool {
        self.whole.get(node as usize).copied().unwrap_or(false)
    }
}

/// Tree order for propagation: ids in an order where every parent comes before its children.
pub(crate) enum Order {
    /// id order works (every parent id is below its children's)
    Ids,
    /// by depth, ids ascending within a level
    Depth(Vec<NodeId>),
}

impl Order {
    pub(crate) fn of(nodes: &Nodes, n: usize) -> Order {
        let parent = &nodes.parents()[..n];
        let ordered = parent
            .par_iter()
            .enumerate()
            .skip(1)
            .all(|(i, &p)| (p as i64) < i as i64);
        if ordered {
            return Order::Ids;
        }
        let depth = &nodes.depths()[..n];
        let max = depth.iter().copied().max().unwrap_or(0) as usize;
        let mut start = vec![0usize; max + 2];
        for &d in depth {
            start[d as usize + 1] += 1;
        }
        for d in 1..start.len() {
            start[d] += start[d - 1];
        }
        let mut out = vec![0 as NodeId; n];
        for (i, &d) in depth.iter().enumerate() {
            out[start[d as usize]] = i as NodeId;
            start[d as usize] += 1;
        }
        Order::Depth(out)
    }

    /// Visit nodes parents first (node 0 and roots excluded where their parent is node 0 is not:
    /// every node with a parent ≥ 0).
    #[inline]
    pub(crate) fn down(&self, n: usize, mut f: impl FnMut(usize)) {
        match self {
            Order::Ids => (1..n).for_each(&mut f),
            Order::Depth(o) => o.iter().for_each(|&i| f(i as usize)),
        }
    }

    /// Visit nodes children first.
    #[inline]
    pub(crate) fn up(&self, n: usize, mut f: impl FnMut(usize)) {
        match self {
            Order::Ids => (1..n).rev().for_each(&mut f),
            Order::Depth(o) => o.iter().rev().for_each(|&i| f(i as usize)),
        }
    }
}

/// OR every node's value into its descendants (folder hits, inherited tags); roots do not inherit
/// from node 0.
fn down<T: Copy + std::ops::BitOrAssign>(order: &Order, parent: &[i32], values: &mut [T]) {
    let n = values.len();
    order.down(n, |i| {
        let p = parent[i];
        if p > 0 {
            let v = values[p as usize];
            values[i] |= v;
        }
    });
}

struct Eval<'a> {
    nodes: &'a Nodes,
    ctx: &'a FilterContext,
    n: usize,
    kind: &'a [u8],
    parent: &'a [i32],
    depth: &'a [u16],
    ext: &'a [u16],
    order: Order,
    index: Arc<NameIndex>,
    /// own tags and those of the folders above, when the tree asks for tags
    tags: Vec<u8>,
    /// what every file is, when the tree asks for classes
    inside: Option<Classes>,
    /// the class each folder gives the files in it, when the tree asks for classes
    folder_col: Option<Arc<Vec<u8>>>,
    /// looked at in the longer loops, and between the passes
    stop: Stop,
}

/// Nodes evaluated by one task.
const BLOCK: usize = 1 << 14;

/// One planned condition, evaluated per node.
enum Cond<'a> {
    Const(bool),
    All(Vec<Cond<'a>>),
    Any(Vec<Cond<'a>>),
    Not(Box<Cond<'a>>),
    Col(Vec<bool>),
    /// the column's value of the node's parent; and the scan roots whose parent, which is not in
    /// the scan, has it
    OfParent(Vec<bool>, Vec<usize>),
    /// `flags & mask == want`
    Flags {
        mask: u32,
        want: u32,
    },
    Reparse,
    Tag(u8),
    Num {
        field: NumField,
        lo: Option<i64>,
        hi: Option<i64>,
    },
    Time {
        col: &'a [u32],
        side: Side,
        at: i64,
    },
    NoTime(&'a [u32]),
}

/// The folders that match by themselves.
#[derive(Default)]
struct Hits {
    /// matches when anything in it does
    maybe: Option<Vec<bool>>,
    /// matches even with no file in it (`empty:`)
    sure: Option<Vec<bool>>,
}

impl Hits {
    fn add(&mut self, marks: &[bool], sure: bool) {
        let col = if sure {
            &mut self.sure
        } else {
            &mut self.maybe
        };
        match col {
            Some(c) => or_into(c, marks),
            None => *col = Some(marks.to_vec()),
        }
    }
}

/// A name condition on files that their extension answers.
fn by_extension(t: &Text) -> bool {
    t.own && !t.path && !t.case && t.kind == TextKind::Glob && glob_of_ext(&t.pattern).is_some()
}

/// Conditions that are looked up in a column made for them.
fn has_column(e: &Expr) -> bool {
    matches!(
        e,
        Expr::Text(_) | Expr::Class(_) | Expr::InFolder(_) | Expr::Child(_)
    )
}

#[inline]
fn is_leaf(kind: u8) -> bool {
    kind != Kind::Dir as u8
}

/// The last path component of a scan root's name (`D:\Photos` → `Photos`; `C:\`, `/` → "").
pub fn root_base_name(raw: &[u8]) -> &[u8] {
    let sep = |b: &u8| *b == b'/' || (cfg!(windows) && *b == b'\\');
    let mut end = raw.len();
    while end > 0 && sep(&raw[end - 1]) {
        end -= 1;
    }
    let trimmed = &raw[..end];
    let start = trimmed.iter().rposition(sep).map_or(0, |i| i + 1);
    let base = &trimmed[start..];
    // a drive ("C:") is no name
    if cfg!(windows) && start == 0 && base.len() == 2 && base[1] == b':' {
        return &[];
    }
    base
}

impl<'a> Eval<'a> {
    fn new(nodes: &'a Nodes, ctx: &'a FilterContext, expr: &Expr) -> Eval<'a> {
        let n = nodes.len();
        let order = Order::of(nodes, n);
        let tags = if expr.any(&|e| matches!(e, Expr::Tag(_))) {
            let mut bits = vec![0u8; n];
            if let Some(own) = &ctx.tags {
                let m = n.min(own.len());
                bits[..m].copy_from_slice(&own[..m]);
            }
            down(&order, nodes.parents(), &mut bits);
            bits
        } else {
            Vec::new()
        };
        let folder_col = match &ctx.folder_classes {
            Some(fc) if expr.any(&|e| matches!(e, Expr::Class(_))) => {
                fc.folders(nodes, &ctx.classes).map(|f| f.col)
            }
            _ => None,
        };
        let inside = expr.any(&|e| matches!(e, Expr::Class(_))).then(|| {
            let basis = Basis::new(ctx.classes.clone());
            basis.set_folder_classes(ctx.folder_classes.clone());
            basis.classes(nodes)
        });
        Eval {
            nodes,
            ctx,
            n,
            kind: nodes.kinds_raw(),
            parent: nodes.parents(),
            depth: nodes.depths(),
            ext: nodes.exts(),
            order,
            index: ctx
                .names
                .clone()
                .unwrap_or_else(|| Arc::new(NameIndex::new())),
            tags,
            inside,
            folder_col: folder_col.filter(|c| c.iter().any(|&v| v != 0)),
            stop: crate::aside::here(),
        }
    }

    // ------------------------------------------------------------- names and paths

    /// Items whose own name (or path) matches, OR-ed into `out`: files, and with `dirs` folders
    /// too. A scan root counts under its own name, not the path it is stored as; the folders above
    /// it never take part.
    fn text_into(&self, t: &Text, out: &mut [bool], dirs: bool) {
        if t.path {
            return self.path_into(&Matcher::new(t), out, dirs);
        }
        let plain = t.kind == TextKind::Glob && !t.case;
        if plain && glob_parts(&t.pattern) == [GlobPart::Any] {
            out.fill(true);
            return;
        }
        let matcher = Matcher::new(t);
        if plain && let Some(ext) = glob_of_ext(&t.pattern) {
            self.ext_fast(&[(ext, &matcher)], out, dirs);
        } else {
            let ids = if plain {
                self.index.match_glob(self.nodes, &t.pattern, self.n)
            } else {
                let key = format!("{t:?}");
                self.index
                    .search(self.nodes, &key, &|name| matcher.matches(name), self.n)
            };
            for id in ids {
                let i = id as usize;
                if self.kind[i] != Kind::Dir as u8 || (dirs && self.depth[i] >= 2) {
                    out[i] = true;
                }
            }
        }
        if dirs {
            for root in self.nodes.roots() {
                let r = root as usize;
                if r < self.n && self.kind[r] == Kind::Dir as u8 {
                    out[r] |= matcher.matches(root_base_name(self.nodes.name_bytes(root)));
                }
            }
        }
    }

    /// Any of `*.ext` patterns: files by extension id; other items and the dotfile `.ext` checked
    /// by name.
    fn ext_fast(&self, list: &[(&str, &Matcher)], out: &mut [bool], dirs: bool) {
        let table = self.nodes.ext_table();
        let mut wanted = vec![false; table.len().max(1)];
        for (i, e) in table.iter().enumerate() {
            wanted[i] = i > 0 && list.iter().any(|(ext, _)| &**e == *ext);
        }
        let named = |len: usize, name: &[u8]| {
            list.iter()
                .any(|(ext, m)| len == ext.len() + 1 && m.matches(name))
        };
        let name_len = self.nodes.name_lens();
        let (kind, exts, nodes, depth) = (self.kind, self.ext, self.nodes, self.depth);
        out.par_iter_mut()
            .enumerate()
            .with_min_len(1 << 14)
            .for_each(|(i, o)| {
                self.stop.check_at(i);
                let k = kind[i];
                if k == Kind::File as u8 {
                    let e = exts[i] as usize;
                    if wanted.get(e).copied().unwrap_or(false)
                        || (e == 0 && named(name_len[i] as usize, nodes.name_bytes(i as NodeId)))
                    {
                        *o = true;
                    }
                } else if (k != Kind::Dir as u8 || (dirs && depth[i] >= 2))
                    && list
                        .iter()
                        .any(|(_, m)| m.matches(nodes.name_bytes(i as NodeId)))
                {
                    *o = true;
                }
            });
    }

    /// Items whose full path matches. Rows of one folder are consecutive, so its path is built
    /// once and only the names change.
    fn path_into(&self, matcher: &Matcher, out: &mut [bool], dirs: bool) {
        const RUN: usize = 1 << 12;
        let (kind, parent, nodes) = (self.kind, self.parent, self.nodes);
        out.par_chunks_mut(RUN).enumerate().for_each(|(c, chunk)| {
            self.stop.check();
            let mut path: Vec<u8> = Vec::with_capacity(260);
            let (mut folder, mut base) = (-1i32, 0usize);
            for (k, o) in chunk.iter_mut().enumerate() {
                let i = c * RUN + k;
                let p = parent[i];
                if *o || p < 0 || (!dirs && kind[i] == Kind::Dir as u8) {
                    continue;
                }
                if p != folder {
                    path.clear();
                    if p > 0 {
                        path.extend_from_slice(&nodes.path_bytes(p as NodeId));
                        let sep = std::path::MAIN_SEPARATOR as u8;
                        if path.last() != Some(&sep) {
                            path.push(sep);
                        }
                    }
                    folder = p;
                    base = path.len();
                }
                path.truncate(base);
                path.extend_from_slice(nodes.name_bytes(i as NodeId));
                *o = matcher.matches(&path);
            }
        });
    }

    /// Folders with an entry whose name matches, OR-ed into `out`.
    fn child_into(&self, t: &Text, out: &mut [bool]) {
        let mut hit = vec![false; self.n];
        self.text_into(t, &mut hit, true);
        for (i, _) in hit.iter().enumerate().filter(|(_, h)| **h) {
            if self.parent[i] > 0 {
                out[self.parent[i] as usize] = true;
            }
        }
    }

    /// Files whose class is `class_id`: by extension (and size, for `ts`), under the folder
    /// classes.
    fn classes(&self, class_id: &str) -> Vec<bool> {
        if class_id.contains('/') {
            return self.inside_classes(&[class_id]);
        }
        let folder = self.folder_col.as_deref().map(Vec::as_slice);
        let map = &*self.ctx.classes;
        let table = self.nodes.ext_table();
        let idx = map.index_of(class_id);
        let other = map.other_index();
        let by_ext = match idx {
            Some(i) => map.ext_mask(i, &table),
            None => vec![false; table.len()],
        };
        let other_ext = map.ext_mask(other, &table);
        // size-split extensions: ext id -> (packet, is the class a recording's, is it a plain file's,
        // is "other" a plain file's)
        let splits: Vec<(u16, i64, bool, bool, bool)> = map
            .splits(&table)
            .into_iter()
            .map(|s| {
                let plain = idx.is_some_and(|i| s.rest.contains(&i))
                    || (class_id == OTHER && s.rest.is_empty());
                (
                    s.ext_id,
                    s.packet,
                    idx == Some(s.stream),
                    plain,
                    s.rest.is_empty(),
                )
            })
            .collect();
        let size = self.nodes.sizes();
        let (kind, ext) = (self.kind, self.ext);
        // files that are in another class than their extension
        let inside = self.inside.as_ref();
        let moved = |i: usize| inside.and_then(|c| c.moved(self.nodes, i as NodeId));
        let member = |i: usize, want_other: bool| -> bool {
            let e = ext[i];
            if let Some(c) = moved(i) {
                return if want_other {
                    c as usize == other
                } else {
                    idx == Some(c as usize)
                };
            }
            for &(id, packet, stream_cls, plain, other_plain) in &splits {
                if id == e {
                    let stream = looks_like_stream(size[i], packet);
                    return if want_other {
                        !stream && other_plain
                    } else if stream {
                        stream_cls
                    } else {
                        plain
                    };
                }
            }
            let m = if want_other { &other_ext } else { &by_ext };
            m.get(e as usize).copied().unwrap_or(false)
        };
        let mut out = vec![false; self.n];
        out.par_iter_mut()
            .enumerate()
            .with_min_len(1 << 14)
            .for_each(|(i, o)| {
                if !is_leaf(kind[i]) {
                    return;
                }
                let mut hit = member(i, false);
                if let (Some(col), Some(ci)) = (folder, idx) {
                    let v = col.get(i).copied().unwrap_or(0);
                    if v > 0 && v < FALLBACK_BASE {
                        hit = (v - 1) as usize == ci;
                    } else if v >= FALLBACK_BASE && member(i, true) {
                        hit = (v - FALLBACK_BASE) as usize == ci;
                    }
                }
                *o = hit;
            });
        out
    }

    /// Files of any of these classes inside a class (`code/rust`), in one pass.
    fn inside_classes(&self, ids: &[&str]) -> Vec<bool> {
        let mut out = vec![false; self.n];
        let Some(classes) = &self.inside else {
            return out;
        };
        let mut wanted = vec![false; classes.kinds.tree.details()];
        for id in ids {
            let of = classes.kinds.tree.details_of(id);
            wanted.iter_mut().zip(of).for_each(|(w, o)| *w |= o);
        }
        if !wanted.contains(&true) {
            return out;
        }
        let nodes = self.nodes;
        out.par_iter_mut()
            .enumerate()
            .with_min_len(1 << 14)
            .for_each(|(i, o)| {
                self.stop.check_at(i);
                if is_leaf(self.kind[i]) {
                    let d = classes.detail_of(nodes, i as NodeId);
                    *o = wanted.get(d as usize).copied().unwrap_or(false);
                }
            });
        out
    }

    // ------------------------------------------------------------- planning

    /// The members of an "or" that have columns, as one column. `files`: read for files (else for
    /// folders). `hits` collects the folders that match by themselves, for conditions that count
    /// for a match (not negated); `sure` for conditions that are enough alone.
    fn column(&self, list: &[&Expr], files: bool, hits: Option<(&mut Hits, bool)>) -> Vec<bool> {
        let mut out = vec![false; self.n];
        // marks on folders (and files) that everything below takes over
        let mut lift: Option<Vec<bool>> = None;
        // extensions of files: one pass for all of them
        let exts: Vec<(&str, Matcher)> = list
            .iter()
            .filter_map(|e| match e {
                Expr::Text(t) if files && by_extension(t) => {
                    glob_of_ext(&t.pattern).map(|ext| (ext, Matcher::new(t)))
                }
                _ => None,
            })
            .collect();
        if !exts.is_empty() {
            let exts: Vec<(&str, &Matcher)> = exts.iter().map(|(e, m)| (*e, m)).collect();
            self.ext_fast(&exts, &mut out, false);
        }
        // classes inside a class: one pass for all of them too
        let inside = |e: &&&Expr| matches!(e, Expr::Class(c) if files && c.contains('/'));
        let classes: Vec<&str> = (list.iter().filter(inside))
            .filter_map(|e| match e {
                Expr::Class(c) => Some(c.as_str()),
                _ => None,
            })
            .collect();
        if !classes.is_empty() {
            or_into(&mut out, &self.inside_classes(&classes));
        }
        for e in list.iter().filter(|e| !inside(e)) {
            match e {
                Expr::Text(t) if files && by_extension(t) => {}
                Expr::Text(t) if files && !t.own => {
                    self.text_into(t, lift.get_or_insert_with(|| vec![false; self.n]), true);
                }
                Expr::Text(t) => self.text_into(t, &mut out, !files),
                Expr::Class(c) if files => or_into(&mut out, &self.classes(c)),
                Expr::Child(t) if !files => self.child_into(t, &mut out),
                _ => {}
            }
        }
        let (mut hits, sure) = match hits {
            Some((h, s)) => (Some(h), s),
            None => (None, false),
        };
        if let (Some(h), Some(marks)) = (hits.as_deref_mut(), &lift) {
            let kind = self.kind;
            let mut dirs = marks.clone();
            dirs.par_iter_mut()
                .enumerate()
                .with_min_len(1 << 14)
                .for_each(|(i, d)| *d &= kind[i] == Kind::Dir as u8);
            h.add(&dirs, false);
        }
        for e in list {
            let Expr::InFolder(inner) = e else {
                continue;
            };
            let mut folders = self.folders(inner);
            if files && let Some(h) = hits.as_deref_mut() {
                h.add(&folders, sure);
            }
            let inside = self.roots_inside(inner);
            for &r in &inside {
                folders[r] = true;
            }
            if !files {
                // a folder is in the folders above it, not in itself
                down(&self.order, self.parent, &mut folders);
                let parent = self.parent;
                out.par_iter_mut()
                    .enumerate()
                    .with_min_len(1 << 14)
                    .for_each(|(i, o)| *o |= parent[i] > 0 && folders[parent[i] as usize]);
                inside.iter().for_each(|&r| out[r] = true);
                continue;
            }
            match &mut lift {
                Some(l) => or_into(l, &folders),
                None => lift = Some(folders),
            }
        }
        self.stop.check();
        if let Some(mut l) = lift {
            down(&self.order, self.parent, &mut l);
            if list.len() == 1 {
                return l;
            }
            or_into(&mut out, &l);
        }
        out
    }

    /// The folders (scan roots included) `expr` holds for.
    fn folders(&self, expr: &Expr) -> Vec<bool> {
        let cond = self.plan(expr, false, None);
        let kind = self.kind;
        let mut out = vec![false; self.n];
        out.par_iter_mut()
            .enumerate()
            .skip(1)
            .with_min_len(1 << 14)
            .for_each(|(i, o)| {
                self.stop.check_at(i);
                *o = kind[i] == Kind::Dir as u8 && self.holds(&cond, i, false);
            });
        out
    }

    /// The scan roots in the one folder `expr` gives the full path of (`ancestor:`), where that
    /// folder is above them and so not in the scan.
    fn roots_inside(&self, expr: &Expr) -> Vec<usize> {
        match expr {
            Expr::Text(t) if t.path && t.is_exact() => {
                let m = Matcher::new(t);
                self.roots_where(|root| paths_above(root).any(|p| m.matches(p)))
            }
            _ => Vec::new(),
        }
    }

    /// The scan roots whose stored path meets `want`.
    fn roots_where(&self, want: impl Fn(&[u8]) -> bool) -> Vec<usize> {
        (self.nodes.roots())
            .filter(|&r| (r as usize) < self.n && want(self.nodes.name_bytes(r)))
            .map(|r| r as usize)
            .collect()
    }

    fn plan(&self, expr: &Expr, files: bool, mut hits: Option<(&mut Hits, bool)>) -> Cond<'a> {
        let not = |c: Cond<'a>| match c {
            Cond::Const(b) => Cond::Const(!b),
            c => Cond::Not(Box::new(c)),
        };
        match expr {
            Expr::All => Cond::Const(true),
            Expr::None => Cond::Const(false),
            Expr::And(list) => {
                let (mut mask, mut want) = (0u32, 0u32);
                let mut clash = false;
                let mut without: Vec<&Expr> = Vec::new();
                let mut out = Vec::new();
                for e in list {
                    let (flag, on) = match e {
                        Expr::Attr(a) => (attr_flag(*a).bits(), true),
                        Expr::Not(x) => match &**x {
                            Expr::Attr(a) => (attr_flag(*a).bits(), false),
                            x if has_column(x) => {
                                without.push(x);
                                continue;
                            }
                            _ => (0, false),
                        },
                        _ => (0, false),
                    };
                    if flag != 0 {
                        let bit = if on { flag } else { 0 };
                        clash |= mask & flag != 0 && want & flag != bit;
                        mask |= flag;
                        want |= bit;
                    } else {
                        let h = hits.as_mut().map(|(h, _)| (&mut **h, false));
                        out.push(self.plan(e, files, h));
                    }
                }
                if !without.is_empty() {
                    out.push(not(Cond::Col(self.column(&without, files, None))));
                }
                if mask != 0 {
                    out.push(Cond::Flags { mask, want });
                }
                if clash {
                    out.push(Cond::Const(false));
                }
                Cond::All(out)
            }
            Expr::Or(list) => {
                let (cols, rest): (Vec<&Expr>, Vec<&Expr>) =
                    list.iter().partition(|e| has_column(e));
                let mut out = Vec::new();
                if !cols.is_empty() {
                    let h = hits.as_mut().map(|(h, s)| (&mut **h, *s));
                    out.push(Cond::Col(self.column(&cols, files, h)));
                }
                for e in rest {
                    let h = hits.as_mut().map(|(h, s)| (&mut **h, *s));
                    out.push(self.plan(e, files, h));
                }
                Cond::Any(out)
            }
            Expr::Not(e) => not(self.plan(e, files, None)),
            Expr::Text(_) | Expr::Class(_) | Expr::InFolder(_) | Expr::Child(_) => {
                Cond::Col(self.column(&[expr], files, hits))
            }
            Expr::Tag(c) => Cond::Tag(tag_bit(*c)),
            Expr::Attr(a) => {
                let f = attr_flag(*a).bits();
                Cond::Flags { mask: f, want: f }
            }
            Expr::Reparse => Cond::Reparse,
            &Expr::Num { field, lo, hi } => Cond::Num { field, lo, hi },
            &Expr::Time { field, side, at } => Cond::Time {
                col: self.times(field),
                side,
                at: resolve(at, self.ctx.now),
            },
            &Expr::NoTime(field) => Cond::NoTime(self.times(field)),
            Expr::Parent(path) => {
                let mut dirs = vec![false; self.n];
                let folder = Matcher::folder(path);
                self.path_into(&folder, &mut dirs, true);
                let roots =
                    self.roots_where(|r| paths_above(r).last().is_some_and(|p| folder.matches(p)));
                Cond::OfParent(dirs, roots)
            }
        }
    }

    fn times(&self, field: AgeField) -> &'a [u32] {
        match field {
            AgeField::Modify => self.nodes.mtimes(),
            AgeField::Create => self.nodes.ctimes(),
            AgeField::Access => self.nodes.atimes(),
        }
    }

    // ------------------------------------------------------------- per node

    /// Drop the files `from..` of `out` that `cond` does not hold for: condition by condition,
    /// each one tight loop over its column.
    fn narrow(&self, cond: &Cond, from: usize, out: &mut [bool]) {
        let range = from..from + out.len();
        match cond {
            Cond::Const(true) => {}
            Cond::Const(false) => out.fill(false),
            Cond::All(l) => l.iter().for_each(|c| self.narrow(c, from, out)),
            Cond::Any(l) if l.len() == 1 => self.narrow(&l[0], from, out),
            Cond::Col(v) => out.iter_mut().zip(&v[range]).for_each(|(o, &v)| *o &= v),
            Cond::Not(c) if matches!(&**c, Cond::Col(_)) => {
                if let Cond::Col(v) = &**c {
                    out.iter_mut().zip(&v[range]).for_each(|(o, &v)| *o &= !v);
                }
            }
            Cond::Flags { mask, want } => {
                let flags = &self.nodes.flags_col()[range];
                for (o, f) in out.iter_mut().zip(flags) {
                    *o &= f.load(Relaxed) & mask == *want;
                }
            }
            Cond::Tag(bit) => {
                let tags = &self.tags[range];
                out.iter_mut()
                    .zip(tags)
                    .for_each(|(o, t)| *o &= t & bit != 0);
            }
            Cond::Num {
                field: field @ (NumField::Size | NumField::Disk),
                lo,
                hi,
            } => {
                let col = match field {
                    NumField::Size => self.nodes.sizes(),
                    _ => self.nodes.allocs(),
                };
                let (lo, hi) = (lo.unwrap_or(i64::MIN), hi.unwrap_or(i64::MAX));
                for (o, &v) in out.iter_mut().zip(&col[range]) {
                    *o &= v >= lo && v <= hi;
                }
            }
            Cond::Time { col, side, at } => {
                let since = *side == Side::From;
                for (o, &t) in out.iter_mut().zip(&col[range]) {
                    *o &= t != 0 && (i64::from(t) >= *at) == since;
                }
            }
            cond => {
                for (k, o) in out.iter_mut().enumerate() {
                    *o = *o && self.holds(cond, from + k, true);
                }
            }
        }
    }

    fn holds(&self, cond: &Cond, i: usize, file: bool) -> bool {
        match cond {
            Cond::Const(b) => *b,
            Cond::All(l) => l.iter().all(|c| self.holds(c, i, file)),
            Cond::Any(l) => l.iter().any(|c| self.holds(c, i, file)),
            Cond::Not(c) => !self.holds(c, i, file),
            Cond::Col(v) => v[i],
            Cond::OfParent(v, roots) => match self.parent[i] {
                p if p > 0 => v[p as usize],
                _ => roots.contains(&i),
            },
            Cond::Flags { mask, want } => self.nodes.flags_raw(i as NodeId) & mask == *want,
            Cond::Reparse => {
                self.kind[i] == Kind::Link as u8
                    || self.nodes.flags_raw(i as NodeId) & Flags::REPARSE.bits() != 0
            }
            Cond::Tag(bit) => self.tags[i] & bit != 0,
            Cond::Num { field, lo, hi } => self
                .number(*field, i, file)
                .is_some_and(|v| lo.is_none_or(|lo| v >= lo) && hi.is_none_or(|hi| v <= hi)),
            Cond::Time { col, side, at } => {
                let t = col[i] as i64;
                t != 0
                    && match side {
                        Side::From => t >= *at,
                        Side::Before => t < *at,
                    }
            }
            Cond::NoTime(col) => col[i] == 0,
        }
    }

    /// An item's number; None when it has none or it is not known.
    #[inline]
    fn number(&self, field: NumField, i: usize, file: bool) -> Option<i64> {
        let id = i as NodeId;
        match field {
            NumField::Size if file => Some(self.nodes.size(id)),
            NumField::Disk if file => Some(self.nodes.alloc(id)),
            NumField::Size => Some(self.nodes.tot_size(id)),
            NumField::Disk => Some(self.nodes.tot_alloc(id)),
            NumField::Len => {
                let raw = self.nodes.name_bytes(id);
                Some(utf16_len(if self.depth[i] == 1 {
                    root_base_name(raw)
                } else {
                    raw
                }))
            }
            NumField::Depth => {
                let mut top = i;
                while self.parent[top] > 0 {
                    top = self.parent[top] as usize;
                }
                let above = folders_above(self.nodes.name_bytes(top as NodeId));
                Some(above + self.depth[i] as i64 - self.depth[top] as i64)
            }
            NumField::Children | NumField::ChildFiles | NumField::ChildFolders => {
                // what a folder holds is not known before it was listed, or when it could not be
                let unread = Flags::PENDING | Flags::ACCESS_DENIED | Flags::ERROR | Flags::MOUNT;
                if file || self.nodes.flags(id).intersects(unread) {
                    return None;
                }
                let want = |k: u8| match field {
                    NumField::ChildFiles => is_leaf(k),
                    NumField::ChildFolders => !is_leaf(k),
                    _ => true,
                };
                let there = |c: &NodeId| self.parent[*c as usize] == i as i32;
                Some(
                    self.nodes
                        .children(id)
                        .filter(|c| (*c as usize) < self.n && there(c))
                        .filter(|&c| want(self.kind[c as usize]))
                        .count() as i64,
                )
            }
        }
    }
}

/// UTF-16 units of a stored name.
fn utf16_len(name: &[u8]) -> i64 {
    name.iter()
        .map(|&b| i64::from(!(0x80..0xc0).contains(&b)) + i64::from(b >= 0xf0))
        .sum()
}

/// Folders above a scan root, the drive included (`C:\` → 0, `C:\a\b` → 2).
fn folders_above(root: &[u8]) -> i64 {
    let sep = |b: &u8| *b == b'/' || (cfg!(windows) && *b == b'\\');
    let share = root.len() > 2 && sep(&root[0]) && sep(&root[1]);
    let parts = root.split(sep).filter(|p| !p.is_empty()).count() as i64;
    // the drive, or the server and share of a network path, are the top; `/` has no name
    let top = if share { 2 } else { i64::from(cfg!(windows)) };
    (parts - top).max(0)
}

/// The paths of the folders a scan root is in, as stored, from the top (`C:\a\b` → `C:\`, `C:\a`).
fn paths_above(root: &[u8]) -> impl Iterator<Item = &[u8]> {
    let sep = |b: u8| b == b'/' || (cfg!(windows) && b == b'\\');
    let end = root.iter().rposition(|&b| !sep(b)).map_or(0, |i| i + 1);
    let share = root.len() > 2 && sep(root[0]) && sep(root[1]);
    let from = if share { 2 } else { 0 };
    (from..end).filter(move |&i| sep(root[i])).map(move |i| {
        // a drive and `/` keep their separator
        let top = i == 0 || (cfg!(windows) && i == 2 && root[1] == b':');
        &root[..i + usize::from(top)]
    })
}

fn or_into(a: &mut [bool], b: &[bool]) {
    a.par_iter_mut()
        .zip(b.par_iter())
        .with_min_len(1 << 14)
        .for_each(|(x, &y)| *x |= y);
}

/// Evaluate an SKF 1 normal form over `nodes`; an empty one matches every file.
pub fn evaluate(nodes: &Nodes, nf: &FilterNormal, ctx: &FilterContext) -> FilterResult {
    evaluate_query(nodes, &Query::from_normal(nf), ctx)
}

/// The number of matching files below each node (1 for a file), their allocated and their logical
/// bytes.
fn sums(
    nodes: &Nodes,
    order: &Order,
    matched: &[bool],
    stop: &Stop,
) -> (Vec<u32>, Vec<i64>, Vec<i64>) {
    let n = matched.len();
    let mut count = vec![0u32; n];
    let mut alloc = vec![0i64; n];
    let mut size = vec![0i64; n];
    let flags = nodes.flags_col();
    let (a_col, s_col) = (nodes.allocs(), nodes.sizes());
    let dup = Flags::HARDLINK_DUP.bits();
    count
        .par_iter_mut()
        .zip(alloc.par_iter_mut())
        .zip(size.par_iter_mut())
        .enumerate()
        .with_min_len(1 << 14)
        .for_each(|(i, ((c, a), s))| {
            if matched[i] {
                *c = 1;
                if flags[i].load(Relaxed) & dup == 0 {
                    *a = a_col[i];
                    *s = s_col[i];
                }
            }
        });
    // add every node's values into its ancestors, children first
    stop.check();
    let parent = nodes.parents();
    order.up(n, |i| {
        if count[i] == 0 {
            return;
        }
        let p = parent[i];
        if p >= 0 {
            let p = p as usize;
            count[p] += count[i];
            alloc[p] += alloc[i];
            size[p] += size[i];
        }
    });
    stop.check();
    (count, alloc, size)
}

/// What a filter would give that matches just these files (one per node).
pub fn of_files(nodes: &Nodes, matched: Vec<bool>) -> FilterResult {
    let t0 = Instant::now();
    let n = matched.len();
    let order = Order::of(nodes, n);
    let (count, alloc, size) = sums(nodes, &order, &matched, &crate::aside::here());
    FilterResult {
        n,
        matched,
        count,
        alloc,
        size,
        folder_hit: vec![false; n],
        folders: Vec::new(),
        whole: Vec::new(),
        elapsed_s: t0.elapsed().as_secs_f64(),
    }
}

/// Evaluate a filter over `nodes`; an empty one matches every file.
pub fn evaluate_query(nodes: &Nodes, query: &Query, ctx: &FilterContext) -> FilterResult {
    let t0 = Instant::now();
    let ev = Eval::new(nodes, ctx, &query.expr);
    let mut hits = Hits::default();
    let cond = ev.plan(&query.expr, true, Some((&mut hits, true)));
    let mut matched = vec![false; ev.n];
    matched
        .par_chunks_mut(BLOCK)
        .enumerate()
        .for_each(|(b, out)| {
            ev.stop.check();
            let from = b * BLOCK;
            let gone = Flags::GONE.bits();
            let kinds = &ev.kind[from..];
            let flags = &nodes.flags_col()[from..];
            for ((o, &k), f) in out.iter_mut().zip(kinds).zip(flags) {
                *o = is_leaf(k) && f.load(Relaxed) & gone == 0;
            }
            ev.narrow(&cond, from, out);
        });
    drop(cond);
    ev.stop.check();
    let n = ev.n;
    let (count, alloc, size) = sums(nodes, &ev.order, &matched, &ev.stop);
    let flags = nodes.flags_col();
    let parent = ev.parent;
    let Hits { maybe, sure } = hits;
    let mut folder_hit = maybe.unwrap_or_else(|| vec![false; n]);
    let (mut folders, mut whole) = (Vec::new(), Vec::new());
    if query.syntax == FilterSyntax::Skf {
        // its folder masks are bold wherever they match
        if let Some(sure) = &sure {
            or_into(&mut folder_hit, sure);
        }
    } else {
        folder_hit
            .par_iter_mut()
            .zip(count.par_iter())
            .with_min_len(1 << 14)
            .for_each(|(h, &c)| *h &= c > 0);
        if let Some(sure) = &sure {
            or_into(&mut folder_hit, sure);
        }
        folders = vec![0; n];
        whole = vec![false; n];
        if folder_hit.par_iter().any(|&h| h) {
            // `whole` is first: holds an item that does not match
            folders
                .par_iter_mut()
                .zip(whole.par_iter_mut())
                .enumerate()
                .with_min_len(1 << 14)
                .for_each(|(i, (f, w))| {
                    *f = u32::from(folder_hit[i]);
                    *w = is_leaf(ev.kind[i])
                        && !matched[i]
                        && flags[i].load(Relaxed) & Flags::GONE.bits() == 0;
                });
            ev.order.up(n, |i| {
                if parent[i] >= 0 {
                    let p = parent[i] as usize;
                    folders[p] += folders[i];
                    whole[p] |= whole[i];
                }
            });
            whole
                .par_iter_mut()
                .zip(folder_hit.par_iter())
                .with_min_len(1 << 14)
                .for_each(|(w, &hit)| *w = hit && !*w);
        }
    }
    FilterResult {
        n,
        matched,
        count,
        alloc,
        size,
        folder_hit,
        folders,
        whole,
        elapsed_s: t0.elapsed().as_secs_f64(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_names() {
        assert_eq!(root_base_name(b"/data/Scan Root"), b"Scan Root");
        assert_eq!(root_base_name(b"/"), b"");
        #[cfg(windows)]
        {
            assert_eq!(root_base_name(b"C:\\"), b"");
            assert_eq!(root_base_name(b"D:\\Photos\\"), b"Photos");
        }
    }

    #[test]
    fn depth_of_roots() {
        assert_eq!(folders_above(b"/"), 0);
        #[cfg(not(windows))]
        assert_eq!(folders_above(b"/home/lenny"), 2);
        #[cfg(windows)]
        {
            assert_eq!(folders_above(b"C:\\"), 0);
            assert_eq!(folders_above(b"C:\\Users\\lenny"), 2);
            assert_eq!(folders_above(b"\\\\nas\\media\\films"), 1);
        }
        assert_eq!(utf16_len("aé中😀".as_bytes()), 5);
    }
}
