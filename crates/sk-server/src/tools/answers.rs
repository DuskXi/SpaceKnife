//! What the tools answer, as types. The answers themselves are put together where each tool is; here
//! is what they may hold, and the TypeScript that plugins are written against is made from it
//! (`examples/gen_plugin_sdk.rs`). In debug builds, and so in every test, each answer is read as its
//! type ([`check`]): a field that is not here, one that is missing, or one of another type is an error.
//!
//! Fields before `+` are always there, [`Nullable`] ones as null at times; those after it are left out
//! when there is nothing to say.

use std::collections::BTreeMap;

use schemars::{JsonSchema, Schema, SchemaGenerator};
use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value, json};
use sk_protocol::ops::{BasketItemKind, BasketItemStatus, Refusal};
use sk_protocol::place::PlaceKind;
use sk_protocol::scan::{MediaName, NodeKindName, ScanMethodUsed, ScanSource, ScanStateName};

/// Always there, null when there is nothing. (An `Option` would do for one that is missing, too.)
pub struct Nullable<T>(std::marker::PhantomData<T>);

impl<'de, T: DeserializeOwned> Deserialize<'de> for Nullable<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = Value::deserialize(d)?; // (this is what refuses a missing field)
        if !v.is_null() {
            T::deserialize(v).map_err(D::Error::custom)?;
        }
        Ok(Nullable(std::marker::PhantomData))
    }
}

impl<T: JsonSchema> JsonSchema for Nullable<T> {
    fn inline_schema() -> bool {
        true
    }
    fn schema_name() -> std::borrow::Cow<'static, str> {
        format!("Nullable_{}", T::schema_name()).into()
    }
    fn json_schema(g: &mut SchemaGenerator) -> Schema {
        schemars::json_schema!({ "anyOf": [g.subschema_for::<T>(), { "type": "null" }] })
    }
}

/// Left out when there is nothing to say, and never null.
pub struct Absent<T>(std::marker::PhantomData<T>);

impl<T> Default for Absent<T> {
    fn default() -> Self {
        Absent(std::marker::PhantomData)
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Absent<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        T::deserialize(d).map(|_| Absent(std::marker::PhantomData))
    }
}

impl<T: JsonSchema> JsonSchema for Absent<T> {
    fn inline_schema() -> bool {
        true
    }
    fn schema_name() -> std::borrow::Cow<'static, str> {
        T::schema_name()
    }
    fn json_schema(g: &mut SchemaGenerator) -> Schema {
        g.subschema_for::<T>()
    }
}

