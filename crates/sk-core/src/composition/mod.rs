//! What folders are made of (docs/composition.md): what a folder looks like by the files in it, and
//! a folder's space sorted by what it is for. From what a scan knows (names, extensions, sizes,
//! how things lie together), never from the contents of a file.
//!
//! It only says what something looks like. Whether it may be deleted is another matter that
//! nothing here has a say in: that is the insight rules' ([`crate::insights`]), which go by where
//! something lies and who made it.
//!
//! Everything that leaves this module is one of a fixed set of words or a number, so that it may be
//! shown to an assistant: no name of a file, and no text from one.

pub mod groups;
mod in_tree;
pub mod look;
pub mod marks;
pub mod material;
pub mod profile;

pub use groups::{By, Group, Groups, Place, Purpose, groups, groups_in, purposes};
pub use look::{Kind, Look, Part, Reason, Sure, Why};
pub use material::Material;
pub use profile::{Below, Profiles, Tally};

use sk_store::{NodeId, Nodes, StoreError};

use crate::known::find::Found;
use crate::layout::Classes;

/// Folders below a folder that are looked at to say what it is.
const INSIDE: usize = 256;

/// What `node` looks like. `found`: the known places of the scan.
pub fn look(nodes: &Nodes, node: NodeId, found: Option<&Found>) -> Result<Look, StoreError> {
    look_and(nodes, node, found, |_, _, _| ())
}

/// The same, with what the class tree has the files of each part as.
pub fn look_in(nodes: &Nodes, node: NodeId, classes: &Classes) -> Result<Look, StoreError> {
    let found = classes.found().map(|f| &**f);
    let mut in_tree = in_tree::InTree::new(nodes, classes);
    let mut out = look_and(nodes, node, found, |id, owner, m| in_tree.add(id, owner, m))?;
    let tree = &classes.kinds.tree;
    for p in &mut out.parts {
        let mut sums = vec![[(0, 0); 2]; tree.details()];
        for (&(_, m, detail, own), &sum) in in_tree.sums() {
            if m == p.material {
                in_tree::more(&mut sums[detail as usize][usize::from(own)], sum);
            }
        }
        p.detail = in_tree::mostly(tree, &sums, true);
    }
    out.tree = tree.version;
    Ok(out)
}

fn look_and(
    nodes: &Nodes,
    node: NodeId,
    found: Option<&Found>,
    each: impl FnMut(NodeId, u32, Material),
) -> Result<Look, StoreError> {
    let below = Below {
        most: INSIDE,
        least: 500,
        ..Below::default()
    };
    let profiles = Profiles::walk(nodes, node, below, found, each)?;
    let mut out = look::looks(&profiles).swap_remove(0);
    look::with_alike(&mut out, marks::alike(nodes, node));
    out.untold = profiles.untold(nodes);
    Ok(out)
}

/// What each of `of` (folders below `top`) looks like, from one walk.
pub fn look_below(
    nodes: &Nodes,
    top: NodeId,
    of: &[NodeId],
    found: Option<&Found>,
) -> Result<Vec<Option<Look>>, StoreError> {
    let below = Below {
        also: of,
        most: INSIDE,
        least: 500,
    };
    let profiles = Profiles::build(nodes, top, below, found)?;
    let looks = look::looks(&profiles);
    Ok(of
        .iter()
        .map(|&n| {
            let mut l = looks[profiles.index(n)?].clone();
            look::with_alike(&mut l, marks::alike(nodes, n));
            Some(l)
        })
        .collect())
}
