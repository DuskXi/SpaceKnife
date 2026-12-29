// Made from the program's own types (crates/sk-server/src/tools) by
// `cargo run -p sk-server --example gen_plugin_sdk`: do not edit by hand.

/** What a plugin can ask for in `[[permissions]]`. */
export type Permission = "scan.read" | "scan.start" | "snapshots.read" | "view.control" | "basket.stage" | "net" | "files.save";

export interface At {
  modified: string | null;
  path: string;
}

export interface Basket {
  items: BasketEntry[];
  count?: number;
  freeable?: number;
  total_alloc?: number;
}

export interface BasketEntry {
  files: number;
  kind: "file" | "dir" | "link" | "other" | "group";
  note: string;
  path: string;
  size_on_disk: number;
  size_on_disk_text: string;
  status: "ready" | "locked" | "missing" | "protected";
  location?: Whereabouts;
  /** This plugin put it there */
  mine?: boolean;
}

export interface BigFile {
  modified: string | null;
  path: string;
  size_on_disk: number;
}

/** A folder's space by what it is for: every byte is in one group. */
export interface ByPurpose {
  files: number;
  /** The largest first */
  groups: PurposeGroup[];
  size_on_disk: number;
  size_on_disk_text: string;
  under: string;
}

export interface Candidate {
  /** How something can be cleaned up */
  cleanup: "safe" | "tool" | "review" | "keep";
  logical_size: number;
  path: string;
  size_on_disk: number;
  size_on_disk_text: string;
  what: string;
  app?: string;
  command?: string;
  /** What lies in it. If that is something else than the folder is known for, tell the user */
  contents?: LooksLike;
  extension_pack_id?: string;
  from_extension_pack?: string;
  location?: Whereabouts;
  note?: string;
  rule?: string;
}

export interface Candidates {
  /** Why, by what a candidate is (`what`) */
  about: Record<string, string>;
  candidates: Candidate[];
  count: number;
  more: boolean;
  offset: number;
  size_on_disk: number;
  size_on_disk_text: string;
  under: string;
}

export interface Children {
  items: Item[];
  /** How many there are; the rest comes with `offset` */
  total: number;
  /** The folder itself; not there when `items` are the roots of the scan */
  folder?: Item;
  roots?: number;
}

export interface ChildrenArgs {
  /** A scan's id. */
  scan_id: string;
  /** Rows to return (default 50, at most 500). */
  limit?: number | null;
  /** Rows to skip (paging). */
  offset?: number | null;
  /**
   * An absolute path of a folder inside the scan; omitted: the scan's root (for a scan of
   * several roots: the roots).
   */
  path?: string | null;
  /** `size` (largest first; the default) or `name`. */
  sort?: string | null;
}

export interface Chosen {
  id: string;
}

export interface ClassSum {
  class: string;
  files: number;
  size_on_disk: number;
}

export interface ClassTotal {
  class: string | null;
  files: number;
  size_on_disk: number;
  size_on_disk_text: string;
}

export interface CleanupArgs {
  /** A scan's id. */
  scan_id: string;
  /**
   * Only these ways of cleaning (one, or a list): `safe` (can be deleted as it is), `tool`
   * (clean with the app's own setting or command), `review` (look before deleting).
   */
  cleanup?: string[] | null;
  /** Folders to return, largest first (default 15, at most 200). */
  limit?: number | null;
  /** Folders to skip (paging). */
  offset?: number | null;
  /** Only below this absolute path (default: the whole scan). */
  path?: string | null;
}

export interface Closed {
  closed: string;
}

export interface CompareArgs {
  /** The first folder (for a copy: the original), an absolute path inside that scan. */
  left_path: string;
  /** The scan holding the first folder. */
  left_scan_id: string;
  /** The second folder (for a copy: the copy), an absolute path inside its scan. */
  right_path: string;
  /**
   * What makes two files differ: `size` (the default; logical size, the same on any
   * drive) or `size_and_time` (also the modified time, 2 seconds apart at most: FAT keeps
   * 2-second times; copies made with Explorer, robocopy or rsync -t keep the time).
   */
  check?: string | null;
  /**
   * Items to list per kind of difference, largest first (default 50, at most 500); the
   * counts and sizes always cover everything.
   */
  limit?: number | null;
  /**
   * Whether to look for items that are on the other side under another path: `same_volume`
   * (the default: both folders are taken to be on one drive, or one to be a copy of the
   * other) or `off`. What moved to another drive is not looked for.
   */
  moves?: string | null;
  /** The scan holding the second folder (default: the same scan as the first). */
  right_scan_id?: string | null;
}

export interface Comparison {
  check: "size" | "size_and_time";
  different: Different;
  identical: boolean;
  left: string;
  only_left: OneSide;
  only_right: OneSide;
  right: string;
  same: Same;
  /** What is on both sides, under another path */
  moved?: Moves;
  not_compared?: NotCompared[];
  note?: string;
}

/** The same of one folder, with all that is known. */
export interface Contents {
  looks_like: FolderKind;
  made_of: PartOf[];
  seen_by: Sign[];
  /** In a sentence, in the user's language */
  text: string;
  also_like?: FolderKind;
  how_many?: number;
  sure?: "medium" | "high";
}

/** What the user has before them. */
export interface Context {
  app: ThisApp;
  /** `en`, `zh-CN` … */
  language: string;
  plugin: ThisPlugin;
  /** Null when no scan is open, or without `scan.read` */
  scan: InView | null;
  theme: "light" | "dark";
}

