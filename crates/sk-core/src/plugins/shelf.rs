//! The signed files as this computer last had them ([`signed`]), and what is remembered so that
//! nobody can give it older ones or ones signed with a key that was given up (docs/plugins.md,
//! section 8.6).
//!
//! `data/plugin-catalog/{advisories,official,listed}.json` are the files as they came, signature and all;
//! `config/plugin-catalog.json` the serial numbers seen, by file and key, and the keys given up.
//! Fetching is the server's; here is what may be taken of what it got.
//!
//! All of this is for showing, and for offering versions when the user asks for one. It can't reach
//! what is installed: nothing here knows of [`super::registry`]'s records, a plugin's files, data or
//! keys, and `plugins.json` is written by nothing that came from the network.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::advisories::Advisories;
use super::catalog::Catalog;
use super::registry::{self, Stamp};
use super::signed::{self, Keys, Opened, Pair, Paper};
use crate::tr;

const PAPERS: [Paper; 3] = [Paper::Advisories, Paper::Official, Paper::Listed];

/// `config/plugin-catalog.json`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Notes {
    /// names of keys that were replaced by their spare
    retired: BTreeSet<String>,
    /// the highest serial number seen, by the file and the key ("official official-1"): with one number
    /// for both keys, whoever has the lost one could sign the highest there is, and nothing the
    /// spare signs would be taken any more
    serials: BTreeMap<String, u64>,
    /// when good advisories were last fetched, Unix seconds
    advisories_at: i64,
    /// the same for the official catalog
    catalog_at: i64,
    /// what the repositories' own hosts said of plugins that came through a proxy, by id
    tags: BTreeMap<String, Tag>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Tag {
    /// the installed release this is about ([`super::registry::Source::release`])
    of: String,
    /// the commit in it
    commit: String,
    /// the one the tag is on; None: there is no such tag
    on: Option<String>,
}

/// What came out about a plugin that was installed through a proxy (docs/plugins.md, section 8.7).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Checked {
    /// nothing yet
    No,
    /// the tag is on the installed commit
    Same,
    /// on another one
    Other,
    /// there is no such tag any more
    Gone,
}

#[derive(Default)]
struct Inner {
    tags: BTreeMap<String, Tag>,
    stamps: Option<Vec<Stamp>>,
    advisories: Arc<Advisories>,
    official: Option<Arc<Catalog>>,
    listed: Option<Arc<Catalog>>,
    advisories_at: i64,
    catalog_at: i64,
}

pub struct Shelf {
    pub keys: Keys,
    /// repositories on this computer count (tests)
    local: bool,
    notes: PathBuf,
    dir: PathBuf,
    inner: Mutex<Inner>,
}

fn serial_name(paper: Paper, key: &str) -> String {
    format!("{} {key}", paper.name())
}

impl Shelf {
    /// With the notes in `notes` and the files in the folder `dir`.
    pub fn new(keys: Keys, notes: PathBuf, dir: PathBuf, local: bool) -> Shelf {
        Shelf {
            keys,
            local,
            notes,
            dir,
            inner: Mutex::default(),
        }
    }

    /// Where the user's settings and data are.
    pub fn of_user(keys: Keys, local: bool) -> Shelf {
        let notes = crate::paths::config_dir().join("plugin-catalog.json");
        let dir = crate::paths::data_dir().join("plugin-catalog");
        Shelf::new(keys, notes, dir, local)
    }

    /// Whether there are keys: without, there is nothing to ask for.
    pub fn on(&self) -> bool {
        self.keys.official.is_some()
    }

    pub fn advisories(&self) -> Arc<Advisories> {
        self.inner.lock().advisories.clone()
    }

    pub fn catalog(&self, paper: Paper) -> Option<Arc<Catalog>> {
        let g = self.inner.lock();
        match paper {
            Paper::Advisories => None,
            Paper::Official => g.official.clone(),
            Paper::Listed => g.listed.clone(),
        }
    }

