//! Snapshot comparison (M6 W6, docs/manage.md §3).
//!
//! `compare.open` merges two trees (a snapshot and the tab's live tree, or two snapshots) in the
//! background; `compare.progress` events follow and the last one carries [`CompareInfo`]. The
//! result behaves like a scan: `view.open {scan_id: compare_id}` gives a treemap whose areas are
//! the changes (|target − base|), with two extra frame columns, `delta` (signed net change, i8) and
//! `dstat` (u1: 0 unchanged, 1 new, 2 deleted, 3 changed, 4 moved away from here, 5 moved here,
//! 6 a block in which most of what changed only moved).
//!
//! What is gone at one path and new at another one may be the same item, moved or renamed on its
//! volume ([`MoveItem`]). It is in the change tree twice, where it was and where it is; its path
//! status stays `deleted` / `new` with [`ChangeItem::moved`] on top. It counts as neither growth
//! nor shrinkage, only what it grew or shrank by does.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::base::{DateTime, yes};
use crate::macros::str_enum;
use crate::scan::SnapshotInfo;
use crate::validate::{self as v, Validate, ValidationResult};

pub const NOW: &str = "now";
pub const DSTAT_SAME: u8 = 0;
pub const DSTAT_NEW: u8 = 1;
pub const DSTAT_DELETED: u8 = 2;
pub const DSTAT_CHANGED: u8 = 3;
/// It moved: this is where it was
pub const DSTAT_MOVED_OUT: u8 = 4;
/// It moved: this is where it is
pub const DSTAT_MOVED_IN: u8 = 5;
/// A folder or an aggregate: more than half of what changed in it only moved
pub const DSTAT_MOSTLY_MOVED: u8 = 6;

str_enum! {
    pub enum CompareDirection {
        All = "all",
        Grow = "grow",
        Shrink = "shrink",
        /// what moved, where it was and where it is
        Moved = "moved",
    }
}

impl Default for CompareDirection {
    fn default() -> Self {
        CompareDirection::All
    }
}

str_enum! {
    pub enum ChangeStatus {
        Same = "same",
        New = "new",
        Deleted = "deleted",
        Changed = "changed",
    }
}

str_enum! {
    pub enum ChangeKind {
        File = "file",
        Dir = "dir",
        Link = "link",
        Other = "other",
        Group = "group",
    }
}

str_enum! {
    /// Where moved items are looked for. (Across volumes is not there yet: docs/manage.md §3.)
    pub enum MoveSearch {
        Off = "off",
        /// on the same volume
        SameVolume = "same_volume",
    }
}

impl Default for MoveSearch {
    fn default() -> Self {
        MoveSearch::SameVolume
    }
}

str_enum! {
    pub enum MoveKind {
        File = "file",
        /// a folder with what is in it
        Folder = "folder",
        /// some files of one folder that are in another one now
        Files = "files",
    }
}

str_enum! {
    /// What says that it is the same item
    pub enum MoveEvidence {
        /// the file system's number of the file or the folder
        FileId = "file_id",
        /// name, size and modified time (of a folder: of most files in it)
        NameSizeTime = "name_size_time",
    }
}

str_enum! {
    pub enum MoveWay {
        /// away from here
        Out = "out",
        /// to here
        In = "in",
    }
}

str_enum! {
    pub enum ComparePhase {
        Loading = "loading",
        Comparing = "comparing",
        Ready = "ready",
        Failed = "failed",
        Cancelled = "cancelled",
    }
}

str_enum! {
    pub enum CompareSideKind {
        Snapshot = "snapshot",
        Now = "now",
    }
}

