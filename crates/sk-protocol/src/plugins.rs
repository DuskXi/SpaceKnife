//! Plugins (docs/plugins.md): what is installed, what one asks for, the user's switches.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::macros::str_enum;
use crate::place::PlaceKind;
use crate::validate::{self as v, Validate, ValidationResult};
use crate::view::LitPart;

str_enum! {
    pub enum PluginSourceKind {
        /// a folder or `.skplugin` file on this computer
        File = "file",
        Official = "official",
        /// a third party's, in the signed catalog
        Listed = "listed",
        /// a repository address the user typed
        Repository = "repository",
    }
}

str_enum! {
    pub enum PluginState {
        Good = "good",
        /// not for this program, version or system
        Unfit = "unfit",
        /// not the files the user agreed to
        Changed = "changed",
        /// gone or unreadable
        Broken = "broken",
    }
}

str_enum! {
    pub enum PluginNoticeKind {
        See = "see",
        Send = "send",
        Do = "do",
        Content = "content",
        Risk = "risk",
        Source = "source",
    }
}

str_enum! {
    pub enum PluginFileChange {
        Added = "added",
        Removed = "removed",
        Changed = "changed",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginSource {
    pub kind: PluginSourceKind,
    /// A repository's address, the plugin's folder in it, the release's tag and the commit
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub commit: String,
    /// The commit was confirmed with the repository's own host
    #[serde(default)]
    pub verified: bool,
    /// The host of the user's proxy, when only that could be asked; "" else
    #[serde(default)]
    pub via: String,
}

/// What the last look at an installed plugin's repository found.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginUpdate {
    /// A newer version there is; "" for none
    pub version: String,
    /// It was installed without a release, and there is another commit by now
    pub commits: bool,
    /// The author put the tag of the installed version on another commit
    pub retagged: bool,
    /// Why nothing is known; "" else
    pub problem: String,
}

/// Something another version has otherwise than the installed one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginChange {
    pub text: String,
    /// It asks for more, or sends something elsewhere or in another way
    pub more: bool,
}

/// A line of what the program says about a plugin (docs/plugins.md, section 9).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginNotice {
    pub kind: PluginNoticeKind,
    pub text: String,
    /// Said after `text`, stressed; "" for nothing
    #[serde(default)]
    pub strong: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginPermission {
    /// `scan.read`, `net` …
    pub name: String,
    pub title: String,
    /// What it lets a plugin do, in the program's words
    pub what: String,
    /// Why, in the author's words
    pub why: String,
    pub allowed: bool,
    /// The version it replaces did not ask for it
    #[serde(default)]
    pub new: bool,
    /// Its answers have names and paths of the user's files in them
    #[serde(default)]
    pub shows: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginChangedFile {
    pub change: PluginFileChange,
    pub path: String,
}

/// An address a plugin sends requests to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginEndpoint {
    pub id: String,
    pub title: String,
    /// "" while the user has not typed it
    pub url: String,
    pub placeholder: String,
    /// The author fixed it
    pub fixed: bool,
    /// `public`, `loopback` (this computer), `lan`; "" without an address
    pub reach: String,
    /// One the author fixed: the user ticked it, requests may go there
    #[serde(default)]
    pub allowed: bool,
    /// Not in the installed version
    #[serde(default)]
    pub new: bool,
    /// For one the user types, while it is empty: an address on this computer to offer
    #[serde(default)]
    pub suggest: String,
}

/// A key a plugin's requests need; its value is never here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginSecret {
    pub id: String,
    pub title: String,
    /// The address it goes to, and no other
    pub endpoint: String,
    pub set: bool,
    /// It was typed for another address than there is now: not sent until the user says so
    pub other_address: bool,
    /// Where it is ([`PluginKeyPlace`]); "" without
    pub kept: String,
    /// It was typed, and isn't there any more (`set` is false): kept only until the program ended,
    /// or on another computer, or deleted in the system's own window
    #[serde(default)]
    pub gone: bool,
}

str_enum! {
    /// Where the keys of plugins can be kept.
    pub enum PluginKeyPlace {
        /// the system's credential store, on this computer
        System = "system",
        /// a file in the copy's folder, encrypted with a passphrase
        Sealed = "sealed",
        /// a file in the copy's folder that whoever has the folder can read
        File = "file",
        /// nowhere: until the program ends
        Memory = "memory",
    }
}

