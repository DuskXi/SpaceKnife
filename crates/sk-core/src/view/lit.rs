//! Which blocks of the picture on the screen are what somebody points at elsewhere (a row of a
//! plugin's chart, docs/plugins.md, section 5.6). Only blocks that are drawn: what is too small for
//! one, or deeper than the picture goes, is a part of the nearest folder that has one.

use std::cell::LazyCell;
use std::collections::{HashMap, HashSet};

use sk_store::{NodeId, Nodes};

use crate::filter::FilterResult;
use crate::layout::DrawList;
use crate::layout::rows::kind;

/// As good as all of a block.
const WHOLE: f64 = 0.995;
/// Less of a block than this isn't worth a mark: there would be one on every block.
const LEAST: f64 = 0.02;
/// Blocks at most, the largest: each is drawn, and in a picture of thousands no more are told apart.
const MOST: usize = 500;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Lit {
    /// keys of the blocks that are it
    pub nodes: Vec<u32>,
    /// it is a part of these
    pub inside: Vec<Inside>,
    /// so many of what was asked for are elsewhere in the scan: the picture shows another folder
    pub outside: usize,
    /// and so many are not in the scan
    pub missing: usize,
    /// allocated bytes of all of it, and of what is in the blocks above
    pub total: i64,
    pub seen: i64,
    /// and of what is in folders that the picture leaves out ([`Picture::taken`])
    pub hidden: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Inside {
    /// the block's key: a file or folder, or some that share a block («+152 items»)
    pub key: u32,
    /// of its size, 0 to 1
    pub part: f64,
    /// the one file or folder that it is
    pub only: Option<NodeId>,
    /// how many levels below the picture's folder it is (the deepest of several); 0: not said
    pub level: u32,
}

/// The picture: its rows, and the folder it shows.
#[derive(Clone, Copy)]
pub struct Picture<'a> {
    pub draw: &'a DrawList,
    pub root: NodeId,
    /// what it leaves out: the hidden folders, and the recycle bins while they aren't shown
    /// ([`super::state::Frame::taken`]). The blocks around them are drawn without them, so what is
    /// in there is no part of these.
    pub taken: &'a [NodeId],
}

/// What is left out of the picture, as the folders around it see it.
struct Taken<'a> {
    nodes: &'a Nodes,
    of: &'a [NodeId],
    /// files and allocated bytes of theirs in a folder; in 0: all
    around: HashMap<NodeId, (i64, i64)>,
}

/// For every folder around these, and for 0: the sum of what they are worth.
fn around<const N: usize>(
    nodes: &Nodes,
    of: &[NodeId],
    worth: impl Fn(NodeId) -> [i64; N],
) -> HashMap<NodeId, [i64; N]> {
    let mut out: HashMap<NodeId, [i64; N]> = HashMap::new();
    for &h in of.iter().filter(|h| (**h as usize) < nodes.len()) {
        let add = worth(h);
        for a in nodes.ancestors(h).chain([0]) {
            let e = out.entry(a).or_insert([0; N]);
            e.iter_mut().zip(add).for_each(|(e, x)| *e += x);
        }
    }
    out
}

impl<'a> Taken<'a> {
    fn new(p: Picture<'a>, nodes: &'a Nodes) -> Taken<'a> {
        let worth = |h| [nodes.tot_files(h) as i64, nodes.tot_alloc(h)];
        let around = around(nodes, p.taken, worth);
        Taken {
            nodes,
            of: p.taken,
            around: around.into_iter().map(|(n, [f, b])| (n, (f, b))).collect(),
        }
    }

    /// It is one of them, or in one.
    fn holds(&self, n: NodeId) -> bool {
        let is = |n: NodeId| self.of.binary_search(&n).is_ok();
        !self.of.is_empty() && (is(n) || self.nodes.ancestors(n).any(is))
    }

    /// Files and bytes of theirs in a folder.
    fn within(&self, n: NodeId) -> (i64, i64) {
        self.around.get(&n).copied().unwrap_or_default()
    }
}

fn share(of: i64, all: i64) -> f64 {
    if all > 0 {
        (of as f64 / all as f64).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

impl Picture<'_> {
    /// The rows that are a file or a folder of their own: whether what is in it is drawn as well.
    fn blocks(&self) -> HashMap<NodeId, bool> {
        let rows = self.draw.node.iter().zip(&self.draw.kind);
        let real = rows.filter(|(n, k)| **n > 0 && **k <= kind::PENDING);
        real.map(|(n, k)| (*n as NodeId, *k == kind::FOLDER))
            .collect()
    }

    /// The blocks that several share: key, the folder they are in, size.
    fn shared(&self) -> impl Iterator<Item = (u32, NodeId, i64)> + '_ {
        let d = self.draw;
        let rows = (0..d.kind.len()).filter(|i| matches!(d.kind[*i], kind::SMALL | kind::MORE));
        rows.map(|i| (d.key[i], d.node[i].max(0) as NodeId, d.size[i]))
    }
}

