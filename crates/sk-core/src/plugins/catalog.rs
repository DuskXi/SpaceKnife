//! The catalogs of official and listed plugins (docs/plugins.md, section 8.6): which there are, and
//! what a package has to be when it comes. A catalog with one thing wrong in it is not used at all.

use std::collections::{BTreeMap, BTreeSet};

use semver::{Version, VersionReq};
use serde::Deserialize;

use super::address::Address;
use super::manifest::{self, Host, Manifest, OFFICIAL_PREFIX, Text, id_ok, parse_version};
use super::package::{Files, MAX_BYTES, sha256};
use super::signed::Paper;
use crate::tr;

/// The form of catalog this program reads.
const FORMAT: u32 = 1;

#[derive(Clone, Debug, PartialEq)]
pub struct Catalog {
    pub generated: String,
    pub plugins: Vec<Listing>,
}

/// A plugin that can be had.
#[derive(Clone, Debug, PartialEq)]
pub struct Listing {
    pub id: String,
    pub name: Text,
    pub description: Text,
    pub repository: String,
    /// newest first
    pub releases: Vec<Release>,
}

/// One version of it, and what its package has in it.
#[derive(Clone, Debug, PartialEq)]
pub struct Release {
    pub version: Version,
    api: u32,
    host: Option<VersionReq>,
    host_text: String,
    platforms: Vec<String>,
    pub commit: String,
    /// below the place the catalog came from
    pub file: String,
    pub size: u64,
    sha256: String,
    pub fingerprint: String,
    permissions: BTreeSet<String>,
    /// the hosts of the addresses the author fixed
    hosts: BTreeSet<String>,
}

#[derive(Deserialize)]
struct RawCatalog {
    #[serde(default)]
    generated: String,
    plugins: Vec<RawListing>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct RawWords {
    name: Option<String>,
    description: Option<String>,
}

#[derive(Deserialize)]
struct RawListing {
    id: String,
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    i18n: BTreeMap<String, RawWords>,
    repository: String,
    versions: Vec<RawRelease>,
}

#[derive(Deserialize)]
struct RawRelease {
    version: String,
    api: u32,
    #[serde(default)]
    host: String,
    #[serde(default)]
    platforms: Vec<String>,
    commit: String,
    file: String,
    size: u64,
    sha256: String,
    fingerprint: String,
    permissions: Vec<String>,
    hosts: Vec<String>,
}

fn is_hex(text: &str, len: usize) -> bool {
    let digit = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    text.len() == len && text.bytes().all(digit)
}

/// `packages/spaceknife.ai-chat/1.0.0-3f9a….skplugin`: plain names, four at the most, as the
/// download host takes them.
fn file_ok(path: &str) -> bool {
    let plain = |s: &str| {
        !s.starts_with('.')
            && !s.is_empty()
            && !s.starts_with('-')
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    path.len() <= 200 && path.split('/').count() <= 4 && path.split('/').all(plain)
}

fn release(r: RawRelease) -> Option<Release> {
    let whole = is_hex(&r.commit, 40)
        && is_hex(&r.sha256, 64)
        && is_hex(&r.fingerprint, 64)
        && file_ok(&r.file)
        && (1..=MAX_BYTES).contains(&r.size);
    whole.then_some(())?;
    let host_text = r.host.trim().to_owned();
    Some(Release {
        version: parse_version(&r.version)?,
        api: r.api,
        host: match host_text.as_str() {
            "" => None,
            text => Some(manifest::host_range(text).ok()?),
        },
        host_text,
        platforms: r.platforms,
        commit: r.commit,
        file: r.file,
        size: r.size,
        sha256: r.sha256,
        fingerprint: r.fingerprint,
        permissions: r.permissions.into_iter().collect(),
        hosts: r.hosts.into_iter().collect(),
    })
}

/// So much of a text at the longest.
fn some(text: &str, most: usize) -> String {
    manifest::visible(text).chars().take(most).collect()
}

fn listing(l: RawListing, official: bool) -> Option<Listing> {
    if !id_ok(&l.id) || l.id.starts_with(OFFICIAL_PREFIX) != official {
        return None;
    }
    let words = |own: String, most: usize, of: fn(&RawWords) -> &Option<String>| Text {
        own: some(&own, most),
        i18n: l
            .i18n
            .iter()
            .filter_map(|(lang, w)| Some((crate::i18n::tag(lang), some(of(w).as_ref()?, most))))
            .collect(),
    };
    let mut releases: Vec<Release> = l.versions.into_iter().map(release).collect::<Option<_>>()?;
    releases.sort_by(|a, b| b.version.cmp(&a.version));
    if releases.windows(2).any(|w| w[0].version == w[1].version) {
        return None;
    }
    Some(Listing {
        name: words(l.name, 60, |w| &w.name),
        description: words(l.description, 300, |w| &w.description),
        id: l.id,
        repository: l.repository,
        releases,
    })
}

/// The permissions a manifest asks for, and the hosts of the addresses the author fixed.
fn asked(m: &Manifest) -> (BTreeSet<String>, BTreeSet<String>) {
    let asks = m.permissions.iter();
    let fixed = m.endpoints.iter().filter(|e| !e.url.is_empty());
    (
        asks.map(|a| a.permission.as_str().to_owned()).collect(),
        fixed
            .filter_map(|e| Some(Address::parse(&e.url).ok()?.authority()))
            .collect(),
    )
}

/// What a catalog says of a plugin (`listing`) and of this version of it (`release`): all but where
/// its package is and which commit it is from. [`Release::open`] compares a package with it.
pub fn facts(m: &Manifest, files: &Files, package: &[u8]) -> serde_json::Value {
    let mut i18n: BTreeMap<&str, serde_json::Map<String, serde_json::Value>> = BTreeMap::new();
    for (field, text) in [("name", &m.name), ("description", &m.description)] {
        for (lang, words) in &text.i18n {
            let of = i18n.entry(lang).or_default();
            of.insert(field.to_owned(), words.as_str().into());
        }
    }
    let (permissions, hosts) = asked(m);
    serde_json::json!({
        "listing": {
            "id": m.id, "name": m.name.own, "description": m.description.own, "i18n": i18n,
            "repository": m.homepage,
        },
        "release": {
            "version": m.version.to_string(), "api": m.api, "host": m.host_text,
            "platforms": m.platforms, "size": package.len(), "sha256": sha256(package),
            "fingerprint": files.fingerprint(), "permissions": permissions, "hosts": hosts,
        },
    })
}

impl Release {
    /// What it asks for, those this program knows.
    pub fn permissions(&self) -> impl Iterator<Item = manifest::Permission> + '_ {
        let all = self.permissions.iter();
        all.filter_map(|p| manifest::Permission::parse(p))
    }
}

impl Catalog {
    /// The text of a signed catalog. The error is for the user.
    pub fn read(paper: Paper, text: &str) -> Result<Catalog, String> {
        #[derive(Deserialize)]
        struct Head {
            format: u32,
        }
        let bad = |_| tr!("文件读不懂");
        let head: Head = serde_json::from_str(text).map_err(bad)?;
        if head.format > FORMAT {
            return Err(tr!("插件目录是给更新的 SpaceKnife 的：先更新 SpaceKnife"));
        }
        let raw: RawCatalog = serde_json::from_str(text).map_err(bad)?;
        let all = raw.plugins.into_iter();
        let all = all.map(|l| listing(l, paper == Paper::Official));
        let plugins: Vec<Listing> = all
            .collect::<Option<_>>()
            .ok_or_else(|| tr!("插件目录里有一条不对，整份都没有用"))?;
        let ids: BTreeSet<&str> = plugins.iter().map(|p| p.id.as_str()).collect();
        if ids.len() != plugins.len() {
            return Err(tr!("插件目录里有一条不对，整份都没有用"));
        }
        Ok(Catalog {
            generated: raw.generated.chars().take(40).collect(),
            plugins,
        })
    }