/// Where the keys of all plugins are kept, said before one is typed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginKeys {
    /// Where they can be here; with one there is nothing to choose
    pub offers: Vec<PluginKeyPlace>,
    /// Where the next one goes
    pub place: PluginKeyPlace,
    /// Why the system's credential store can't be used; "" when it can, or isn't meant here
    pub no_system: String,
    /// There is a file with a passphrase
    pub sealed: bool,
    /// and it has not been typed since the program started
    pub locked: bool,
    /// A portable copy: a folder that can be carried away
    pub portable: bool,
}

str_enum! {
    pub enum PluginSettingKind {
        Text = "text",
        Number = "number",
        Switch = "switch",
        Choice = "choice",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginSettingOption {
    pub value: String,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginSetting {
    pub key: String,
    pub title: String,
    pub description: String,
    pub kind: PluginSettingKind,
    pub value: serde_json::Value,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub options: Vec<PluginSettingOption>,
}

str_enum! {
    pub enum PluginWhen {
        Always = "always",
        /// a scan is open
        Scan = "scan",
        /// something is selected in it
        Selection = "selection",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginCommand {
    pub id: String,
    pub title: String,
    pub when: PluginWhen,
}

str_enum! {
    /// Where the program offers a plugin besides the menus (docs/plugins.md, section 5.3).
    pub enum PluginPlaceName {
        /// an icon in the title bar
        Title = "title",
        /// a card on the start page
        Start = "start",
        /// a button when a scan is done
        ScanDone = "scan-done",
        /// a button in the details of what is selected
        Details = "details",
    }
}

str_enum! {
    /// Where its page is shown.
    pub enum PluginOpens {
        /// a column beside the picture
        Left = "left",
        Right = "right",
        /// a strip below it
        Bottom = "bottom",
        /// a tab of the window's main part
        Tab = "tab",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginPlace {
    pub place: PluginPlaceName,
    /// The command that is run there; "": it is just opened
    pub command: String,
    /// Its title
    pub title: String,
    /// The user wants to see it there
    pub shown: bool,
    /// The installed one is not offered there
    #[serde(default)]
    pub new: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginInfo {
    pub id: String,
    /// The plugin's own words, in the interface language where it has them
    pub name: String,
    pub description: String,
    pub version: String,
    pub author: String,
    pub license: String,
    pub homepage: String,
    /// A `data:` address of its icon; "" for none
    pub icon: String,
    pub source: PluginSource,
    /// It has a page of its own; else it is an extension pack
    pub code: bool,
    /// What it brings («12 条清理规则、类别配色»); "" for nothing
    pub contents: String,
    pub permissions: Vec<PluginPermission>,
    pub notices: Vec<PluginNotice>,
    pub endpoints: Vec<PluginEndpoint>,
    pub secrets: Vec<PluginSecret>,
    pub settings: Vec<PluginSetting>,
    pub commands: Vec<PluginCommand>,
    /// Where else it is offered
    pub places: Vec<PluginPlace>,
    /// Where its page can be, the first unless the user chose another
    pub opens: Vec<PluginOpens>,
    /// How wide it would like its column to be, and how high its strip; 0: it doesn't say
    #[serde(default)]
    pub width: i64,
    #[serde(default)]
    pub height: i64,
    /// Its page says itself when there is something to see in it
    #[serde(default)]
    pub waits: bool,
    /// The user can point it to things in the window (plugin.quote): it asks for them, and may read
    /// scans
    #[serde(default)]
    pub quotes: bool,
    /// The folder it runs from while it is written (plugin.follow); "" for the installed files
    #[serde(default)]
    pub following: String,
    /// Its page is doing something now: to open another plugin ends that
    #[serde(default)]
    pub busy: bool,
    /// The processor time of what was worked out for it since the program started (its own page
    /// not counted), ms
    #[serde(default)]
    pub cpu_ms: i64,
    /// Paths are given to it with the user's folder as `~`
    pub hide_home: bool,
    /// The user is asked before it puts something into the Delete basket
    pub ask_basket: bool,
    pub files: i64,
    pub bytes: i64,
    // of an installed one
    pub enabled: bool,
    pub state: PluginState,
    /// Why it can't be used; "" when it can
    pub problem: String,
    /// `state` changed: which files, as far as that is known
    pub changed_files: Vec<PluginChangedFile>,
    /// Unix seconds
    pub installed_at: i64,
    /// None: not looked for since the start
    #[serde(default)]
    pub update: Option<PluginUpdate>,
    /// The version `plugin.rollback` goes back to; "" for none
    #[serde(default)]
    pub previous: String,
    /// The user went back from it: what it stored is nowhere else, and goes when this is uninstalled,
    /// also with `keep_data`
    #[serde(default)]
    pub previous_apart: bool,
    /// What the user is told of it: information and advice. It works all the same
    #[serde(default)]
    pub advisories: Vec<PluginAdvisory>,
    /// The same of the version `plugin.rollback` goes back to
    #[serde(default)]
    pub previous_advisories: Vec<PluginAdvisory>,
}

/// Something the user is told of a plugin, for them to decide what to do.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginAdvisory {
    /// Its number in SpaceKnife's advisories; 0: the program found it out on this computer
    pub entry: i64,
    /// The day it was written; "" when that isn't said
    pub date: String,
    pub reason: String,
    pub advice: String,
    /// What `plugin.seen` takes for it: another one when it says something else later
    pub mark: String,
    /// The user has read it and put it away
    pub seen: bool,
    /// With the last one: how many more there are that aren't listed
    pub more: i64,
}

/// A plugin of one of the catalogs, or an official one that this program knows of by itself.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginOffer {
    pub id: String,
    pub name: String,
    pub description: String,
    /// A `data:` address of its icon; "" when it isn't known
    pub icon: String,
    /// A third party's that was looked at; else an official one
    pub listed: bool,
    /// It has a page of its own; else it is an extension pack
    pub code: bool,
    /// The newest version that runs here; "" for none
    pub version: String,
    /// Bytes to download
    pub size: i64,
    /// What it asks for, in the program's words
    pub permissions: Vec<String>,
    /// Why there is no version; "" else
    pub problem: String,
    /// The version that is installed; "" for none
    pub installed: String,
    /// Not in a catalog that was fetched: known by its name only
    pub by_name: bool,
}

/// What comes from SpaceKnife itself, signed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginCatalog {
    pub offers: Vec<PluginOffer>,
    /// Every place says that it has none, and none was ever fetched
    pub nowhere: bool,
    /// For trying out only: the folder the catalog comes from, which anybody could have signed
    pub tryout: String,
    /// When the official plugins' catalog was last fetched, Unix seconds; 0: never
    pub catalog_at: i64,
    /// When SpaceKnife's advisories were last fetched, Unix seconds; 0: never
    pub advisories_at: i64,
    /// The day they were made, as they say themselves
    pub advisories_made: String,
    /// They are so old that something may be missing
    pub old: bool,
    /// It is time to look again: the plugins page does with `plugin.catalog`
    pub due: bool,
    /// Why the last try to fetch them came to nothing; "" else
    pub problem: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
pub struct PluginCatalogParams {
    /// Also when it isn't due
    pub force: bool,
}

impl Validate for PluginCatalogParams {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginList {
    /// The switch over all plugins (`plugins.enabled`)
    pub enabled: bool,
    /// Why plugins with code can't run here; "" when they can
    pub no_code: String,
    /// The system has no sandbox here for the pages of plugins with code: one layer less
    #[serde(default)]
    pub no_sandbox: bool,
    pub plugins: Vec<PluginInfo>,
    /// Uninstalled ones whose data the user kept; `plugin.uninstall` deletes it
    #[serde(default)]
    pub left: Vec<PluginLeft>,
    /// When newer versions were last looked for, Unix seconds; 0: not since the start
    #[serde(default)]
    pub checked_at: i64,
    #[serde(default)]
    pub keys: Option<PluginKeys>,
    /// None: this build has no keys to check the catalogs with
    #[serde(default)]
    pub catalog: Option<PluginCatalog>,
    /// Why the list can't be read; "" when it can
    pub problem: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginInspectParams {
    /// A folder or `.skplugin` file
    #[serde(default)]
    pub path: String,
    /// Or an installed plugin whose files were changed, to agree to them as they are
    #[serde(default)]
    pub id: String,
    /// Or a git repository's `https://` address, with `#folder` where the plugin isn't at its top.
    /// Takes as long as the download does; `$/cancel` stops it
    #[serde(default)]
    pub repository: String,
    /// Or the id of one in the catalogs; downloaded as well
    #[serde(default)]
    pub catalog: String,
    /// The version to take from the repository or catalog; "": the newest that runs here
    #[serde(default)]
    pub version: String,
}

impl Validate for PluginInspectParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("path", &self.path, 0, 4096)?;
        v::str_len("id", &self.id, 0, 60)?;
        v::str_len("repository", &self.repository, 0, 500)?;
        v::str_len("catalog", &self.catalog, 0, 60)?;
        v::str_len("version", &self.version, 0, 60)
    }
}

/// The data of a plugin that isn't installed any more.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginLeft {
    pub id: String,
    pub name: String,
    pub version: String,
}

/// What installing would replace.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginReplaces {
    pub version: String,
    pub source: PluginSource,
    /// It was uninstalled before; only its data is still there
    #[serde(default)]
    pub left: bool,
    /// The same source: its data and keys go on
    pub same_source: bool,
    /// Whether it is the same author's isn't known: ask whether to go on with the data and keys
    pub ask_data: bool,
    /// What is otherwise than in the installed one
    #[serde(default)]
    pub changes: Vec<PluginChange>,
    /// The same version as the installed one; and the same files
    #[serde(default)]
    pub same_version: bool,
    #[serde(default)]
    pub same_files: bool,
    /// The user went back from this version; its data as it was then is kept, and gone after this.
    /// It can be the very version that is installed. Empty: none
    #[serde(default)]
    pub loses: String,
}

/// A plugin that was looked at; `plugin.install` installs exactly this.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginPreview {
    pub preview_id: String,
    pub plugin: PluginInfo,
    #[serde(default)]
    pub replaces: Option<PluginReplaces>,
    /// Why it can't be installed; empty: it can
    pub problems: Vec<String>,
    /// From a repository: the versions there are, newest first
    #[serde(default)]
    pub versions: Vec<String>,
    /// From a repository: why newer versions were passed over
    #[serde(default)]
    pub skipped: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginInstallParams {
    pub preview_id: String,
    /// Permission name → allowed; one that isn't named is not allowed
    #[serde(default)]
    pub permissions: BTreeMap<String, bool>,
    /// Endpoint id → ticked, of those the author fixed; one that isn't named is not used
    #[serde(default)]
    pub addresses: BTreeMap<String, bool>,
    #[serde(default = "crate::base::yes")]
    pub hide_home: bool,
    /// Where `ask_data`: go on with the data and keys of the one it replaces
    #[serde(default)]
    pub keep_data: bool,
    /// The marks of the advisories the dialog showed: they are not said once more
    #[serde(default)]
    pub seen: Vec<String>,
}

impl Validate for PluginInstallParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("preview_id", &self.preview_id, 1, 64)?;
        for name in self.permissions.keys() {
            v::str_len("permissions", name, 1, 40)?;
        }
        for id in self.addresses.keys() {
            v::str_len("addresses", id, 1, 40)?;
        }
        for mark in &self.seen {
            v::str_len("seen", mark, 1, 60)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginEnableParams {
    pub id: String,
    pub enabled: bool,
}

impl Validate for PluginEnableParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginSeenParams {
    pub id: String,
    /// `PluginAdvisory::mark` of those the user has read
    pub marks: Vec<String>,
}

impl Validate for PluginSeenParams {
    fn validate(&self) -> ValidationResult {
        for mark in &self.marks {
            v::str_len("marks", mark, 1, 60)?;
        }
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginPermissionParams {
    pub id: String,
    /// `scan.read`, `net` …
    pub permission: String,
    pub allowed: bool,
}

impl Validate for PluginPermissionParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)?;
        v::str_len("permission", &self.permission, 1, 40)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginPlaceParams {
    pub id: String,
    pub place: PluginPlaceName,
    pub shown: bool,
}

impl Validate for PluginPlaceParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

/// The plugins' ids in the order the user wants them, everywhere they are listed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginOrderParams {
    pub ids: Vec<String>,
}

impl Validate for PluginOrderParams {
    fn validate(&self) -> ValidationResult {
        v::list_len("ids", &self.ids, 0, 1000)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginAskBasketParams {
    pub id: String,
    pub ask: bool,
}

impl Validate for PluginAskBasketParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginHideHomeParams {
    pub id: String,
    pub hide_home: bool,
}

impl Validate for PluginHideHomeParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginFollowParams {
    pub id: String,
    /// The folder with the built plugin, chosen by the user; "" ends it
    pub folder: String,
    /// The user has been told that other computers can write into it
    #[serde(default)]
    pub sure: bool,
}

impl Validate for PluginFollowParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)?;
        v::str_len("folder", &self.folder, 0, 4096)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginFollowed {
    /// Not begun: the cloud service that keeps the folder the same on other computers. Ask the user,
    /// and say `sure`
    #[serde(default)]
    pub synced_by: String,
    pub list: PluginList,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginUninstallParams {
    pub id: String,
    /// Leave what it stored
    #[serde(default)]
    pub keep_data: bool,
}

impl Validate for PluginUninstallParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginIdParams {
    pub id: String,
}

impl Validate for PluginIdParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

/// A line a plugin's page printed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginLogLine {
    /// Unix milliseconds
    pub at: i64,
    /// debug, info, warn, error
    pub level: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginLog {
    /// The last 200, oldest first
    pub lines: Vec<PluginLogLine>,
}

str_enum! {
    pub enum PluginViewNews {
        /// asked for: open this plugin's panel (`view` is "")
        Show = "show",
        /// its page is up
        Ready = "ready",
        /// it has not answered for a while / it answers again
        Silent = "silent",
        Answers = "answers",
        /// its page has been drawn; it says itself that there is something to see
        Drawn = "drawn",
        Up = "up",
        /// what it is at: `busy`, nothing for nothing
        Busy = "busy",
        /// which folders it is looking at: `looks`, empty for none any more
        Looks = "looks",
        /// the first thing that went wrong in it: `detail` says it, for who waits for the page
        Trouble = "trouble",
        /// a key of the window's pressed in it: `palette` (Ctrl+K), `leave` (F6, Escape), and for
        /// its own tab `close` (Ctrl+W), `next` and `previous` (Ctrl+Tab)
        Key = "key",
        /// it is gone: `closed`, `changed` (open it again: its files were built anew), `refused` (what was built asks for more: it isn't followed any more), `crashed`, `memory`, `flood`, `hung`, `failed`
        Ended = "ended",
    }
}

str_enum! {
    pub enum PluginAskWhat {
        /// show `path` of `scan_id` in the view
        Reveal = "reveal",
        /// let the user choose where to save a file proposed as `name`; plugin.answer has the path
        Save = "save",
        /// a notice: `name`
        Toast = "toast",
        /// let the user fill in the address or key called `name`
        Fill = "fill",
        /// let the user type the passphrase their keys are encrypted with (`plugin.unlock`)
        Unlock = "unlock",
        /// it wants to scan something large: `scan` says what, plugin.answer whether it may
        Scan = "scan",
        /// it wants to put things into the Delete basket: `stage` says what, plugin.answer
        /// whether it may
        Stage = "stage",
        /// change the picture as `show` says, when it is the moment for it; plugin.answer has
        /// what was done
        Show = "show",
        /// light up what the pointer is on in its page, as `hover` says; plugin.answer has whether
        Hover = "hover",
        /// question number `request` is not to be answered any more
        Gone = "gone",
        /// it scans `scan_id`: that gets a tab, and with `front` the user goes there
        Tab = "tab",
        /// the scan `scan_id`, which nobody looked at, is closed: its tab goes
        Untab = "untab",
    }
}

/// Something a plugin's page asks of the window (docs/plugins.md, section 5). The words in it are
/// the plugin's: shown as text, with its name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginAskEvent {
    pub view: String,
    pub plugin: String,
    pub request: u64,
    pub what: PluginAskWhat,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub scan_id: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub scan: Option<PluginScanAsk>,
    #[serde(default)]
    pub stage: Option<PluginStageAsk>,
    #[serde(default)]
    pub show: Option<PluginShow>,
    #[serde(default)]
    pub hover: Option<PluginHover>,
    #[serde(default)]
    pub front: bool,
}

/// What lights up in a picture while the pointer is on something in the plugin's page
/// (docs/plugins.md, section 5.6). Without a view: nothing any more.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginHover {
    /// The window's view, and the numbering of the nodes
    pub view_id: String,
    pub generation: u64,
    /// It isn't known yet: a filter over a large scan takes a moment
    #[serde(default)]
    pub finding: bool,
    /// It wasn't found in time: the picture hasn't come up with the tree. Nothing lights up, and the
    /// user is told (the page isn't: for it that is as when they are busy)
    #[serde(default)]
    pub late: bool,
    /// Why it is late: folders where much has changed are being read again
    #[serde(default)]
    pub reading: bool,
    /// What is lit already, in a picture that was drawn anew: the page did not say it again
    #[serde(default)]
    pub again: bool,
    /// The keys of the blocks that are it
    pub nodes: Vec<u32>,
    /// It is a part of these
    pub inside: Vec<LitPart>,
    /// The block of the free space (`free`) or of the unknown (`unknown`); "" for neither
    #[serde(default)]
    pub special: String,
    /// The picture shows so many levels
    #[serde(default)]
    pub levels: u32,
    /// Allocated bytes of all of it, and of what is in those blocks
    #[serde(default)]
    pub total: i64,
    #[serde(default)]
    pub seen: i64,
    /// And of what the picture leaves out: in a hidden folder, or in a recycle bin that isn't shown.
    /// (For the user: what the plugin is answered doesn't name it, though its sizes tell.)
    #[serde(default)]
    pub hidden: i64,
    /// So many of the places are not in the folder that the picture shows, or not in the scan
    #[serde(default)]
    pub outside: u32,
    #[serde(default)]
    pub missing: u32,
    /// `#rrggbb` of what the pointer is on; "" for the program's own
    pub color: String,
}

/// What became of it. (Whether the user is just doing something is not told apart from anything else:
/// a page could ask fifteen times a second.)
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginHovered {
    pub lit: bool,
}

str_enum! {
    /// What a place to scan is, when that alone makes it a large one.
    pub enum PluginScanPlaceKind {
        /// a whole drive
        Volume = "volume",
        /// a whole drive that can be taken out
        Removable = "removable",
        /// on another computer
        Network = "network",
        /// the user's folder, or one around it
        Home = "home",
        Folder = "folder",
    }
}

/// A scan that a plugin wants, for the question to the user (docs/plugins.md, section 5.1): all of
/// it is found out by the program, none said by the plugin.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginScanAsk {
    pub places: Vec<PluginScanPlace>,
    /// It was begun, as nothing was known of its size, and stands still now: the items so far
    pub items: Option<i64>,
    /// Those of all the plugin's scans that the user wasn't asked about
    pub together: i64,
    /// The user said no to one a moment ago: no dialog, a line in the plugin's panel
    pub quiet: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginScanPlace {
    /// Where it really is, links followed; what nobody sees in it is written out
    pub path: String,
    /// How the plugin wrote it, when that is something else; "" when not
    #[serde(default)]
    pub given: String,
    pub kind: PluginScanPlaceKind,
    /// Of a whole drive: its name and sizes
    pub label: String,
    pub total: Option<i64>,
    pub used: Option<i64>,
    /// Where the drive's data is, when it isn't on this computer (as VolumeInfo has it)
    #[serde(default)]
    pub place: PlaceKind,
    #[serde(default)]
    pub service: String,
    #[serde(default)]
    pub server: String,
    /// The newest complete scan of it that was kept
    pub last: Option<PluginScanLast>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginScanLast {
    /// Unix seconds
    pub at: i64,
    pub items: i64,
    pub bytes: i64,
    pub seconds: f64,
}

/// What a plugin wants to put into the Delete basket, for the question to the user
/// (docs/plugins.md, section 5.4): what the program found out, not what the plugin says of it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginStageAsk {
    pub items: Vec<PluginStageItem>,
    pub alloc: i64,
    /// The folder they are all in, when it is one of its own (no drive), and how large that is
    pub folder: String,
    pub folder_alloc: i64,
    /// What it has in the basket already
    pub there: i64,
    pub there_alloc: i64,
    /// As [`PluginScanAsk::quiet`]
    pub quiet: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginStageItem {
    /// What nobody sees in it is written out
    pub path: String,
    pub dir: bool,
    pub alloc: i64,
    pub facts: crate::ops::ItemFacts,
    /// What is known of it when it is not only on this computer; None: nothing to tell
    #[serde(default)]
    pub place: Option<crate::place::NodePlace>,
    /// As in the basket ([`crate::ops::BasketItem`]): how many folders in it the user has hidden
    /// from the picture. For the question; the plugin isn't answered with it
    #[serde(default)]
    pub hidden: i64,
}

/// What a plugin wants to change of the picture (docs/plugins.md, section 5.2). The user comes
/// first: the window does it, or says why not.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginShow {
    /// Put back what the plugin changed; nothing else of this counts then
    pub back: bool,
    /// "" for what is on the screen; one without a tab gets one
    pub scan_id: String,
    /// Where to go: zoom into it, or select it in its folder. Ids of `generation`
    pub node: Option<u32>,
    pub zoom: bool,
    pub generation: u64,
    pub marks: Vec<PluginMark>,
    pub visual: Option<String>,
    pub depth: Option<u32>,
    pub colors: Option<String>,
    /// In SpaceKnife's syntax; "" takes the filter away
    pub filter: Option<String>,
    /// A part of the window, of a fixed list; "" for none
    pub point_at: String,
    /// The plugin's words: a line of plain text, shown as such with its name
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginMark {
    pub path: String,
    pub node: u32,
}

/// What the window did of a [`PluginShow`].
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginShown {
    /// Why nothing was done now; "" when something was
    pub not_now: String,
    pub done: Vec<String>,
    pub not_done: Vec<PluginNotShown>,
    /// What is on the screen now
    pub visual: String,
    pub colors: String,
    pub depth: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginNotShown {
    pub what: String,
    pub why: String,
}

/// Whether the plugin may do what it asked for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginMay {
    pub allow: bool,
    /// Of a scan: this plugin needn't ask about these places again while the program runs
    #[serde(default)]
    pub remember: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginAnswerParams {
    pub view: String,
    pub request: u64,
    /// Where the user wants the file; None: nowhere
    #[serde(default)]
    pub path: Option<String>,
    /// To a change of the picture; with the view that is on the screen after it
    #[serde(default)]
    pub shown: Option<PluginShown>,
    /// Whether what the pointer is on was lit up
    #[serde(default)]
    pub hovered: Option<PluginHovered>,
    #[serde(default)]
    pub view_id: Option<String>,
    /// To a question about a scan or the Delete basket
    #[serde(default)]
    pub may: Option<PluginMay>,
}

impl Validate for PluginAnswerParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("view", &self.view, 1, 64)?;
        v::opt_str_len("path", &self.path, 1, 4096)
    }
}

/// Where the user is, for the open plugin (which hears of it what it may).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginContextParams {
    /// `light` or `dark`
    #[serde(default)]
    pub theme: String,
    /// The view the user looks at; None: none (settings, the start page)
    #[serde(default)]
    pub view_id: Option<String>,
    /// They did something in it themselves: a scan that a plugin opened is theirs from then on
    #[serde(default)]
    pub touched: bool,
}

impl Validate for PluginContextParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("theme", &self.theme, 0, 16)?;
        v::opt_str_len("view_id", &self.view_id, 1, 64)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginCommandParams {
    pub view: String,
    /// The command's id in the manifest; "" with `stop`
    pub command: String,
    /// Not a command: it should stop what it said it is busy with
    #[serde(default)]
    pub stop: bool,
}

str_enum! {
    /// What the user points a plugin to.
    pub enum PluginQuoteFrom {
        /// files and folders, and the blocks of many small ones
        Items = "items",
        /// the picture as a whole: its folder, and how it is shown
        View = "view",
        /// a class of files, in the folder of the picture
        Class = "class",
        /// the free or the unknown space
        Special = "special",
    }
}

/// The user points a plugin to something in the window (docs/plugins.md, section 5.5). What it is told
/// of it the program looks up itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginQuoteParams {
    /// The plugin's view
    pub view: String,
    /// The window's view, and the numbering of the nodes in it
    pub view_id: String,
    pub generation: u64,
    pub from: PluginQuoteFrom,
    /// The keys of the blocks, or nodes
    #[serde(default)]
    pub keys: Vec<u32>,
    /// The id of a class or of what is inside one (`code`, `code/rust`); `free` or `unknown`
    #[serde(default)]
    pub which: String,
}

/// So many of them were passed on, the largest.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginQuoted {
    pub given: u32,
    pub total: u32,
}

impl Validate for PluginQuoteParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("view", &self.view, 1, 64)?;
        v::str_len("view_id", &self.view_id, 1, 64)?;
        v::list_len("keys", &self.keys, 0, 200_000)?;
        v::str_len("which", &self.which, 0, 64)
    }
}

