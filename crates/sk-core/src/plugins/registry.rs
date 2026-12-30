//! `config/plugins.json`: which plugins are installed, from where, what the user agreed to
//! (docs/plugins.md, sections 8.1 and 8.8).
//!
//! The app, a second copy of it and `spaceknife-cli` may change it at the same time. Every change
//! reads the file again under a lock between processes, touches its own entry and replaces the
//! file in one go, so none writes over another's (Python-era finding O1).
//!
//! Only what the user does here changes it, and what goes wrong on this computer (a plugin that
//! keeps crashing). Nothing that comes from the network does: that is [`super::shelf`]'s, and only
//! shown.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::address::Reach;
use super::manifest::Permission;

/// The file's format; a newer one is left alone (nothing is loaded, nothing written).
const VERSION: u32 = 1;

/// Where a plugin came from. An id belongs to the source it was installed from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    /// a folder or `.skplugin` file on this computer
    File,
    /// SpaceKnife's own, from the signed catalog
    Official,
    /// a third party's, looked at and listed in the signed catalog
    Listed,
    /// a repository address the user typed, pinned to a commit
    Repository {
        url: String,
        /// the plugin's folder in the repository; "": its top
        #[serde(default)]
        path: String,
        /// the release's tag; "": no release, the commit as it was
        #[serde(default)]
        tag: String,
        commit: String,
        /// the repository's own host said that the tag is on this commit
        #[serde(default)]
        verified: bool,
        /// the host of the user's proxy, when only that could be asked which commit it is; "": the
        /// repository's own host said so
        #[serde(default, skip_serializing_if = "String::is_empty")]
        via: String,
    },
}

impl Source {
    /// What owns the id: the same text, the same owner.
    pub fn owner(&self) -> String {
        match self {
            Source::File => "file".to_owned(),
            Source::Official => "official".to_owned(),
            Source::Listed => "listed".to_owned(),
            Source::Repository { url, path, .. } => super::git::repository::owner(url, path),
        }
    }

    /// Exactly which release of which repository this is, in a line; None: not one of a repository.
    pub fn release(&self) -> Option<String> {
        match self {
            Source::Repository {
                path, tag, commit, ..
            } if !tag.is_empty() => Some(format!("{} {path} {tag} {commit}", self.owner())),
            _ => None,
        }
    }

    pub const fn kind(&self) -> &'static str {
        match self {
            Source::File => "file",
            Source::Official => "official",
            Source::Listed => "listed",
            Source::Repository { .. } => "repository",
        }
    }
}

/// An installed plugin.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Record {
    pub version: String,
    pub source: Source,
    /// of the files the user agreed to ([`super::package::Files::fingerprint`])
    pub fingerprint: String,
    pub enabled: bool,
    /// every permission it asked for, allowed or not
    #[serde(default)]
    pub permissions: BTreeMap<String, bool>,
    /// paths are given to it with the user's folder as `~`
    #[serde(default = "yes")]
    pub hide_home: bool,
    /// the program asks the user before it puts something into the Delete basket
    #[serde(default = "yes")]
    pub ask_basket: bool,
    /// places where the user doesn't want to see it ([`super::manifest::Place`])
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub hidden: BTreeSet<String>,
    /// the author's addresses the user ticked, by the endpoint's id; one that isn't here is not used
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub addresses: BTreeMap<String, bool>,
    /// Unix seconds
    #[serde(default)]
    pub installed_at: i64,
    /// when it was last switched on, Unix seconds: the latest wins where only one can
    #[serde(default)]
    pub enabled_at: i64,
    /// the addresses the user typed, by the endpoint's id
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub endpoints: BTreeMap<String, Filled>,
    /// the keys the user typed (their values are in the [`super::vault`]), by the secret's id
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub secrets: BTreeMap<String, Bound>,
    /// what the user chose of the plugin's settings
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub settings: BTreeMap<String, Value>,
    /// what the user was told of it and has put away ([`super::advisories::Told::mark`])
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub seen: BTreeSet<String>,
    /// Of a version that is kept: the user went back from it, so the installed one doesn't go on from
    /// its data. What they did in it last is nowhere else.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub apart: bool,
    /// what a later version wrote
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// An address the user typed, and the kind of machine they agreed it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Filled {
    pub url: String,
    pub reach: Reach,
}

/// A key goes to the address it was typed for, in the header it was typed for; when one of them
/// changes, only after the user said so.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bound {
    /// the address, as [`super::address::Address::url`] writes it
    pub to: String,
    /// how it is sent, as the manifest said then ([`super::manifest::Secret::how`])
    #[serde(default)]
    pub how: String,
    /// where the key is kept ([`super::vault::Kept`])
    pub kept: String,
}