/// The highest of these: what lies in another one of them counts with that.
pub fn outermost(nodes: &Nodes, of: impl IntoIterator<Item = NodeId>) -> Vec<NodeId> {
    let all: HashSet<NodeId> = of.into_iter().collect();
    let mut out: Vec<NodeId> = all
        .iter()
        .copied()
        .filter(|n| !nodes.ancestors(*n).any(|a| all.contains(&a)))
        .collect();
    out.sort_unstable();
    out
}

/// The largest blocks, in the order of their keys.
fn largest<T>(list: Vec<(i64, T)>, key: impl Fn(&T) -> u32) -> Vec<T> {
    let mut list = list;
    if list.len() > MOST {
        list.sort_by_key(|x| std::cmp::Reverse(x.0));
        list.truncate(MOST);
    }
    let mut out: Vec<T> = list.into_iter().map(|x| x.1).collect();
    out.sort_unstable_by_key(key);
    out
}

/// Of these files and folders (None: there is no such path). What has no block of its own is in the
/// one that it shares with others, or else in the nearest folder that has one.
pub fn of_nodes(p: Picture<'_>, nodes: &Nodes, wanted: &[Option<NodeId>]) -> Lit {
    let drawn = p.blocks();
    let shared = LazyCell::new(|| {
        let mut of: HashMap<NodeId, (u32, i64)> = HashMap::new();
        for (key, _, size) in p.shared() {
            for m in p.draw.members.get(&key).into_iter().flatten() {
                of.insert(*m, (key, size));
            }
        }
        of
    });
    let mut out = Lit::default();
    let there = |n: &NodeId| (*n as usize) < nodes.len();
    out.missing = wanted
        .iter()
        .filter(|n| !n.is_some_and(|n| there(&n)))
        .count();
    let top = u32::from(nodes.depth(p.root));
    let mut whole = Vec::new();
    let mut inside: HashMap<u32, (i64, i64, Option<NodeId>, u32)> = HashMap::new();
    let taken = Taken::new(p, nodes);
    // (as the blocks are drawn: without what is left out)
    let drawn_size = |n: NodeId| nodes.effective_size(n).1 - taken.within(n).1;
    for n in outermost(nodes, wanted.iter().flatten().copied().filter(there)) {
        let all = nodes.effective_size(n).1;
        out.total += all;
        let size = drawn_size(n);
        if taken.holds(n) || (size <= 0 && size < all) {
            out.hidden += all;
            continue;
        }
        out.hidden += all - size;
        let mut found = None;
        for a in std::iter::once(n).chain(nodes.ancestors(n)) {
            found = if drawn.contains_key(&a) || a == p.root {
                Some((a, drawn_size(a), a == n))
            } else {
                shared.get(&a).map(|(key, all)| (*key, *all, false))
            };
            if found.is_some() {
                break;
            }
        }
        // (the picture of a scan of several places: above all of them)
        let whole_scan = || (0, nodes.tot_alloc(0) - taken.within(0).1, false);
        let found = found.or((p.root == 0).then(whole_scan));
        match found {
            Some((key, _, true)) => whole.push((size, key)),
            Some((key, all, false)) => {
                let level = u32::from(nodes.depth(n)).saturating_sub(top);
                let e = inside.entry(key).or_insert((0, all, Some(n), 0));
                e.0 += size;
                e.2 = e.2.filter(|x| *x == n);
                e.3 = e.3.max(level);
            }
            None => {
                out.outside += 1;
                continue;
            }
        }
        out.seen += size;
    }
    out.nodes = largest(whole, |k| *k);
    let inside = inside.into_iter().map(|(key, (size, all, only, level))| {
        let part = share(size, all);
        let i = Inside {
            key,
            part,
            only,
            level,
        };
        (size, i)
    });
    out.inside = largest(inside.collect(), |i| i.key);
    out
}