impl Validate for PluginCommandParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("view", &self.view, 1, 64)?;
        v::str_len("command", &self.command, usize::from(!self.stop), 40)
    }
}

/// An address the user types for a plugin.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginEndpointParams {
    pub id: String,
    pub endpoint: String,
    /// "": takes it away
    #[serde(default)]
    pub url: String,
    /// For one the author fixed, instead of `url`: whether requests may go there
    #[serde(default)]
    pub allowed: Option<bool>,
    /// The user was told that it is in the local network, and wants it
    #[serde(default)]
    pub lan: bool,
}

impl Validate for PluginEndpointParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)?;
        v::str_len("endpoint", &self.endpoint, 1, 40)?;
        v::str_len("url", &self.url, 0, 300)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginEndpointResult {
    /// It is in use now
    pub accepted: bool,
    /// It is in the local network: ask, then send it again with `lan`
    pub ask_lan: bool,
    /// Why it can't be used; "" otherwise
    pub problem: String,
    pub list: PluginList,
}

/// A key the user types for a plugin. It is kept apart, never sent back, and the plugin never
/// sees it.
#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginKeysParams {
    pub place: PluginKeyPlace,
    /// For `sealed`: a new one, or that of the file there is
    #[serde(default)]
    pub passphrase: String,
}