export interface DescribeArgs {
  /** A scan's id. */
  scan_id: string;
  /**
   * An absolute path inside the scan; omitted: the scan's root (a scan of several roots needs
   * one of them, or a path inside one).
   */
  path?: string | null;
  /** How many of the largest files to list (default 10, at most 100). */
  top?: number | null;
}

export interface Described {
  kind: "file" | "dir" | "link" | "other";
  logical_size: number;
  name: string;
  /** Whether it is on the disk now */
  on_disk: boolean;
  path: string;
  size_on_disk: number;
  size_on_disk_text: string;
  about?: Insight;
  by_class?: ClassTotal[];
  /** The 15 that take the most */
  by_kind?: KindTotal[];
  /** Of a file */
  class?: string | null;
  /** Of a folder */
  contents?: Contents;
  drive?: DriveSpace;
  files?: number;
  flags?: string[];
  folder_type?: FolderType;
  folders?: number;
  item_count?: number;
  /** From the outside in */
  known_places?: KnownPlace[];
  /** Of a folder */
  largest_files?: Item[];
  /** Of a folder that has folders in it */
  largest_items?: Item[];
  /** The newest change of anything in it */
  latest_change?: string | null;
  location?: Whereabouts;
  modified?: string | null;
  not_scanned?: NotScanned[];
}

export interface Different {
  count: number;
  files: number;
  items: DifferentItem[];
  more?: number;
  moved?: MovedFiles;
}

export interface DifferentItem {
  path: string;
  left_kind?: "file" | "folder";
  left_modified?: string | null;
  left_size?: number;
  right_kind?: "file" | "folder";
  right_modified?: string | null;
  right_size?: number;
}

/** A drive or mounted volume. */
export interface Drive {
  file_system: string;
  free: number;
  free_text: string;
  label: string;
  /** Where its data is when that is not this computer; null for this computer's own */
  location: string | null;
  media: "nvme_ssd" | "sata_ssd" | "ssd" | "hdd" | "usb_hdd" | "usb_ssd" | "usb_flash" | "sd_card" | "network" | "virtual" | "unknown";
  network: boolean;
  path: string;
  removable: boolean;
  system: boolean;
  total: number;
  total_text: string;
  used: number;
  used_percent: number | null;
  used_text: string;
}

export interface DriveSpace {
  free: number | null;
  free_text: string | null;
  path: string;
  total: number | null;
}

export interface Drives {
  drives: Drive[];
}

export interface Endpoint {
  host: string;
  reach: Reach;
}

export interface FindArgs {
  /**
   * SpaceKnife's filter syntax, conditions separated by `;`. Conditions of one kind match any
   * of them (`*.mp4;*.mkv`: mp4 or mkv files), different kinds must all hold (`*.iso;>1gb`:
   * ISO files over 1 GB). Name masks; `>1gb`, `<10mb` (size on disk; also `d>` or `disk>`;
   * `s>1gb` or `size>1gb` logical size); `m>1y` (modified more than a year ago, also
   * `modified>`; `m<10min` within 10 minutes; `c`/`created`, `a`/`accessed`); `\temp` (inside
   * a folder named temp, at any level); `|*.exe` (not); `:class:Video`; `:attr:h` (hidden).
   * With `syntax` "everything": the search syntax of voidtools' Everything instead.
   */
  query: string;
  /** A scan's id. */
  scan_id: string;
  /** Rows to return (default 50, at most 500). */
  limit?: number | null;
  /** Rows to skip (paging). */
  offset?: number | null;
  /** Only files under this absolute path (default: the whole scan). */
  path?: string | null;
  /**
   * `size` (largest first; the default), `name` or `modified` (last changed first; a folder: when
   * itself did, not what is in it).
   */
  sort?: string | null;
  /**
   * The language of `query`: `skf` (SpaceKnife's own, the default) or `everything`: a space is
   * "and", `|` "or" (binds tighter), `!` "not", `< >` groups, `" "` quotes; `report` (in the
   * file's name or a folder's it is in), `*.iso`, `ext:mp4;mkv`, `size:>1gb` (file length;
   * `size-on-disk:`), `dm:<2024` `dm:lastweek` `dm:last3days` (modified; `dc:`, `da:`),
   * `C:\Users\` (path), `path:`, `file:` (own name only), `folder:node_modules size:>1gb`
   * (whole folders), `empty:`, `child:*.sln`, `parent:`, `attrib:h`, `class:video`, `regex:"…"`,
   * `case:`. What SpaceKnife does not record (contents, duplicates, media tags) is an error.
   */
  syntax?: string | null;
}

/** What a folder looks like */
export type FolderKind = "training_project" | "training_checkpoints" | "models" | "dataset" | "data_files" | "photos" | "astronomy" | "pictures" | "videos" | "video_project" | "audio" | "audio_project" | "design_files" | "models_3d" | "source_project" | "source_files" | "version_history" | "build_output" | "python_environment" | "code_packages" | "game" | "game_assets" | "game_images" | "software" | "installers" | "virtual_machine" | "virtual_disks" | "disk_images" | "archives" | "backups" | "databases" | "logs" | "documents" | "ebooks" | "text_files" | "fonts" | "mail" | "map_data" | "medical_images" | "genome_data" | "scientific_data" | "home_folder" | "temporary_files" | "app_data" | "chat_data" | "cache_data" | "system_data" | "mixed" | "unrecognised_files" | "linked_files" | "empty";

export interface FolderType {
  class_id: string;
  fallback: boolean;
  folder: string;
  reason: string;
  user: boolean;
}