/// Of what a filter matches, in the whole scan or in these folders (`outermost`).
pub fn of_filter(
    p: Picture<'_>,
    nodes: &Nodes,
    r: &FilterResult,
    within: Option<&[NodeId]>,
) -> Lit {
    let mut out = Lit::default();
    // folders that hold some of the scope: what matches in that
    let mut above: HashMap<NodeId, (i64, i64)> = HashMap::new();
    let scope: Option<HashSet<NodeId>> = within.map(|w| w.iter().copied().collect());
    // what matches in what the picture leaves out is no part of the blocks around that
    let taken = Taken::new(p, nodes);
    let left_out = around(nodes, p.taken, |h| {
        let (count, alloc, _) = r.totals(h);
        [count, alloc]
    });
    let left_out = |n: NodeId| left_out.get(&n).copied().unwrap_or([0, 0]);
    for n in within.unwrap_or(&[0]) {
        let (count, alloc, _) = r.totals(*n);
        out.total += alloc;
        let [c, b] = if taken.holds(*n) {
            [count, alloc]
        } else {
            left_out(*n)
        };
        out.hidden += b;
        for a in nodes.ancestors(*n) {
            let e = above.entry(a).or_default();
            *e = (e.0 + count - c, e.1 + alloc - b);
        }
    }
    let in_scope = |n: NodeId| {
        let Some(s) = &scope else { return true };
        s.contains(&n) || nodes.ancestors(n).any(|a| s.contains(&a))
    };
    // (files, bytes) that match in it; `all`: the whole of it is in the scope
    let matching = |n: NodeId, all: bool| {
        if (n as usize) >= r.n {
            return (0, 0);
        }
        if all {
            let ((count, alloc, _), [c, b]) = (r.totals(n), left_out(n));
            (count - c, alloc - b)
        } else {
            above.get(&n).copied().unwrap_or_default()
        }
    };
    let (mut whole, mut inside) = (Vec::new(), Vec::new());
    let mut open_ones = HashSet::new();
    let mut put = |key: u32, part: f64, bytes: i64| {
        if part >= WHOLE {
            whole.push((bytes, key));
        } else if part >= LEAST {
            let i = Inside {
                key,
                part,
                only: None,
                level: 0,
            };
            inside.push((bytes, i));
        } else {
            return;
        }
        out.seen += bytes;
    };
    let part_of = |count, files, bytes, size| match size {
        0 => share(count, files),
        size => share(bytes, size),
    };
    for (n, open) in p.blocks() {
        if (n as usize) >= r.n || (n as usize) >= nodes.len() {
            continue;
        }
        let all = in_scope(n);
        let (count, bytes) = matching(n, all);
        if !nodes.is_dir(n) {
            if all && r.matched[n as usize] {
                put(n, 1.0, bytes);
            }
            continue;
        }
        let not_here = taken.within(n);
        let files = nodes.tot_files(n) as i64 - not_here.0;
        let is_it = all && r.whole_folder(n) || count > 0 && count == files;
        if open {
            // what is in it is drawn, and seen to by itself, unless all of it is meant
            if is_it {
                open_ones.insert(n);
            }
            continue;
        }
        let part = part_of(count, files, bytes, nodes.tot_alloc(n) - not_here.1);
        put(n, if is_it { 1.0 } else { part }, bytes);
    }
    for (key, folder, size) in p.shared() {
        let all = in_scope(folder);
        let (mut count, mut bytes, mut files) = (0, 0, 0);
        for m in p.draw.members.get(&key).into_iter().flatten() {
            let all = all || scope.as_ref().is_some_and(|s| s.contains(m));
            let (c, b) = matching(*m, all);
            (count, bytes) = (count + c, bytes + b);
            files += if nodes.is_dir(*m) {
                nodes.tot_files(*m) as i64 - taken.within(*m).0
            } else {
                1
            };
        }
        let is_it = count > 0 && count == files;
        let part = part_of(count, files, bytes, size);
        put(key, if is_it { 1.0 } else { part }, bytes);
    }
    // a folder that is meant as a whole stands for what is in it
    let under = |n: NodeId| nodes.ancestors(n).any(|a| open_ones.contains(&a));
    let shares: HashMap<u32, NodeId> = p.shared().map(|(k, f, _)| (k, f)).collect();
    whole.retain(|(_, key)| match shares.get(key) {
        Some(f) => !open_ones.contains(f) && !under(*f),
        None => !under(*key),
    });
    let tops = open_ones.iter().filter(|n| !under(**n));
    whole.extend(tops.map(|n| (nodes.tot_alloc(*n), *n)));
    out.nodes = largest(whole, |k| *k);
    out.inside = largest(inside, |i| i.key);
    out
}

