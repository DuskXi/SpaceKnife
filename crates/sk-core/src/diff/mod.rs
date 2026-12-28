//! Snapshot compare (docs/manage.md §3): two trees merged by path, with both ends and the change.
//!
//! * [`compare`] merges two stores into a [`DiffTree`] (the union tree, a [`sk_store::Store`],
//!   plus per-row arrays: both ends, the change, a [`Status`], growth and shrinkage below).
//! * What is gone at one path and new at another may be the same item: [`DiffTree::moves`] has
//!   what moved or was renamed (`moves.rs` says how it is recognised; [`find_moves`] does it for
//!   other comparisons).
//! * [`DiffTree::changes`] ranks change units (a partition of the change, largest first).
//! * [`ChangeTree`] keeps only what changed (the store the compare views draw), with
//!   [`subtree_sums`], [`short_label`] and the [`sk_protocol::compare::ChangeItem`] builders
//!   the server's compare handlers use.

mod changes;
mod engine;
mod moves;
mod text;

pub use changes::{
    ChangeTree, change_item, change_kind, change_status, move_item, rest_item, short_label,
    subtree_sums,
};
pub use engine::Change;
pub use engine::{
    CompareOptions, DOMINANT, DiffError, DiffTree, Direction, MINOR, Status, compare, compare_with,
    status_label,
};
pub use moves::{
    Evidence, Leftovers, Move, MoveKind, MoveScope, MovedPair, Moves, Rows, find_moves, ids_hold,
    other_id,
};
