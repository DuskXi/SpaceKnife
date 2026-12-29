//! The keys users type for plugins (docs/plugins.md, section 7.3). A plugin never sees one: the
//! server puts it into the one request header the manifest names.
//!
//! Where they are kept is the user's to say, for all of them at once ([`Vault::place`]), and said
//! before one is saved. An installed copy has them in the system's credential store. A portable one
//! can also have them in its own folder, encrypted with a passphrase or not, or only until it ends;
//! so can one on a system without a credential store. Nothing falls back to a file by itself: what
//! can't be saved where the user wanted it is an error. An isolated home (tests, servers) has its
//! own file and never touches the user's credential store.

mod sealed;
pub mod system;

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest as _, Sha256};

use super::registry::{Bound, patiently};
use crate::tr;
pub use sealed::Cost;
pub(super) use sealed::random;
use sealed::{Key, Sealed};
use system::Store;

/// Longest key taken.
pub const MAX_BYTES: usize = 2000;

/// Where a key is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kept {
    /// the system's credential store, on this computer
    System,
    /// a file in the copy's folder, encrypted with the user's passphrase
    Sealed,
    /// a file in the copy's folder that whoever has it can read
    File,
    /// this process, until it ends
    Memory,
}

impl Kept {
    pub const ALL: [Kept; 4] = [Kept::System, Kept::Sealed, Kept::File, Kept::Memory];

    pub const fn as_str(self) -> &'static str {
        match self {
            Kept::System => "system",
            Kept::Sealed => "sealed",
            Kept::File => "file",
            Kept::Memory => "memory",
        }
    }

    pub fn parse(text: &str) -> Option<Kept> {
        Kept::ALL.into_iter().find(|k| k.as_str() == text)
    }
}

/// Which copy of the program it is: what it may offer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Copy {
    Installed,
    Portable,
    /// with folders of its own (`SPACEKNIFE_HOME`)
    Isolated,
}

/// `config/plugin-keys.json`: nothing secret.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Notes {
    /// what the user chose ([`Kept::as_str`]); "": nothing yet
    place: String,
    /// a portable copy's own name in the credential store: another copy's keys are another's
    copy: String,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Why a key can't be had or saved.
#[derive(Debug)]
pub enum Fail {
    /// the passphrase has to be typed first
    Locked,
    Io(io::Error),
}

impl From<io::Error> for Fail {
    fn from(e: io::Error) -> Fail {
        Fail::Io(e)
    }
}

pub struct Vault {
    of: Copy,
    dir: PathBuf,
    system: Box<dyn Store>,
    cost: Cost,
    memory: Mutex<BTreeMap<String, String>>,
    /// what the passphrase became; None: not typed since the start
    open: Mutex<Option<Key>>,
    /// why the credential store, which seemed to be there, took nothing the last time
    refused: Mutex<Option<String>>,
    /// whether there is one, as last asked: it is a question to another process on Linux
    there: Mutex<Option<(Instant, Result<(), String>)>>,
}

/// What a key is kept as (a plugin's id has no `/`). What it is for is in the name: a copy of the
/// program's folder has the same names in the user's credential store, and a key typed there for
/// another address must not be found here (nor one of here there).
pub fn name_of(plugin: &str, secret: &str, of: &Bound) -> String {
    let what = format!("{}\n{}", of.to, of.how);
    let digest = Sha256::digest(what.as_bytes());
    let short: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("{plugin}/{secret}#{short}")
}

impl Vault {
    /// With its files in the folder `dir`.
    pub fn new(of: Copy, dir: PathBuf) -> Vault {
        Vault {
            of,
            dir,
            system: Box::new(system::TheSystems),
            cost: sealed::COST,
            memory: Mutex::default(),
            open: Mutex::default(),
            refused: Mutex::default(),
            there: Mutex::default(),
        }
    }

    /// For this copy of the program.
    pub fn of_this_copy(portable: bool) -> Vault {
        let of = match (portable, crate::paths::relocated()) {
            (true, _) => Copy::Portable,
            (false, true) => Copy::Isolated,
            (false, false) => Copy::Installed,
        };
        Vault::new(of, crate::paths::config_dir())
    }

    /// With another credential store than the system's: for tests.
    pub fn with(mut self, store: Box<dyn Store>) -> Vault {
        self.system = store;
        self
    }

    /// Passphrases cost next to nothing: for tests.
    pub fn cheap(mut self) -> Vault {
        self.cost = Cost {
            memory: 64,
            passes: 1,
        };
        self
    }

