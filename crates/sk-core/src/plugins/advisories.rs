//! What SpaceKnife knows against certain plugins: `advisories.json` (docs/plugins.md, section 8.6).
//!
//! Information and advice, nothing else: whatever it says of a plugin, that one goes on working and
//! can be installed. What to do about it is for the user to decide.
//!
//! The file's form never changes, or older programs would hear of nothing any more; there are only
//! new kinds of entries. So an entry of a kind this program doesn't know is passed over, and so is
//! one with a field it doesn't know: what that says may be who it is *not* about.

use std::collections::{BTreeMap, BTreeSet};

use semver::Version;
use serde::Deserialize;
use serde_json::Value;

use super::git::repository::{self, Repository};
use super::manifest::{Text, id_ok, parse_version, visible};
use super::registry::Source;
use crate::i18n::t;

/// Longest text shown of an entry.
const TEXT: usize = 400;
/// Entries told of one plugin.
pub const MOST: usize = 20;
/// Numbers above this are others once a page has read them (JavaScript's).
const LAST: u64 = (1 << 53) - 1;

/// One entry that wasn't withdrawn.
#[derive(Clone, Debug, PartialEq)]
pub struct Advisory {
    /// its number: the same for as long as it is there
    pub entry: u64,
    /// the day it was written (`2026-12-28`)
    pub date: String,
    of: Of,
    /// it is about harm (`why = "harmful"`), not only about something that doesn't work
    harmful: bool,
    reason: Text,
    advice: Text,
    /// what is remembered when the user puts it away ([`Told::mark`])
    pub mark: String,
}

#[derive(Clone, Debug, PartialEq)]
enum Of {
    /// one from a catalog: which, its id, and the versions it is for
    Catalog(Source, String, Versions),
    /// what [`repository::owner`] says of it, or (`whole`) of every folder in it; the commits it is
    /// for, none: all
    Repository {
        owner: String,
        whole: bool,
        commits: BTreeSet<String>,
    },
    /// exactly these files, wherever they came from
    Fingerprint(String),
}

/// Neither: every version.
#[derive(Clone, Debug, Default, PartialEq)]
struct Versions {
    these: Vec<Version>,
    below: Option<Version>,
}

impl Versions {
    /// By the order of versions, not as a range: `1.0.2-rc.1` is below `1.0.2`.
    fn has(&self, version: &str) -> bool {
        if self.these.is_empty() && self.below.is_none() {
            return true;
        }
        let Ok(v) = Version::parse(version) else {
            return true; // nothing is known of it: said rather than kept quiet
        };
        self.these.contains(&v) || self.below.as_ref().is_some_and(|b| v < *b)
    }
}

impl Advisory {
    /// What is known, as the file says it.
    pub fn reason(&self) -> String {
        shown(&self.reason).unwrap_or_else(|| t("没有写原因").to_owned())
    }

    /// What SpaceKnife would do.
    pub fn advice(&self) -> String {
        shown(&self.advice).unwrap_or_else(|| {
            match self.harmful {
                true => t("不用这个版本"),
                false => t("换一个版本"),
            }
            .to_owned()
        })
    }

    fn hits(&self, p: &What<'_>) -> bool {
        match &self.of {
            Of::Catalog(source, id, versions) => {
                p.source == source && p.id == id && versions.has(p.version)
            }
            Of::Repository {
                owner,
                whole,
                commits,
            } => {
                let Source::Repository {
                    url, path, commit, ..
                } = p.source
                else {
                    return false;
                };
                let path = if *whole { "" } else { path };
                repository::owner(url, path) == *owner
                    && (commits.is_empty() || commits.contains(commit))
            }
            Of::Fingerprint(f) => p.fingerprint == f,
        }
    }
}

fn shown(text: &Text) -> Option<String> {
    let all = visible(&text.shown());
    (!all.trim().is_empty()).then(|| all.chars().take(TEXT).collect())
}

/// A plugin that is asked about.
#[derive(Clone, Copy, Debug)]
pub struct What<'a> {
    pub source: &'a Source,
    pub id: &'a str,
    pub version: &'a str,
    /// "": not known yet
    pub fingerprint: &'a str,
}

/// The mark of an entry that says `said`: when it says something else, or that it is about harm now,
/// it is another one, and shown to those who had put the first away.
pub fn mark(entry: u64, said: &str) -> String {
    let sum = super::package::sha256(said.as_bytes());
    format!("{entry}-{}", &sum[..16])
}

/// Something the user is told of a plugin; what to do about it is theirs to decide.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Told {
    /// the entry's number; 0: not SpaceKnife's words, the program found it out here
    /// ([`super::shelf::Checked::Other`])
    pub entry: u64,
    pub date: String,
    pub reason: String,
    pub advice: String,
    /// what is kept of it when the user has read it and puts it away: the number, and what it said
    pub mark: String,
    pub seen: bool,
    /// others there are after this one that aren't listed ([`MOST`]): only with the last
    pub more: usize,
}

/// The entries, and the day the file was made.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Advisories {
    pub generated: String,
    all: Vec<Advisory>,
}