fn yes() -> bool {
    true
}

impl Record {
    pub fn allows(&self, p: Permission) -> bool {
        self.permissions.get(p.as_str()).copied().unwrap_or(false)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Registry {
    pub version: u32,
    #[serde(default)]
    pub plugins: BTreeMap<String, Record>,
    /// the versions before the installed ones, by id ([`super::previous`])
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub previous: BTreeMap<String, Record>,
    /// uninstalled ones whose data the user kept, by id
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub left: BTreeMap<String, Left>,
    /// the order the user put the plugins in, by id; those that aren't here come after, by id
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub order: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for Registry {
    fn default() -> Self {
        Registry {
            version: VERSION,
            plugins: BTreeMap::new(),
            previous: BTreeMap::new(),
            left: BTreeMap::new(),
            order: Vec::new(),
            extra: Map::new(),
        }
    }
}

/// Data an uninstalled plugin left, the user asked for that: whose it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Left {
    pub version: String,
    pub source: Source,
    /// what it was called, in the interface language of then
    #[serde(default)]
    pub name: String,
}

/// The file's modification time and length: changed when another process wrote it.
pub type Stamp = Option<(SystemTime, u64)>;

pub fn stamp(path: &Path) -> Stamp {
    let m = std::fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

fn parse(text: &str) -> io::Result<Registry> {
    let r: Registry = serde_json::from_str(text)?;
    if r.version > VERSION {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            crate::tr!("插件的记录是更新的 SpaceKnife 写的，这个版本不动它"),
        ));
    }
    Ok(r)
}

/// The registry in `path`; an empty one when there is no file.
pub fn read(path: &Path) -> io::Result<Registry> {
    match std::fs::read_to_string(path) {
        Ok(text) => parse(&text),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Registry::default()),
        Err(e) => Err(e),
    }
}

/// Changes the registry: read again under the lock, changed, written whole. A file that can't be
/// read is moved aside, never written over; one of a newer format is an error and stays.
pub fn change<T>(
    path: &Path,
    f: impl FnOnce(&mut Registry) -> io::Result<T>,
) -> io::Result<(T, Registry)> {
    change_or(path, f, || {})
}

/// [`change`] with files that go with it: `undo` puts back what `f` did when it failed halfway or
/// the registry could not be written, still under the lock.
pub fn change_or<T>(
    path: &Path,
    f: impl FnOnce(&mut Registry) -> io::Result<T>,
    undo: impl FnOnce(),
) -> io::Result<(T, Registry)> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let _lock = lock(path)?;
    let mut registry = match read(path) {
        Ok(r) => r,
        Err(e) if e.kind() == io::ErrorKind::Unsupported => return Err(e),
        Err(_) => {
            crate::userfile::keep_if_unreadable(path, |text| parse(text).is_ok())?;
            Registry::default()
        }
    };
    let before = registry.clone();
    let done = f(&mut registry).and_then(|out| {
        if registry != before {
            write(path, &serde_json::to_string_pretty(&registry)?)?;
        }
        Ok(out)
    });
    if done.is_err() {
        undo();
    }
    Ok((done?, registry))
}

/// Held until dropped; the system lets go of it when a process dies.
pub(super) fn lock(path: &Path) -> io::Result<std::fs::File> {
    let mut name = path.as_os_str().to_owned();
    name.push(".lock");
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(PathBuf::from(name))?;
    match file.lock() {
        // a file system without locks (some network drives): every write still replaces the whole
        // file at once, only two at the same moment could lose one
        Err(e) if unsupported(&e) => tracing::debug!("no lock on {}: {e}", path.display()),
        done => done?,
    }
    Ok(file)
}

fn unsupported(e: &io::Error) -> bool {
    #[cfg(unix)]
    let code = [libc::ENOTSUP, libc::EOPNOTSUPP, libc::ENOLCK, libc::ENOSYS];
    #[cfg(not(unix))]
    let code = [1, 50]; // ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED
    e.kind() == io::ErrorKind::Unsupported || e.raw_os_error().is_some_and(|c| code.contains(&c))
}

/// On Windows a file that was just written is often open in another program for a moment, a virus
/// scanner or an index: it can't be replaced or taken away meanwhile; or one with its name, empty, is
/// there again for a moment when it was renamed just now. That is waited for, half a second at most.
pub(super) fn patiently<T>(mut f: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    // denied (to be deleted, but still open), a sharing or lock violation, the file exists
    let held = |e: &io::Error| {
        cfg!(windows)
            && e.raw_os_error()
                .is_some_and(|c| [5, 32, 33, 80].contains(&c))
    };
    for wait in [5, 15, 50, 130, 300] {
        match f() {
            Err(e) if held(&e) => std::thread::sleep(std::time::Duration::from_millis(wait)),
            done => return done,
        }
    }
    f()
}