/// What the user typed is not printed, whoever prints the rest.
macro_rules! says_nothing {
    ($($name:ident),*) => {$(
        impl std::fmt::Debug for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.debug_struct(stringify!($name)).finish_non_exhaustive()
            }
        }
    )*};
}
says_nothing!(PluginKeysParams, PluginUnlockParams, PluginSecretParams);

impl Validate for PluginKeysParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("passphrase", &self.passphrase, 0, 1000)
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginUnlockParams {
    /// None: the user doesn't want to type it now; an open plugin goes on as if there were no key
    #[serde(default)]
    pub passphrase: Option<String>,
}

impl Validate for PluginUnlockParams {
    fn validate(&self) -> ValidationResult {
        v::opt_str_len("passphrase", &self.passphrase, 0, 1000)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginForgetKeysParams {
    /// Only the file with a passphrase, for one that was forgotten; else every key of every copy of
    /// the program this user ever had on this computer
    #[serde(default)]
    pub sealed_only: bool,
}

impl Validate for PluginForgetKeysParams {}

#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginSecretParams {
    pub id: String,
    pub secret: String,
    /// The key; "": forgets it; None: the one that is there may go to the address there is now
    #[serde(default)]
    pub value: Option<String>,
}

impl Validate for PluginSecretParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)?;
        v::str_len("secret", &self.secret, 1, 40)?;
        v::opt_str_len("value", &self.value, 0, 4000)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginSettingParams {
    pub id: String,
    pub key: String,
    pub value: serde_json::Value,
}