    fn plain_file(&self) -> PathBuf {
        self.dir.join("plugin-secrets.json")
    }

    fn sealed_file(&self) -> PathBuf {
        self.dir.join("plugin-secrets.sealed.json")
    }

    fn notes_file(&self) -> PathBuf {
        self.dir.join("plugin-keys.json")
    }

    fn notes(&self) -> Notes {
        let text = std::fs::read_to_string(self.notes_file()).unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    fn change_notes<T>(&self, f: impl FnOnce(&mut Notes) -> T) -> io::Result<T> {
        std::fs::create_dir_all(&self.dir)?;
        let file = self.notes_file();
        let _lock = super::registry::lock(&file)?;
        let mut notes = self.notes();
        let before = notes.clone();
        let out = f(&mut notes);
        if notes != before {
            super::registry::write(&file, &serde_json::to_string_pretty(&notes)?)?;
        }
        Ok(out)
    }

    // ------------------------------------------------------------------ which places

    /// The places the user can choose from here, and why the credential store isn't one of them
    /// where it should be ("" when it is, or is none of this copy's business).
    pub fn offers(&self) -> (Vec<Kept>, String) {
        if self.of == Copy::Isolated {
            return (vec![Kept::File, Kept::Sealed, Kept::Memory], String::new());
        }
        // (a locked one is only found out by trying)
        if let Some(why) = self.refused.lock().clone() {
            return (Kept::ALL.to_vec(), why);
        }
        match self.there() {
            Ok(()) if self.of == Copy::Installed => (vec![Kept::System], String::new()),
            Ok(()) => (Kept::ALL.to_vec(), String::new()),
            Err(why) => (vec![Kept::Sealed, Kept::File, Kept::Memory], why),
        }
    }

    fn there(&self) -> Result<(), String> {
        let mut known = self.there.lock();
        if let Some((at, answer)) = &*known
            && at.elapsed() < Duration::from_secs(10)
        {
            return answer.clone();
        }
        let answer = self.system.there();
        *known = Some((Instant::now(), answer.clone()));
        answer
    }

    /// Where the next key goes: where the user said, while that can be had, else the credential
    /// store, else only this run. Never a file they didn't choose.
    pub fn place(&self, offers: &[Kept]) -> Kept {
        let chosen = Kept::parse(&self.notes().place).filter(|k| offers.contains(k));
        chosen.unwrap_or(match self.of {
            Copy::Isolated => Kept::File,
            _ if offers.contains(&Kept::System) => Kept::System,
            _ => Kept::Memory,
        })
    }

    /// The user's choice.
    pub fn choose(&self, place: Kept) -> io::Result<()> {
        self.change_notes(|n| n.place = place.as_str().to_owned())
    }

    // ------------------------------------------------------------------ the passphrase

    /// Whether there is a file that needs a passphrase, and whether it still has to be typed.
    pub fn sealed(&self) -> (bool, bool) {
        let there = self.sealed_file().exists();
        (there, there && self.open.lock().is_none())
    }

    /// Whether the passphrase is the right one: then the keys can be had until the program ends.
    pub fn unlock(&self, passphrase: &str) -> io::Result<bool> {
        let Some(s) = Sealed::read(&self.sealed_file())? else {
            return Ok(false);
        };
        let Some(key) = s.open(passphrase)? else {
            return Ok(false);
        };
        *self.open.lock() = Some(key);
        Ok(true)
    }

    /// Makes the file, with a passphrase of the user's; there must be none.
    pub fn seal(&self, passphrase: &str) -> io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        let file = self.sealed_file();
        let _lock = super::registry::lock(&file)?;
        if Sealed::read(&file)?.is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        let (s, key) = Sealed::new(passphrase, self.cost)?;
        write_private(&file, &serde_json::to_string(&s)?)?;
        *self.open.lock() = Some(key);
        Ok(())
    }

    /// Without the passphrase again, and with it the keys in that file: forgotten passphrases can
    /// only be started over.
    pub fn drop_sealed(&self) -> io::Result<()> {
        *self.open.lock() = None;
        gone(&self.sealed_file())
    }

    // ------------------------------------------------------------------ keys

