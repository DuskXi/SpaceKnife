//! Places a path leads through that are known: Steam's library, a Docker store, a Rust project
//! (docs/class-tree-and-places.md, section 3). It only says what something is: nothing here is
//! about whether it is safe or may be deleted.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::macros::str_enum;
use crate::validate::{self as v, Validate, ValidationResult};

str_enum! {
    /// Whether more than its name speaks for a place. `known`: something in it or around it does;
    /// `name_only`: anybody can call a folder that.
    pub enum PlaceSure {
        Known = "known",
        NameOnly = "name_only",
    }
}

str_enum! {
    /// What sort of thing a known place is (one icon each).
    pub enum KnownKind {
        Game = "game",
        Dev = "dev",
        Cache = "cache",
        Vm = "vm",
        Ai = "ai",
        Browser = "browser",
        Chat = "chat",
        Cloud = "cloud",
        Media = "media",
        Backup = "backup",
        Software = "software",
        System = "system",
    }
}

/// A place somebody knows: one folder, or several one in the other (`Steam\steamapps\common`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct KnownPlace {
    /// The rule's id
    pub id: String,
    /// What it is called, in the interface language: the rule's words, never the folder's own name
    pub name: String,
    pub kind: KnownKind,
    pub sure: PlaceSure,
    /// A few words more ("4 个游戏"); empty: none
    #[serde(default)]
    pub note: String,
    /// What it was known by, in the interface language, a line each
    #[serde(default)]
    pub why: Vec<String>,
    /// The outermost folder of it, and the innermost (the same when it is one); None: the path is in no scan
    #[serde(default)]
    pub first: Option<u32>,
    #[serde(default)]
    pub last: Option<u32>,
    /// The extension pack whose words these are; None: SpaceKnife's or the user's own
    #[serde(default)]
    pub pack: Option<String>,
}

/// Some parts of a path that are one known place.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PathSpan {
    /// The first and the last of `PathMarks.parts` in it, counted from 0; both belong to it
    pub from: u32,
    pub to: u32,
    /// The span it lies in, by its place in `PathMarks.spans`
    #[serde(default)]
    pub within: Option<u32>,
    pub place: KnownPlace,
}

/// A path with what is known of its parts.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PathMarks {
    /// The item, when it is in the scan
    #[serde(default)]
    pub node: Option<u32>,
    pub path: String,
    /// The path in parts, the drive or "/" first
    pub parts: Vec<String>,
    /// From the outside in
    pub spans: Vec<PathSpan>,
}

/// Paths asked for at once.
pub const PATHS_MAX: usize = 2000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PathMarksParams {
    pub scan_id: String,
    /// Items of the scan
    #[serde(default)]
    pub nodes: Vec<u32>,
    /// Paths as text; one that is in no scan is only looked at by its names (nothing is read from the disk)
    #[serde(default)]
    pub paths: Vec<String>,
}

impl Validate for PathMarksParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("scan_id", &self.scan_id, 1, 64)?;
        v::list_len("nodes", &self.nodes, 0, PATHS_MAX)?;
        v::list_len("paths", &self.paths, 0, PATHS_MAX)?;
        for (i, p) in self.paths.iter().enumerate() {
            v::str_len("paths", p, 1, 32767).map_err(|e| e.at(i.to_string()))?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PathMarksResult {
    /// The nodes first, then the paths, each in the order given; a node that is not in the scan has no parts
    pub marks: Vec<PathMarks>,
    /// The numbering of the node ids in it (FrameInfo.generation)
    #[serde(default)]
    pub generation: u64,
}
