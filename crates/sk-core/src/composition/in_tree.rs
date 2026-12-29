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
/// The profile the files count in, what they are, and their place in the tree's third level.
pub(super) type Key = (u32, Material, u8);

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

    pub fn of(&self, id: NodeId) -> (u8, Sum) {
        let detail = self.classes.detail_of(self.nodes, id);
        (detail, (self.nodes.alloc(id), 1))
    }

    pub fn add(&mut self, id: NodeId, owner: u32, m: Material) {
        let (detail, one) = self.of(id);
        let key = (owner, m, detail);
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
pub(super) fn mostly(tree: &Tree, sums: &[Sum]) -> Option<u8> {
    let details = || (0..tree.details().min(sums.len()) as u8).filter(|&d| sums[d as usize].1 > 0);
    let largest = |of: &mut dyn Iterator<Item = (usize, Sum)>| -> Option<usize> {
        let mut all: HashMap<usize, Sum> = HashMap::new();
        of.for_each(|(i, sum)| more(all.entry(i).or_default(), sum));
        let most = all.into_iter().max_by_key(|&(i, sum)| (sum, Reverse(i)));
        most.map(|(i, _)| i)
    };
    let sum = |d: u8| sums[d as usize];
    let top = largest(&mut details().map(|d| (tree.top_of(d), sum(d))))?;
    let in_top = || details().filter(|&d| tree.top_of(d) == top);
    let mid = largest(&mut in_top().map(|d| (tree.mid_of(d), sum(d))))?;
    let in_mid = in_top().filter(|&d| tree.mid_of(d) == mid);
    largest(&mut in_mid.map(|d| (d as usize, sum(d)))).map(|d| d as u8)
}