#[cfg(test)]
mod tests {
    use sk_protocol::filter::FilterSyntax;
    use sk_protocol::filter_syntax::CompiledVocab;
    use sk_store::testing::{build, d, f, find};

    use super::*;
    use crate::filter::{FilterContext, evaluate_query};
    use crate::layout::rows::KEY_SMALL;

    /// `web` drawn as one block, without the hidden `web/deps` in it: what is in there is no part of
    /// that block, and the rest is more of it than of the folder.
    #[test]
    fn what_the_picture_leaves_out() {
        let store = build(&d([
            (
                "web",
                d([
                    (
                        "deps",
                        d([("a.js", f(6000)), ("x", d([("b.js", f(2000))]))]),
                    ),
                    ("main.js", f(500)),
                    ("logo.png", f(1500)),
                ]),
            ),
            ("only", d([("out", d([("c.js", f(700))]))])),
            ("one.mp4", f(3000)),
        ]));
        let nodes = store.read();
        let at = |p: &str| find(&nodes, p);
        let mut taken = vec![at("web/deps"), at("only/out")];
        taken.sort_unstable();
        let mut draw = DrawList::default();
        draw.node = vec![at("web") as i32, at("one.mp4") as i32];
        draw.key = vec![at("web"), at("one.mp4")];
        draw.kind = vec![kind::COLLAPSED, kind::FILE];
        draw.size = vec![2000, 3000];
        let p = Picture {
            draw: &draw,
            root: 0,
            taken: &taken,
        };
        let inside = |l: &Lit| {
            let part = |i: &Inside| (i.key, (i.part * 100.0).round() as i64);
            l.inside.iter().map(part).collect::<Vec<_>>()
        };
        let sums = |l: &Lit| (l.total, l.seen, l.hidden);
        let of = |paths: &[&str]| {
            let wanted: Vec<_> = paths.iter().map(|p| Some(at(p))).collect();
            of_nodes(p, &nodes, &wanted)
        };
        // the hidden folder, what is in it, and a folder with nothing else in it
        for hidden in ["web/deps", "web/deps/x/b.js", "only"] {
            let lit = of(&[hidden]);
            assert_eq!((lit.nodes.len(), lit.inside.len()), (0, 0), "{hidden}");
            assert_eq!((lit.outside, lit.missing, lit.seen), (0, 0, 0));
            assert_eq!(lit.hidden, lit.total);
        }
        let lit = of(&["web/deps/a.js", "web/logo.png"]);
        assert_eq!(inside(&lit), [(at("web"), 75)]);
        assert_eq!(sums(&lit), (7500, 1500, 6000));
        // the folder around it is its block
        let lit = of(&["web"]);
        assert_eq!(
            (&lit.nodes, sums(&lit)),
            (&vec![at("web")], (10000, 2000, 8000))
        );

        let of = |text: &str, within: Option<&[NodeId]>| {
            let vocab = CompiledVocab::builtin();
            let query = vocab.parse_as(FilterSyntax::Skf, text, None).query.unwrap();
            let r = evaluate_query(&nodes, &query, &FilterContext::current());
            of_filter(p, &nodes, &r, within)
        };
        let js = of("*.js", None);
        assert_eq!((js.nodes.len(), inside(&js)), (0, vec![(at("web"), 25)]));
        assert_eq!(sums(&js), (9200, 500, 8700));
        assert_eq!(of("b.js", None).inside, []);
        // all that is drawn of it
        assert_eq!(of("*.js;*.png", None).nodes, [at("web")]);
        // in a folder around the hidden one, in it, in one beside it
        let web = [at("web")];
        assert_eq!(sums(&of("*.js", Some(&web))), (8500, 500, 8000));
        let deps = [at("web/deps")];
        let lit = of("*.js", Some(&deps));
        assert_eq!((lit.inside.len(), sums(&lit)), (0, (8000, 0, 8000)));
        let main = [at("web/main.js")];
        let lit = of("*.js", Some(&main));
        assert_eq!(
            (inside(&lit), sums(&lit)),
            (vec![(at("web"), 25)], (500, 500, 0))
        );
    }