export interface Found {
  matching_files: number;
  matching_logical_size: number;
  matching_size_on_disk: number;
  matching_size_on_disk_text: string;
  more: boolean;
  offset: number;
  query: string;
  results: Match[];
  syntax: string;
  under: string;
  matching_folders?: number;
}

export interface Holding {
  count: number;
  first: string | null;
}

/** What lights up in the picture. */
export interface Hovered {
  shown: number;
  in_view?: number;
  missing?: number;
  /** Of `shown`: those that are only in a block that is drawn */
  nearest?: number;
  outside?: number;
  size_on_disk?: number;
  /** Nothing does: the picture is of something else, or the user is busy there */
  why?: "not_here" | "not_now";
}

export interface InView {
  filter: string;
  filter_syntax: string;
  /** The folder that fills the picture */
  folder: string;
  scan_id: string;
  /** A path; empty when nothing is selected */
  selected: string;
}

/** What SpaceKnife's rules know about a folder or file. */
export interface Insight {
  /** How something can be cleaned up */
  cleanup: "safe" | "tool" | "review" | "keep";
  what: string;
  app?: string;
  /** Of `survey`: what is said is of this folder, which the item is in */
  at?: string;
  command?: string;
  extension_pack_id?: string;
  from_extension_pack?: string;
  note?: string;
  rule?: string;
  why?: string;
}

/**
 * Conditions on a file or folder; all that are given have to hold. In names, `*` is any text and
 * `?` a character, and one with a `/` at its end is a folder's only. Case matters where paths start
 * with `/`.
 */
export interface IsArgs {
  /** In `any` only: a name for this way to be one, given with each row as `as`. */
  as?: string | null;
  /** One of these lies next to it, directly in the same folder. */
  beside?: string[];
  /** Each of these lies next to it. */
  beside_all?: string[];
  /** None of these lies next to it. */
  beside_none?: string[];
  /** A member of one of these sets lies next to it, as for `has_set`. */
  beside_set?: string[];
  /** A file class: `video`, `image`, `code` … */
  class?: string | null;
  /** Files only: a filter as `find` takes it. */
  filter?: string | null;
  /** One of these lies directly in it (a kind of folder is often told best by a file in it). */
  has?: string[];
  /** Each of these lies directly in it. */
  has_all?: string[];
  /** None of these lies directly in it. */
  has_none?: string[];
  /**
   * A member of one of these sets lies directly in it. Of those sets only the conditions on the
   * item itself count, not `in`, `not_in`, `directly_in` and `outermost`.
   */
  has_set?: string[];
  /** So many levels below the place that is looked at: 1 for what lies directly in it. */
  level?: number | null;
  max_size?: number | null;
  /** Bytes on disk at least, of a folder all that is in it. */
  min_size?: number | null;
  /** It is called one of these. */
  name?: string[];
  /** It is called none of these. */
  name_none?: string[];
  newer_than_days?: number | null;
  /** Modified longer ago than so many days (a folder: when itself was, not what is in it). */
  older_than_days?: number | null;
  /**
   * Its path ends with one of these: folders with `/` between them, and its own name last. With a
   * `/` in front as well: that is all of its path below the drive.
   */
  path?: string[];
  /** Its path ends with none of these. */
  path_none?: string[];
  /**
   * What SpaceKnife's own rules say of the item itself, one of: `clean` (it can be cleaned up),
   * `clean_by_name` (so, but judged by the name alone, as `build`), `keep`, `left_out` (a rule
   * knows its name but leaves out this place, such as a part of an installed program).
   */
  rule?: string[];
  /** They say none of these. */
  rule_none?: string[];
  /** The language of `filter`: `skf` (default) or `everything`. */
  syntax?: string | null;
}

/** A file or folder. */
export interface Item {
  kind: "file" | "dir" | "link" | "other";
  logical_size: number;
  name: string;
  path: string;
  size_on_disk: number;
  size_on_disk_text: string;
  /** Its file class; only in `largest_files` */
  class?: string | null;
  /** Of a folder, one of the first 60 in a list */
  contents?: LooksLike;
  /** Of a folder: everything in it, at any depth */
  files?: number;
  /** `access_denied`: it could not be read; `pending`: it was not read yet; `hidden` … */
  flags?: string[];
  folders?: number;
  modified?: string | null;
}

/** Finer than a class: a language, a format. */
export interface KindTotal {
  files: number;
  kind: string;
  size_on_disk: number;
  size_on_disk_text: string;
}

/** A place that SpaceKnife knows and that the path leads through: Steam's library, a Git repository. */
export interface KnownPlace {
  /** The rule's */
  id: string;
  kind: "game" | "dev" | "cache" | "vm" | "ai" | "browser" | "chat" | "cloud" | "media" | "backup" | "software" | "system";
  path: string;
  /** `name_only`: anybody can call a folder that */
  sure: "known" | "name_only";
}

/**
 * What a folder looks like, by the names, extensions and sizes of what is in it. Names can say
 * what they like: no reason to delete anything.
 */
export interface LooksLike {
  looks_like: FolderKind;
  also_like?: FolderKind;
  /** So many of them, side by side */
  how_many?: number;
  /** Of the three kinds of files that take the most, by their names (`Material`) */
  percent?: Record<string, number>;
  sure?: "medium" | "high";
}

export interface Match {
  logical_size: number;
  name: string;
  path: string;
  size_on_disk: number;
  size_on_disk_text: string;
  files?: number;
  /** Only `folder`; a file has none */
  kind?: "file" | "folder";
  modified?: string | null;
}

