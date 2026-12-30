//! `plugin.toml`: what a plugin is, what it asks for, what it brings (docs/plugins.md, section 4).
//!
//! Strict on purpose: an unknown field is an error, not ignored, so a misspelt permission never
//! quietly means "none declared". Everything a person reads (names, reasons) is bounded and holds
//! no invisible characters: the dialogs show it as the author's words, and it must not be able to
//! look like anything else.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use regex::Regex;
use schemars::JsonSchema;
use semver::{Op, Version, VersionReq};
use serde::Deserialize;
use toml::Value;

use super::package::{self, Files};
use crate::i18n::t;
use crate::tr;

/// The manifest's file name, at the top of a plugin.
pub const FILE: &str = "plugin.toml";
/// The manifest format this program reads.
pub const FORMAT: i64 = 1;
/// The plugin interface this program offers (`requires.api`), and the oldest it still does.
pub const API: u32 = 1;
pub const API_OLDEST: u32 = 1;
/// Longest manifest read.
pub const MAX_BYTES: usize = 256 << 10;
/// Ids starting with this belong to the official plugins (docs/plugins.md, section 8.1).
pub const OFFICIAL_PREFIX: &str = "spaceknife.";

/// What a plugin may be allowed (docs/plugins.md, section 6). Nothing here deletes, moves, runs or
/// reads a file's content: no switch can turn on what has no permission.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Permission {
    /// file names, paths, sizes, times of the open scans; what the user is looking at
    ScanRead,
    /// start scans, list the drives, close its own scans
    ScanStart,
    /// list and open saved snapshots
    SnapshotsRead,
    /// change the picture the user looks at: a few fixed things, never a click
    ViewControl,
    /// put items into the Delete basket, see it (never empty or execute it)
    BasketStage,
    /// send requests through the program, only to the addresses listed
    Net,
    /// save a text file where the user says, every time
    FilesSave,
}

impl Permission {
    pub const ALL: [Permission; 7] = [
        Permission::ScanRead,
        Permission::ScanStart,
        Permission::SnapshotsRead,
        Permission::ViewControl,
        Permission::BasketStage,
        Permission::Net,
        Permission::FilesSave,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Permission::ScanRead => "scan.read",
            Permission::ScanStart => "scan.start",
            Permission::SnapshotsRead => "snapshots.read",
            Permission::ViewControl => "view.control",
            Permission::BasketStage => "basket.stage",
            Permission::Net => "net",
            Permission::FilesSave => "files.save",
        }
    }

    pub fn parse(s: &str) -> Option<Permission> {
        Permission::ALL.into_iter().find(|p| p.as_str() == s)
    }

    /// What it is called on the plugins page, in the interface language.
    pub fn title(self) -> &'static str {
        t(match self {
            Permission::ScanRead => "读扫描结果",
            Permission::ScanStart => "发起扫描",
            Permission::SnapshotsRead => "读以前的扫描",
            Permission::ViewControl => "切换你在看的视图",
            Permission::BasketStage => "放进删除篮",
            Permission::Net => "联网",
            Permission::FilesSave => "保存文件",
        })
    }

    /// What of the user's its answers show, with names and paths in it; None: nothing. The
    /// dialog says it, and that it may be sent away together with `net`: a permission added here
    /// has to answer too.
    pub fn shows(self) -> Option<&'static str> {
        match self {
            Permission::ScanRead => Some(t("你扫描过的文件名、路径、大小和时间")),
            Permission::ScanStart => Some(t("这台电脑有哪些盘、扫描的是哪些文件夹")),
            Permission::SnapshotsRead => Some(t("以前保存的扫描里的文件名、路径、大小和时间")),
            Permission::BasketStage => Some(t("删除篮里有哪些文件")),
            Permission::ViewControl | Permission::Net | Permission::FilesSave => None,
        }
    }
}

/// A text with its translations (`i18n.<language>.<field>`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Text {
    pub own: String,
    /// [`crate::i18n::tag`] → text
    pub i18n: BTreeMap<String, String>,
}

impl Text {
    /// In `lang` (`en`, `zh-CN` …): the translation for it ([`crate::i18n::pick`]), else the
    /// plugin's own text.
    pub fn get(&self, lang: &str) -> &str {
        crate::i18n::pick(&self.i18n, lang, &self.own).unwrap_or(&self.own)
    }

    /// In the interface language.
    pub fn shown(&self) -> String {
        self.get(crate::i18n::language().as_str()).to_owned()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Page {
    /// the page's file (`web/index.html`)
    pub entry: String,
    /// an SVG or PNG file; "" for none
    pub icon: String,
    /// where its page can be, the first unless the user chose another
    pub opens: Vec<Opens>,
    /// how wide it would like its column (how high: its strip), pixels; 0 when it doesn't say
    pub width: u32,
    pub height: u32,
    /// it says itself when there is something to see (`sk.ready()`)
    pub waits: bool,
    /// it takes what the user points it to in the window (event `quote`)
    pub quotes: bool,
}

/// Where a plugin's page is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Opens {
    /// a column beside the picture
    Left,
    Right,
    /// a strip below it
    Bottom,
    /// a tab of the window's main part
    Tab,
}

impl Opens {
    pub const ALL: [Opens; 4] = [Opens::Right, Opens::Left, Opens::Bottom, Opens::Tab];

    pub const fn as_str(self) -> &'static str {
        match self {
            Opens::Left => "left",
            Opens::Right => "right",
            Opens::Bottom => "bottom",
            Opens::Tab => "tab",
        }
    }
}

/// Where the program offers a plugin, besides the menus (docs/plugins.md, section 5.3). It draws
/// all of them itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Place {
    /// an icon in the title bar: every plugin with a page
    Title,
    /// a card on the start page
    Start,
    /// a button when a scan is done
    ScanDone,
    /// a button in the details of what is selected
    Details,
}

impl Place {
    pub const ALL: [Place; 4] = [Place::Title, Place::Start, Place::ScanDone, Place::Details];

    pub const fn as_str(self) -> &'static str {
        match self {
            Place::Title => "title",
            Place::Start => "start",
            Place::ScanDone => "scan-done",
            Place::Details => "details",
        }
    }

    pub fn parse(s: &str) -> Option<Place> {
        Place::ALL.into_iter().find(|p| p.as_str() == s)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asked {
    pub permission: Permission,
    /// why, in the author's words
    pub why: Text,
}

/// An address the plugin may reach: fixed by the author, or typed by the user in the settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub id: String,
    pub title: Text,
    /// fixed by the author; "": the user types it
    pub url: String,
    pub placeholder: String,
    /// one of the author's that is only used when the user ticks it: not ticked beforehand
    pub optional: bool,
    /// for one the user types: what most of them will want, on this computer; a button puts it in
    pub suggest: String,
    /// the request headers the plugin sets itself there, besides [`PLAIN_HEADERS`]; lower case
    pub headers: Vec<String>,
}