    /// The name in the credential store. A portable copy has its own, made with its first key.
    fn system_name(&self, name: &str, make: bool) -> io::Result<Option<String>> {
        if self.of != Copy::Portable {
            return Ok(Some(format!("{}/{name}", system::PREFIX)));
        }
        let mut copy = self.notes().copy;
        if copy.is_empty() && make {
            let new = super::package::hex(&sealed::random::<4>()?);
            copy = self.change_notes(|n| {
                if n.copy.is_empty() {
                    n.copy = new;
                }
                n.copy.clone()
            })?;
        }
        let ok = !copy.is_empty() && copy.len() <= 40;
        Ok(ok.then(|| format!("{} (portable {copy})/{name}", system::PREFIX)))
    }

    /// Saves a key in that place and nowhere else; one the plugin has in another stays there.
    pub fn set(&self, to: Kept, name: &str, value: &str) -> Result<(), Fail> {
        match to {
            Kept::System => {
                let Some(full) = self.system_name(name, true)? else {
                    return Err(io::Error::other("no name for this copy").into());
                };
                let done = self.system.set(&full, value);
                *self.refused.lock() = done.as_ref().err().map(ToString::to_string);
                done?;
            }
            Kept::Sealed => {
                let mut open = self.open.lock();
                let key = open.as_ref().ok_or(Fail::Locked)?;
                let mut other = false;
                self.change_sealed(|s| {
                    // another window may have started over with another passphrase
                    other = !s.opens(key);
                    if other {
                        Ok(())
                    } else {
                        s.put(key, name, value)
                    }
                })?;
                if other {
                    *open = None;
                    return Err(Fail::Locked);
                }
            }
            Kept::File => self.change_file(|all| {
                all.insert(name.to_owned(), value.to_owned());
            })?,
            Kept::Memory => {
                self.memory.lock().insert(name.to_owned(), value.to_owned());
            }
        }
        Ok(())
    }

    pub fn get(&self, from: Kept, name: &str) -> Result<Option<String>, Fail> {
        Ok(match from {
            Kept::System => self
                .system_name(name, false)?
                .and_then(|full| self.system.get(&full)),
            Kept::Sealed => match Sealed::read(&self.sealed_file())? {
                Some(s) if s.has(name) => {
                    let mut open = self.open.lock();
                    let key = open.as_ref().ok_or(Fail::Locked)?;
                    if !s.opens(key) {
                        *open = None;
                        return Err(Fail::Locked);
                    }
                    s.take(key, name)
                }
                _ => None,
            },
            Kept::File => read(&self.plain_file())?.remove(name),
            Kept::Memory => self.memory.lock().get(name).cloned(),
        })
    }

    /// Whether it is there, without reading it or asking for anything.
    pub fn has(&self, in_: Kept, name: &str) -> bool {
        match in_ {
            Kept::System => {
                matches!(self.system_name(name, false), Ok(Some(n)) if self.system.has(&n))
            }
            Kept::Sealed => {
                let s = Sealed::read(&self.sealed_file()).ok().flatten();
                s.is_some_and(|s| s.has(name))
            }
            Kept::File => read(&self.plain_file()).is_ok_and(|all| all.contains_key(name)),
            Kept::Memory => self.memory.lock().contains_key(name),
        }
    }

    /// Forgets it in that place; one that isn't there is fine.
    pub fn forget_in(&self, place: Kept, name: &str) -> io::Result<()> {
        match place {
            Kept::System if self.of == Copy::Isolated => Ok(()),
            Kept::System => match self.system_name(name, false)? {
                Some(full) => self.system.delete(&full),
                None => Ok(()),
            },
            Kept::Sealed => {
                if Sealed::read(&self.sealed_file())?.is_some_and(|s| s.has(name)) {
                    self.change_sealed(|s| {
                        s.remove(name);
                        Ok(())
                    })?;
                }
                Ok(())
            }
            Kept::File if !read(&self.plain_file())?.contains_key(name) => Ok(()),
            Kept::File => self.change_file(|all| {
                all.remove(name);
            }),
            Kept::Memory => {
                self.memory.lock().remove(name);
                Ok(())
            }
        }
    }

    /// The one key in the plain file whose name begins so.
    #[cfg(test)]
    pub fn in_the_file(&self, start: &str) -> Option<String> {
        let mut all = read(&self.plain_file()).unwrap().into_iter();
        all.find(|(name, _)| name.starts_with(start))
            .map(|(_, v)| v)
    }

    /// Forgets it wherever it is; where it still is and why, when it could not be deleted.
    pub fn forget(&self, name: &str) -> Result<(), (Kept, io::Error)> {
        let mut left = Ok(());
        for place in Kept::ALL {
            if let Err(e) = self.forget_in(place, name) {
                tracing::warn!("the key {name} is still in {}: {e}", place.as_str());
                left = Err((place, e));
            }
        }
        left
    }