/** What a file is, by its name, extension and size */
export type Material = "model_weights" | "training_checkpoints" | "training_logs" | "data_files" | "scientific_data" | "astronomy_images" | "raw_photos" | "pictures" | "video" | "video_projects" | "audio" | "audio_projects" | "design_files" | "models_3d" | "source_code" | "version_history" | "build_output" | "code_packages" | "programs" | "installers" | "game_assets" | "game_images" | "virtual_disks" | "disk_images" | "archives" | "backups" | "databases" | "logs" | "crash_dumps" | "documents" | "ebooks" | "text_and_settings" | "fonts" | "mail" | "map_data" | "medical_images" | "genome_data" | "temporary_files" | "app_data" | "game_data" | "chat_data" | "cache_data" | "system_data" | "unknown_extension" | "no_extension";

/** How much is in something: files, bytes, and when the newest and the oldest file changed. */
export interface MeasureArgs {
  /** The space by file class as well. */
  by_class?: boolean;
  /** Only files that this filter matches, as `find` takes it. */
  filter?: string | null;
  /** Only files that lie in members of one of these sets, or are one. */
  in?: string[];
  largest?: number;
  /** List so many of the files modified last, and of the largest (at most 20). */
  newest?: number;
  syntax?: string | null;
  /**
   * Leave out what lies in members of these sets, and files that are members themselves. The
   * table's own set: what lies in another of its members counts for that one only.
   */
  without?: string[];
}

/** A `measure` of a survey. */
export interface Measured {
  files: number;
  first_change: At | null;
  last_change: At | null;
  logical_size: number;
  size_on_disk: number;
  by_class?: ClassSum[];
  largest?: BigFile[];
  newest?: BigFile[];
  unread_folders?: number;
}

export interface Move {
  /**
   * `file_id`: by the file system's own number of it. `name_size_time`: by name, size and time, so
   * very likely
   */
  by: "file_id" | "name_size_time";
  files: number;
  from: MoveEnd;
  /** `files`: some files of one folder went to another */
  kind: "file" | "folder" | "files";
  /** It is in the same folder as before, under another name */
  renamed: boolean;
  to: MoveEnd;
  changed_files?: number;
  grown?: number;
  /** Of a folder: the files it had, and how many of them are known to be there */
  left_files?: number;
  matched_percent?: number;
}

/** One end of a move: the path below the folder compared, and how large what moved is there. */
export interface MoveEnd {
  path: string;
  size: number;
  size_on_disk: number;
  size_text: string;
}

export interface MovedFiles {
  left_files: number;
  right_files: number;
}

export interface MovedPart {
  files: number;
  size: number;
  size_on_disk: number;
  size_text: string;
  /** Items of which nothing else is left */
  count?: number;
}

export interface Moves {
  count: number;
  files: number;
  from: Sizes;
  items: Move[];
  to: Sizes;
  more?: number;
}

/** No arguments; any given are ignored (some clients add one to every call). */
export type NoArgs = Record<string, unknown>;

export interface NotCompared {
  path: string;
  side: string;
  why: string;
}

export interface NotDone {
  what: string;
  why: string;
}

export interface NotScanned {
  path: string;
  location?: Whereabouts;
}

export interface OnOneSide {
  files: number;
  kind: "file" | "folder";
  path: string;
  size: number;
  size_on_disk: number;
  size_text: string;
  /** How much of it is on the other side, under another path */
  moved?: MovedPart;
  moved_from?: OtherEnd;
  moved_to?: OtherEnd;
}

export interface OnScreen {
  colors: ShowColors | null;
  depth: number;
  filter: string;
  folder: string;
  scan_id: string;
  /** A path; empty when nothing is selected */
  selected: string;
  visual: ShowVisual | null;
}

export interface OneSide {
  /** Of all, not only of those listed */
  count: number;
  files: number;
  items: OnOneSide[];
  size: number;
  size_on_disk: number;
  size_text: string;
  /** So many are not listed */
  more?: number;
  moved?: MovedPart;
}

export interface OnlineOnly {
  bytes: number;
  bytes_text: string;
  files: number;
}

export interface OtherEnd {
  path: string;
}

export interface PartOf {
  files: number;
  kind: Material;
  percent: number;
  size_on_disk: number;
}

/** What space is used for */
export type Purpose = "models_and_training" | "data" | "photos_and_pictures" | "astronomy" | "video" | "audio" | "design_and_3d" | "code" | "build_and_packages" | "games" | "virtual_machines" | "software" | "archives_and_installers" | "backups" | "databases" | "documents" | "chat" | "caches" | "logs_and_temporary" | "system" | "other";

export interface PurposeArgs {
  /** A scan's id. */
  scan_id: string;
  /** Folders to name in each group, largest first (default 8, at most 100). */
  folders?: number | null;
  /** The folder to sort, an absolute path (default: the whole scan). */
  path?: string | null;
}

export interface PurposeFolder {
  /** What put it there */
  by: "rule" | "place" | "contents" | "files";
  files: number;
  path: string;
  size_on_disk: number;
  size_on_disk_text: string;
  looks_like?: FolderKind;
  /** The rest of it is in other groups */
  only_some_of_it?: boolean;
  sure?: "medium" | "high";
}

export interface PurposeGroup {
  files: number;
  folders: PurposeFolder[];
  percent: number;
  purpose: Purpose;
  size_on_disk: number;
  size_on_disk_text: string;
  /** Folders that are not listed */
  more_folders?: number;
  more_size_on_disk?: number;
}