    /// When good advisories, and a good official catalog, were last fetched; Unix
    /// seconds, 0: never.
    pub fn fetched_at(&self) -> (i64, i64) {
        let g = self.inner.lock();
        (g.advisories_at, g.catalog_at)
    }

    fn place(&self, paper: Paper) -> PathBuf {
        self.dir.join(format!("{}.json", paper.name()))
    }

    fn stamps(&self) -> Vec<Stamp> {
        let files = PAPERS.iter().map(|p| self.place(*p));
        let files = files.chain([self.notes.clone()]);
        files.map(|p| registry::stamp(&p)).collect()
    }

    /// The commit a plugin's tag is on, as the repository's own host says. `of`: the installed release,
    /// `commit` the one in it. That it was on another isn't forgotten because the tag went.
    pub fn tag_is_on(&self, id: &str, of: &str, commit: &str, on: Option<&str>) -> io::Result<()> {
        self.under_lock(|notes| {
            let was = notes.tags.get(id).filter(|t| t.of == of);
            if on.is_none() && was.is_some_and(|t| t.on.is_some()) {
                return Ok(());
            }
            let tag = Tag {
                of: of.to_owned(),
                commit: commit.to_owned(),
                on: on.map(str::to_owned),
            };
            notes.tags.insert(id.to_owned(), tag);
            Ok(())
        })?;
        self.inner.lock().stamps = None;
        self.load();
        Ok(())
    }

    /// The plugin isn't here any more: nothing is kept of it.
    pub fn forget(&self, id: &str) {
        if !self.inner.lock().tags.contains_key(id) {
            return;
        }
        let done = self.under_lock(|notes| Ok(notes.tags.remove(id)));
        if let Err(e) = done {
            tracing::warn!("plugin-catalog.json: {e}");
        }
        self.inner.lock().stamps = None;
        self.load();
    }

    /// What is known of the installed release `of`.
    pub fn checked(&self, id: &str, of: &str) -> Checked {
        let g = self.inner.lock();
        match g.tags.get(id).filter(|t| t.of == of) {
            None => Checked::No,
            Some(Tag { on: None, .. }) => Checked::Gone,
            Some(Tag {
                on: Some(c),
                commit,
                ..
            }) if c == commit => Checked::Same,
            Some(_) => Checked::Other,
        }
    }

    /// Whether another process fetched newer ones.
    pub fn stale(&self) -> bool {
        self.inner.lock().stamps.as_ref() != Some(&self.stamps())
    }

