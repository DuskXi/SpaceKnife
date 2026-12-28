//! The file classes in three levels (docs/class-tree-and-places.md): the classes themselves, what
//! they hold (「源代码」, 「编译产物」), and languages and formats. Every file is in one detail, every
//! detail in one middle class, so each level adds up to the one above.
//!
//! On the wire the levels are numbers: places in the lists of [`ClassTree`], good for as long as
//! its `version` is the one the frame or the summary names. What lasts are the ids: `code`,
//! `code/source`, `code/rust`, as filters write them.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// No class, in a frame's columns: free space, a folder with nothing in it.
pub const NO_KIND: u8 = 255;

/// One class of a level.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ClassTreeNode {
    pub id: String,
    /// In the interface language
    pub name: String,
    /// The class above it: its place in the list of the level above; 0 in `tops`
    #[serde(default)]
    pub up: u32,
}

/// All of it. An id is unique within its level; a middle class that holds one detail only has the same id as that.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ClassTree {
    /// Another one after the classes, the folder choices, the setting `classes.projects` or the language changed
    pub version: u64,
    /// The file classes, in the order of `classes.get`
    pub tops: Vec<ClassTreeNode>,
    pub mids: Vec<ClassTreeNode>,
    pub details: Vec<ClassTreeNode>,
}

/// How much is in one class.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct LevelStat {
    /// Its place in the list of its level
    pub index: u32,
    pub files: i64,
    /// Allocated bytes
    pub bytes: i64,
}

/// A folder's files by class, on every level; largest first, without the classes it has none of.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ClassLevels {
    /// `ClassTree.version` the numbers belong to
    pub version: u64,
    pub tops: Vec<LevelStat>,
    pub mids: Vec<LevelStat>,
    pub details: Vec<LevelStat>,
}

/// The class that takes the most of an item on one level.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ClassShare {
    /// Its place in the list of its level
    pub index: u32,
    /// Percent of the item's allocated bytes, 1 to 100; a file: 100
    pub percent: u8,
}

/// What an item is on each level, worked out for each by itself: the detail that takes the most need not be in the middle class that does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ClassAt {
    /// `ClassTree.version` the numbers belong to
    pub version: u64,
    pub top: ClassShare,
    pub mid: ClassShare,
    pub detail: ClassShare,
}