/**
 * What the user pointed the plugin to in the window: the event `quote`, for a page that says
 * `takes = ["quote"]`.
 */
export interface Quote {
  from: "items" | "view" | "class" | "special";
  items: QuoteItem[];
  scan_id: string;
  /** So many were pointed to; `items` has the largest of them, 50 at most */
  total: number;
  class?: string;
  filter?: string;
  filter_syntax?: string;
  /** Of a snapshot: when the scan that it kept was made */
  snapshot_of?: string;
  special?: QuotedSpace;
  view?: QuotedView;
}

/** One thing the user pointed to; `kind` tells which it is. */
export type QuoteItem = QuotedItem | QuotedRest | QuotedClass;

/** All files of a class in a folder. */
export interface QuotedClass {
  class: string;
  files: number;
  in: string;
  kind: "class";
  size_on_disk: number;
}

export interface QuotedItem {
  kind: "file" | "dir" | "link" | "other";
  logical_size: number;
  modified: string | null;
  path: string;
  size_on_disk: number;
  about?: Insight;
  class?: string | null;
  files?: number;
  flags?: string[];
  folders?: number;
  location?: Whereabouts;
}

/** The many small ones of a folder that the picture shows as one. */
export interface QuotedRest {
  count: number;
  in: string;
  kind: "rest";
  size_on_disk: number;
}

export interface QuotedSpace {
  name: string;
  size_on_disk: number;
}

export interface QuotedView {
  color_mode: string;
  levels: number;
  visual: string;
}

/** What kind of machine an address is. */
export type Reach = "public" | "loopback" | "lan";

export interface Refusal {
  path: string;
  reason: string;
}

export interface Same {
  files: number;
  size: number;
  size_text: string;
}

export interface Saved {
  saved: boolean;
}

/** A scan, or a snapshot that is open. */
export interface Scan {
  elapsed_s: number;
  errors: number;
  files: number;
  /** Of a snapshot: when the scan that it kept was made */
  finished_at: string | null;
  folders: number;
  /** Files and folders together */
  items: number;
  logical_size: number;
  method: "hard" | "mft" | "snapshot";
  /** The drives and folders that were scanned */
  roots: string[];
  scan_id: string;
  size_on_disk: number;
  size_on_disk_text: string;
  source: "scan" | "snapshot";
  /** `done`: read to its end; `cancelled`: only what it had read by then is in it */
  state: "queued" | "scanning" | "done" | "cancelled" | "failed";
  current_path?: string;
  /** Files with several hard links are counted once per link here, and why */
  hard_links?: string;
  message?: string;
  /** What else there is to know, for `scan` */
  note?: string;
  /** While it is scanned: 0 to 1; null while nobody knows */
  progress?: number | null;
  /** While it is scanned: seconds */
  remaining_s?: number | null;
  /** The snapshot that was kept of it, for `open_snapshot` */
  snapshot?: string;
  unreadable_folders?: number;
}

export interface ScanArgs {
  /**
   * Folders or drives to scan, as absolute paths: `C:\`, `D:\Games`, `/home/lenny`, `/` (one
   * path, or a list). Network paths (`\\server\share`) are not scanned here.
   */
  paths: string[];
  /**
   * How to read: `auto` (the default: on Windows, a whole NTFS drive is read from its master
   * file table, much faster, when SpaceKnife already has administrator rights; it never asks
   * for them here) or `hard` (list every folder).
   */
  method?: string | null;
  /**
   * Seconds to wait for the scan to finish (default 45, at most 3600; 0: return at once).
   * A scan still running is answered with its progress and id: ask `scan_status` later
   * (many clients give up on a call after 60 seconds).
   */
  wait_seconds?: number | null;
}

/**
 * All that a plugin without `scan.read` learns of a scan it asked for. The user can take that
 * permission back at any time.
 */
export interface ScanBegun {
  /** What was asked for; the scan can be of other places as well */
  roots: string[];
  scan_id: string;
  state: "queued" | "scanning" | "done" | "cancelled" | "failed";
  finished_at?: string;
  note?: string;
}

export interface ScanIdArgs {
  /** A scan's id, from `scan`, `list_scans` or `open_snapshot`. */
  scan_id: string;
}

/** What `scan` answers: without `scan.read` only that it began or is over (`"files" in scan` tells). */
export type ScanOrBegun = Scan | ScanBegun;

export interface Scans {
  scans: Scan[];
}

/** What a folder was seen to be by */
export type SeenBy = "share" | "numbered_checkpoints" | "training_state" | "training_logs" | "model_config" | "dataset_splits" | "dataset_info" | "camera_names" | "dated_folders" | "photo_catalog" | "camera_card" | "astronomy_frames" | "many_small_pictures" | "project_file" | "git" | "game_engine_project" | "game_runtime" | "game_manifest" | "vm_config" | "uninstaller" | "python_environment" | "video_disc" | "home_folders" | "alike_folders" | "several_inside" | "one_folder" | "one_large_file";

/**
 * Conditions on a file or folder; all that are given have to hold. In names, `*` is any text and
 * `?` a character, and one with a `/` at its end is a folder's only. Case matters where paths start
 * with `/`.
 */