    fn read_notes(&self) -> Notes {
        let text = std::fs::read_to_string(&self.notes).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    /// Reads the files there are; nothing when they are the ones that were read before.
    pub fn load(&self) {
        // held all the while: of two at a time, the one that read older files must not have the
        // last word
        let mut g = self.inner.lock();
        let stamps = self.stamps();
        if g.stamps.as_ref() == Some(&stamps) {
            return;
        }
        let notes = self.read_notes();
        let read = |paper: Paper, keys: &Pair| {
            let bytes = std::fs::read(self.place(paper)).ok()?;
            match signed::open(paper, &bytes, keys) {
                Ok(o) => Some(o),
                Err(e) => {
                    tracing::warn!("plugin catalog: {}: {e}", paper.name());
                    None
                }
            }
        };
        let opened: Vec<Option<Opened>> =
            PAPERS.iter().map(|p| read(*p, self.keys.of(*p)?)).collect();
        // a catalog that only a key given up since signed is good for nothing; such advisories are
        // still shown until there are newer ones
        let catalog = |n: usize| {
            let (paper, o) = (PAPERS[n], opened[n].as_ref()?);
            let keys = self.keys.of(paper)?;
            let given_up = notes.retired.contains(keys.used.name)
                || PAPERS.iter().zip(&opened).any(|(p, o)| {
                    self.keys.of(*p) == Some(keys) && o.as_ref().is_some_and(|o| o.spare)
                });
            if given_up && !o.spare {
                return None;
            }
            let c = Catalog::read(paper, &o.text);
            c.inspect_err(|e| tracing::warn!("plugin catalog: {e}"))
                .ok()
                .map(Arc::new)
        };
        let advisories = opened[0]
            .as_ref()
            .and_then(|o| Advisories::read(&o.text, self.local).ok());
        g.advisories_at = if advisories.is_some() {
            notes.advisories_at
        } else {
            0
        };
        g.advisories = Arc::new(advisories.unwrap_or_default());
        g.official = catalog(1);
        g.listed = catalog(2);
        g.catalog_at = notes.catalog_at;
        g.tags = notes.tags;
        g.stamps = Some(stamps);
    }

    /// Takes one of the files, from what the places it is in gave: the newest that has a good
    /// signature of a key that still counts, and is no older than what was seen before. A spare
    /// key's signature on any of them ends the used key's time.
    pub fn take(&self, paper: Paper, got: &[Vec<u8>]) -> Result<(), String> {
        let Some(keys) = self.keys.of(paper) else {
            return Err(tr!("这个版本的 SpaceKnife 没有插件目录的公钥"));
        };
        let mut why = tr!("一处都没有取到");
        let mut good: Vec<(Opened, &Vec<u8>)> = Vec::new();
        for bytes in got {
            match signed::open(paper, bytes, keys) {
                Ok(o) => good.push((o, bytes)),
                Err(e) => why = e,
            }
        }
        if good.is_empty() {
            return Err(why);
        }
        let done = self.under_lock(|notes| {
            if good.iter().any(|(o, _)| o.spare) {
                notes.retired.insert(keys.used.name.to_owned());
            }
            let given_up = notes.retired.contains(keys.used.name);
            good.retain(|(o, _)| o.spare || !given_up);
            if good.is_empty() {
                return Ok(Err(tr!("它是用已经换掉的钥匙签的")));
            }
            let name = |o: &Opened| {
                let key = if o.spare { &keys.spare } else { &keys.used };
                serial_name(paper, key.name)
            };
            let seen = |o: &Opened| notes.serials.get(&name(o)).copied().unwrap_or(0);
            good.retain(|(o, _)| o.serial >= seen(o));
            let Some((o, bytes)) = good.iter().max_by_key(|(o, _)| o.serial) else {
                return Ok(Err(tr!("取到的比以前见过的旧")));
            };
            // one this program can't read is not kept over one it can
            let readable = match paper {
                Paper::Advisories => Advisories::read(&o.text, self.local).map(|_| ()),
                _ => Catalog::read(paper, &o.text).map(|_| ()),
            };
            if let Err(e) = readable {
                return Ok(Err(e));
            }
            std::fs::create_dir_all(&self.dir)?;
            crate::update::write_atomic(&self.place(paper), &String::from_utf8_lossy(bytes))?;
            notes.serials.insert(name(o), o.serial);
            let now = chrono::Utc::now().timestamp();
            match paper {
                Paper::Advisories => notes.advisories_at = now,
                Paper::Official => notes.catalog_at = now,
                Paper::Listed => {}
            }
            Ok(Ok(()))
        });
        self.inner.lock().stamps = None;
        self.load();
        done.unwrap_or_else(|e| {
            Err(tr!(
                "写不了 {path}：{reason}",
                path = self.notes.display().to_string(),
                reason = e.to_string()
            ))
        })
    }

    /// Changes the notes, read again under the lock between processes.
    fn under_lock<T>(&self, f: impl FnOnce(&mut Notes) -> io::Result<T>) -> io::Result<T> {
        if let Some(dir) = self.notes.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let _lock = registry::lock(&self.notes)?;
        if self.notes.exists() {
            let ok = |text: &str| serde_json::from_str::<Notes>(text).is_ok();
            crate::userfile::keep_if_unreadable(&self.notes, ok)?;
        }
        let mut notes = self.read_notes();
        let before = notes.clone();
        let done = f(&mut notes);
        if notes != before {
            let text = serde_json::to_string_pretty(&notes)?;
            crate::update::write_atomic(&self.notes, &text)?;
        }
        done
    }
}
