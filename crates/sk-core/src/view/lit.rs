//! Which blocks of the picture on the screen are what somebody points at elsewhere (a row of a
//! plugin's chart, docs/plugins.md, section 5.6). Only blocks that are drawn: what is too small for
//! one, or deeper than the picture goes, stands for itself in the nearest folder that has one.

use std::collections::HashMap;

use sk_store::{NodeId, Nodes};

use crate::filter::FilterResult;
use crate::layout::DrawList;
use crate::layout::rows::kind;

/// Of so much of a folder a filter has to match for the folder's block to be meant as a whole.
const MOST_OF_IT: i64 = 2;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Lit {
    /// these are it
    pub nodes: Vec<NodeId>,
    /// it is somewhere in these
    pub inside: Vec<NodeId>,
    /// this many are nowhere in the picture
    pub outside: usize,
}

/// The rows that are a file or a folder of their own, and whether what is in it is drawn as well.
fn blocks(draw: &DrawList) -> HashMap<NodeId, bool> {
    let rows = draw.node.iter().zip(&draw.kind);
    let real = rows.filter(|(n, k)| **n > 0 && **k <= kind::PENDING);
    real.map(|(n, k)| (*n as NodeId, *k == kind::FOLDER))
        .collect()
}

/// Of these files and folders (None: there is no such path). `never`: folders that say nothing
/// about what is in them, a drive or the user's own.
pub fn of_nodes(
    draw: &DrawList,
    nodes: &Nodes,
    wanted: &[Option<NodeId>],
    never: impl Fn(NodeId) -> bool,
) -> Lit {
    let drawn = blocks(draw);
    let mut out = Lit::default();
    for n in wanted {
        let Some(n) = n.filter(|n| (*n as usize) < nodes.len()) else {
            out.outside += 1;
            continue;
        };
        if drawn.contains_key(&n) {
            out.nodes.push(n);
            continue;
        }
        match nodes.ancestors(n).find(|a| drawn.contains_key(a)) {
            Some(a) if !never(a) => out.inside.push(a),
            _ => out.outside += 1,
        }
    }
    out.nodes.sort_unstable();
    out.nodes.dedup();
    out.inside.sort_unstable();
    out.inside.dedup();
    let nodes = &out.nodes;
    out.inside.retain(|a| nodes.binary_search(a).is_err());
    out
}

/// Of what a filter matches: files; folders as far as nothing in them is drawn.
pub fn of_filter(draw: &DrawList, nodes: &Nodes, r: &FilterResult) -> Lit {
    let mut out = Lit::default();
    for (n, open) in blocks(draw) {
        if (n as usize) >= r.n || (n as usize) >= nodes.len() {
            continue;
        }
        if !nodes.is_dir(n) {
            if r.matched[n as usize] {
                out.nodes.push(n);
            }
            continue;
        }
        let (count, alloc, _) = r.totals(n);
        if r.whole_folder(n) {
            out.nodes.push(n);
        } else if !open && count > 0 {
            match alloc * MOST_OF_IT >= nodes.tot_alloc(n) {
                true => out.nodes.push(n),
                false => out.inside.push(n),
            }
        }
    }
    out.nodes.sort_unstable();
    out.inside.sort_unstable();
    out
}

#[cfg(test)]
mod tests {
    use sk_protocol::filter::FilterSyntax;
    use sk_protocol::filter_syntax::CompiledVocab;
    use sk_store::testing::{build, d, f, find};

    use super::*;
    use crate::filter::{FilterContext, evaluate_query};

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
        let wanted = ["docs/big.mp4", "docs/a.txt", "cache/one.tmp", "tiny/b.txt"];
        let mut wanted: Vec<_> = wanted.iter().map(|p| Some(at(p))).collect();
        wanted.push(None);
        let lit = of_nodes(&draw, &nodes, &wanted, |_| false);
        let mut inside = vec![at("docs"), at("cache")];
        inside.sort_unstable();
        assert_eq!(lit.nodes, [at("docs/big.mp4")]);
        assert_eq!((lit.inside, lit.outside), (inside, 2));
        // a folder that would say nothing
        let lit = of_nodes(&draw, &nodes, &wanted, |n| n == at("docs"));
        assert_eq!((lit.inside, lit.outside), (vec![at("cache")], 3));

        let of = |text: &str| {
            let vocab = CompiledVocab::builtin();
            let query = vocab.parse_as(FilterSyntax::Skf, text, None).query.unwrap();
            let r = evaluate_query(&nodes, &query, &FilterContext::current());
            of_filter(&draw, &nodes, &r)
        };
        assert_eq!(of("*.mp4").nodes, [at("docs/big.mp4")]);
        assert_eq!(of("*.tmp").nodes, [at("cache")]); // most of what is in it
        let txt = of("*.txt");
        assert_eq!((txt.nodes.len(), txt.inside), (0, vec![at("cache")]));
    }
}