export interface SetArgs {
  /**
   * It is one of these as well: alternatives, each with conditions of its own. The first that
   * holds counts, with its `as`.
   */
  any?: IsArgs[];
  /** In `any` only: a name for this way to be one, given with each row as `as`. */
  as?: string | null;
  /** One of these lies next to it, directly in the same folder. */
  beside?: string[];
  /** Each of these lies next to it. */
  beside_all?: string[];
  /** None of these lies next to it. */
  beside_none?: string[];
  /** A member of one of these sets lies next to it, as for `has_set`. */
  beside_set?: string[];
  /** A file class: `video`, `image`, `code` … */
  class?: string | null;
  /** The folder it lies in is a member of one of these sets. */
  directly_in?: string[];
  /** Files only: a filter as `find` takes it. */
  filter?: string | null;
  /** One of these lies directly in it (a kind of folder is often told best by a file in it). */
  has?: string[];
  /** Each of these lies directly in it. */
  has_all?: string[];
  /** None of these lies directly in it. */
  has_none?: string[];
  /**
   * A member of one of these sets lies directly in it. Of those sets only the conditions on the
   * item itself count, not `in`, `not_in`, `directly_in` and `outermost`.
   */
  has_set?: string[];
  /** It lies in a member of one of these sets, at any depth. */
  in?: string[];
  /** What can be in it: `folder` (default), `file` or `any`. */
  kind?: string | null;
  /** So many levels below the place that is looked at: 1 for what lies directly in it. */
  level?: number | null;
  max_size?: number | null;
  /** Bytes on disk at least, of a folder all that is in it. */
  min_size?: number | null;
  /** It is called one of these. */
  name?: string[];
  /** It is called none of these. */
  name_none?: string[];
  newer_than_days?: number | null;
  /** It lies in no member of any of these sets. */
  not_in?: string[];
  /** Modified longer ago than so many days (a folder: when itself was, not what is in it). */
  older_than_days?: number | null;
  /** Only the outermost: one in another one of them is none. */
  outermost?: boolean;
  /**
   * Its path ends with one of these: folders with `/` between them, and its own name last. With a
   * `/` in front as well: that is all of its path below the drive.
   */
  path?: string[];
  /** Its path ends with none of these. */
  path_none?: string[];
  /**
   * What SpaceKnife's own rules say of the item itself, one of: `clean` (it can be cleaned up),
   * `clean_by_name` (so, but judged by the name alone, as `build`), `keep`, `left_out` (a rule
   * knows its name but leaves out this place, such as a part of an installed program).
   */
  rule?: string[];
  /** They say none of these. */
  rule_none?: string[];
  /** The language of `filter`: `skf` (default) or `everything`. */
  syntax?: string | null;
}

export interface ShowArgs {
  /** true: put everything back as it was before you changed it. */
  back?: boolean | null;
  /** What the colours mean: type of file, age, branch (the top folder) or flat (nothing). */
  colors?: ShowColors | null;
  /** How many levels of folders are drawn, 1 to 15. */
  depth?: number | null;
  /** Show only what matches, in SpaceKnife's filter syntax (`*.mp4;>1gb`); "" shows all again. */
  filter?: string | null;
  /** Paths to mark in the picture (one, or a list of at most 20). */
  highlight?: string[] | null;
  /** One short sentence for the user, shown with it as your words. */
  note?: string | null;
  /** Go there: a folder fills the picture, a file is selected in its folder. */
  path?: string | null;
  /** Point at a part of the window, for "where do I …" questions. */
  point_at?: ShowPoint | null;
  /** Which scan; without: the one on the screen. */
  scan_id?: string | null;
  /** The picture: treemap (areas), flame (folders in rows) or polar (folders in rings). */
  visual?: ShowVisual | null;
}

export type ShowColors = "type" | "age" | "branch" | "flat";

/**
 * The parts of the window that can be pointed at. Nothing in it deletes, confirms, allows or
 * takes a key: nobody can be led there (docs/plugins.md, section 5.2).
 */
export type ShowPoint = "breadcrumbs" | "filter" | "visuals" | "depth" | "colors" | "basket" | "details" | "progress" | "free_space";

/** The pictures of a scan. */
export type ShowVisual = "treemap" | "flame" | "polar";

export interface Shown {
  done: string[];
  not_done: NotDone[];
  on_screen: OnScreen;
}

export interface Sign {
  sign: SeenBy;
  value: number;
  of?: Material;
}

export interface Sizes {
  size: number;
  size_on_disk: number;
  size_text: string;
}

/** A snapshot that SpaceKnife kept of a scan. */
export interface Snapshot {
  files: number;
  items: number;
  /** For `open_snapshot` */
  path: string;
  roots: string[];
  saved: string;
  size_on_disk: number;
  size_on_disk_text: string;
}

export interface SnapshotArgs {
  /** A snapshot file's path, from `list_snapshots`. */
  path: string;
}

export interface Snapshots {
  snapshots: Snapshot[];
}

export interface StageArgs {
  /** Absolute paths of files or folders inside the scan (one path, or a list). */
  paths: string[];
  /** A scan's id (open in the app). */
  scan_id: string;
}

export interface Staged {
  note: string;
  added?: number;
  already_covered?: number;
  basket?: Basket;
  merged?: number;
  not_in_scan?: string[];
  refused?: Refusal[];
  replaced?: number;
}

export interface Stored {
  value: unknown;
}

export interface SurveyArgs {
  /** A scan's id. */
  scan_id: string;
  /** Instead of `sets` and `tables`: the `next` of the answer before, for its next rows. */
  next?: string | null;
  /** Only below this absolute path (default: the whole scan). */
  path?: string | null;
  /** Kinds of folders or files, by names of your choice (at most 32). */
  sets?: Record<string, SetArgs>;
  /** The tables to make, by names of your choice (at most 16). */
  tables?: Record<string, TableArgs>;
}