macro_rules! answer {
    ($($(#[$meta:meta])* $name:ident {
        $($(#[$fm:meta])* $field:ident: $ty:ty,)*
    } $(+ {
        $($(#[$om:meta])* $maybe:ident: $oty:ty,)*
    })?)*) => {
        $($(#[$meta])*
        #[derive(Deserialize, JsonSchema)]
        #[serde(deny_unknown_fields)]
        #[allow(dead_code)]
        pub struct $name {
            $($(#[$fm])* $field: $ty,)*
            $($($(#[$om])* #[serde(default)] $maybe: Absent<$oty>,)*)?
        })*
    };
}

macro_rules! words {
    ($($(#[$meta:meta])* $name:ident { $($word:ident)* })*) => {
        $($(#[$meta])*
        #[derive(Deserialize, JsonSchema)]
        #[serde(rename_all = "snake_case")]
        #[schemars(inline)]
        pub enum $name { $($word,)* })*
    };
}

/// The words of a fixed list in sk-core, whatever that has.
macro_rules! listed {
    ($(#[doc = $doc:literal] $name:ident: $list:ty,)*) => {
        $(#[doc = $doc]
        pub struct $name;
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                let word = String::deserialize(d)?;
                let known = <$list>::ALL.iter().any(|w| w.as_str() == word);
                known.then_some($name).ok_or_else(|| D::Error::custom(format!("{word:?} is not in the list")))
            }
        }
        impl JsonSchema for $name {
            fn schema_name() -> std::borrow::Cow<'static, str> {
                stringify!($name).into()
            }
            fn json_schema(_: &mut SchemaGenerator) -> Schema {
                let words: Vec<&str> = <$list>::ALL.iter().map(|w| w.as_str()).collect();
                schemars::json_schema!({ "type": "string", "enum": words, "description": $doc.trim() })
            }
        })*
    };
}

listed! {
    /// What a file is, by its name, extension and size
    Material: sk_core::composition::Material,
    /// What a folder looks like
    FolderKind: sk_core::composition::Kind,
    /// What a folder was seen to be by
    SeenBy: sk_core::composition::Why,
    /// What space is used for
    Purpose: sk_core::composition::Purpose,
}

words! {
    FileOrFolder { File Folder }
    /// How something can be cleaned up
    Way { Safe Tool Review Keep }
    /// `files`: some files of one folder went to another
    MoveKind { File Folder Files }
    /// `file_id`: by the file system's own number of it. `name_size_time`: by name, size and time, so
    /// very likely
    MovedBy { FileId NameSizeTime }
    Check { Size SizeAndTime }
    Theme { Light Dark }
    WhyDark { NotHere NotNow }
    Rest { Rest }
    Class { Class }
    Sure { Medium High }
    /// `rule`: SpaceKnife knows it; `place`: programs or the system keep their things there;
    /// `contents`: what is in it; `files`: loose files, by their extensions
    PutBy { Rule Place Contents Files }
}

/// One thing the user pointed to; `kind` tells which it is.
#[derive(Deserialize, JsonSchema)]
#[serde(untagged)]
#[allow(dead_code)]
pub enum QuoteItem {
    Item(QuotedItem),
    Rest(QuotedRest),
    Class(QuotedClass),
}

/// What `scan` answers: without `scan.read` only that it began or is over (`"files" in scan` tells).
#[derive(Deserialize, JsonSchema)]
#[serde(untagged)]
#[allow(dead_code)]
pub enum ScanOrBegun {
    Scan(Scan),
    Begun(ScanBegun),
}

answer! {
    /// A drive or mounted volume.
    Drive {
        path: String,
        label: String,
        file_system: String,
        total: i64,
        total_text: String,
        free: i64,
        free_text: String,
        used: i64,
        used_text: String,
        used_percent: Nullable<f64>,
        media: MediaName,
        system: bool,
        removable: bool,
        network: bool,
        /// Where its data is when that is not this computer; null for this computer's own
        location: Nullable<String>,
    }
    Drives { drives: Vec<Drive>, }

    /// A scan, or a snapshot that is open.
    Scan {
        scan_id: String,
        /// `done`: read to its end; `cancelled`: only what it had read by then is in it
        state: ScanStateName,
        source: ScanSource,
        method: ScanMethodUsed,
        /// The drives and folders that were scanned
        roots: Vec<String>,
        /// Files and folders together
        items: i64,
        files: i64,
        folders: i64,
        size_on_disk: i64,
        size_on_disk_text: String,
        logical_size: i64,
        errors: i64,
        elapsed_s: f64,
        /// Of a snapshot: when the scan that it kept was made
        finished_at: Nullable<String>,
    } + {
        /// Files with several hard links are counted once per link here, and why
        hard_links: String,
        /// While it is scanned: 0 to 1; null while nobody knows
        progress: Nullable<f64>,
        /// While it is scanned: seconds
        remaining_s: Nullable<f64>,
        current_path: String,
        unreadable_folders: i64,
        message: String,
        /// The snapshot that was kept of it, for `open_snapshot`
        snapshot: String,
        /// What else there is to know, for `scan`
        note: String,
    }
    /// All that a plugin without `scan.read` learns of a scan it asked for. The user can take that
    /// permission back at any time.
    ScanBegun {
        scan_id: String,
        state: ScanStateName,
        /// What was asked for; the scan can be of other places as well
        roots: Vec<String>,
    } + {
        finished_at: String,
        note: String,
    }
    Scans { scans: Vec<Scan>, }

    /// A snapshot that SpaceKnife kept of a scan.
    Snapshot {
        /// For `open_snapshot`
        path: String,
        saved: String,
        roots: Vec<String>,
        items: i64,
        files: i64,
        size_on_disk: i64,
        size_on_disk_text: String,
    }
    Snapshots { snapshots: Vec<Snapshot>, }
    Closed { closed: String, }

    /// Of something that is not, or not only, on this computer.
    Whereabouts {} + {
        drive: PlaceKind,
        drive_is: String,
        synced_by: Vec<String>,
        holds_synced_folder_of: Vec<String>,
        only_online: OnlineOnly,
        not_scanned: String,
        /// What happens elsewhere when it is deleted here
        if_deleted: String,
    }
    OnlineOnly { files: i64, bytes: i64, bytes_text: String, }

    /// A file or folder.
    Item {
        name: String,
        path: String,
        kind: NodeKindName,
        size_on_disk: i64,
        size_on_disk_text: String,
        logical_size: i64,
    } + {
        /// Of a folder: everything in it, at any depth
        files: i64,
        folders: i64,
        modified: Nullable<String>,
        /// `access_denied`: it could not be read; `pending`: it was not read yet; `hidden` …
        flags: Vec<String>,
        /// Its file class; only in `largest_files`
        class: Nullable<String>,
        /// Of a folder, one of the first 60 in a list
        contents: LooksLike,
    }
    /// What a folder looks like, by the names, extensions and sizes of what is in it. Names can say
    /// what they like: no reason to delete anything.
    LooksLike { looks_like: FolderKind, } + {
        sure: Sure,
        /// So many of them, side by side
        how_many: i64,
        also_like: FolderKind,
        /// Of the three kinds of files that take the most, by their names (`Material`)
        percent: BTreeMap<String, f64>,
    }
    /// The same of one folder, with all that is known.
    Contents {
        looks_like: FolderKind,
        seen_by: Vec<Sign>,
        made_of: Vec<PartOf>,
        /// In a sentence, in the user's language
        text: String,
    } + {
        sure: Sure,
        how_many: i64,
        also_like: FolderKind,
    }
    Sign { sign: SeenBy, value: i64, } + { of: Material, }
    PartOf { kind: Material, percent: f64, files: i64, size_on_disk: i64, }
    Children {
        /// How many there are; the rest comes with `offset`
        total: i64,
        items: Vec<Item>,
    } + {
        /// The folder itself; not there when `items` are the roots of the scan
        folder: Item,
        roots: i64,
    }
    ClassTotal { class: Nullable<String>, size_on_disk: i64, size_on_disk_text: String, files: i64, }
    /// Finer than a class: a language, a format.
    KindTotal { kind: String, size_on_disk: i64, size_on_disk_text: String, files: i64, }
    /// A place that SpaceKnife knows and that the path leads through: Steam's library, a Git repository.
    KnownPlace {
        /// The rule's
        id: String,
        kind: sk_protocol::known::KnownKind,
        /// `name_only`: anybody can call a folder that
        sure: sk_protocol::known::PlaceSure,
        path: String,
    }
    DriveSpace { path: String, total: Nullable<i64>, free: Nullable<i64>, free_text: Nullable<String>, }
    FolderType { class_id: String, reason: String, folder: String, user: bool, fallback: bool, }
    NotScanned { path: String, } + { location: Whereabouts, }

    /// What SpaceKnife's rules know about a folder or file.
    Insight {
        what: String,
        cleanup: Way,
    } + {
        rule: String,
        why: String,
        app: String,
        note: String,
        command: String,
        from_extension_pack: String,
        extension_pack_id: String,
        /// Of `survey`: what is said is of this folder, which the item is in
        at: String,
    }
    Described {
        name: String,
        kind: NodeKindName,
        size_on_disk: i64,
        size_on_disk_text: String,
        logical_size: i64,
        path: String,
        /// Whether it is on the disk now
        on_disk: bool,
    } + {
        files: i64,
        folders: i64,
        modified: Nullable<String>,
        flags: Vec<String>,
        /// Of a file
        class: Nullable<String>,
        /// Of a folder
        largest_files: Vec<Item>,
        by_class: Vec<ClassTotal>,
        /// The 15 that take the most
        by_kind: Vec<KindTotal>,
        /// From the outside in
        known_places: Vec<KnownPlace>,
        /// Of a folder
        contents: Contents,
        /// Of a folder that has folders in it
        largest_items: Vec<Item>,
        item_count: i64,
        /// The newest change of anything in it
        latest_change: Nullable<String>,
        drive: DriveSpace,
        folder_type: FolderType,
        location: Whereabouts,
        not_scanned: Vec<NotScanned>,
        about: Insight,
    }

    Match {
        path: String,
        name: String,
        size_on_disk: i64,
        size_on_disk_text: String,
        logical_size: i64,
    } + {
        modified: Nullable<String>,
        /// Only `folder`; a file has none
        kind: FileOrFolder,
        files: i64,
    }
    Found {
        matching_files: i64,
        matching_size_on_disk: i64,
        matching_size_on_disk_text: String,
        matching_logical_size: i64,
        offset: i64,
        results: Vec<Match>,
        more: bool,
        query: String,
        syntax: String,
        under: String,
    } + {
        matching_folders: i64,
    }

    Candidate {
        path: String,
        what: String,
        cleanup: Way,
        size_on_disk: i64,
        size_on_disk_text: String,
        logical_size: i64,
    } + {
        rule: String,
        app: String,
        note: String,
        command: String,
        from_extension_pack: String,
        extension_pack_id: String,
        location: Whereabouts,
        /// What lies in it. If that is something else than the folder is known for, tell the user
        contents: LooksLike,
    }
    Candidates {
        under: String,
        count: i64,
        size_on_disk: i64,
        size_on_disk_text: String,
        offset: i64,
        more: bool,
        candidates: Vec<Candidate>,
        /// Why, by what a candidate is (`what`)
        about: BTreeMap<String, String>,
    }

    /// A folder's space by what it is for: every byte is in one group.
    ByPurpose {
        under: String,
        size_on_disk: i64,
        size_on_disk_text: String,
        files: i64,
        /// The largest first
        groups: Vec<PurposeGroup>,
    }
    PurposeGroup {
        purpose: Purpose,
        size_on_disk: i64,
        size_on_disk_text: String,
        percent: f64,
        files: i64,
        folders: Vec<PurposeFolder>,
    } + {
        /// Folders that are not listed
        more_folders: i64,
        more_size_on_disk: i64,
    }
    PurposeFolder {
        path: String,
        size_on_disk: i64,
        size_on_disk_text: String,
        files: i64,
        /// What put it there
        by: PutBy,
    } + {
        looks_like: FolderKind,
        sure: Sure,
        /// The rest of it is in other groups
        only_some_of_it: bool,
    }

    Same { files: i64, size: i64, size_text: String, }
    Sizes { size: i64, size_text: String, size_on_disk: i64, }
    /// One end of a move: the path below the folder compared, and how large what moved is there.
    MoveEnd { path: String, size: i64, size_text: String, size_on_disk: i64, }
    OtherEnd { path: String, }
    MovedPart { files: i64, size: i64, size_text: String, size_on_disk: i64, } + {
        /// Items of which nothing else is left
        count: i64,
    }
    OnOneSide {
        path: String,
        kind: FileOrFolder,
        files: i64,
        size: i64,
        size_text: String,
        size_on_disk: i64,
    } + {
        /// How much of it is on the other side, under another path
        moved: MovedPart,
        moved_to: OtherEnd,
        moved_from: OtherEnd,
    }
    OneSide {
        /// Of all, not only of those listed
        count: i64,
        files: i64,
        size: i64,
        size_text: String,
        size_on_disk: i64,
        items: Vec<OnOneSide>,
    } + {
        moved: MovedPart,
        /// So many are not listed
        more: i64,
    }
    DifferentItem { path: String, } + {
        left_size: i64,
        right_size: i64,
        left_modified: Nullable<String>,
        right_modified: Nullable<String>,
        left_kind: FileOrFolder,
        right_kind: FileOrFolder,
    }
    MovedFiles { left_files: i64, right_files: i64, }
    Different { count: i64, files: i64, items: Vec<DifferentItem>, } + {
        moved: MovedFiles,
        more: i64,
    }
    Move {
        from: MoveEnd,
        to: MoveEnd,
        kind: MoveKind,
        /// It is in the same folder as before, under another name
        renamed: bool,
        files: i64,
        by: MovedBy,
    } + {
        /// Of a folder: the files it had, and how many of them are known to be there
        left_files: i64,
        matched_percent: i64,
        changed_files: i64,
        grown: i64,
    }
    Moves { count: i64, files: i64, from: Sizes, to: Sizes, items: Vec<Move>, } + { more: i64, }
    NotCompared { path: String, side: String, why: String, }
    Comparison {
        identical: bool,
        same: Same,
        only_left: OneSide,
        only_right: OneSide,
        different: Different,
        left: String,
        right: String,
        check: Check,
    } + {
        /// What is on both sides, under another path
        moved: Moves,
        not_compared: Vec<NotCompared>,
        note: String,
    }

    At { modified: Nullable<String>, path: String, }
    BigFile { path: String, size_on_disk: i64, modified: Nullable<String>, }
    ClassSum { class: String, files: i64, size_on_disk: i64, }
    /// A `measure` of a survey.
    Measured {
        files: i64,
        size_on_disk: i64,
        logical_size: i64,
        last_change: Nullable<At>,
        first_change: Nullable<At>,
    } + {
        unread_folders: i64,
        newest: Vec<BigFile>,
        largest: Vec<BigFile>,
        by_class: Vec<ClassSum>,
    }
    /// A row of a table: of an item (`of`), or of a group (`group_by`: then it has `by`).
    SurveyRow {} + {
        path: Nullable<String>,
        kind: FileOrFolder,
        size_on_disk: i64,
        logical_size: i64,
        modified: Nullable<String>,
        files: i64,
        items_in_it: i64,
        flags: Vec<String>,
        location: Whereabouts,
        /// Which of the set's alternatives it is, by the name that one has (`as`)
        r#as: String,
        /// By the name of the set: the member it belongs to
        owner: BTreeMap<String, Nullable<String>>,
        /// By the name of the set: how many members are in it, and one of them
        holding: BTreeMap<String, Holding>,
        measures: BTreeMap<String, Measured>,
        inside: Vec<String>,
        /// How many more there are than `inside` has
        inside_more: i64,
        inside_except: Vec<String>,
        inside_except_more: i64,
        beside: Vec<String>,
        beside_more: i64,
        cleanup: Nullable<Insight>,
        /// Of a group: its value of each thing that is grouped by
        by: Nullable<BTreeMap<String, Nullable<String>>>,
        last_change: Nullable<At>,
        first_change: Nullable<At>,
        unread_folders: i64,
        newest: Vec<BigFile>,
        largest: Vec<BigFile>,
        by_class: Vec<ClassSum>,
        too_long: bool,
    }
    SurveyTable {
        /// Rows there are in all
        total: i64,
        rows: Vec<SurveyRow>,
        /// The rest comes with `next`
        more: bool,
        /// There are more than can be had, even with `next`
        cut: bool,
    }
    Holding { count: i64, first: Nullable<String>, }
    Surveyed {
        tables: BTreeMap<String, SurveyTable>,
        /// Items that were looked at
        items: i64,
        /// For the next page
        next: Nullable<String>,
    } + {
        under: String,
        took_ms: i64,
    }

    BasketEntry {
        path: String,
        kind: BasketItemKind,
        size_on_disk: i64,
        size_on_disk_text: String,
        files: i64,
        status: BasketItemStatus,
        note: String,
    } + {
        /// This plugin put it there
        mine: bool,
        location: Whereabouts,
    }
    Basket { items: Vec<BasketEntry>, } + {
        freeable: i64,
        total_alloc: i64,
        count: i64,
    }
    Staged { note: String, } + {
        added: i64,
        merged: i64,
        already_covered: i64,
        replaced: i64,
        refused: Vec<Refusal>,
        basket: Basket,
        not_in_scan: Vec<String>,
    }
    TakenOut {
        taken_out: Vec<String>,
        not_yours: Vec<String>,
        not_there: Vec<String>,
        basket: Basket,
    }

    NotDone { what: String, why: String, }
    OnScreen {
        scan_id: String,
        folder: String,
        /// A path; empty when nothing is selected
        selected: String,
        filter: String,
        visual: Nullable<super::ShowVisual>,
        colors: Nullable<super::ShowColors>,
        depth: i64,
    }
    Shown { done: Vec<String>, not_done: Vec<NotDone>, on_screen: OnScreen, }

    // ---- what `sk` itself answers

    /// What the user has before them.
    Context {
        /// `en`, `zh-CN` …
        language: String,
        theme: Theme,
        plugin: ThisPlugin,
        app: ThisApp,
        /// Null when no scan is open, or without `scan.read`
        scan: Nullable<InView>,
    }
    ThisPlugin { id: String, version: String, }
    ThisApp { version: String, }
    InView {
        scan_id: String,
        /// The folder that fills the picture
        folder: String,
        /// A path; empty when nothing is selected
        selected: String,
        filter: String,
        filter_syntax: String,
    }
    /// A tool, as a model's function calls describe it.
    ToolSpec {
        name: String,
        title: String,
        description: String,
        input_schema: Map<String, Value>,
        read_only: bool,
    }
    /// What lights up in the picture.
    Hovered {
        shown: i64,
    } + {
        /// Nothing does: the picture is of something else, or the user is busy there
        why: WhyDark,
        /// Of `shown`: those that are only in a block that is drawn
        nearest: i64,
        outside: i64,
        missing: i64,
        size_on_disk: i64,
        in_view: i64,
    }
    Chosen { id: String, }

    /// What the user pointed the plugin to in the window: the event `quote`, for a page that says
    /// `takes = ["quote"]`.
    Quote {
        scan_id: String,
        from: sk_protocol::plugins::PluginQuoteFrom,
        /// So many were pointed to; `items` has the largest of them, 50 at most
        total: i64,
        items: Vec<QuoteItem>,
    } + {
        filter: String,
        filter_syntax: String,
        /// Of a snapshot: when the scan that it kept was made
        snapshot_of: String,
        view: QuotedView,
        class: String,
        special: QuotedSpace,
    }
    QuotedView { visual: String, levels: i64, color_mode: String, }
    QuotedSpace { name: String, size_on_disk: i64, }
    QuotedItem {
        kind: NodeKindName,
        path: String,
        size_on_disk: i64,
        logical_size: i64,
        modified: Nullable<String>,
    } + {
        files: i64,
        folders: i64,
        class: Nullable<String>,
        flags: Vec<String>,
        location: Whereabouts,
        about: Insight,
    }
    /// The many small ones of a folder that the picture shows as one.
    QuotedRest { kind: Rest, r#in: String, size_on_disk: i64, count: i64, }
    /// All files of a class in a folder.
    QuotedClass { kind: Class, class: String, r#in: String, size_on_disk: i64, files: i64, }

    Endpoint { host: String, reach: sk_core::plugins::address::Reach, }
    Saved { saved: bool, }
    Stored { value: Value, }
}

/// A tool with the types of what it takes and answers.
struct Typed {
    tool: &'static str,
    args: fn(&mut SchemaGenerator) -> Schema,
    answer: fn(&mut SchemaGenerator) -> Schema,
    check: fn(&Value) -> Result<(), serde_json::Error>,
}

const fn typed<A: JsonSchema, R: JsonSchema + DeserializeOwned>(tool: &'static str) -> Typed {
    Typed {
        tool,
        args: |g| g.subschema_for::<A>(),
        answer: |g| g.subschema_for::<R>(),
        check: |v| R::deserialize(v).map(|_: R| ()),
    }
}

/// Every tool; a test holds it against the list.
const TYPED: &[Typed] = &[
    typed::<super::NoArgs, Drives>("list_drives"),
    typed::<super::ScanArgs, ScanOrBegun>("scan"),
    typed::<super::ScanIdArgs, Scan>("scan_status"),
    typed::<super::NoArgs, Scans>("list_scans"),
    typed::<super::DescribeArgs, Described>("describe"),
    typed::<super::ChildrenArgs, Children>("list_children"),
    typed::<super::FindArgs, Found>("find"),
    typed::<super::survey::SurveyArgs, Surveyed>("survey"),
    typed::<super::CleanupArgs, Candidates>("cleanup_candidates"),
    typed::<super::PurposeArgs, ByPurpose>("sort_by_purpose"),
    typed::<super::NoArgs, Snapshots>("list_snapshots"),
    typed::<super::SnapshotArgs, Scan>("open_snapshot"),
    typed::<super::ScanIdArgs, Closed>("close_scan"),
    typed::<super::CompareArgs, Comparison>("compare_folders"),
    typed::<super::StageArgs, Staged>("stage_for_deletion"),
    typed::<super::NoArgs, Basket>("deletion_basket"),
    typed::<super::UnstageArgs, TakenOut>("unstage_own"),
    typed::<super::ShowArgs, Shown>("show"),
];

/// What the calls of `sk` answer that are no tools (`plugins/api.rs`, `call`). Those with null say only
/// that it is done.
const CALLS: &[Typed] = &[
    typed::<(), Context>("context"),
    typed::<(), Vec<ToolSpec>>("tools.list"),
    typed::<(), ()>("view.reveal"),
    typed::<(), Nullable<Hovered>>("view.hover"),
    typed::<(), ()>("net.fetch"),
    typed::<(), ()>("net.part"),
    typed::<(), bool>("secrets.has"),
    typed::<(), ()>("secrets.ask"),
    typed::<(), Nullable<Endpoint>>("endpoints.get"),
    typed::<(), Map<String, Value>>("settings.get"),
    typed::<(), Stored>("store.get"),
    typed::<(), ()>("store.set"),
    typed::<(), ()>("store.delete"),
    typed::<(), Vec<String>>("store.keys"),
    typed::<(), ()>("files.part"),
    typed::<(), Saved>("files.save"),
    typed::<(), ()>("toast"),
];

/// What a page is told without asking.
const EVENTS: &[Typed] = &[
    typed::<(), Context>("context"),
    typed::<(), Map<String, Value>>("settings"),
    typed::<(), Chosen>("command"),
    typed::<(), Quote>("quote"),
    typed::<(), ()>("stop"),
];

/// [`check`] for a message to a page; one that is no event is left alone.
pub fn check_event(message: &Value) -> Result<(), String> {
    let Some(name) = message["event"].as_str() else {
        return Ok(());
    };
    match EVENTS.iter().find(|e| e.tool == name) {
        Some(e) => (e.check)(&message["data"]).map_err(|e| format!("the event {name}: {e}")),
        None => Err(format!("the event {name} has no type in tools/answers.rs")),
    }
}

/// [`check`] for what a page gets: a call of `sk`, with the tool when it is `tools.call`.
pub fn check_call(name: &str, tool: Option<&str>, answer: &Value) -> Result<(), String> {
    match (tool, CALLS.iter().find(|c| c.tool == name)) {
        (Some(tool), _) => check(tool, answer),
        (None, Some(c)) => (c.check)(answer).map_err(|e| format!("{name}: {e}")),
        (None, None) => Err(format!("{name} has no type in tools/answers.rs")),
    }
}

/// What is wrong with an answer, if it isn't what its type says.
pub fn check(tool: &str, answer: &Value) -> Result<(), String> {
    match TYPED.iter().find(|t| t.tool == tool) {
        Some(t) => (t.check)(answer).map_err(|e| format!("{tool}: {e}")),
        None => Err(format!("{tool} has no type in tools/answers.rs")),
    }
}

/// `{ "$defs": {…}, "tools": { name: { "args", "answer" } } }`, as JSON Schema.
pub fn schema() -> Value {
    let mut g = SchemaGenerator::default();
    let tools: Map<String, Value> = TYPED
        .iter()
        .map(|t| {
            let (args, answer) = ((t.args)(&mut g), (t.answer)(&mut g));
            (t.tool.to_owned(), json!({"args": args, "answer": answer}))
        })
        .collect();
    for c in CALLS.iter().chain(EVENTS) {
        (c.answer)(&mut g); // (for its definitions: the calls themselves are in index.d.ts)
    }
    json!({"$defs": g.definitions(), "tools": tools})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_has_a_type() {
        let mut listed: Vec<&str> = [super::super::Mode::App, super::super::Mode::Cli]
            .into_iter()
            .flat_map(super::super::specs)
            .map(|t| t.name)
            .chain(["unstage_own", "show"]) // a plugin's
            .collect();
        listed.sort_unstable();
        listed.dedup();
        let mut typed: Vec<&str> = TYPED.iter().map(|t| t.tool).collect();
        typed.sort_unstable();
        assert_eq!(typed, listed);
    }

    #[test]
    fn a_type_takes_nothing_else() {
        let good = json!({"path": "a", "saved": "b", "roots": [], "items": 1, "files": 1,
                          "size_on_disk": 1, "size_on_disk_text": "1 B"});
        let all = |one: Value| check("list_snapshots", &json!({"snapshots": [one]}));
        assert_eq!(all(good.clone()), Ok(()));
        for (field, value) in [
            ("path", Value::Null),
            ("more", json!(1)),
            ("items", json!("1")),
        ] {
            let mut bad = good.clone();
            bad[field] = value;
            assert!(all(bad).is_err(), "{field}");
        }
        let mut short = good;
        short.as_object_mut().unwrap().remove("saved");
        assert!(all(short).unwrap_err().contains("saved"));
        // null where null may be, and not left out there
        let of = |v: Value| check("survey", &v);
        assert_eq!(of(json!({"tables": {}, "items": 0, "next": null})), Ok(()));
        assert!(of(json!({"tables": {}, "items": 0})).is_err());
        assert!(of(json!({"tables": {}, "items": 0, "next": null, "under": null})).is_err());
    }
}