    pub fn get(&self, id: &str) -> Option<&Listing> {
        self.plugins.iter().find(|p| p.id == id)
    }
}

impl Release {
    /// None when it runs in `host`; else why not.
    pub fn unfit(&self, host: &Host) -> Option<String> {
        manifest::unfit(
            self.api,
            self.host.as_ref(),
            &self.host_text,
            &self.platforms,
            host,
        )
    }

    /// The files of a downloaded package, when they are what the catalog says of this version in
    /// every respect.
    pub fn open(&self, id: &str, bytes: &[u8], host: &Host) -> Result<Files, String> {
        let other = |what: &str| tr!("下载的插件和目录写的不一样（{what}），没有用", what = what);
        if bytes.len() as u64 != self.size {
            return Err(other(crate::i18n::t("大小")));
        }
        if sha256(bytes) != self.sha256 {
            return Err(other("SHA-256"));
        }
        let files = Files::read_archive(bytes).map_err(|e| e.message)?;
        if files.fingerprint() != self.fingerprint {
            return Err(other(crate::i18n::t("指纹")));
        }
        let m = Manifest::read_for(&files, host).map_err(|r| r.problems.join("\n"))?;
        let (asks, hosts) = asked(&m);
        let (mine, theirs): (BTreeSet<&String>, BTreeSet<&String>) = (
            self.platforms.iter().collect(),
            m.platforms.iter().collect(),
        );
        for (same, what) in [
            (m.id == id, "id"),
            (m.version == self.version, crate::i18n::t("版本")),
            (
                m.api == self.api && m.host_text == self.host_text && mine == theirs,
                "requires",
            ),
            (asks == self.permissions, crate::i18n::t("权限")),
            (hosts == self.hosts, crate::i18n::t("联网地址")),
        ] {
            if !same {
                return Err(other(what));
            }
        }
        Ok(files)
    }
}