    /// `docs` drawn with what is in it, `cache` as one block; `a.txt` too small for one.
    #[test]
    fn what_is_drawn_and_what_is_in_it() {
        let store = build(&d([
            ("docs", d([("big.mp4", f(9000)), ("a.txt", f(10))])),
            ("cache", d([("one.tmp", f(5000)), ("two.txt", f(100))])),
            ("tiny", d([("b.txt", f(1))])),
        ]));
        let nodes = store.read();
        let at = |p: &str| find(&nodes, p);
        let rows = [
            (at("docs"), kind::FOLDER),
            (at("docs/big.mp4"), kind::FILE),
            (at("docs"), kind::SMALL),
            (at("cache"), kind::COLLAPSED),
        ];
        let mut draw = DrawList::default();
        draw.node = rows.iter().map(|r| r.0 as i32).collect();
        draw.kind = rows.iter().map(|r| r.1).collect();
        let small = KEY_SMALL | at("docs");
        draw.key = vec![at("docs"), at("docs/big.mp4"), small, at("cache")];
        draw.size = vec![9010, 9000, 10, 5100];
        draw.members.insert(small, vec![at("docs/a.txt")]);
        let root = nodes.parent(at("docs")) as NodeId;
        let p = Picture {
            draw: &draw,
            root,
            taken: &[],
        };
        let part = |i: &Inside| (i.key, (i.part * 100.0).round() as i64, i.only, i.level);
        let inside = |l: &Lit| l.inside.iter().map(part).collect::<Vec<_>>();
        let named = |paths: &[&str]| paths.iter().map(|p| Some(at(p))).collect::<Vec<_>>();

        let mut wanted = named(&["docs/big.mp4", "docs/a.txt", "cache/one.tmp", "tiny/b.txt"]);
        wanted.push(None);
        let lit = of_nodes(p, &nodes, &wanted);
        // with others, in a folder, in the folder the picture shows
        let mut want = vec![
            (small, 100, Some(at("docs/a.txt")), 2),
            (at("cache"), 98, Some(at("cache/one.tmp")), 2),
            (root, 0, Some(at("tiny/b.txt")), 2),
        ];
        want.sort_unstable();
        assert_eq!(lit.nodes, [at("docs/big.mp4")]);
        assert_eq!((inside(&lit), lit.outside, lit.missing), (want, 0, 1));
        assert_eq!((lit.total, lit.seen), (14011, 14011));
        // two of one folder have no name together; one in the other counts once
        let lit = of_nodes(p, &nodes, &named(&["cache/one.tmp", "cache/two.txt"]));
        assert_eq!(inside(&lit), [(at("cache"), 100, None, 2)]);
        let lit = of_nodes(p, &nodes, &named(&["docs", "docs/big.mp4"]));
        assert_eq!((lit.nodes, lit.total), (vec![at("docs")], 9010));
        // the picture shows another folder
        let mut other = DrawList::default();
        other.node = vec![at("cache/one.tmp") as i32];
        other.kind = vec![kind::FILE];
        let o = Picture {
            draw: &other,
            root: at("cache"),
            taken: &[],
        };
        let lit = of_nodes(o, &nodes, &named(&["docs/a.txt", "cache/two.txt"]));
        assert_eq!((lit.outside, lit.missing), (1, 0));
        assert_eq!(
            inside(&lit),
            [(at("cache"), 2, Some(at("cache/two.txt")), 1)]
        );

        let of = |text: &str, within: Option<&[NodeId]>| {
            let vocab = CompiledVocab::builtin();
            let query = vocab.parse_as(FilterSyntax::Skf, text, None).query.unwrap();
            let r = evaluate_query(&nodes, &query, &FilterContext::current());
            of_filter(p, &nodes, &r, within)
        };
        assert_eq!(of("*.mp4", None).nodes, [at("docs/big.mp4")]);
        let tmp = of("*.tmp", None);
        assert_eq!(
            (tmp.nodes.len(), inside(&tmp)),
            (0, vec![(at("cache"), 98, None, 0)])
        );
        let txt = of("*.txt", None); // too little of `cache`
        assert_eq!((txt.nodes.clone(), inside(&txt)), (vec![small], vec![]));
        assert_eq!((txt.total, txt.seen), (111, 10));
        // all of a folder: that, and not what is in it
        let mut all = vec![at("docs"), at("cache")];
        all.sort_unstable();
        assert_eq!(of(">0b", None).nodes, all);
        // only within a folder: one that is drawn, one in a block
        let docs = [at("docs")];
        let lit = of(">0b", Some(&docs));
        assert_eq!((lit.nodes, lit.total), (vec![at("docs")], 9010));
        assert_eq!(of("*.tmp", Some(&docs)), Lit::default());
        let one = [at("cache/one.tmp")];
        let lit = of(">0b", Some(&one));
        assert_eq!(
            (inside(&lit), lit.total),
            (vec![(at("cache"), 98, None, 0)], 5000)
        );
    }
}