/// A key the user types into the program; the plugin never sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Secret {
    pub id: String,
    pub title: Text,
    /// the one endpoint it is ever sent to
    pub endpoint: String,
    pub header: String,
    /// the header's value, `{}` where the key goes
    pub format: String,
}

impl Secret {
    /// The header and what is around the key in it, in one text.
    pub fn how(&self) -> String {
        format!("{}: {}", self.header.to_ascii_lowercase(), self.format)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum SettingKind {
    Text {
        default: String,
    },
    Number {
        default: f64,
        min: f64,
        max: f64,
    },
    Switch {
        default: bool,
    },
    Choice {
        default: String,
        options: Vec<(String, Text)>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Setting {
    pub key: String,
    pub title: Text,
    pub description: Text,
    pub kind: SettingKind,
}

impl Setting {
    pub fn default(&self) -> serde_json::Value {
        match &self.kind {
            SettingKind::Text { default } | SettingKind::Choice { default, .. } => {
                default.as_str().into()
            }
            SettingKind::Number { default, .. } => (*default).into(),
            SettingKind::Switch { default } => (*default).into(),
        }
    }

    /// Whether the user may choose this value (an older version's may not fit any more).
    pub fn takes(&self, value: &serde_json::Value) -> bool {
        match &self.kind {
            SettingKind::Text { .. } => value.as_str().is_some_and(|s| s.chars().count() <= 2000),
            SettingKind::Number { min, max, .. } => {
                value.as_f64().is_some_and(|n| *min <= n && n <= *max)
            }
            SettingKind::Switch { .. } => value.is_boolean(),
            SettingKind::Choice { options, .. } => value
                .as_str()
                .is_some_and(|s| options.iter().any(|(o, _)| o == s)),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum When {
    Always,
    /// a scan is open
    Scan,
    /// something is selected in it
    Selection,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Command {
    pub id: String,
    pub title: Text,
    pub when: When,
    /// where else it is offered; each place has one command of a plugin at most
    pub places: Vec<Place>,
}

/// What an extension pack brings, as the files it names (the patterns are expanded).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Contents {
    pub insights: Vec<String>,
    pub export_templates: Vec<String>,
    /// "" for none
    pub class_colors: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Manifest {
    pub id: String,
    pub version: Version,
    pub name: Text,
    pub description: Text,
    pub author: String,
    pub license: String,
    pub homepage: String,
    pub api: u32,
    pub host: Option<VersionReq>,
    /// as written, for the messages
    pub host_text: String,
    /// `windows`, `linux`, `macos`; empty: all
    pub platforms: Vec<String>,
    pub page: Option<Page>,
    pub permissions: Vec<Asked>,
    pub endpoints: Vec<Endpoint>,
    pub secrets: Vec<Secret>,
    pub settings: Vec<Setting>,
    pub commands: Vec<Command>,
    pub contents: Contents,
}

/// The program a plugin runs in: what `requires` is compared with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Host {
    pub version: Version,
    pub platform: &'static str,
}

impl Host {
    /// This program, at `version` (a version that doesn't parse counts as this crate's).
    pub fn new(version: &str) -> Host {
        let mut version =
            Version::parse(version.trim().trim_start_matches('v')).unwrap_or_else(|_| {
                Version::parse(env!("CARGO_PKG_VERSION")).expect("the crate's version is one")
            });
        // a pre-release or a local build of 0.3.8 is 0.3.8 to a plugin
        version.pre = semver::Prerelease::EMPTY;
        version.build = semver::BuildMetadata::EMPTY;
        Host {
            version,
            platform: crate::insights::host_platform(),
        }
    }
}

/// Why a manifest can't be used. `newer`: it was written for a later SpaceKnife.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    pub newer: bool,
    /// one line each, in the interface language
    pub problems: Vec<String>,
}

// ----------------------------------------------------------------------------- as written

// The comments on the fields are what an editor shows for them (`schema`): written for the authors of
// plugins.

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawManifest {
    /// The version of this file's format: 1.
    #[allow(dead_code)]
    #[schemars(extend("enum" = [1]))]
    manifest: i64,
    /// `<your name>.<plugin>`: lower-case letters, digits, dots and hyphens, with a dot in it. Never
    /// change it once published: settings and data belong to it. `spaceknife.` is taken.
    #[schemars(regex(pattern = ID_PATTERN), length(max = 60))]
    id: String,
    /// The version, as the git tag has it without its `v`: `1.2.0`.
    version: String,
    /// What everyone sees whose language has no translation in `i18n`.
    name: String,
    /// One sentence on what it does.
    #[serde(default)]
    description: String,
    #[serde(default)]
    author: String,
    /// As SPDX writes it: `MIT`.
    #[serde(default)]
    license: String,
    /// Only shown, never opened by itself.
    #[serde(default)]
    homepage: String,
    /// Translations, by language and field: `[i18n.zh]`, then `name = "…"`.
    #[serde(default)]
    i18n: BTreeMap<String, BTreeMap<String, String>>,
    /// Which SpaceKnife it runs on.
    requires: RawRequires,
    /// The page it shows. Without it the plugin is an extension pack: data, no code.
    page: Option<RawPage>,
    /// What it may do. The user reads this when switching it on, and can switch off any of them later.
    #[serde(default)]
    permissions: Vec<RawPermission>,
    /// The addresses it may reach, with the permission `net`.
    #[serde(default)]
    endpoints: Vec<RawEndpoint>,
    /// Keys the user enters in SpaceKnife's settings. The plugin never sees them.
    #[serde(default)]
    secrets: Vec<RawSecret>,
    /// Settings SpaceKnife shows for it; `sk.settings` reads them.
    #[serde(default)]
    settings: Vec<RawSetting>,
    /// What the user can choose without opening it first.
    #[serde(default)]
    commands: Vec<RawCommand>,
    /// Rules, templates and colours it brings along.
    #[serde(default)]
    contents: RawContents,
    // a name kept for later (docs/plugins.md, section 3)
    #[schemars(skip)]
    wasm: Option<Value>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawRequires {
    /// The interface its page was written for: 1.
    #[schemars(extend("enum" = [1]))]
    api: i64,
    /// The versions of SpaceKnife it runs on: `>=0.3.8`, `>=0.3.8, <0.5`.
    #[serde(default)]
    host: String,
    /// Left out: all of them.
    #[serde(default)]
    #[schemars(extend("items" = one_of(["windows", "linux", "macos"])))]
    platforms: Vec<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawPage {
    /// The page, in the plugin's folder: `index.html`.
    entry: String,
    /// Its icon, an SVG or PNG in the plugin's folder.
    #[serde(default)]
    icon: String,
    /// Where it can be; the first is where it opens, and the user can move it. `left` or `right`: a
    /// column at either side. `bottom`: a strip below the picture. `tab`: a tab of its own. Left out:
    /// a column.
    #[serde(default)]
    #[schemars(extend("items" = one_of(["left", "right", "bottom", "tab", "panel"])))]
    opens: Vec<String>,
    /// The width it would like as a column, 280 to 1200.
    #[serde(default)]
    #[schemars(extend("minimum" = 280, "maximum" = 1200))]
    width: i64,
    /// The height it would like as a strip, 120 to 800.
    #[serde(default)]
    #[schemars(extend("minimum" = 120, "maximum" = 800))]
    height: i64,
    /// SpaceKnife shows its loading screen until the page calls `sk.ready()`.
    #[serde(default)]
    waits: bool,
    #[serde(default)]
    takes: Vec<String>,
}

type RawI18n = BTreeMap<String, BTreeMap<String, String>>;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawPermission {
    /// `scan.read`: read the open scans. `scan.start`: start scans, list the drives.
    /// `snapshots.read`: list and open snapshots. `view.control`: change the picture. `basket.stage`:
    /// put items into the Delete basket. `net`: reach the `endpoints`. `files.save`: save a file where
    /// the user says.
    #[serde(rename = "use")]
    #[schemars(extend("enum" = Permission::ALL.map(Permission::as_str)))]
    name: String,
    /// What for, in a sentence the user understands. It is shown as your words.
    why: String,
    #[serde(default)]
    i18n: RawI18n,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawEndpoint {
    /// For `sk.net.fetch({ endpoint })`.
    id: String,
    title: String,
    /// A fixed address. Left out: the user enters one in the settings.
    #[serde(default)]
    url: String,
    /// Shown in the empty field.
    #[serde(default)]
    placeholder: String,
    /// Not ticked until the user wants it.
    #[serde(default)]
    optional: bool,
    /// An address on this computer that the user can take over with one click.
    #[serde(default)]
    suggest: String,
    /// Request headers of its own that the page wants to set.
    #[serde(default)]
    headers: Vec<String>,
    #[serde(default)]
    i18n: RawI18n,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawSecret {
    id: String,
    title: String,
    /// The endpoint it is sent to, and to no other.
    endpoint: String,
    /// The request header it goes into: `Authorization`.
    header: String,
    /// What is sent there; `{}` is the key: `Bearer {}`.
    #[serde(default = "just_the_key")]
    format: String,
    #[serde(default)]
    i18n: RawI18n,
}

fn just_the_key() -> String {
    "{}".to_owned()
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawSetting {
    /// Its name in `sk.settings`.
    key: String,
    #[serde(rename = "type")]
    #[schemars(extend("enum" = ["text", "number", "switch", "choice"]))]
    kind: String,
    title: String,
    #[serde(default)]
    description: String,
    #[schemars(with = "serde_json::Value")]
    default: Option<Value>,
    /// Of a number.
    min: Option<f64>,
    max: Option<f64>,
    /// Of a choice.
    #[serde(default)]
    options: Vec<RawOption>,
    #[serde(default)]
    i18n: RawI18n,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawOption {
    value: String,
    title: String,
    #[serde(default)]
    i18n: RawI18n,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct RawCommand {
    /// What the event `command` says.
    id: String,
    title: String,
    /// When it can be used: `always`; `scan`: while one is open; `selection`: while something is
    /// selected.
    #[serde(default)]
    #[schemars(extend("enum" = ["always", "scan", "selection"]))]
    when: String,
    /// Where it is offered, besides the command palette: `start`: a card on the start page;
    /// `scan-done`: above the picture when a scan is done; `details`: beside what is selected.
    #[serde(default)]
    #[schemars(extend("items" = one_of(["start", "scan-done", "details"])))]
    places: Vec<String>,
    #[serde(default)]
    i18n: RawI18n,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
struct RawContents {
    /// Files with rules on what can be cleaned up: `rules/*.toml`.
    #[serde(default)]
    insights: Vec<String>,
    /// Templates for exports: `templates/*.sktpl`.
    #[serde(default)]
    export_templates: Vec<String>,
    /// A file with colours for the file classes.
    #[serde(default)]
    class_colors: String,
}

fn one_of<const N: usize>(words: [&str; N]) -> serde_json::Value {
    serde_json::json!({ "type": "string", "enum": words[..] })
}

/// The JSON Schema of `plugin.toml`, for editors (packages/plugin-sdk). It knows the fields and the
/// words they take; what only [`Manifest::parse`] can tell, `plugin check` says.
pub fn schema() -> serde_json::Value {
    /// Defaults that say nothing, and formats that mean nothing to an editor.
    fn tidy(v: &mut serde_json::Value) {
        use serde_json::Value as V;
        match v {
            V::Object(o) => {
                let idle = |d: &V| match d {
                    V::Null | V::Bool(false) => true,
                    V::String(s) => s.is_empty(),
                    V::Array(a) => a.is_empty(),
                    V::Object(o) => o
                        .values()
                        .all(|x| matches!(x, V::Array(a) if a.is_empty()) || *x == ""),
                    V::Number(n) => n.as_i64() == Some(0),
                    V::Bool(true) => false,
                };
                // (`default` is a field of settings, too: there it holds a schema)
                if o.get("default").is_some_and(idle) && !o.contains_key("key") {
                    o.remove("default");
                }
                o.remove("format")
                    .filter(|f| f.is_object())
                    .map(|f| o.insert("format".into(), f));
                o.values_mut().for_each(tidy);
            }
            V::Array(a) => a.iter_mut().for_each(tidy),
            _ => {}
        }
    }
    let mut s = serde_json::to_value(schemars::schema_for!(RawManifest)).unwrap_or_default();
    tidy(&mut s);
    s["title"] = "plugin.toml of a SpaceKnife plugin".into();
    s
}

// ----------------------------------------------------------------------------- checks

const ID_PATTERN: &str = r"^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$";
static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(ID_PATTERN).unwrap());
static SLUG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z0-9]+(?:[-_][a-z0-9]+)*$").unwrap());
static LANG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$").unwrap());
static HEADER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9-]{0,63}$").unwrap());

/// Request headers a plugin may set without saying so in its manifest.
pub const PLAIN_HEADERS: [&str; 3] = ["accept", "accept-language", "content-type"];

/// Request headers a plugin may not name: they steer the connection, say who asks, or have some
/// servers take the request for another path or method.
const RESERVED_HEADERS: [&str; 28] = [
    "host",
    "cookie",
    "cookie2",
    "origin",
    "referer",
    "content-length",
    "content-type",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
    "expect",
    "via",
    "accept-encoding",
    "user-agent",
    "forwarded",
    "client-ip",
    "true-client-ip",
    "x-real-ip",
    "x-original-url",
    "x-original-method",
    "x-original-host",
    "x-rewrite-url",
    "x-http-method",
    "x-http-method-override",
    "x-method-override",
];

/// Whether a plugin may name this request header in its manifest (for a key, or to set it itself).
pub fn header_ok(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    HEADER.is_match(name)
        && !RESERVED_HEADERS.contains(&low.as_str())
        && !low.starts_with("proxy-")
        && !low.starts_with("sec-")
        && !low.starts_with("x-forwarded-")
}

/// Whether `id` can be a plugin's: lower-case letters, digits, `-`, at least one `.`; it is also
/// the plugin's host name and folder, so none of Windows' device names.
pub fn id_ok(id: &str) -> bool {
    id.len() <= 60
        && ID.is_match(id)
        && id.split('.').all(|l| l.len() <= 40)
        && !package::device_name(id)
}

/// Whether an id is one for whoever made the plugin: those starting with [`OFFICIAL_PREFIX`] are the
/// official plugins', and those of the official ones all do.
pub fn id_for(id: &str, official: bool) -> Result<(), String> {
    match (id.strip_prefix(OFFICIAL_PREFIX), official) {
        (Some(rest), false) => Err(tr!(
            "{prefix} 开头的 id 只给官方插件用，别的用作者自己的名字开头，像 {example}",
            prefix = OFFICIAL_PREFIX,
            example = format!("yourname.{rest}")
        )),
        (None, true) => Err(tr!(
            "官方插件的 id 要以 {prefix} 开头",
            prefix = OFFICIAL_PREFIX
        )),
        _ => Ok(()),
    }
}

/// A character nobody sees, or that turns the text around it: a name with one can pass for
/// another.
pub fn invisible(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}'
            | '\u{fff0}'..='\u{fffb}' | '\u{e0000}'..='\u{e0fff}')
}

/// `text` with what nobody sees written out (`\u{202e}`), for messages with an author's words in
/// them: a terminal does what some of these say, and a line can look like another.
pub fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if invisible(c) {
            out.extend(c.escape_unicode());
        } else {
            out.push(c);
        }
    }
    out
}

/// A name that an author wrote, for a sentence of the program's, where it goes between 「」: short, and
/// nothing in it ends the quotation, or it could go on as if the program said it.
pub fn quoted(name: &str) -> String {
    const MOST: usize = 80;
    let mut few = name.chars().filter(|c| !"「」｢｣“”\"".contains(*c));
    let short: String = few.by_ref().take(MOST).collect();
    let more = if few.next().is_some() { "…" } else { "" };
    visible(&short) + more
}

/// Whether a text calls itself SpaceKnife's, however it is spaced and written.
pub fn names_us(text: &str) -> bool {
    let plain: String = text
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    plain.contains("spaceknife")
}

/// Where the page can be: named once each, the right column when nothing is said. Either side does
/// where one does: which is the user's choice.
fn opens(c: &mut Checker, said: &[String]) -> Vec<Opens> {
    let mut out = Vec::new();
    for x in said {
        // (`panel`: what the right column was called before there was a left one)
        let name = if x == "panel" { "right" } else { x };
        match Opens::ALL.into_iter().find(|o| o.as_str() == name) {
            Some(o) if !out.contains(&o) => out.push(o),
            _ => c.add(tr!(
                "page.opens 的 {what} 不认识，或者写了两次（left、right、bottom、tab）",
                what = x.as_str()
            )),
        }
    }
    if out.is_empty() {
        out.push(Opens::Right);
    }
    for (one, other) in [(Opens::Left, Opens::Right), (Opens::Right, Opens::Left)] {
        if out.contains(&one) && !out.contains(&other) {
            out.push(other);
        }
    }
    out
}

struct Checker {
    problems: Vec<String>,
}

impl Checker {
    /// A length in pixels that may be left out.
    fn side(&mut self, what: &str, n: i64, fits: std::ops::RangeInclusive<i64>) -> u32 {
        if n != 0 && !fits.contains(&n) {
            self.add(tr!(
                "{what} 要在 {least} 到 {most} 之间",
                what = what,
                least = *fits.start(),
                most = *fits.end()
            ));
            return 0;
        }
        n as u32
    }

    fn add(&mut self, problem: String) {
        self.problems.push(problem);
    }

    /// A line of text people read: not longer than `max` characters, nothing invisible in it.
    fn line(&mut self, field: &str, text: &str, max: usize, required: bool) -> String {
        let text = text.trim();
        if required && text.is_empty() {
            self.add(tr!("{field} 不能为空", field = field));
        }
        let n = text.chars().count();
        if n > max {
            self.add(tr!(
                "{field} 太长：{n} 个字，最多 {max} 个",
                field = field,
                n = n,
                max = max
            ));
        }
        if text.chars().any(invisible) {
            self.add(tr!("{field} 里有看不见的控制字符", field = field));
        }
        text.to_owned()
    }

    fn text(
        &mut self,
        field: &str,
        own: &str,
        i18n: &RawI18n,
        key: &str,
        max: usize,
        required: bool,
    ) -> Text {
        let own = self.line(field, own, max, required);
        let mut out = Text {
            own,
            i18n: BTreeMap::new(),
        };
        for (lang, fields) in i18n {
            if let Some(v) = fields.get(key) {
                let v = self.line(&format!("{field} ({lang})"), v, max, false);
                if !v.is_empty() {
                    out.i18n.insert(crate::i18n::tag(lang), v);
                }
            }
        }
        out
    }

    /// A name the program puts into sentences of its own (「…」): nothing in it that ends the
    /// quotation or the sentence.
    fn name(&mut self, field: &str, own: &str, i18n: &RawI18n, key: &str, max: usize) -> Text {
        let out = self.text(field, own, i18n, key, max, true);
        const OUT: &str = "「」『』“”\"()（）[]【】《》<>，。；！？,;!?";
        if std::iter::once(&out.own)
            .chain(out.i18n.values())
            .any(|v| v.contains(|c| OUT.contains(c)))
        {
            self.add(tr!(
                "{field} 里不能有引号、括号和逗号、句号这类标点：它会出现在程序自己的句子里",
                field = field
            ));
        }
        out
    }

    /// The languages and fields of an `i18n` table.
    fn i18n(&mut self, at: &str, i18n: &RawI18n, fields: &[&str]) {
        let mut seen = BTreeSet::new();
        for (lang, table) in i18n {
            // (`en` and `EN`: only one of them would ever be shown)
            if !seen.insert(crate::i18n::tag(lang)) {
                let id = format!("i18n.{lang}");
                self.add(tr!("{at} 的 {id} 写了两次", at = at, id = id));
            }
            if !LANG.is_match(&lang.to_lowercase()) {
                self.add(tr!(
                    "{at} 的语言代码 {lang} 不对（例：en、zh-tw）",
                    at = at,
                    lang = lang.as_str()
                ));
            }
            for k in table.keys().filter(|k| !fields.contains(&k.as_str())) {
                self.add(tr!(
                    "{at} 的 i18n.{lang} 里有不认识的字段 {key}",
                    at = at,
                    lang = lang.as_str(),
                    key = k.as_str()
                ));
            }
        }
    }

    fn slug(&mut self, at: &str, id: &str, seen: &mut BTreeSet<String>) {
        if id.len() > 40 || !SLUG.is_match(id) {
            self.add(tr!(
                "{at} 的名字 {id} 不对：用小写字母、数字、- 和 _，最长 40",
                at = at,
                id = id
            ));
        } else if !seen.insert(id.to_owned()) {
            self.add(tr!("{at} 的 {id} 写了两次", at = at, id = id));
        }
    }

    fn file(&mut self, files: &Files, field: &str, path: &str, endings: &[&str]) -> String {
        let lower = path.to_ascii_lowercase();
        if !endings.iter().any(|e| lower.ends_with(e)) {
            self.add(tr!(
                "{field} 要是 {endings} 文件：{path}",
                field = field,
                endings = endings.join(" / "),
                path = path
            ));
        } else if files.get(path).is_none() {
            self.add(tr!(
                "{field} 写的 {path} 不在插件里",
                field = field,
                path = path
            ));
        }
        path.to_owned()
    }

    /// The files a list of patterns names (`rules/*.toml`: `*` in the last part only), sorted.
    fn files(
        &mut self,
        files: &Files,
        field: &str,
        patterns: &[String],
        ending: &str,
    ) -> Vec<String> {
        let mut out = BTreeSet::new();
        for p in patterns {
            let (dir, last) = p.rsplit_once('/').map_or(("", p.as_str()), |(d, l)| (d, l));
            if dir.contains('*')
                || last.matches('*').count() > 1
                || !last.to_ascii_lowercase().ends_with(ending)
            {
                self.add(tr!(
                    "{field} 的 {pattern} 不对：* 只能在最后一段用一次，并以 {ending} 结尾",
                    field = field,
                    pattern = p.as_str(),
                    ending = ending
                ));
                continue;
            }
            let (before, after) = last.split_once('*').unwrap_or((last, ""));
            let star = last.contains('*');
            let found: Vec<&str> = files
                .paths()
                .filter(|f| {
                    let (fdir, name) = f.rsplit_once('/').unwrap_or(("", f));
                    fdir == dir
                        && if star {
                            name.len() >= before.len() + after.len()
                                && name.starts_with(before)
                                && name.ends_with(after)
                        } else {
                            name == last
                        }
                })
                .collect();
            if found.is_empty() {
                self.add(tr!(
                    "{field} 写的 {path} 不在插件里",
                    field = field,
                    path = p.as_str()
                ));
            }
            out.extend(found.into_iter().map(str::to_owned));
        }
        out.into_iter().collect()
    }
}

/// `requires.host`: comparisons only (`>=0.3.8, <0.5`); `^`, `~`, `*` and a bare version mean
/// different things to different people.
pub fn host_range(text: &str) -> Result<VersionReq, String> {
    let bad = || {
        tr!(
            "requires.host 的 {text} 看不懂：用 >=、>、<=、<、= 加版本号，几个条件用逗号隔开",
            text = text
        )
    };
    let req = VersionReq::parse(text).map_err(|_| bad())?;
    let written = text
        .split(',')
        .all(|p| p.trim_start().starts_with(['>', '<', '=']));
    let known = req.comparators.iter().all(|c| {
        matches!(
            c.op,
            Op::Exact | Op::Greater | Op::GreaterEq | Op::Less | Op::LessEq
        ) && c.pre.is_empty()
    });
    if !written || !known || req.comparators.is_empty() || req.comparators.len() > 4 {
        return Err(bad());
    }
    Ok(req)
}

/// A manifest version: `1.2.3`, `1.2.3-beta.1`; no build part (a tag could not say which).
pub fn parse_version(text: &str) -> Option<Version> {
    if text.len() > 40 {
        return None;
    }
    Version::parse(text).ok().filter(|v| v.build.is_empty())
}

impl Manifest {
    /// Where the program offers it, and with which command (None: it is just opened).
    pub fn places(&self) -> Vec<(Place, Option<&Command>)> {
        let title = self.page.as_ref().map(|_| (Place::Title, None));
        let of = |p: Place| self.commands.iter().find(move |c| c.places.contains(&p));
        let named = Place::ALL
            .into_iter()
            .filter_map(|p| Some((p, Some(of(p)?))));
        title.into_iter().chain(named).collect()
    }

    /// The manifest of a plugin's files.
    pub fn read(files: &Files) -> Result<Manifest, Refused> {
        let refuse = |p: String| Refused {
            newer: false,
            problems: vec![p],
        };
        let Some(bytes) = files.get(FILE) else {
            return Err(refuse(no_manifest()));
        };
        if bytes.len() > MAX_BYTES {
            return Err(refuse(tr!("{file} 太大", file = FILE)));
        }
        let Ok(text) = std::str::from_utf8(bytes) else {
            return Err(refuse(tr!("{file} 不是 UTF-8 编码", file = FILE)));
        };
        Manifest::parse(text, files)
    }

    /// As [`Manifest::read`], from the text; `files` are what its paths name.
    pub fn parse(text: &str, files: &Files) -> Result<Manifest, Refused> {
        let refuse = |p: String| Refused {
            newer: false,
            problems: vec![p],
        };
        let syntax = |e: String| {
            tr!(
                "{file} 有错：{error}",
                file = FILE,
                error = e.trim().replace('\n', " ")
            )
        };
        let table: toml::Table = text
            .parse()
            .map_err(|e: toml::de::Error| refuse(syntax(e.to_string())))?;
        // the format number first: a newer format may have fields this one doesn't know
        match table.get("manifest").and_then(Value::as_integer) {
            Some(FORMAT) => {}
            Some(n) if n > FORMAT => {
                return Err(Refused {
                    newer: true,
                    problems: vec![tr!(
                        "它的清单格式（第 {n} 版）是给更新的 SpaceKnife 写的：先更新 SpaceKnife",
                        n = n
                    )],
                });
            }
            _ => {
                return Err(refuse(tr!(
                    "{file} 要写明 manifest = {n}",
                    file = FILE,
                    n = FORMAT
                )));
            }
        }
        let raw: RawManifest = toml::from_str(text).map_err(|e| refuse(syntax(e.to_string())))?;
        let mut c = Checker {
            problems: Vec::new(),
        };
        let m = build(raw, files, &mut c);
        if c.problems.is_empty() {
            Ok(m)
        } else {
            Err(Refused {
                newer: false,
                problems: c.problems,
            })
        }
    }

    /// As [`Manifest::read`]; one that can't be read because it was written for a later program
    /// says that, not what this one doesn't know in it.
    pub fn read_for(files: &Files, host: &Host) -> Result<Manifest, Refused> {
        Manifest::read(files).map_err(|r| {
            let later = files.text(FILE).filter(|t| t.len() <= MAX_BYTES);
            later.and_then(|t| for_later(t, host)).unwrap_or(r)
        })
    }

    /// Whether any of its texts, in any language, calls the plugin SpaceKnife's own.
    pub fn names_us(&self) -> bool {
        let texts = [&self.name]
            .into_iter()
            .chain(self.endpoints.iter().map(|e| &e.title))
            .chain(self.secrets.iter().map(|s| &s.title))
            .chain(self.commands.iter().map(|c| &c.title));
        names_us(&self.author)
            || texts
                .flat_map(|t| std::iter::once(&t.own).chain(t.i18n.values()))
                .any(|t| names_us(t))
    }

    pub fn asks(&self, p: Permission) -> bool {
        self.permissions.iter().any(|a| a.permission == p)
    }

    /// Whether it runs code (a page of its own), or only brings content.
    pub fn has_code(&self) -> bool {
        self.page.is_some()
    }

    pub fn endpoint(&self, id: &str) -> Option<&Endpoint> {
        self.endpoints.iter().find(|e| e.id == id)
    }

    pub fn secret(&self, id: &str) -> Option<&Secret> {
        self.secrets.iter().find(|s| s.id == id)
    }

    /// None when this version runs in `host`; else why not, in the interface language.
    pub fn unfit(&self, host: &Host) -> Option<String> {
        unfit(
            self.api,
            self.host.as_ref(),
            &self.host_text,
            &self.platforms,
            host,
        )
    }
}

/// None when what asks for this (`requires` of a manifest) runs in `host`; else why not.
pub fn unfit(
    api: u32,
    range: Option<&VersionReq>,
    host_text: &str,
    platforms: &[String],
    host: &Host,
) -> Option<String> {
    if api > API {
        return Some(newer_api(api));
    }
    if api < API_OLDEST {
        return Some(tr!(
            "它用的第 {api} 版插件接口太旧，这个程序已经不支持了：等作者更新",
            api = api
        ));
    }
    if range.is_some_and(|r| !r.matches(&host.version)) {
        return Some(other_version(host_text, host));
    }
    if !platforms.is_empty() && !platforms.iter().any(|p| p == host.platform) {
        return Some(tr!(
            "不支持这个系统（只支持 {platforms}）",
            platforms = platforms
                .iter()
                .map(|p| platform_name(p))
                .collect::<Vec<_>>()
                .join(t("、"))
        ));
    }
    None
}

/// Only `requires` of a manifest, whatever else is in it: whether it asks for a later program.
fn for_later(text: &str, host: &Host) -> Option<Refused> {
    let table: toml::Table = text.parse().ok()?;
    let requires = table.get("requires")?.as_table()?;
    let why = |problem| {
        Some(Refused {
            newer: true,
            problems: vec![problem],
        })
    };
    if let Some(api) = requires.get("api").and_then(Value::as_integer)
        && api > i64::from(API)
    {
        return why(newer_api(api));
    }
    let range = requires.get("host")?.as_str()?.trim();
    let later = host_range(range).ok()?.comparators.iter().any(|c| {
        let from = Version::new(c.major, c.minor.unwrap_or(0), c.patch.unwrap_or(0));
        match c.op {
            Op::Greater => host.version <= from,
            Op::GreaterEq | Op::Exact => host.version < from,
            _ => false,
        }
    });
    if later {
        return why(other_version(range, host));
    }
    None
}

fn newer_api(api: impl std::fmt::Display) -> String {
    tr!(
        "要更新的 SpaceKnife：它用第 {api} 版插件接口，这个程序只到第 {n} 版",
        api = api.to_string(),
        n = API
    )
}

fn other_version(range: &str, host: &Host) -> String {
    tr!(
        "要 SpaceKnife {range}，现在是 {version}",
        range = range,
        version = host.version.to_string()
    )
}

/// What a folder or archive without a manifest is told.
pub fn no_manifest() -> String {
    tr!("这里没有 {file}，不是插件", file = FILE)
}

pub fn platform_name(p: &str) -> &'static str {
    match p {
        "windows" => "Windows",
        "macos" => "macOS",
        _ => "Linux",
    }
}

fn build(raw: RawManifest, files: &Files, c: &mut Checker) -> Manifest {
    if !id_ok(&raw.id) {
        c.add(tr!(
            "id {id} 不对：用小写字母、数字、- 和 .，至少一个 .，最长 60（例：lenny.my-plugin）",
            id = raw.id.as_str()
        ));
    }
    let version = parse_version(&raw.version).unwrap_or_else(|| {
        c.add(tr!(
            "version {version} 不对：用 1.2.3 这样的语义化版本",
            version = raw.version.as_str()
        ));
        Version::new(0, 0, 0)
    });
    c.i18n(FILE, &raw.i18n, &["name", "description"]);
    let name = c.name("name", &raw.name, &raw.i18n, "name", 40);
    let description = c.text(
        "description",
        &raw.description,
        &raw.i18n,
        "description",
        300,
        false,
    );
    let author = c.line("author", &raw.author, 80, false);
    let license = c.line("license", &raw.license, 40, false);
    let homepage = c.line("homepage", &raw.homepage, 200, false);
    if !homepage.is_empty() && !homepage.starts_with("https://") {
        c.add(tr!("homepage 要以 https:// 开头"));
    }

    let api = u32::try_from(raw.requires.api)
        .ok()
        .filter(|n| *n > 0)
        .unwrap_or_else(|| {
            c.add(tr!("requires.api 要是正整数"));
            0
        });
    let host_text = raw.requires.host.trim().to_owned();
    let host = if host_text.is_empty() {
        None
    } else {
        host_range(&host_text).map_err(|e| c.add(e)).ok()
    };
    for p in raw
        .requires
        .platforms
        .iter()
        .filter(|p| !["windows", "linux", "macos"].contains(&p.as_str()))
    {
        c.add(tr!(
            "requires.platforms 里的 {platform} 不认识（windows、linux、macos）",
            platform = p.as_str()
        ));
    }

    if raw.wasm.is_some() {
        c.add(tr!("这个版本还不支持 WASM 插件"));
    }
    let page = raw.page.map(|p| Page {
        entry: c.file(files, "page.entry", &p.entry, &[".html"]),
        icon: if p.icon.is_empty() {
            String::new()
        } else {
            c.file(files, "page.icon", &p.icon, &[".svg", ".png"])
        },
        opens: opens(c, &p.opens),
        width: c.side("page.width", p.width, 280..=1200),
        height: c.side("page.height", p.height, 120..=800),
        waits: p.waits,
        quotes: {
            for x in p.takes.iter().filter(|x| *x != "quote") {
                c.add(tr!(
                    "page.takes 里的 {name} 不认识（有：quote）",
                    name = x.as_str()
                ));
            }
            p.takes.iter().any(|x| x == "quote")
        },
    });
    if let Some(p) = &page
        && files.get(&p.icon).is_some_and(|b| b.len() > 64 << 10)
    {
        c.add(tr!("图标不能超过 64 KB"));
    }

    let mut permissions = Vec::new();
    for p in &raw.permissions {
        let Some(permission) = Permission::parse(&p.name) else {
            c.add(tr!(
                "没有 {name} 这个权限（有：{all}）",
                name = p.name.as_str(),
                all = Permission::ALL.map(Permission::as_str).join(t("、"))
            ));
            continue;
        };
        if permissions
            .iter()
            .any(|a: &Asked| a.permission == permission)
        {
            c.add(tr!("权限 {name} 写了两次", name = p.name.as_str()));
            continue;
        }
        let at = format!("permissions {}", p.name);
        c.i18n(&at, &p.i18n, &["why"]);
        let why = c.text(&format!("{at} why"), &p.why, &p.i18n, "why", 200, true);
        permissions.push(Asked { permission, why });
    }
    let asks = |p: Permission| permissions.iter().any(|a| a.permission == p);
    for p in [Permission::ViewControl, Permission::BasketStage] {
        if asks(p) && !asks(Permission::ScanRead) {
            c.add(tr!("要 {name} 的，也要声明 scan.read", name = p.as_str()));
        }
    }
    permissions.sort_by_key(|a| a.permission);

    let mut seen = BTreeSet::new();
    let mut endpoints = Vec::new();
    for e in &raw.endpoints {
        c.slug("endpoints", &e.id, &mut seen);
        c.i18n(&format!("endpoints {}", e.id), &e.i18n, &["title"]);
        let title = c.name(
            &format!("endpoints {} title", e.id),
            &e.title,
            &e.i18n,
            "title",
            30,
        );
        let url = c.line(&format!("endpoints {} url", e.id), &e.url, 300, false);
        if !url.is_empty() && !fixed_url_ok(&url) {
            c.add(tr!(
                "endpoints 的 {id}：写死的地址要是 https:// 开头的公网域名，不带用户名、密码、参数",
                id = e.id.as_str()
            ));
        }
        let placeholder = c.line(
            &format!("endpoints {} placeholder", e.id),
            &e.placeholder,
            200,
            false,
        );
        if !url.is_empty() && !placeholder.is_empty() {
            c.add(tr!(
                "endpoints 的 {id}：url 和 placeholder 只能写一个",
                id = e.id.as_str()
            ));
        }
        if e.optional && e.url.trim().is_empty() {
            c.add(tr!(
                "endpoints 的 {id}：optional 只能和 url 一起写，让用户填的地址本来就是不填不用",
                id = e.id.as_str()
            ));
        }
        let suggest = match e.suggest.trim() {
            "" => String::new(),
            // elsewhere it would be the author choosing where the user's data goes
            s => match super::address::Address::parse(s) {
                Ok(a) if e.url.trim().is_empty() && a.ip().is_some_and(|ip| ip.is_loopback()) => {
                    a.url()
                }
                _ => {
                    c.add(tr!(
                        "endpoints 的 {id}：suggest 只能给让用户填的地址写，而且只能是这台电脑上的（http://127.0.0.1:端口）",
                        id = e.id.as_str()
                    ));
                    String::new()
                }
            },
        };
        for h in &e.headers {
            // a key's goes through [[secrets]], where the plugin doesn't see it
            if !header_ok(h) || h.eq_ignore_ascii_case("authorization") {
                c.add(tr!(
                    "endpoints 的 {id}：不能用请求头 {header}",
                    id = e.id.as_str(),
                    header = h.as_str()
                ));
            }
        }
        if e.headers.len() > 10 {
            c.add(tr!(
                "{what} 太多：最多 {max} 个",
                what = "endpoints headers",
                max = 10
            ));
        }
        endpoints.push(Endpoint {
            id: e.id.clone(),
            title,
            url,
            placeholder,
            optional: e.optional,
            suggest,
            headers: e.headers.iter().map(|h| h.to_ascii_lowercase()).collect(),
        });
    }
    let asks_net = permissions.iter().any(|a| a.permission == Permission::Net);
    if asks_net && endpoints.is_empty() {
        c.add(tr!("要了联网权限，就要在 [[endpoints]] 里写明去哪"));
    }
    if !asks_net && !endpoints.is_empty() {
        c.add(tr!("写了 [[endpoints]]，就要声明联网权限 net"));
    }

    let mut seen = BTreeSet::new();
    let mut secrets = Vec::new();
    for s in &raw.secrets {
        c.slug("secrets", &s.id, &mut seen);
        c.i18n(&format!("secrets {}", s.id), &s.i18n, &["title"]);
        let title = c.text(
            &format!("secrets {} title", s.id),
            &s.title,
            &s.i18n,
            "title",
            60,
            true,
        );
        if !endpoints.iter().any(|e| e.id == s.endpoint) {
            c.add(tr!(
                "secrets 的 {id}：没有叫 {endpoint} 的地址",
                id = s.id.as_str(),
                endpoint = s.endpoint.as_str()
            ));
        }
        if !header_ok(&s.header) {
            c.add(tr!(
                "secrets 的 {id}：不能用请求头 {header}",
                id = s.id.as_str(),
                header = s.header.as_str()
            ));
        }
        if s.format.matches("{}").count() != 1
            || s.format.len() > 100
            || !s.format.chars().all(|ch| (' '..='~').contains(&ch))
        {
            c.add(tr!(
                "secrets 的 {id}：format 里要正好有一个 {{}}，代表密钥",
                id = s.id.as_str()
            ));
        }
        secrets.push(Secret {
            id: s.id.clone(),
            title,
            endpoint: s.endpoint.clone(),
            header: s.header.clone(),
            format: s.format.clone(),
        });
    }

    let mut seen = BTreeSet::new();
    let settings = raw
        .settings
        .iter()
        .filter_map(|s| setting(s, c, &mut seen))
        .collect();

    let mut seen = BTreeSet::new();
    let mut commands = Vec::new();
    for x in &raw.commands {
        c.slug("commands", &x.id, &mut seen);
        c.i18n(&format!("commands {}", x.id), &x.i18n, &["title"]);
        let title = c.name(
            &format!("commands {} title", x.id),
            &x.title,
            &x.i18n,
            "title",
            60,
        );
        let when = match x.when.as_str() {
            "" | "always" => When::Always,
            "scan" => When::Scan,
            "selection" => When::Selection,
            other => {
                c.add(tr!(
                    "commands 的 {id}：when 的 {when} 不认识（always、scan、selection）",
                    id = x.id.as_str(),
                    when = other
                ));
                When::Always
            }
        };
        let mut places = Vec::new();
        for p in &x.places {
            // (the title bar has every plugin with a page, without being asked)
            let Some(place) = Place::parse(p).filter(|p| *p != Place::Title) else {
                c.add(tr!(
                    "commands 的 {id}：places 的 {place} 不认识（start、scan-done、details）",
                    id = x.id.as_str(),
                    place = p.as_str()
                ));
                continue;
            };
            let fits = match place {
                Place::Start => when == When::Always,
                Place::ScanDone => when != When::Selection,
                Place::Details => when == When::Selection,
                Place::Title => false,
            };
            if !fits {
                c.add(tr!(
                    "commands 的 {id}：{place} 和 when 对不上（start 要 always，details 要 selection，scan-done 不能是 selection）",
                    id = x.id.as_str(),
                    place = p.as_str()
                ));
            }
            let taken = |k: &Command| k.places.contains(&place);
            if places.contains(&place) || commands.iter().any(taken) {
                c.add(tr!("{place} 这个位置只能有一个命令", place = p.as_str()));
            }
            places.push(place);
        }
        commands.push(Command {
            id: x.id.clone(),
            title,
            when,
            places,
        });
    }
    for (what, n, max) in [
        ("endpoints", endpoints.len(), 8),
        ("secrets", secrets.len(), 8),
        ("settings", raw.settings.len(), 40),
        ("commands", commands.len(), 20),
    ] {
        if n > max {
            c.add(tr!("{what} 太多：最多 {max} 个", what = what, max = max));
        }
    }

    let contents = Contents {
        insights: c.files(files, "contents.insights", &raw.contents.insights, ".toml"),
        export_templates: c.files(
            files,
            "contents.export-templates",
            &raw.contents.export_templates,
            ".sktpl",
        ),
        class_colors: if raw.contents.class_colors.is_empty() {
            String::new()
        } else {
            c.file(
                files,
                "contents.class-colors",
                &raw.contents.class_colors,
                &[".toml"],
            )
        },
    };
    if page.is_none() {
        if !permissions.is_empty()
            || !secrets.is_empty()
            || !raw.settings.is_empty()
            || !commands.is_empty()
        {
            c.add(tr!(
                "没有 [page] 的是扩展包，不运行代码：权限、地址、密钥、设置和命令都用不上，去掉它们"
            ));
        }
        if contents == Contents::default() {
            c.add(tr!("里面什么都没有：要么写 [page]，要么写 [contents]"));
        }
    }

    Manifest {
        id: raw.id,
        version,
        name,
        description,
        author,
        license,
        homepage,
        api,
        host,
        host_text,
        platforms: raw.requires.platforms,
        page,
        permissions,
        endpoints,
        secrets,
        settings,
        commands,
        contents,
    }
}

/// An address the author fixed: `https`, a host name with a dot (no IP address, nothing local),
/// no user, query or fragment. Where the name leads is checked again at every request.
fn fixed_url_ok(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    // as it will be read: `127.0x1` is an IP address
    if !super::address::Address::parse(url).is_ok_and(|a| a.ip().is_none()) {
        return false;
    }
    let host_end = rest.find('/').unwrap_or(rest.len());
    let (authority, path) = rest.split_at(host_end);
    let (host, port) = authority
        .split_once(':')
        .map_or((authority, None), |(h, p)| (h, Some(p)));
    let labels: Vec<&str> = host.split('.').collect();
    let last = labels.last().copied().unwrap_or("");
    labels.len() >= 2
        && host.len() <= 200
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && last.bytes().any(|b| b.is_ascii_lowercase())
        && ![
            "localhost",
            "local",
            "internal",
            "lan",
            "home",
            "arpa",
            "onion",
        ]
        .contains(&last)
        && port.is_none_or(|p| !p.is_empty() && p.parse::<u16>().is_ok_and(|n| n > 0))
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-._~".contains(&b))
        && !path.contains("//")
        && !path.split('/').any(|s| s == "." || s == "..")
}

fn setting(s: &RawSetting, c: &mut Checker, seen: &mut BTreeSet<String>) -> Option<Setting> {
    c.slug("settings", &s.key, seen);
    let at = format!("settings {}", s.key);
    c.i18n(&at, &s.i18n, &["title", "description"]);
    let title = c.text(&format!("{at} title"), &s.title, &s.i18n, "title", 60, true);
    let description = c.text(
        &format!("{at} description"),
        &s.description,
        &s.i18n,
        "description",
        300,
        false,
    );
    let bad = |c: &mut Checker| {
        c.add(tr!(
            "settings 的 {key}：default 和 type 对不上",
            key = s.key.as_str()
        ))
    };
    if s.kind != "number" && (s.min.is_some() || s.max.is_some()) {
        c.add(tr!(
            "settings 的 {key}：min 和 max 只有 number 能用",
            key = s.key.as_str()
        ));
    }
    if s.kind != "choice" && !s.options.is_empty() {
        c.add(tr!(
            "settings 的 {key}：options 只有 choice 能用",
            key = s.key.as_str()
        ));
    }
    let kind = match s.kind.as_str() {
        "text" => match &s.default {
            None => SettingKind::Text {
                default: String::new(),
            },
            Some(Value::String(v)) => SettingKind::Text {
                default: c.line(&format!("{at} default"), v, 1000, false),
            },
            Some(_) => {
                bad(c);
                return None;
            }
        },
        "number" => {
            let number = |v: &Value| {
                v.as_float()
                    .or_else(|| v.as_integer().map(|i| i as f64))
                    .filter(|f| f.is_finite())
            };
            let (min, max) = (s.min.unwrap_or(-1e15), s.max.unwrap_or(1e15));
            let Some(default) = s
                .default
                .as_ref()
                .map_or(Some(min.max(0.0).min(max)), number)
            else {
                bad(c);
                return None;
            };
            if !(min.is_finite() && max.is_finite() && min <= default && default <= max) {
                c.add(tr!(
                    "settings 的 {key}：default 不在 min 和 max 之间",
                    key = s.key.as_str()
                ));
            }
            SettingKind::Number { default, min, max }
        }
        "switch" => match &s.default {
            None => SettingKind::Switch { default: false },
            Some(Value::Boolean(b)) => SettingKind::Switch { default: *b },
            Some(_) => {
                bad(c);
                return None;
            }
        },
        "choice" => {
            let mut options: Vec<(String, Text)> = Vec::new();
            for o in &s.options {
                let title = c.text(
                    &format!("{at} options"),
                    &o.title,
                    &o.i18n,
                    "title",
                    60,
                    true,
                );
                c.i18n(&format!("{at} options"), &o.i18n, &["title"]);
                let value = c.line(&format!("{at} options"), &o.value, 100, true);
                if options.iter().any(|(v, _)| *v == value) {
                    c.add(tr!(
                        "settings 的 {key}：选项 {value} 写了两次",
                        key = s.key.as_str(),
                        value = value.as_str()
                    ));
                }
                options.push((value, title));
            }
            if options.len() < 2 || options.len() > 40 {
                c.add(tr!(
                    "settings 的 {key}：choice 要有 2 到 40 个 options",
                    key = s.key.as_str()
                ));
                return None;
            }
            let default = match &s.default {
                None => options[0].0.clone(),
                Some(Value::String(v)) if options.iter().any(|(o, _)| o == v) => v.clone(),
                Some(_) => {
                    bad(c);
                    return None;
                }
            };
            SettingKind::Choice { default, options }
        }
        other => {
            c.add(tr!(
                "settings 的 {key}：type 的 {kind} 不认识（text、number、switch、choice）",
                key = s.key.as_str(),
                kind = other
            ));
            return None;
        }
    };
    Some(Setting {
        key: s.key.clone(),
        title,
        description,
        kind,
    })
}

#[cfg(test)]
#[path = "tests/manifest.rs"]
mod tests;
