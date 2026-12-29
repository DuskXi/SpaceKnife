//! Filter engine: both filter languages (`sk_protocol::filter_syntax`,
//! `sk_protocol::everything_syntax`) evaluated on node columns.
//!
//! * [`engine`]: [`evaluate_query`] a condition tree over a store view → [`FilterResult`]
//!   ([`evaluate`]: an SKF 1 normal form).
//! * [`text`]: compiled name and path conditions; [`moment`]: points in time by the calendar.
//! * [`names`]: the per-store [`NameIndex`] (glob matches, palette searches and tiers).
//! * [`classes`]: [`ClassMap`] (class membership by extension and size) and the folder-class
//!   hook [`FolderClasses`] (stand-ins until `crate::classes` / `crate::pathclass` exist).
//! * [`vocab`]: the parser vocabulary of this platform.

pub mod classes;
pub mod engine;
pub mod moment;
pub mod names;
pub mod text;
pub mod vocab;

pub use classes::{ClassMap, FolderClasses};
pub use engine::{
    FilterContext, FilterResult, attr_flag, evaluate, evaluate_query, of_files, tag_bit, unix_now,
};
pub use names::{Glob, NameIndex, glob_of_ext};