/** A row of a table: of an item (`of`), or of a group (`group_by`: then it has `by`). */
export interface SurveyRow {
  /** Which of the set's alternatives it is, by the name that one has (`as`) */
  as?: string;
  beside?: string[];
  beside_more?: number;
  /** Of a group: its value of each thing that is grouped by */
  by?: Record<string, string | null> | null;
  by_class?: ClassSum[];
  cleanup?: Insight | null;
  files?: number;
  first_change?: At | null;
  flags?: string[];
  /** By the name of the set: how many members are in it, and one of them */
  holding?: Record<string, Holding>;
  inside?: string[];
  inside_except?: string[];
  inside_except_more?: number;
  /** How many more there are than `inside` has */
  inside_more?: number;
  items_in_it?: number;
  kind?: "file" | "folder";
  largest?: BigFile[];
  last_change?: At | null;
  location?: Whereabouts;
  logical_size?: number;
  measures?: Record<string, Measured>;
  modified?: string | null;
  newest?: BigFile[];
  /** By the name of the set: the member it belongs to */
  owner?: Record<string, string | null>;
  path?: string | null;
  size_on_disk?: number;
  too_long?: boolean;
  unread_folders?: number;
}

export interface SurveyTable {
  /** There are more than can be had, even with `next` */
  cut: boolean;
  /** The rest comes with `next` */
  more: boolean;
  rows: SurveyRow[];
  /** Rows there are in all */
  total: number;
}

export interface Surveyed {
  /** Items that were looked at */
  items: number;
  /** For the next page */
  next: string | null;
  tables: Record<string, SurveyTable>;
  took_ms?: number;
  under?: string;
}

/** Either a row for each member of a set (`of`), or a row for each value of something (`group_by`). */
export interface TableArgs {
  /** With `of`: which of these names lie next to each. */
  beside?: string[];
  /** With `of`: what SpaceKnife's rules say about each: what it is and how it can be cleaned up. */
  cleanup?: boolean;
  /**
   * One or two of `class`, `ext`, `year`, `month` or the name of a set (the nearest member of it):
   * every file counts once.
   */
  group_by?: string[];
  /** With `of`: how many members of each of these sets lie in each, at any depth, and one of them. */
  holding?: string[];
  /** With `group_by`: only files in members of these sets. */
  in?: string[];
  /** With `of`: which of these names lie directly in each (`*`: any; 40 are shown at most). */
  inside?: string[];
  /** With `of`: the names directly in each that are none of these. */
  inside_except?: string[];
  /** Rows in a page (default 200, at most 5000). */
  limit?: number | null;
  /** With `group_by`: what is counted. */
  measure?: MeasureArgs;
  /** With `of`: how much is in each, under names of your choice, with different things left out. */
  measures?: Record<string, MeasureArgs>;
  /** The set whose members are the rows. */
  of?: string | null;
  /** With `of`: the nearest member of each of these sets that a row's item is, or lies in. */
  owner?: string[];
  /** With `of`: only members in which a member of this set lies, at any depth. */
  owning?: string | null;
  /** With `of`: only members in which none of this set lies. */
  owning_none?: string | null;
  /** With `of`: `size` (largest first; default), `name` or `modified`. */
  sort?: string | null;
}

export interface TakenOut {
  basket: Basket;
  not_there: string[];
  not_yours: string[];
  taken_out: string[];
}

export interface ThisApp {
  version: string;
}

export interface ThisPlugin {
  id: string;
  version: string;
}

/** A tool, as a model's function calls describe it. */
export interface ToolSpec {
  description: string;
  input_schema: Record<string, unknown>;
  name: string;
  read_only: boolean;
  title: string;
}

export interface UnstageArgs {
  /** Paths of items this plugin put into the basket (one path, or a list); without: all of them. */
  paths?: string[];
}

/** Of something that is not, or not only, on this computer. */
export interface Whereabouts {
  drive?: "local" | "lan" | "network" | "cloud" | "host" | "other";
  drive_is?: string;
  holds_synced_folder_of?: string[];
  /** What happens elsewhere when it is deleted here */
  if_deleted?: string;
  not_scanned?: string;
  only_online?: OnlineOnly;
  synced_by?: string[];
}