/// Writes a small file in one go: whole and on the drive before it takes the old one's place, for
/// a USB drive that is pulled out right after.
pub(super) fn write(file: &Path, text: &str) -> io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_into(file, text)
}

/// The same where the folder has to be there.
pub(super) fn write_into(file: &Path, text: &str) -> io::Result<()> {
    use std::io::Write as _;
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    let tmp = file.with_file_name(name);
    let mut f = patiently(|| std::fs::File::create(&tmp))?;
    f.write_all(text.as_bytes())?;
    f.sync_all()?;
    drop(f);
    patiently(|| std::fs::rename(&tmp, file))
}

#[cfg(test)]
mod tests {
    /// Another program has the file open, and lets go of it a moment later.
    #[cfg(windows)]
    #[test]
    fn a_file_that_is_open_elsewhere_is_waited_for() {
        use std::os::windows::fs::OpenOptionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.json");
        super::write(&file, "1").unwrap();
        // (nobody else may delete or replace it)
        let mut only = std::fs::OpenOptions::new();
        let open = only.read(true).share_mode(1).open(&file).unwrap();
        let t = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            drop(open);
        });
        super::write(&file, "2").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "2");
        t.join().unwrap();
        // one that stays so is an error, soon enough
        let open = only.open(&file).unwrap();
        let at = std::time::Instant::now();
        assert!(super::write(&file, "3").is_err());
        assert!(at.elapsed() < std::time::Duration::from_secs(5));
        drop(open);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "2");
    }

    use super::*;

    fn record(version: &str) -> Record {
        Record {
            version: version.into(),
            source: Source::File,
            fingerprint: "f".into(),
            enabled: true,
            permissions: BTreeMap::from([("net".into(), false)]),
            hide_home: true,
            ask_basket: true,
            hidden: BTreeSet::new(),
            installed_at: 1,
            enabled_at: 2,
            endpoints: BTreeMap::new(),
            secrets: BTreeMap::new(),
            settings: BTreeMap::new(),
            seen: BTreeSet::new(),
            addresses: BTreeMap::new(),
            apart: false,
            extra: Map::new(),
        }
    }

    #[test]
    fn changes_from_many_threads_all_stay() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("config").join("plugins.json");
        std::thread::scope(|s| {
            for t in 0..8 {
                let file = &file;
                s.spawn(move || {
                    for i in 0..10 {
                        change(file, |r| {
                            r.plugins.insert(format!("t{t}.p{i}"), record("1.0.0"));
                            Ok(())
                        })
                        .unwrap();
                    }
                });
            }
        });
        assert_eq!(read(&file).unwrap().plugins.len(), 80);
    }

    #[test]
    fn a_newer_file_is_left_alone_and_a_broken_one_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("plugins.json");
        std::fs::write(&file, r#"{"version": 9, "plugins": {}}"#).unwrap();
        assert!(read(&file).is_err());
        assert!(change(&file, |_| Ok(())).is_err());
        assert!(std::fs::read_to_string(&file).unwrap().contains('9'));

        std::fs::write(&file, "{ half").unwrap();
        change(&file, |r| {
            r.plugins.insert("a.b".into(), record("1.0.0"));
            Ok(())
        })
        .unwrap();
        assert_eq!(read(&file).unwrap().plugins.len(), 1);
        let kept = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains("unreadable"));
        assert!(kept);
    }

    #[test]
    fn what_a_later_version_wrote_stays() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("plugins.json");
        let mut r = Registry::default();
        let mut rec = record("1.0.0");
        rec.extra.insert("later".into(), Value::from(7));
        r.plugins.insert("a.b".into(), rec);
        std::fs::write(&file, serde_json::to_string(&r).unwrap()).unwrap();
        change(&file, |r| {
            r.plugins.get_mut("a.b").unwrap().enabled = false;
            Ok(())
        })
        .unwrap();
        let back = read(&file).unwrap();
        assert_eq!(back.plugins["a.b"].extra["later"], 7);
        assert!(!back.plugins["a.b"].enabled);
    }

    #[test]
    fn owners() {
        let repo = |url: &str, path: &str, commit: &str| Source::Repository {
            url: url.into(),
            path: path.into(),
            tag: String::new(),
            commit: commit.into(),
            verified: true,
            via: String::new(),
        };
        assert_eq!(
            repo("https://x/a", "", "1").owner(),
            repo("https://x/a", "", "2").owner()
        );
        assert_ne!(
            repo("https://x/a", "", "1").owner(),
            repo("https://x/a", "p", "1").owner()
        );
        assert_ne!(Source::File.owner(), Source::Official.owner());
    }
}