/// One end of a comparison: a snapshot file, or the tab's live tree ("now").
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareSide {
    pub kind: CompareSideKind,
    /// The snapshot file (kind 'snapshot')
    #[serde(default)]
    pub path: Option<String>,
    /// When the snapshot was taken; for 'now' the moment compared
    pub created_at: DateTime,
    #[serde(default)]
    pub bytes_alloc: i64,
    #[serde(default)]
    pub node_count: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CompareSourcesParams {
    pub scan_id: String,
}

impl Validate for CompareSourcesParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("scan_id", &self.scan_id, 1, 64)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareSourcesResult {
    /// Snapshots of the same scan roots, newest first
    pub snapshots: Vec<SnapshotInfo>,
    /// The live tree, when it can be compared
    #[serde(default)]
    pub now: Option<CompareSide>,
    /// Why the live tree cannot be compared yet
    #[serde(default)]
    pub now_note: String,
}

fn default_now() -> String {
    NOW.to_owned()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CompareOpenParams {
    /// The tab's scan (its roots, its live tree)
    pub scan_id: String,
    /// A snapshot file, or 'now'
    pub base: String,
    /// Same as base
    #[serde(default = "default_now")]
    pub target: String,
    /// Where moved and renamed items are looked for; 'off': they are deleted and new
    #[serde(default)]
    pub moves: MoveSearch,
}

impl Validate for CompareOpenParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("scan_id", &self.scan_id, 1, 64)?;
        v::str_len("base", &self.base, 1, 32767)?;
        v::str_len("target", &self.target, 1, 32767)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareTask {
    pub compare_id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CompareIdParams {
    pub compare_id: String,
}

impl Validate for CompareIdParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("compare_id", &self.compare_id, 1, 64)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareInfo {
    pub compare_id: String,
    pub scan_id: String,
    pub base: CompareSide,
    pub target: CompareSide,
    /// Allocated bytes added, every file, without what moved
    pub grow: i64,
    /// Allocated bytes gone, every file (≥ 0), without what moved
    pub shrink: i64,
    /// Allocated bytes that only changed their place
    #[serde(default)]
    pub moved: i64,
    /// Items that changed (files and folders)
    pub changed: i64,
    /// Rows of the change tree
    pub nodes: i64,
    /// The target is 'now' and follows file changes
    #[serde(default)]
    pub live: bool,
    /// Bumped each time live changes recompute it
    #[serde(default)]
    pub revision: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareProgressEvent {
    pub compare_id: String,
    pub phase: ComparePhase,
    #[serde(default)]
    pub progress: Option<f64>,
    #[serde(default)]
    pub message: String,
    /// Present once ready
    #[serde(default)]
    pub info: Option<CompareInfo>,
}

/// One end of a move.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct MoveEnd {
    /// Node of the change tree (kind 'files': the folder)
    pub node: u32,
    pub path: String,
    /// Like [`ChangeItem::label`]
    pub label: String,
}

/// Something that moved or was renamed: a file, a folder as a whole, or some files of a folder.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct MoveItem {
    pub from: MoveEnd,
    pub to: MoveEnd,
    pub kind: MoveKind,
    /// In the same folder under another name
    #[serde(default)]
    pub renamed: bool,
    /// Allocated bytes before it moved
    pub base: i64,
    /// Allocated bytes where it is now
    pub target: i64,
    /// Files that moved
    pub files: i64,
    /// Files the folder had before (else: `files`)
    pub of: i64,
    /// Files recognised one by one (≤ `files`; the others have the same name in the same place)
    pub known: i64,
    /// Files written to since
    #[serde(default)]
    pub changed: i64,
    /// Logical bytes they grew by since (negative: shrank)
    #[serde(default)]
    pub grown: i64,
    pub evidence: MoveEvidence,
    /// Still on disk where it is (file operations allowed)
    #[serde(default = "yes")]
    pub on_disk: bool,
}

/// Where an item that moved is, or was.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ItemMove {
    pub way: MoveWay,
    /// The same item at the other end
    pub other: MoveEnd,
    /// The move it is part of
    pub part_of: MoveItem,
}

/// A changed item: a file, a folder, or an aggregate of small items ('group').
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ChangeItem {
    /// Node of the change tree (kind 'group': the folder holding them)
    pub node: u32,
    pub path: String,
    /// A short, recognisable name: 「WeChat Files\…\Video」
    pub label: String,
    pub kind: ChangeKind,
    /// Net change of allocated bytes (target − base)
    pub delta: i64,
    /// Allocated bytes in the base (0 when new)
    pub base: i64,
    /// Allocated bytes in the target (0 when deleted)
    pub target: i64,
    pub status: ChangeStatus,
    /// Files below it that are new
    #[serde(default)]
    pub new_files: i64,
    /// Kind 'group': changed small items in it
    #[serde(default)]
    pub members: i64,
    /// Known cause (insights rules), e.g. 「游戏更新」
    #[serde(default)]
    pub reason: String,
    /// Still on disk (file operations allowed)
    #[serde(default = "yes")]
    pub on_disk: bool,
    /// It moved here ('new') or away from here ('deleted')
    #[serde(default)]
    pub moved: Option<ItemMove>,
    /// Allocated bytes in it that moved here from elsewhere, and away from here
    #[serde(default)]
    pub moved_in: i64,
    #[serde(default)]
    pub moved_out: i64,
}

fn default_summary_limit() -> u32 {
    12
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CompareSummaryParams {
    pub view_id: String,
    #[serde(default = "default_summary_limit")]
    pub limit: u32,
}

impl Validate for CompareSummaryParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("view_id", &self.view_id, 1, 64)?;
        v::int_range("limit", self.limit, 1, 500)
    }
}

/// The sidebar of a compare view, for its zoom root and filter (UI-W6-24…31).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareSummary {
    pub view_id: String,
    pub compare_id: String,
    /// Path of the zoom root the numbers cover
    pub scope: String,
    /// The scope is the whole comparison
    pub whole: bool,
    pub base: CompareSide,
    pub target: CompareSide,
    /// target time − base time (negative after a swap)
    pub span_s: f64,
    /// Without what moved
    pub grow: i64,
    pub shrink: i64,
    /// grow − shrink + moved_in − moved_out
    pub net: i64,
    /// Allocated bytes that changed their place: into the scope and away from it. What moved
    /// inside it is in both, so for the whole comparison the two are the same.
    #[serde(default)]
    pub moved_in: i64,
    #[serde(default)]
    pub moved_out: i64,
    /// Free bytes of the volume now (live target)
    #[serde(default)]
    pub free: Option<i64>,
    /// Net bytes per day, when it grows
    #[serde(default)]
    pub daily: Option<f64>,
    /// free ÷ daily (an estimate)
    #[serde(default)]
    pub days_to_full: Option<f64>,
    pub grow_items: Vec<ChangeItem>,
    pub shrink_items: Vec<ChangeItem>,
    /// Change units that grew (the list shows the first ones)
    pub grow_count: i64,
    pub shrink_count: i64,
    /// What moved into, out of and inside the scope, the largest first
    #[serde(default)]
    pub moves: Vec<MoveItem>,
    /// How many moves there are (the list shows the first ones), and files in all of them
    #[serde(default)]
    pub move_count: i64,
    #[serde(default)]
    pub moved_files: i64,
}

fn default_node_children() -> u32 {
    4
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CompareNodeParams {
    pub view_id: String,
    /// A block of the view's last frame
    pub key: i64,
    #[serde(default = "default_node_children")]
    pub children: u32,
}

impl Validate for CompareNodeParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("view_id", &self.view_id, 1, 64)?;
        v::int_range("children", self.children, 0, 50)
    }
}

/// The hover card of a compare view (UI-W6-20…22).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct CompareNodeResult {
    pub item: ChangeItem,
    /// Its children that changed most
    #[serde(default)]
    pub children: Vec<ChangeItem>,
}
