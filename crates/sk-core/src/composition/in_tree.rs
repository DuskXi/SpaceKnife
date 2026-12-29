//! What the files of a material, or of a purpose, are in the class tree ([`crate::classtree`]).
//!
//! The materials go by the file itself, the class tree by where it lies as well: a game's films are
//! films here and the game's there. So the interface doesn't guess a class, and with it the colour,
//! from the word: it is told what most of these very files are.

use std::cmp::Reverse;
use std::collections::HashMap;

use sk_store::{NodeId, Nodes};

use super::Material;
use crate::classtree::Tree;
use crate::layout::Classes;

/// Allocated bytes, and files.
pub(super) type Sum = (i64, i64);
/// The profile the files count in, what they are, their place in the tree's third level, and whether
/// they are in the class they have by themselves (no folder has taken them over).
pub(super) type Key = (u32, Material, u8, bool);
/// Per place in the tree's third level what was taken over, and what is in its own class.
pub(super) type Sums = Vec<[Sum; 2]>;

/// So much of it in its own class is enough: on a whole drive the films in games may be a little more
/// than those that are just films, and yet films aren't the game's.
const OWN: i64 = 4;

pub(super) struct InTree<'a> {
    nodes: &'a Nodes,
    classes: &'a Classes,
    sums: HashMap<Key, Sum>,
    /// files of a folder are mostly alike: the last key, not in `sums` yet
    run: Option<(Key, Sum)>,
}

impl<'a> InTree<'a> {
    pub fn new(nodes: &'a Nodes, classes: &'a Classes) -> InTree<'a> {
        InTree {
            nodes,
            classes,
            sums: HashMap::new(),
            run: None,
        }
    }

    /// Where in [`Sums`] a file counts, and as what.
    pub fn of(&self, id: NodeId) -> (u8, bool, Sum) {
        let class = self.classes.cls_of(self.nodes, id);
        let own = class == self.classes.ext_cls_of(self.nodes, id);
        let detail = self.classes.detail_as(self.nodes, id, class);
        (detail, own, (self.nodes.alloc(id), 1))
    }

    pub fn add(&mut self, id: NodeId, owner: u32, m: Material) {
        let (detail, own, one) = self.of(id);
        let key = (owner, m, detail, own);
        match &mut self.run {
            Some((k, sum)) if *k == key => more(sum, one),
            run => {
                if let Some((k, sum)) = run.replace((key, one)) {
                    more(self.sums.entry(k).or_default(), sum);
                }
            }
        }
    }

    pub fn sums(&mut self) -> &HashMap<Key, Sum> {
        if let Some((k, sum)) = self.run.take() {
            more(self.sums.entry(k).or_default(), sum);
        }
        &self.sums
    }
}

pub(super) fn more(sum: &mut Sum, by: Sum) {
    *sum = (sum.0 + by.0, sum.1 + by.1);
}

/// What most of it is, from the class down: the largest class, in that the largest group, in that
/// the largest kind. (A game's only kind may be larger than any one of what the most is.)
/// `own`: only among what is in its own class, where that is enough ([`OWN`]). For a kind of file;
/// a purpose is that of whole places, such as projects, whatever lies in them.
pub(super) fn mostly(tree: &Tree, sums: &Sums, own: bool) -> Option<u8> {
    let all = |own: usize| {
        let mut all = (0, 0);
        sums.iter().for_each(|s| more(&mut all, s[own]));
        all
    };
    let (taken, kept) = (all(0), all(1));
    let part = |kept: i64, taken: i64| kept > 0 && kept * OWN >= kept + taken;
    let enough = part(kept.0, taken.0) || kept.0 + taken.0 == 0 && part(kept.1, taken.1);
    let sum = |d: u8| {
        let [taken, kept] = sums[d as usize];
        if own && enough {
            kept
        } else {
            (taken.0 + kept.0, taken.1 + kept.1)
        }
    };
    let details = || (0..tree.details().min(sums.len()) as u8).filter(|&d| sum(d).1 > 0);
    let largest = |of: &mut dyn Iterator<Item = (usize, Sum)>| -> Option<usize> {
        let mut all: HashMap<usize, Sum> = HashMap::new();
        of.for_each(|(i, sum)| more(all.entry(i).or_default(), sum));
        let most = all.into_iter().max_by_key(|&(i, sum)| (sum, Reverse(i)));
        most.map(|(i, _)| i)
    };
    let top = largest(&mut details().map(|d| (tree.top_of(d), sum(d))))?;
    let in_top = || details().filter(|&d| tree.top_of(d) == top);
    let mid = largest(&mut in_top().map(|d| (tree.mid_of(d), sum(d))))?;
    let in_mid = in_top().filter(|&d| tree.mid_of(d) == mid);
    largest(&mut in_mid.map(|d| (d as usize, sum(d)))).map(|d| d as u8)
}
