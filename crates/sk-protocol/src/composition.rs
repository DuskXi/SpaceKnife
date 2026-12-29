//! What folders look like by what is in them, and a folder's space sorted by what it is for
//! (docs/composition.md). Everything here is a word of a fixed set (`kind`, `why`, `material`,
//! `purpose`: listed in docs/composition.md, more may come), a text made of such words in the
//! interface language, or a number. It says what something looks like and never whether it may be
//! deleted.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::macros::str_enum;
use crate::validate::{self as v, Validate, ValidationResult};

str_enum! {
    /// How sure the look of a folder is.
    pub enum LookSure {
        High = "high",
        Medium = "medium",
    }
}

str_enum! {
    /// What put something in its group. `rule`: an insight rule names it; `place`: it lies where
    /// programs or the system keep their things; `contents`: what the folder looks like; `files`:
    /// the kind of the files themselves.
    pub enum SortedBy {
        Rule = "rule",
        Place = "place",
        Contents = "contents",
        Files = "files",
    }
}

/// What a folder was seen by.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct LookReason {
    pub why: String,
    /// `share`: what takes `value` percent
    #[serde(default)]
    pub material: Option<String>,
    /// A percentage or a count, as `why` says
    pub value: i64,
    pub text: String,
}

/// One kind of file in a folder.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct LookPart {
    pub material: String,
    pub name: String,
    pub files: i64,
    /// Allocated bytes
    pub bytes: i64,
    /// Of everything in the folder, 0 to 1 (by size where hardly anything of the folder is on this disk)
    pub share: f64,
    /// What most of these files are in the class tree: a place among its `details` (`class_version` says of which tree)
    #[serde(default)]
    pub detail: Option<u32>,
}

/// What a folder looks like.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FolderLook {
    pub kind: String,
    /// `kind` in the interface language
    pub name: String,
    /// None: nothing in particular was seen (`kind` is `mixed`, `unrecognised_files`, `linked_files` or `empty`); the parts still tell
    #[serde(default)]
    pub sure: Option<LookSure>,
    /// It looks like this as well
    #[serde(default)]
    pub also: Option<String>,
    /// So many of them lie in it side by side; 1: it is one
    pub count: i64,
    /// All of it in one line
    pub line: String,
    #[serde(default)]
    pub why: Vec<LookReason>,
    /// The largest, of one percent or more
    #[serde(default)]
    pub parts: Vec<LookPart>,
    pub files: i64,
    /// Allocated bytes
    pub bytes: i64,
    /// `ClassTree.version` the parts' `detail`s belong to
    #[serde(default)]
    pub class_version: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TreeLookParams {
    pub scan_id: String,
    pub node: u32,
}

impl Validate for TreeLookParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("scan_id", &self.scan_id, 1, 64)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TreeLookResult {
    pub look: FolderLook,
    /// An insight rule knows the folder: what that says comes first
    pub known: bool,
}

fn default_places() -> u32 {
    20
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TreePurposesParams {
    pub scan_id: String,
    pub node: u32,
    /// How many places of each group to name
    #[serde(default = "default_places")]
    pub places: u32,
}

impl Validate for TreePurposesParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("scan_id", &self.scan_id, 1, 64)?;
        v::int_range("places", self.places, 0, 500)
    }
}

/// A folder (or a large file) in a group.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PurposePlace {
    pub node: u32,
    pub path: String,
    pub by: SortedBy,
    /// What the folder looks like; None: it is a file, or `by` is `files` or `place`
    #[serde(default)]
    pub kind: Option<String>,
    /// In the interface language what it is: what the rule calls it when `by` is `rule`, else what `kind` says
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub sure: Option<LookSure>,
    /// Only some of what is in the folder: the rest is in other groups
    pub partly: bool,
    pub files: i64,
    /// Allocated bytes
    pub bytes: i64,
}

/// What serves one purpose.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PurposeGroup {
    pub purpose: String,
    /// `purpose` in the interface language
    pub name: String,
    pub files: i64,
    /// Allocated bytes
    pub bytes: i64,
    /// Of everything in the folder, 0 to 1 (by size where hardly anything of the folder is on this disk)
    pub share: f64,
    /// Largest first
    pub places: Vec<PurposePlace>,
    /// Places not named, and the allocated bytes in them
    pub more: i64,
    pub more_bytes: i64,
    /// What most of its files are in the class tree: a place among its `details` (`class_version` says of which tree)
    #[serde(default)]
    pub detail: Option<u32>,
}

/// A folder's space by what it is for, the largest group first; everything is in exactly one group.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TreePurposesResult {
    pub groups: Vec<PurposeGroup>,
    pub files: i64,
    /// Allocated bytes
    pub bytes: i64,
    /// The numbering of the node ids in it (FrameInfo.generation)
    #[serde(default)]
    pub generation: u64,
    /// `ClassTree.version` the groups' `detail`s belong to
    #[serde(default)]
    pub class_version: u64,
}