impl Validate for PluginSettingParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)?;
        v::str_len("key", &self.key, 1, 40)
    }
}

/// A request that was sent for a plugin: where and how much, nothing of what was in it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginRequest {
    /// Unix milliseconds
    pub at: i64,
    pub host: String,
    /// Without the query
    pub path: String,
    /// GET, POST
    pub method: String,
    /// 0: none came
    pub status: i64,
    pub sent: i64,
    pub received: i64,
    pub ms: i64,
    /// "" when it went well
    pub error: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginRequests {
    /// The last 200, oldest first
    pub requests: Vec<PluginRequest>,
}

/// Something about an open plugin view (docs/plugins.md, section 2).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginViewEvent {
    pub view: String,
    /// The plugin's id
    pub plugin: String,
    pub news: PluginViewNews,
    /// Which key, or how it ended
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub busy: Option<PluginBusy>,
    #[serde(default)]
    pub looks: Vec<PluginLook>,
}

/// A folder or file that a plugin's tools are looking at (docs/plugins.md, section 5.8).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginLook {
    pub scan_id: String,
    /// "": all of the scan
    pub path: String,
}

/// What a plugin's page says it is at (docs/plugins.md, section 5.7), in its own words.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginBusy {
    pub text: String,
    /// Where it is just now; "" for nothing
    pub detail: String,
    /// So much is done, of so much; without `total` nobody knows how much there is
    pub done: Option<i64>,
    pub total: Option<i64>,
    /// The user may stop it (`plugin.command` with `stop`)
    pub stop: bool,
    /// With a bar below its page; else only its icon shows it
    pub bar: bool,
    /// The keyboard is in a field of its page: the page stays where it is
    pub typing: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginsEvent {
    /// The switch over all plugins
    pub enabled: bool,
}