#[derive(Deserialize)]
struct File {
    #[serde(default)]
    generated: String,
    advisories: Vec<Value>,
}

/// What every kind has.
#[derive(Deserialize)]
struct Common {
    entry: u64,
    #[serde(default)]
    why: String,
    #[serde(default)]
    reason: BTreeMap<String, String>,
    #[serde(default)]
    advice: BTreeMap<String, String>,
    #[serde(default)]
    date: String,
    #[serde(default)]
    withdrawn: bool,
}

const COMMON: [&str; 7] = [
    "entry",
    "kind",
    "why",
    "reason",
    "advice",
    "date",
    "withdrawn",
];

#[derive(Deserialize)]
struct CatalogEntry {
    id: String,
    #[serde(default)]
    versions: Option<Vec<String>>,
    #[serde(default)]
    below: Option<String>,
}

#[derive(Deserialize)]
struct RepositoryEntry {
    repository: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    commits: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct FingerprintEntry {
    fingerprint: String,
}

fn hex(text: &str, len: usize) -> Option<String> {
    let ok = text.len() == len && text.bytes().all(|b| b.is_ascii_hexdigit());
    ok.then(|| text.to_ascii_lowercase())
}

/// One entry; None: not one for this program.
fn entry(v: &Value, local: bool) -> Option<Advisory> {
    let fields = v.as_object()?;
    let kind = fields.get("kind")?.as_str()?;
    let own: &[&str] = match kind {
        "official" | "listed" => &["id", "versions", "below"],
        "repository" => &["repository", "path", "commits"],
        "fingerprint" => &["fingerprint"],
        _ => return None,
    };
    let known = |k: &String| COMMON.contains(&k.as_str()) || own.contains(&k.as_str());
    if !fields.keys().all(known) {
        return None;
    }
    let of = match kind {
        "official" | "listed" => {
            let e = CatalogEntry::deserialize(v).ok()?;
            let source = match kind {
                "official" => Source::Official,
                _ => Source::Listed,
            };
            let these = e.versions.iter().flatten().map(|v| parse_version(v));
            let versions = Versions {
                these: these.collect::<Option<_>>()?,
                below: match e.below {
                    Some(b) => Some(parse_version(&b)?),
                    None => None,
                },
            };
            // an empty list is no list of all versions
            let none = e.versions.is_some() && versions.these.is_empty();
            if !id_ok(&e.id) || none {
                return None;
            }
            Of::Catalog(source, e.id, versions)
        }
        "repository" => {
            let e = RepositoryEntry::deserialize(v).ok()?;
            let folder = e.path.clone().unwrap_or_default();
            let r = Repository::parse(&format!("{}#{folder}", e.repository), local).ok()?;
            let commits = e.commits.iter().flatten().map(|c| hex(c, 40));
            let commits: BTreeSet<String> = commits.collect::<Option<_>>()?;
            if e.commits.is_some() && commits.is_empty() {
                return None;
            }
            Of::Repository {
                owner: r.owner(),
                whole: e.path.is_none(),
                commits,
            }
        }
        _ => Of::Fingerprint(hex(
            &FingerprintEntry::deserialize(v).ok()?.fingerprint,
            64,
        )?),
    };
    let c = Common::deserialize(v).ok()?;
    // (0 is what the program found out itself: [`Told::entry`])
    if c.withdrawn || !(1..=LAST).contains(&c.entry) {
        return None;
    }
    let text = |all: BTreeMap<String, String>| {
        let own = all.get("zh").or_else(|| all.get("en"));
        Text {
            own: own.cloned().unwrap_or_default(),
            i18n: all
                .into_iter()
                .map(|(lang, x)| (crate::i18n::tag(&lang), x))
                .collect(),
        }
    };
    let said = serde_json::json!([c.why, c.reason]).to_string();
    Some(Advisory {
        mark: mark(c.entry, &said),
        entry: c.entry,
        date: visible(&c.date).chars().take(10).collect(),
        of,
        harmful: c.why == "harmful",
        reason: text(c.reason),
        advice: text(c.advice),
    })
}

impl Advisories {
    /// The text of a signed `advisories.json`. `local`: with repositories on this computer (tests).
    pub fn read(text: &str, local: bool) -> Result<Advisories, String> {
        let f: File = serde_json::from_str(text).map_err(|_| crate::tr!("文件读不懂"))?;
        let mut numbers = BTreeSet::new();
        let all = f.advisories.iter().filter_map(|v| entry(v, local));
        Ok(Advisories {
            generated: f.generated.chars().take(40).collect(),
            // of two with one number the first
            all: all.filter(|a| numbers.insert(a.entry)).collect(),
        })
    }

    /// How many of its entries this program understood, of those that weren't withdrawn.
    pub fn count(&self) -> usize {
        self.all.len()
    }

    /// The entries about this plugin, those about harm first.
    pub fn about(&self, p: &What<'_>) -> Vec<&Advisory> {
        let mut out: Vec<&Advisory> = self.all.iter().filter(|a| a.hits(p)).collect();
        out.sort_by_key(|a| (!a.harmful, a.entry));
        out
    }
}