    /// At the start: what a power cut left when the keys were just being moved. In the plain file it
    /// would stay readable although the user has them encrypted. `named`: whether a record says that
    /// this key is in that place; every key has its record before it is saved.
    pub fn clean(&self, named: impl Fn(Kept, &str) -> bool) -> io::Result<()> {
        let (plain, sealed) = (self.plain_file(), self.sealed_file());
        for file in [&plain, &sealed] {
            if file.parent().is_some_and(Path::exists) {
                let _lock = super::registry::lock(file)?;
                gone(&unfinished(file))?;
            }
        }
        if plain.exists() {
            self.change_file(|all| all.retain(|name, _| named(Kept::File, name)))?;
        }
        let mut names = self.sealed_names();
        names.retain(|name| !named(Kept::Sealed, name));
        for name in names {
            self.forget_in(Kept::Sealed, &name)?;
        }
        Ok(())
    }

    /// Whether there is anything [`Vault::clean`] would look at.
    pub fn has_files(&self) -> bool {
        let files = [self.plain_file(), self.sealed_file()];
        files.iter().any(|f| f.exists() || unfinished(f).exists())
    }

    /// Everything of this copy, and all that any copy of this program ever put in this user's
    /// credential store on this computer. How many of the latter.
    pub fn forget_everything(&self) -> io::Result<usize> {
        self.memory.lock().clear();
        gone(&self.plain_file())?;
        self.drop_sealed()?;
        if self.of == Copy::Isolated || self.system.there().is_err() {
            return Ok(0);
        }
        let names = self.system.all()?;
        for n in &names {
            self.system.delete(n)?;
        }
        Ok(names.len())
    }

    fn change_sealed(&self, f: impl FnOnce(&mut Sealed) -> io::Result<()>) -> io::Result<()> {
        let file = self.sealed_file();
        let _lock = super::registry::lock(&file)?;
        let mut s = Sealed::read(&file)?.ok_or(io::ErrorKind::NotFound)?;
        f(&mut s)?;
        write_private(&file, &serde_json::to_string(&s)?)
    }

    /// Names of the keys in the file with a passphrase.
    pub fn sealed_names(&self) -> Vec<String> {
        let s = Sealed::read(&self.sealed_file()).ok().flatten();
        s.map_or_else(Vec::new, |s| s.names().map(str::to_owned).collect())
    }

    fn change_file(&self, f: impl FnOnce(&mut BTreeMap<String, String>)) -> io::Result<()> {
        let file = self.plain_file();
        std::fs::create_dir_all(&self.dir)?;
        // read again under the lock between processes, as the registry is
        let _lock = super::registry::lock(&file)?;
        let before = read(&file)?;
        let mut all = before.clone();
        f(&mut all);
        if all == before {
            return Ok(());
        }
        if all.is_empty() {
            return std::fs::remove_file(&file);
        }
        write_private(&file, &serde_json::to_string(&all)?)
    }
}

fn gone(file: &Path) -> io::Result<()> {
    patiently(|| gone_now(file))
}

fn gone_now(file: &Path) -> io::Result<()> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The keys in the plain file. One that can't be read is an error, not no keys: the next one saved
/// would take the place of all that are in there.
fn read(file: &Path) -> io::Result<BTreeMap<String, String>> {
    match std::fs::read(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(e),
        Ok(b) => serde_json::from_slice(&b).map_err(|_| {
            let name = file.file_name().unwrap_or_default().to_string_lossy();
            let why = tr!("{name} 读不懂，没有动它", name = name.as_ref());
            io::Error::new(io::ErrorKind::InvalidData, why)
        }),
    }
}

/// What a new file is called until it is whole.
fn unfinished(file: &Path) -> PathBuf {
    file.with_extension("json.tmp")
}

/// A new file only the user can read, then in the old one's place. (Where a file system knows no
/// such thing, a USB drive's, and on Windows outside the user's own folders, anybody can.)
fn write_private(file: &Path, text: &str) -> io::Result<()> {
    use std::io::Write as _;
    let tmp = unfinished(file);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(0o600);
    }
    let mut f = patiently(|| {
        gone_now(&tmp)?;
        opts.open(&tmp)
    })?;
    f.write_all(text.as_bytes())?;
    f.sync_all()?;
    drop(f);
    patiently(|| std::fs::rename(&tmp, file))
}

#[cfg(test)]
mod tests;