/** Every tool of `sk.tools.call`: what it takes, and what it answers. */
export interface Tools {
  /**
   * Folders of a scan that SpaceKnife recognises (caches, temporary files, build output, installers, app data), largest first, with what each is, whether it is safe to clean, and how (some only with the app's own tool or command, which is shown, not run); how many there are and how large in all. Each kind's explanation is given once, under `about`. `location` is there for one that is not only on this computer (kept in sync by a cloud service, on a server): deleting it has effects elsewhere. One with `from_extension_pack` is the claim of an extension pack's author, not SpaceKnife's: it has no explanation, and may be wrong. `contents` says what lies in it (see `describe`): if that is something else than the folder is known for, tell the user.
   *
   * Needs "scan.read".
   */
  cleanup_candidates: { args: CleanupArgs; answer: Candidates };
  /**
   * Close a scan this assistant opened, to free its memory.
   *
   * Needs "scan.start" or "snapshots.read".
   */
  close_scan: { args: ScanIdArgs; answer: Closed };
  /**
   * Compare two folders item by item, matched by their path inside each folder: what is only on one side (a folder only there counts as one item, with its files), and the files whose size (or also modified time) differs; how many are the same. For checking a copy or a backup, or two versions of a folder. What is on one side only may be on the other side under another path, moved or renamed: `moved` lists that (it stays in `only_left` and `only_right`, whose `moved` says how much of them it is). The folders come from scans: two scans, or one scan holding both. Names, sizes and times only: the files' contents are not read.
   *
   * Needs "scan.read".
   */
  compare_folders: { args: CompareArgs; answer: Comparison };
  /**
   * What is in SpaceKnife's Delete basket now, and how much space deleting it would free.
   *
   * Needs "basket.stage".
   */
  deletion_basket: { args: NoArgs; answer: Basket };
  /**
   * What is at a path of a scan: size on disk and logical, files and folders below, the largest files, the space by class (SpaceKnife's file classes: the files of a recognised folder, such as a program, a game or a code repository, take its class whatever their extension), the largest items in it, and what SpaceKnife knows about the folder (which app it belongs to, whether and how it can be cleaned up). `location` is there when it is not only on this computer: a cloud service keeps it in sync, some of its files are only online, or it is on another computer's drive; tell the user before suggesting to delete it. `not_scanned` lists the folders in it the scan did not go into (other drives, folders only online), whose sizes are not in the totals. `contents` says what a folder looks like by the names, extensions and sizes of what is in it, how sure that is, and what it is made of; where `about` knows the folder, `about` comes first. It is no reason to delete anything: names can say what they like.
   *
   * Needs "scan.read".
   */
  describe: { args: DescribeArgs; answer: Described };
  /**
   * Find files in a scan with SpaceKnife's filter syntax or Everything's (see the query and syntax parameters), largest first (or by name), with the number and size of all the matching files. In the Everything syntax a folder that matches as a whole is one result, with everything in it.
   *
   * Needs "scan.read".
   */
  find: { args: FindArgs; answer: Found };
  /**
   * The items of a folder in a scan, largest first (or by name), with their sizes and how many files and folders each holds. `contents` says of the first folders what they look like by what is in them (see `describe`), with the percentages of what takes the most.
   *
   * Needs "scan.read".
   */
  list_children: { args: ChildrenArgs; answer: Children };
  /**
   * The drives and mounted volumes of this computer: size, used and free space, file system, kind (system, removable, network). `location` says where the data of one is that is not this computer's own (a server, a cloud service).
   *
   * Needs "scan.start".
   */
  list_drives: { args: NoArgs; answer: Drives };
  /**
   * The scans open now (in the app: also the ones the user opened), with their ids, roots and totals.
   *
   * Needs "scan.read".
   */
  list_scans: { args: NoArgs; answer: Scans };
  /**
   * Saved scans (the app keeps one after every scan; an assistant's scans are not saved): when, which roots, how large.
   *
   * Needs "snapshots.read".
   */
  list_snapshots: { args: NoArgs; answer: Snapshots };
  /**
   * Open a saved scan, one `list_snapshots` lists, as a scan (no rescan; it shows the disk as it was then).
   *
   * Needs "snapshots.read".
   */
  open_snapshot: { args: SnapshotArgs; answer: Scan };
  /**
   * Scan folders or drives (read only: nothing on them changes) and wait for the result. Returns the scan's id and its totals (no totals for a plugin without `scan.read`). Large drives take minutes; a scan still running when the wait ends is answered with its progress.
   *
   * Needs "scan.start".
   */
  scan: { args: ScanArgs; answer: ScanOrBegun };
  /**
   * A scan's state and totals, or its progress while it runs.
   *
   * Needs "scan.read".
   */
  scan_status: { args: ScanIdArgs; answer: Scan };
  /**
   * Needs "view.control" and "scan.read".
   */
  show: { args: ShowArgs; answer: Shown };
  /**
   * The space of a folder (or a whole scan) sorted by what it is for: models and training, pictures, code, games, caches … A large folder is taken apart, and folders in different places that serve the same purpose come together, largest first. Every byte is in exactly one group. `by` says what put a folder there: `rule` (SpaceKnife knows it), `place` (it lies where programs or the system keep their things), `contents` (what it looks like by what is in it, with how sure that is) or `files` (loose files, by their extensions). A good start for telling the user where the space went; it says nothing about what may be deleted.
   *
   * Needs "scan.read".
   */
  sort_by_purpose: { args: PurposeArgs; answer: ByPurpose };
  /**
   * Put files or folders into SpaceKnife's Delete basket for the user to review in the app. Nothing is deleted: the user decides there and deletes (or takes them out). Protected items (system folders, programs, drive roots) are refused, with why. An item with a `location` is not only on this computer: tell the user what its `if_deleted` says.
   *
   * Needs "basket.stage" and "scan.read".
   */
  stage_for_deletion: { args: StageArgs; answer: Staged };
  /**
   * Several questions about a whole scan, answered in one call: use it instead of `describe` or `find` for one folder after the other. First give names to `sets` of folders or files: by what they are called, by what lies in them (`has`) or next to them (`beside`), by size, age or class. Then ask for `tables`, each of one of two kinds. With `of`, a row for each member of a set: `owner` adds the nearest member of other sets that it lies in (or is), `measures` how much is in it, with other sets left out where you say so. With `group_by`, a row for each class, ext, year, month or member of a set, in which every file counts once. Sets may refer to each other, tables only to sets. Sizes are bytes. When the answer has a `next`, there are more rows: call again with scan_id and next only.
   *
   * Needs "scan.read".
   */
  survey: { args: SurveyArgs; answer: Surveyed };
  /**
   * Needs "basket.stage".
   */
  unstage_own: { args: UnstageArgs; answer: TakenOut };
}
