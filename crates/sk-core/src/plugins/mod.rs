//! Plugins (docs/plugins.md): what is installed, from where, what the user agreed to, and the
//! content of extension packs. Nothing in here runs a plugin's code.
//!
//! - [`manifest`] `plugin.toml`, read strictly; which versions fit this program
//! - [`package`], `zip` a plugin's files in memory, within limits; their fingerprint
//! - [`registry`] `config/plugins.json`, shared between processes
//! - [`git`] a plugin from a repository: what git sends, read and checked
//! - [`signed`], [`shelf`] what comes from SpaceKnife itself, signed: the [`catalog`]s of official
//!   and listed plugins, and what is known against certain plugins ([`advisories`])
//! - [`content`] rules, export templates and colours of extension packs
//! - `previous` the version before, to go back to
//! - [`explain`] what the user is told before switching one on
//! - [`page`] what a plugin's view may load, and with which policy
//!
//! The rule everything here keeps: what is used is what the user agreed to. The files are read
//! into memory and compared with the fingerprint of the agreed ones before anything in them is
//! used, and what is used afterwards is that memory, never the disk again.

pub mod address;
pub mod advisories;
pub mod catalog;
pub mod content;
pub mod explain;
pub mod follow;
pub mod git;
pub mod icon;
pub mod keys;
pub mod manifest;
pub mod official;
pub mod package;
pub mod page;
mod previous;
pub mod registry;
pub mod shelf;
pub mod signed;
pub mod storage;
pub mod traces;
pub mod vault;
mod zip;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use parking_lot::Mutex;

use crate::i18n::{Language, language, t};
use crate::tr;
use address::{Address, Reach};
use advisories::{Told, What};
use content::Content;
use explain::{Change, Notice};
use manifest::{Host, Manifest, Permission, Place};
pub use package::PackageError as Error;
use package::{Digests, Files};
use previous::changed_since;
use registry::{Bound, Filled, Left, Record, Registry, Source, Stamp};
use shelf::{Checked, Shelf};
use vault::Vault;

/// Looked-at plugins kept in memory for an install to follow.
const PREVIEWS: usize = 3;

fn error<T>(code: &'static str, message: String) -> Result<T, Error> {
    Err(Error { code, message })
}

fn io_error(e: &io::Error) -> Error {
    Error {
        code: "io",
        message: tr!("插件的文件写不了：{reason}", reason = e.to_string()),
    }
}

/// Why plugins with code can't run in this process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoCode {
    /// a server for a browser, or the command line: no view to run them in
    NoWindow,
    /// the shell can't isolate them here
    NotHere,
    /// a store's edition
    Store,
}

impl NoCode {
    pub fn reason(self) -> &'static str {
        t(match self {
            NoCode::NoWindow => "带代码的插件只能在桌面窗口里运行，在浏览器里和命令行里不行",
            NoCode::NotHere => "这里还不能运行带代码的插件",
            NoCode::Store => "商店版不能装带代码的插件，从网站下载的版本能装",
        })
    }
}

/// Where plugins and what belongs to them are kept.
#[derive(Clone, Debug)]
pub struct Dirs {
    /// `plugins.json`
    pub registry: PathBuf,
    /// the data folder; in it, by id: `plugins/` the files, `plugin-files/` their digests,
    /// `plugin-data/` what a plugin stored
    pub data: PathBuf,
}

impl Dirs {
    pub fn user() -> Dirs {
        Dirs {
            registry: crate::paths::config_dir().join("plugins.json"),
            data: crate::paths::data_dir(),
        }
    }

    fn plugins(&self) -> PathBuf {
        self.data.join("plugins")
    }

    pub fn files(&self, id: &str) -> PathBuf {
        self.plugins().join(id)
    }

    fn digests(&self, id: &str) -> PathBuf {
        self.data.join("plugin-files").join(format!("{id}.json"))
    }

    fn stored(&self) -> PathBuf {
        self.data.join("plugin-data")
    }

    pub fn storage(&self, id: &str) -> PathBuf {
        self.stored().join(id)
    }
}

/// How an installed plugin's files are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    /// they are what the user agreed to, and this version runs here
    Good,
    /// not for this program, version or system: why
    Unfit(String),
    /// not what the user agreed to: which files (`+` new, `-` gone, `~` changed); none when
    /// that isn't known
    Changed(Vec<(char, String)>),
    /// gone or unreadable: why
    Broken(String),
}

/// An installed plugin as it was last read.
#[derive(Clone, Debug)]
pub struct Installed {
    pub id: String,
    pub record: Record,
    pub state: State,
    /// None when it can't be read
    pub manifest: Option<Arc<Manifest>>,
    pub content: Arc<Content>,
    pub icon: Icon,
    pub files: usize,
    pub bytes: u64,
    /// what the user is told of it; it works all the same
    pub told: Vec<Told>,
    /// one that came through a proxy: what its repository's own host says of it
    pub checked: Checked,
}

impl Installed {
    /// Switched on, and nothing against it (the switch over all plugins aside).
    pub fn works(&self) -> bool {
        self.record.enabled && self.state == State::Good
    }

    /// Where it came from, with what is known of that by now: one that came through a proxy may have
    /// been checked since.
    pub fn source(&self) -> Source {
        let mut s = self.record.source.clone();
        if let Source::Repository { verified, via, .. } = &mut s
            && self.checked == Checked::Same
        {
            *verified = true;
            via.clear();
        }
        s
    }

    pub fn notices(&self) -> Vec<Notice> {
        self.manifest.as_ref().map_or_else(Vec::new, |m| {
            let allows = |p| self.record.allows(p);
            explain::notices(m, &self.content, &self.source(), allows, |e| {
                self.address(e)
            })
        })
    }
}

impl Installed {
    /// The address of an endpoint, and the kind of machine it may be; None while the user has not
    /// typed it, or, for one of the author's, not ticked it.
    pub fn address(&self, endpoint: &str) -> Option<(Address, Reach)> {
        let fixed = !self.manifest.as_ref()?.endpoint(endpoint)?.url.is_empty();
        let ticked = self.record.addresses.get(endpoint) == Some(&true);
        (!fixed || ticked)
            .then(|| self.address_there(endpoint))
            .flatten()
    }

    /// The same whether it is ticked or not: what a key typed for it is bound to.
    pub fn address_there(&self, endpoint: &str) -> Option<(Address, Reach)> {
        let e = self.manifest.as_ref()?.endpoint(endpoint)?;
        if !e.url.is_empty() {
            return Some((Address::parse(&e.url).ok()?, Reach::Public));
        }
        let f = self.record.endpoints.get(endpoint)?;
        Some((Address::parse(&f.url).ok()?, f.reach))
    }

    /// Whether a key was typed, and may go to the address its endpoint has now.
    pub fn secret(&self, id: &str) -> KeyState {
        let Some(b) = self.record.secrets.get(id) else {
            return KeyState::None;
        };
        let now = self
            .manifest
            .as_ref()
            .and_then(|m| m.secret(id))
            .and_then(|s| Some((self.address_there(&s.endpoint)?.0.url(), s.how())));
        if now.is_some_and(|(to, how)| to == b.to && how == b.how) {
            KeyState::Ready
        } else {
            KeyState::OtherAddress
        }
    }

    /// The values of the plugin's settings: the user's, else the defaults.
    pub fn settings(&self) -> serde_json::Map<String, serde_json::Value> {
        let all = self.manifest.iter().flat_map(|m| &m.settings);
        all.map(|s| {
            let own = self.record.settings.get(&s.key).filter(|v| s.takes(v));
            (s.key.clone(), own.cloned().unwrap_or_else(|| s.default()))
        })
        .collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyState {
    None,
    Ready,
    /// typed for another address than the endpoint has now, or to be sent in another way: not sent
    /// until the user says so
    OtherAddress,
    /// typed, but not there any more ([`Plugins::key_state`]): as if it had not been
    Gone,
}

/// An icon's bytes and type (`image/svg+xml`, `image/png`).
pub type Icon = Option<(&'static str, Arc<[u8]>)>;

fn icon_of(m: &Manifest, files: &Files) -> Icon {
    let path = &m.page.as_ref()?.icon;
    let bytes = files.get(path)?.clone();
    // (also of one that is installed already: it is drawn in the window's own page)
    icon::check(path, &bytes).ok()?;
    let png = path.to_ascii_lowercase().ends_with(".png");
    Some((if png { "image/png" } else { "image/svg+xml" }, bytes))
}

/// What an install replaces: a plugin of the same id, or only the data one left.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replaces {
    pub version: String,
    pub source: Source,
    /// it was uninstalled before; its data stayed
    pub left: bool,
    /// the same source: its data and keys go on
    pub same_owner: bool,
    /// not known to be the same author's (both from files): the user may say so
    pub ask_data: bool,
    /// permissions the installed one did not ask for
    pub new_permissions: Vec<Permission>,
    /// what the user allowed the installed one, and whether it gets paths with their folder as `~`:
    /// where the same goes on
    pub allowed: BTreeMap<String, bool>,
    /// and of the author's addresses, by the endpoint's id
    pub addresses: BTreeMap<String, bool>,
    pub hide_home: bool,
    /// the user is asked before it puts something into the Delete basket
    pub ask_basket: bool,
    /// the same version, and the same files: when only the first, somebody forgot to count up
    pub same_version: bool,
    pub same_files: bool,
    /// where the user doesn't want to see it
    pub hidden: BTreeSet<String>,
    /// places the installed one is not offered in
    pub new_places: Vec<Place>,
    /// what is otherwise than in the installed one
    pub changes: Vec<Change>,
    /// the version there is to go back to, when that goes with data that is nowhere else; "": it
    /// doesn't
    pub loses: String,
}

/// A plugin that was looked at and may be installed: exactly these bytes.
#[derive(Clone, Debug)]
pub struct Preview {
    pub id: String,
    pub manifest: Arc<Manifest>,
    pub content: Arc<Content>,
    pub files: Files,
    pub fingerprint: String,
    pub source: Source,
    pub replaces: Option<Replaces>,
    pub icon: Icon,
    /// why it can't be installed; empty: it can
    pub problems: Vec<String>,
    /// what the user is told of it first of all
    pub told: Vec<Told>,
}

/// What the user said in the dialog.
#[derive(Clone, Debug, Default)]
pub struct Consent {
    /// permission name → allowed; one not named is not allowed
    pub permissions: BTreeMap<String, bool>,
    /// the author's addresses, by the endpoint's id; the same
    pub addresses: BTreeMap<String, bool>,
    /// give it paths with the user's folder as `~`
    pub hide_home: bool,
    /// hand it the data and keys of the one it replaces, where [`Replaces::ask_data`]
    pub keep_data: bool,
    /// the marks of what they were told in the dialog
    pub seen: BTreeSet<String>,
}

#[derive(Default)]
struct Inner {
    /// the switch over all plugins
    on: bool,
    /// what is installed was read; and in which interface language, as what is said of it is kept
    /// with it
    read: Option<Language>,
    stamp: Stamp,
    /// why the registry can't be read; "" when it can
    problem: String,
    installed: Vec<Installed>,
    left: BTreeMap<String, Left>,
    previous: BTreeMap<String, Record>,
    previews: VecDeque<Arc<Preview>>,
}

pub struct Plugins {
    pub dirs: Dirs,
    pub host: Host,
    pub code: Result<(), NoCode>,
    pub vault: Vault,
    pub shelf: Shelf,
    /// [`Plugins::recover`] was done
    recovered: std::sync::atomic::AtomicBool,
    /// held while the files are read, and by who changes what was read of one of them
    loading: Mutex<()>,
    /// never held while the disk is read: every call of a plugin's page looks here first, on the
    /// threads that carry everybody's messages
    inner: Mutex<Inner>,
    /// told where a change is now: a test holds it there while something else is done
    #[cfg(test)]
    at: Mutex<Option<NowAt>>,
}

#[cfg(test)]
type NowAt = Arc<dyn Fn(&str) + Send + Sync>;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A number no other call in this process gets, with the process in it: for names.
fn unique() -> String {
    format!(
        "{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

impl Plugins {
    pub fn new(
        dirs: Dirs,
        host: Host,
        code: Result<(), NoCode>,
        vault: Vault,
        shelf: Shelf,
    ) -> Plugins {
        Plugins {
            dirs,
            host,
            code,
            vault,
            shelf,
            recovered: false.into(),
            loading: Mutex::default(),
            inner: Mutex::default(),
            #[cfg(test)]
            at: Mutex::default(),
        }
    }

    #[cfg(test)]
    fn now_at(&self, place: &str) {
        let at = self.at.lock().clone();
        if let Some(f) = at {
            f(place);
        }
    }

    /// Every installed plugin by name; why there is none when the registry can't be read.
    pub fn list(&self) -> (Vec<Installed>, String) {
        let g = self.inner.lock();
        (g.installed.clone(), g.problem.clone())
    }

    /// Data that uninstalled plugins left, by their ids.
    pub fn left(&self) -> BTreeMap<String, Left> {
        self.inner.lock().left.clone()
    }

    pub fn get(&self, id: &str) -> Option<Installed> {
        self.inner
            .lock()
            .installed
            .iter()
            .find(|p| p.id == id)
            .cloned()
    }

    /// The switch over all plugins, as [`Plugins::load`] was last told.
    pub fn on(&self) -> bool {
        self.inner.lock().on
    }

    /// Reads what is installed and puts the extension packs' content to use (with `on`, else
    /// takes it out of use). What was read before and agreed to since is not read again; true
    /// when anything about the plugins changed.
    pub fn load(&self, on: bool) -> bool {
        self.read(|_| Some(on))
    }

    /// The same, with the switch as it is: also when it is changed while this waits for its turn.
    pub fn reload(&self) -> bool {
        self.read(|g| Some(g.on))
    }

    /// The same, with the switch as `on` says when it is this one's turn; nothing when that is so
    /// already, and the interface language the same. Whoever comes last has asked last: what the
    /// user said last holds.
    pub fn follow(&self, on: impl Fn() -> bool) -> bool {
        self.read(|g| Some(on()).filter(|on| g.on != *on || g.read != Some(language())))
    }

    fn read(&self, switch: impl Fn(&Inner) -> Option<bool>) -> bool {
        if !self.recovered.swap(true, Ordering::Relaxed) {
            self.recover();
        }
        #[cfg(test)]
        self.now_at("load");
        let _one = self.loading.lock();
        // (only who holds `loading` changes the switch)
        let Some(on) = switch(&self.inner.lock()) else {
            return false;
        };
        #[cfg(test)]
        self.now_at("reading");
        // (before anything is said: a change after this is another one)
        let said_in = language();
        self.shelf.load();
        // before the file: a change after this is another stamp
        let stamp = registry::stamp(&self.dirs.registry);
        let (registry, problem) = match registry::read(&self.dirs.registry) {
            Ok(r) => (r, String::new()),
            Err(e) => {
                tracing::warn!("plugins.json: {e}");
                (
                    Registry::default(),
                    tr!("插件的记录读不出来：{reason}", reason = e.to_string()),
                )
            }
        };
        let before = self.inner.lock().installed.clone();
        let installed: Vec<Installed> = registry
            .plugins
            .iter()
            .filter(|(id, _)| manifest::id_ok(id))
            .map(|(id, record)| {
                let known = before.iter().find(|p| {
                    p.id == *id
                        && p.state == State::Good
                        && p.record.fingerprint == record.fingerprint
                });
                match known {
                    Some(p) => Installed {
                        told: self.told(id, record),
                        checked: self.checked(id, record),
                        record: record.clone(),
                        ..p.clone()
                    },
                    None => self.read_installed(id, record),
                }
            })
            .collect();
        // as the user put them, the others after that
        let mut installed = installed;
        let at = |id: &str| registry.order.iter().position(|o| o == id);
        installed.sort_by_key(|p| at(&p.id).unwrap_or(usize::MAX));
        let mut left = registry.left;
        left.retain(|id, _| manifest::id_ok(id) && !registry.plugins.contains_key(id));
        let mut g = self.inner.lock();
        let same = g.on == on
            && g.problem == problem
            && g.left == left
            && g.previous == registry.previous
            && before.len() == installed.len()
            && before.iter().zip(&installed).all(|(a, b)| {
                a.id == b.id
                    && a.record == b.record
                    && a.state == b.state
                    && a.told == b.told
                    && a.checked == b.checked
            });
        g.on = on;
        g.read = Some(said_in);
        g.stamp = stamp;
        g.problem = problem;
        g.installed = installed;
        g.left = left;
        g.previous = registry.previous;
        if !same {
            use_content(on, &g.installed);
        }
        !same
    }

    /// Whether another process changed the registry since it was read.
    pub fn stale(&self) -> bool {
        registry::stamp(&self.dirs.registry) != self.inner.lock().stamp || self.shelf.stale()
    }

    /// What the user is told of an installed plugin (or the version of it that is kept).
    fn told(&self, id: &str, r: &Record) -> Vec<Told> {
        let what = What {
            source: &r.source,
            id,
            version: &r.version,
            fingerprint: &r.fingerprint,
        };
        let mut out = Vec::new();
        if self.checked(id, r) == Checked::Other {
            // (about this release, not another of the plugin)
            let mark = advisories::mark(0, &r.source.release().unwrap_or_default());
            out.push(Told {
                seen: r.seen.contains(&mark),
                mark,
                more: 0,
                entry: 0,
                date: String::new(),
                reason: tr!(
                    "它的标签现在指向另一份内容，和装着的不一样：可能是反代换了内容，也可能是作者改了标签"
                ),
                advice: tr!("先停用，看看现在的内容有什么不同"),
            });
        }
        out.extend(self.told_of(&what, &r.seen));
        out
    }

    fn checked(&self, id: &str, r: &Record) -> Checked {
        match &r.source {
            Source::Repository { via, .. } if !via.is_empty() => {
                let of = r.source.release();
                of.map_or(Checked::No, |of| self.shelf.checked(id, &of))
            }
            _ => Checked::No,
        }
    }

    /// What SpaceKnife's advisories say of a plugin, to a user who has read `seen`.
    fn told_of(&self, what: &What<'_>, seen: &BTreeSet<String>) -> Vec<Told> {
        let all = self.shelf.advisories();
        let told = all.about(what).into_iter().map(|a| Told {
            entry: a.entry,
            date: a.date.clone(),
            reason: a.reason(),
            advice: a.advice(),
            seen: seen.contains(&a.mark),
            mark: a.mark.clone(),
            more: 0,
        });
        let mut told: Vec<Told> = told.collect();
        told.sort_by_key(|t| t.seen);
        let more = told.len().saturating_sub(advisories::MOST);
        told.truncate(advisories::MOST);
        if let Some(last) = told.last_mut() {
            last.more = more;
        }
        told
    }

    /// The same of the version that is kept to go back to.
    pub fn told_of_previous(&self, id: &str) -> Vec<Told> {
        self.previous(id)
            .map_or_else(Vec::new, |r| self.told(id, &r))
    }

    /// The files of an installed plugin, when they are the ones the user agreed to.
    pub fn verified_files(&self, id: &str, record: &Record) -> Result<Files, State> {
        let files =
            Files::read_folder(&self.dirs.files(id)).map_err(|e| State::Broken(e.message))?;
        let now = files.digests();
        if package::fingerprint_of(&now) == record.fingerprint {
            return Ok(files);
        }
        // which files: from the digests written at the install, if those are the agreed ones
        let before: Option<Digests> = std::fs::read(self.dirs.digests(id))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .filter(|d| package::fingerprint_of(d) == record.fingerprint);
        Err(State::Changed(
            before.map_or_else(Vec::new, |b| package::differences(&b, &now)),
        ))
    }

    fn read_installed(&self, id: &str, record: &Record) -> Installed {
        let mut out = Installed {
            id: id.to_owned(),
            record: record.clone(),
            state: State::Good,
            manifest: None,
            content: Arc::default(),
            icon: None,
            files: 0,
            bytes: 0,
            told: self.told(id, record),
            checked: self.checked(id, record),
        };
        let files = match self.verified_files(id, record) {
            Ok(f) => f,
            Err(state) => {
                out.state = state;
                return out;
            }
        };
        (out.files, out.bytes) = (files.len(), files.bytes());
        match Manifest::read_for(&files, &self.host) {
            Ok(m) if m.id != id => {
                out.state = State::Broken(tr!("清单里的 id 是 {id}", id = m.id));
            }
            Ok(m) => {
                out.icon = icon_of(&m, &files);
                if let Some(why) = m.unfit(&self.host) {
                    out.state = State::Unfit(why);
                } else {
                    let (content, problems) = Content::read(&m, &files);
                    for p in problems {
                        tracing::warn!("plugin {id}: {}", manifest::visible(&p));
                    }
                    out.content = Arc::new(content);
                }
                out.manifest = Some(Arc::new(m));
            }
            // a manifest this version can't read: an older program after a newer one
            Err(r) if r.newer => out.state = State::Unfit(r.problems.join(" ")),
            Err(r) => out.state = State::Broken(manifest::visible(&r.problems.join(t("；")))),
        }
        out
    }

    /// A plugin's files were found to be otherwise than they were read.
    pub fn found(&self, id: &str, state: State) {
        let _one = self.loading.lock();
        let mut g = self.inner.lock();
        if let Some(p) = g.installed.iter_mut().find(|p| p.id == id) {
            p.state = state;
            let on = g.on;
            use_content(on, &g.installed);
        }
    }

    // ------------------------------------------------------------------ installing

    /// Looks at a folder or `.skplugin` file.
    pub fn inspect_path(&self, path: &Path) -> Result<Arc<Preview>, Error> {
        self.inspect(Files::read(path)?, Source::File)
    }

    /// Looks at what is in an installed plugin's folder now, to agree to it as it is.
    pub fn inspect_installed(&self, id: &str) -> Result<Arc<Preview>, Error> {
        let Some(p) = self.get(id) else {
            return not_installed(id);
        };
        // changed files are not what a catalog signed or a repository holds any more
        let source = match p.record.source {
            Source::Official | Source::Listed => {
                return error(
                    "changed",
                    tr!("它的文件被改过，不再是目录里的那一份：重新下载，或者卸载"),
                );
            }
            Source::Repository { .. } | Source::File => Source::File,
        };
        self.inspect(Files::read_folder(&self.dirs.files(id))?, source)
    }

    /// Looks at a plugin's files: what it is, and whether it can be installed.
    pub fn inspect(&self, files: Files, source: Source) -> Result<Arc<Preview>, Error> {
        let manifest = Manifest::read_for(&files, &self.host).map_err(|r| Error {
            code: if r.newer { "newer" } else { "manifest" },
            message: shown(r.problems).join("\n"),
        })?;
        let (content, mut problems) = Content::read(&manifest, &files);
        problems.extend(page::unbuilt(&manifest, &files));
        problems.extend(self.objections(&manifest, &content, &source));
        let problems = shown(problems);
        let replaces = |version: String, old: Source, left: bool, new_permissions| {
            let owner = old.owner() == source.owner();
            let both_files = owner && source == Source::File;
            Replaces {
                version,
                left,
                same_owner: owner && !both_files,
                ask_data: both_files,
                new_permissions,
                source: old,
                allowed: BTreeMap::new(),
                addresses: BTreeMap::new(),
                hide_home: true,
                ask_basket: true,
                same_version: false,
                same_files: false,
                hidden: BTreeSet::new(),
                new_places: Vec::new(),
                changes: Vec::new(),
                loses: String::new(),
            }
        };
        let fingerprint = files.fingerprint();
        let replaces = match self.get(&manifest.id) {
            Some(old) => {
                let new = manifest.permissions.iter().map(|a| a.permission);
                let new = new.filter(|p| !old.record.permissions.contains_key(p.as_str()));
                let new = new.collect();
                let was = old.manifest.as_ref();
                let changes =
                    was.map(|m| explain::changes((m, &old.content), (&manifest, &content)));
                let r = old.record;
                let kept = self.inner.lock().previous.get(&manifest.id).cloned();
                let loses = self.loses(&manifest.id, (&r, kept.as_ref()), &fingerprint);
                let mut out = replaces(r.version, r.source, false, new);
                out.loses = loses;
                (out.allowed, out.hide_home) = (r.permissions, r.hide_home);
                out.ask_basket = r.ask_basket;
                out.same_version = out.version == manifest.version.to_string();
                out.same_files = r.fingerprint == fingerprint;
                out.hidden = r.hidden;
                let was = was.map(|m| m.places()).unwrap_or_default();
                let now = manifest.places().into_iter().map(|p| p.0);
                out.new_places = now.filter(|p| !was.iter().any(|w| w.0 == *p)).collect();
                out.addresses = r.addresses;
                out.changes = changes.unwrap_or_default();
                Some(out)
            }
            None => self
                .left()
                .remove(&manifest.id)
                .map(|l| replaces(l.version, l.source, true, Vec::new())),
        };
        let told = {
            let what = What {
                source: &source,
                id: &manifest.id,
                version: &manifest.version.to_string(),
                fingerprint: &fingerprint,
            };
            self.told_of(&what, &BTreeSet::new())
        };
        let preview = Arc::new(Preview {
            id: unique(),
            icon: icon_of(&manifest, &files),
            fingerprint,
            told,
            manifest: Arc::new(manifest),
            content: Arc::new(content),
            files,
            source,
            replaces,
            problems,
        });
        let mut g = self.inner.lock();
        if g.previews.len() >= PREVIEWS {
            g.previews.pop_front();
        }
        g.previews.push_back(preview.clone());
        Ok(preview)
    }

    /// Why a plugin from `source` can't be installed here.
    fn objections(&self, m: &Manifest, content: &Content, source: &Source) -> Vec<String> {
        let mut out = passed_off(m, content, *source == Source::Official);
        out.extend(m.unfit(&self.host));
        if m.has_code()
            && let Err(no) = self.code
        {
            out.push(no.reason().to_owned());
        }
        out
    }

    /// Installs a plugin that was looked at, as the user agreed, and switches it on.
    pub fn install(&self, preview: &str, consent: &Consent) -> Result<String, Error> {
        let found = self
            .inner
            .lock()
            .previews
            .iter()
            .find(|p| p.id == preview)
            .cloned();
        let Some(p) = found else {
            return error("preview", tr!("这次查看已经过期：重新选一次插件"));
        };
        if let Some(first) = p.problems.first() {
            return error("refused", first.clone());
        }
        let id = p.manifest.id.clone();
        for dir in [self.dirs.plugins(), self.dirs.stored()] {
            std::fs::create_dir_all(&dir).map_err(|e| io_error(&e))?;
        }
        let new = self.dirs.plugins().join(format!(".new-{}", unique()));
        let aside = Aside::new(&self.dirs, &id);
        let done = p.files.write(&new).and_then(|()| {
            registry::change_or(
                &self.dirs.registry,
                |r| {
                    self.sweep(r);
                    aside.begin(r);
                    self.put(r, &p, consent, &new, &aside)
                },
                || aside.put_back(),
            )
        });
        remove(&new).ok();
        if let Err(e) = &done {
            if e.kind() == io::ErrorKind::Interrupted {
                return Err(changed_since()); // (before anything was touched)
            }
            // the data as it was may have been copied there already
            let keep = self.inner.lock().previous.get(&id).cloned();
            let keep = keep.map(|p| self.dirs.previous(&id, &p));
            self.forget_previous(&id, keep.as_deref());
        }
        let (put, _) = done.map_err(|e| io_error(&e))?;
        // written: the version before is kept to go back to; what the new one doesn't get goes now,
        // not before
        match &put.before {
            Before::Kept(b) => self.keep_files(&id, b, &aside.aside(&aside.files)),
            Before::Same => {}
            Before::Other => self.forget_previous(&id, None),
        }
        aside.drop_all();
        for secret in put.gone {
            self.vault.forget(&secret).ok();
        }
        self.inner.lock().previews.retain(|q| q.id != preview);
        self.reload();
        Ok(id)
    }

    /// Under the registry's lock: the new files in place, what was there moved aside, the record.
    fn put(
        &self,
        r: &mut Registry,
        p: &Preview,
        consent: &Consent,
        new: &Path,
        aside: &Aside,
    ) -> io::Result<Put> {
        let id = &p.manifest.id;
        let before = r.plugins.get(id);
        // asked again here: another process may have installed one since the dialog opened
        let owner = before
            .map(|b| &b.source)
            .or_else(|| r.left.get(id).map(|l| &l.source));
        let keep = owner.is_some_and(|o| {
            o.owner() == p.source.owner() && (p.source != Source::File || consent.keep_data)
        });
        let was = match before {
            Some(b) if keep && b.fingerprint == p.fingerprint => Before::Same,
            Some(b) if keep => Before::Kept(Box::new(b.clone())),
            _ => Before::Other,
        };
        // nothing goes that the dialog didn't say: the user may have gone back since, elsewhere
        let loses = before.map_or_else(String::new, |b| {
            self.loses(id, (b, r.previous.get(id)), &p.fingerprint)
        });
        if !loses.is_empty() && p.replaces.as_ref().is_none_or(|r| r.loses != loses) {
            return Err(io::ErrorKind::Interrupted.into());
        }
        if let Before::Kept(b) = &was {
            self.keep_data(id, b)?;
        }
        if !keep {
            aside.move_data()?;
        }
        // what the user typed goes on where the new version still asks for it
        let kept = before.filter(|_| keep);
        let m = &p.manifest;
        let endpoints = kept.map_or_else(BTreeMap::new, |b| {
            let mut e = b.endpoints.clone();
            e.retain(|k, _| m.endpoint(k).is_some_and(|e| e.url.is_empty()));
            e
        });
        let secrets = kept.map_or_else(BTreeMap::new, |b| {
            let mut s = b.secrets.clone();
            s.retain(|k, _| m.secret(k).is_some());
            s
        });
        let gone = before.iter().flat_map(|b| &b.secrets);
        let gone = gone
            .filter(|(k, _)| !secrets.contains_key(*k))
            .map(|(k, b)| vault::name_of(id, k, b))
            .collect();
        let settings = kept.map_or_else(BTreeMap::new, |b| {
            let mut v = b.settings.clone();
            v.retain(|k, v| m.settings.iter().any(|s| s.key == *k && s.takes(v)));
            v
        });
        aside.move_files()?;
        registry::write(
            &self.dirs.digests(id),
            &serde_json::to_string(&p.files.digests())?,
        )?;
        rename(new, &self.dirs.files(id))?;
        let now = chrono::Utc::now().timestamp();
        r.plugins.insert(
            id.clone(),
            Record {
                version: p.manifest.version.to_string(),
                source: p.source.clone(),
                fingerprint: p.fingerprint.clone(),
                enabled: true,
                permissions: p
                    .manifest
                    .permissions
                    .iter()
                    .map(|a| {
                        let name = a.permission.as_str();
                        (
                            name.to_owned(),
                            consent.permissions.get(name) == Some(&true),
                        )
                    })
                    .collect(),
                addresses: p
                    .manifest
                    .endpoints
                    .iter()
                    .filter(|e| !e.url.is_empty())
                    .map(|e| {
                        let ticked = consent.addresses.get(&e.id) == Some(&true);
                        (e.id.clone(), ticked)
                    })
                    .collect(),
                hide_home: consent.hide_home,
                ask_basket: kept.is_none_or(|b| b.ask_basket),
                // (whoever made it: nothing but what the user likes to see)
                hidden: before.map_or_else(Default::default, |b| b.hidden.clone()),
                installed_at: now,
                enabled_at: now,
                endpoints,
                secrets,
                settings,
                seen: known(&p.told, &consent.seen),
                apart: false,
                extra: Default::default(),
            },
        );
        r.left.remove(id);
        match &was {
            Before::Kept(b) => drop(r.previous.insert(id.clone(), (**b).clone())),
            Before::Same => {}
            Before::Other => drop(r.previous.remove(id)),
        }
        Ok(Put { gone, before: was })
    }

    /// What an interrupted install or uninstall left. Under the lock: nobody else has anything aside
    /// now, but may be writing new files (those go only when they are a day old). What was moved
    /// aside goes back where it was, unless the record was written: then it is not wanted.
    fn sweep(&self, r: &Registry) {
        self.sweep_aside(r);
        self.sweep_previous(r);
    }

    fn sweep_aside(&self, r: &Registry) {
        for dir in [self.dirs.plugins(), self.dirs.stored()] {
            for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let old = || {
                    e.metadata()
                        .and_then(|m| m.modified())
                        .is_ok_and(|t| t.elapsed().is_ok_and(|d| d.as_secs() > 86_400))
                };
                if let Some(rest) = name.strip_prefix(".old-") {
                    let mut parts = rest.split('~');
                    let (id, of) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
                    let back = parts.nth(1) == Some(BACK);
                    if manifest::id_ok(id) && of != "none" && standing(r, id) == of {
                        let place = dir.join(id);
                        let agreed = r.plugins.get(id).map(|p| p.fingerprint.as_str());
                        // new files without their record stand there, or nothing does; what the
                        // plugin stored since is never replaced
                        let missing = if dir == self.dirs.plugins() {
                            let there = Files::read_folder(&place).map(|f| f.fingerprint());
                            let other = there.ok().as_deref() != agreed;
                            if other && back {
                                self.kept_again(r, id, &place, "files");
                            }
                            other && remove(&place).is_ok()
                        } else {
                            if back {
                                self.kept_again(r, id, &place, "data");
                            }
                            std::fs::symlink_metadata(&place).is_err()
                        };
                        if missing {
                            tracing::info!("plugin {id}: put back after an interrupted install");
                            rename(&e.path(), &place).ok();
                            continue;
                        }
                    }
                    remove(&e.path()).ok();
                } else if name.starts_with('.') && old() {
                    remove(&e.path()).ok();
                }
            }
        }
    }

    /// At the start: puts back what a power cut left aside in the middle of an install.
    fn recover(&self) {
        let aside = |dir: PathBuf| {
            std::fs::read_dir(dir)
                .into_iter()
                .flatten()
                .flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with(".old-"))
        };
        if aside(self.dirs.plugins()) || aside(self.dirs.stored()) {
            let done = registry::change(&self.dirs.registry, |r| {
                self.sweep(r);
                Ok(())
            });
            if let Err(e) = done {
                tracing::warn!("plugins: {e}");
            }
        }
        if self.vault.has_files() {
            let clean = || -> io::Result<()> {
                let _lock = registry::lock(&self.dirs.registry)?;
                let r = registry::read(&self.dirs.registry)?;
                self.vault.clean(|kept, name| {
                    let all = r.plugins.iter().chain(&r.previous);
                    let mut all = all.flat_map(|(id, p)| p.secrets.iter().map(move |s| (id, s)));
                    all.any(|(id, (secret, b))| {
                        b.kept == kept.as_str() && vault::name_of(id, secret, b) == name
                    })
                })
            };
            if let Err(e) = clean() {
                tracing::warn!("plugins' keys: {e}");
            }
        }
    }

    // ------------------------------------------------------------------ switches

    /// Changes one installed plugin's record.
    fn edit(&self, id: &str, f: impl FnOnce(&mut Record) -> bool) -> Result<(), Error> {
        let done = registry::change(&self.dirs.registry, |r| Ok(r.plugins.get_mut(id).map(f)));
        let (done, _) = done.map_err(|e| io_error(&e))?;
        self.reload();
        match done {
            None => not_installed(id),
            Some(false) => error("refused", tr!("清单里没有要这个权限")),
            Some(true) => Ok(()),
        }
    }

    /// The id of a plugin that was looked at and may be installed.
    pub fn previewed(&self, preview: &str) -> Option<String> {
        let g = self.inner.lock();
        let p = g.previews.iter().find(|p| p.id == preview)?;
        Some(p.manifest.id.clone())
    }

    /// Switches a plugin on or off. On: its files are read and compared again first.
    pub fn enable(&self, id: &str, on: bool) -> Result<(), Error> {
        if on {
            // from here on: the record goes back with what was read, and it may be changed meanwhile
            let one = self.loading.lock();
            let Some(p) = self.get(id) else {
                return not_installed(id);
            };
            let fresh = self.read_installed(id, &p.record);
            let state = fresh.state.clone();
            #[cfg(test)]
            self.now_at("enable");
            let mut g = self.inner.lock();
            if let Some(slot) = g.installed.iter_mut().find(|q| q.id == id) {
                *slot = fresh;
            }
            drop(g);
            drop(one);
            match state {
                State::Good => {}
                State::Unfit(why) | State::Broken(why) => return error("refused", why),
                State::Changed(_) => {
                    return error("changed", tr!("它的文件和你同意的不一样了：看过再启用"));
                }
            }
        }
        self.edit(id, |r| {
            r.enabled = on;
            if on {
                r.enabled_at = chrono::Utc::now().timestamp();
            }
            true
        })
    }

    /// The user has read what they were told, and put it away: that with these marks.
    pub fn seen(&self, id: &str, marks: &BTreeSet<String>) -> Result<(), Error> {
        let Some(p) = self.get(id) else {
            return not_installed(id);
        };
        let marks = known(&p.told, marks);
        self.edit(id, |r| {
            r.seen.extend(marks);
            true
        })
    }

    pub fn allow(&self, id: &str, permission: Permission, allowed: bool) -> Result<(), Error> {
        self.edit(id, |r| match r.permissions.get_mut(permission.as_str()) {
            Some(p) => {
                *p = allowed;
                true
            }
            None => false,
        })
    }

    /// Whether requests may go to one of the author's addresses.
    pub fn allow_address(&self, id: &str, endpoint: &str, allowed: bool) -> Result<(), Error> {
        self.fill(id, |m, r| {
            let fixed = m.endpoint(endpoint).is_some_and(|e| !e.url.is_empty());
            if fixed {
                r.addresses.insert(endpoint.to_owned(), allowed);
            }
            fixed
        })
    }

    /// Whether the user sees it in a place.
    pub fn show_in(&self, id: &str, place: Place, shown: bool) -> Result<(), Error> {
        self.edit(id, |r| {
            let name = place.as_str().to_owned();
            match shown {
                true => r.hidden.remove(&name),
                false => r.hidden.insert(name),
            };
            true
        })
    }

    /// The order of the plugins everywhere they are listed.
    pub fn order(&self, ids: Vec<String>) -> Result<(), Error> {
        let done = registry::change(&self.dirs.registry, |r| {
            r.order = ids;
            r.order.retain(|id| r.plugins.contains_key(id));
            Ok(())
        });
        done.map_err(|e| io_error(&e))?;
        self.reload();
        Ok(())
    }

    /// Whether the user is asked before it puts something into the Delete basket.
    pub fn ask_basket(&self, id: &str, ask: bool) -> Result<(), Error> {
        self.edit(id, |r| {
            r.ask_basket = ask;
            true
        })
    }

    pub fn hide_home(&self, id: &str, hide: bool) -> Result<(), Error> {
        self.edit(id, |r| {
            r.hide_home = hide;
            true
        })
    }

    // ------------------------------------------------------------------ what the user fills in

    /// Changes the record of a plugin whose manifest is known; `f` answers false when the manifest
    /// asks for no such thing.
    fn fill(&self, id: &str, f: impl FnOnce(&Manifest, &mut Record) -> bool) -> Result<(), Error> {
        let Some(m) = self.get(id).and_then(|p| p.manifest) else {
            return not_installed(id);
        };
        let mut asked = false;
        self.edit(id, |r| {
            asked = f(&m, r);
            true
        })?;
        if asked {
            Ok(())
        } else {
            error("refused", tr!("清单里没有这一项"))
        }
    }

    /// The address the user typed for an endpoint (None: takes it away).
    pub fn set_endpoint(
        &self,
        id: &str,
        endpoint: &str,
        to: Option<(&Address, Reach)>,
    ) -> Result<(), Error> {
        self.fill(id, |m, r| {
            if !m.endpoint(endpoint).is_some_and(|e| e.url.is_empty()) {
                return false;
            }
            match to {
                Some((a, reach)) => {
                    r.endpoints.insert(
                        endpoint.to_owned(),
                        Filled {
                            url: a.url(),
                            reach,
                        },
                    );
                }
                None => {
                    r.endpoints.remove(endpoint);
                }
            }
            true
        })
    }

    /// Keeps a key the user typed (None: forgets it). It is for the address its endpoint has now.
    pub fn set_secret(&self, id: &str, secret: &str, value: Option<&str>) -> Result<(), Error> {
        let Some(p) = self.get(id) else {
            return not_installed(id);
        };
        let Some(s) = p.manifest.as_ref().and_then(|m| m.secret(secret)).cloned() else {
            return error("refused", tr!("清单里没有这一项"));
        };
        let Some(value) = value.map(str::trim).filter(|v| !v.is_empty()) else {
            let name = p.record.secrets.get(secret);
            let name = name.map(|b| vault::name_of(id, secret, b));
            self.fill(id, |_, r| {
                r.secrets.remove(secret);
                true
            })?;
            return keys::still_there(name.map_or(Ok(()), |n| self.vault.forget(&n)));
        };
        if value.len() > vault::MAX_BYTES
            || !value.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
        {
            return error("refused", tr!("密钥太长，或者有不能放进请求头的字符"));
        }
        let Some((to, _)) = p.address_there(&s.endpoint) else {
            return error("refused", tr!("先填地址，再填密钥"));
        };
        let of = Bound {
            to: to.url(),
            how: s.how(),
            kept: String::new(),
        };
        self.put_key(id, secret, value, of)
    }

    pub fn set_setting(&self, id: &str, key: &str, value: &serde_json::Value) -> Result<(), Error> {
        self.fill(id, |m, r| {
            let Some(s) = m.settings.iter().find(|s| s.key == key && s.takes(value)) else {
                return false;
            };
            if *value == s.default() {
                r.settings.remove(key);
            } else {
                r.settings.insert(key.to_owned(), value.clone());
            }
            true
        })
    }

    /// Takes a plugin out: its files, its record, and what it stored unless `keep_data`. Of one
    /// that is out already, the data it left.
    pub fn uninstall(&self, id: &str, keep_data: bool) -> Result<(), Error> {
        // the id becomes a path
        if !manifest::id_ok(id) {
            return not_installed(id);
        }
        let name = self.get(id).and_then(|p| p.manifest);
        let name = name.map_or_else(|| id.to_owned(), |m| m.name.shown());
        let aside = Aside::new(&self.dirs, id);
        let done = registry::change_or(
            &self.dirs.registry,
            |r| {
                aside.begin(r);
                let gone = r.plugins.remove(id);
                r.previous.remove(id);
                let left = r.left.remove(id);
                aside.move_files()?;
                let stored = storage::holds_any(&self.dirs.storage(id));
                if !keep_data {
                    aside.move_data()?;
                } else if let Some(g) = gone.as_ref().filter(|_| stored) {
                    let (version, source) = (g.version.clone(), g.source.clone());
                    r.left.insert(
                        id.to_owned(),
                        Left {
                            version,
                            source,
                            name,
                        },
                    );
                }
                Ok((gone, left.is_some() && !keep_data))
            },
            || aside.put_back(),
        );
        let ((gone, forgot), _) = done.map_err(|e| io_error(&e))?;
        aside.drop_all();
        self.forget_previous(id, None);
        remove(&self.dirs.digests(id)).ok();
        self.shelf.forget(id);
        // keys go in any case: nothing is left to say what they are for
        let mut left = Ok(());
        for (secret, b) in gone.iter().flat_map(|g| &g.secrets) {
            left = left.and(self.vault.forget(&vault::name_of(id, secret, b)));
        }
        self.reload();
        if gone.is_some() || forgot {
            keys::still_there(left)
        } else {
            not_installed(id)
        }
    }
}

/// What an install did.
struct Put {
    /// the keys nobody is to have any more, by what they are kept as
    gone: Vec<String>,
    before: Before,
}

/// What an install put its files in the place of.
enum Before {
    /// another version of the same: kept to go back to
    Kept(Box<Record>),
    /// the very same files: what was kept before them stays
    Same,
    /// nothing, or somebody else's
    Other,
}

/// At the end of the name of what was moved aside to go back to the version before.
const BACK: &str = "back";

/// A plugin's files and data moved out of the way while an install or uninstall is under way: gone
/// for good only when everything is written, back in place when anything failed.
struct Aside {
    id: String,
    /// where they belong
    files: PathBuf,
    data: PathBuf,
    digests: PathBuf,
    /// what they are called meanwhile, next to there ([`Aside::begin`])
    name: std::cell::OnceCell<String>,
    /// the digests as they were
    before: std::cell::RefCell<Option<String>>,
    /// the files were moved, or there were none: what is in their place now is new
    moved: std::cell::Cell<bool>,
}

impl Aside {
    fn new(dirs: &Dirs, id: &str) -> Aside {
        Aside {
            id: id.to_owned(),
            files: dirs.files(id),
            data: dirs.storage(id),
            digests: dirs.digests(id),
            name: Default::default(),
            before: Default::default(),
            moved: false.into(),
        }
    }

    /// Under the lock, before anything is moved. What the record says now is in the name: after a
    /// power cut the next start knows from it whether the new record was written.
    fn begin(&self, r: &Registry) {
        let of = standing(r, &self.id);
        let _ = self.name.set(format!(".old-{}~{of}~{}", self.id, unique()));
    }

    /// The same for going back to the version before, whose data comes into the place of this one's.
    fn begin_back(&self, r: &Registry) {
        let of = standing(r, &self.id);
        let name = format!(".old-{}~{of}~{}~{BACK}", self.id, unique());
        let _ = self.name.set(name);
    }

    fn aside(&self, place: &Path) -> PathBuf {
        place.with_file_name(self.name.get().map_or(".old-", String::as_str))
    }

    fn move_files(&self) -> io::Result<()> {
        *self.before.borrow_mut() = std::fs::read_to_string(&self.digests).ok();
        rename_if_there(&self.files, &self.aside(&self.files))?;
        self.moved.set(true);
        Ok(())
    }

    fn move_data(&self) -> io::Result<()> {
        rename_if_there(&self.data, &self.aside(&self.data))
    }

    fn put_back(&self) {
        if self.name.get().is_none() {
            return;
        }
        if self.moved.get() {
            remove(&self.files).ok();
            rename_if_there(&self.aside(&self.files), &self.files).ok();
            if let Some(text) = &*self.before.borrow() {
                registry::write(&self.digests, text).ok();
            }
        }
        // (nothing makes new data before the plugin runs)
        rename_if_there(&self.aside(&self.data), &self.data).ok();
    }

    fn drop_all(&self) {
        for place in [&self.files, &self.data] {
            remove(&self.aside(place)).ok();
        }
    }
}

fn rename_if_there(from: &Path, to: &Path) -> io::Result<()> {
    match std::fs::symlink_metadata(from) {
        Ok(_) => rename(from, to),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// What the registry says of `id`, in a few letters a file name can have: the files agreed to, or
/// only data that was left, or nothing.
fn standing(r: &Registry, id: &str) -> String {
    match (r.plugins.get(id), r.left.contains_key(id)) {
        (Some(p), _) => p
            .fingerprint
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(16)
            .collect(),
        (None, true) => "left".to_owned(),
        (None, false) => "none".to_owned(),
    }
}

/// Problems with an author's words in them, as they can be shown anywhere.
fn shown(problems: Vec<String>) -> Vec<String> {
    problems.iter().map(|p| manifest::visible(p)).collect()
}

/// Those of `marks` that something told has.
fn known(told: &[Told], marks: &BTreeSet<String>) -> BTreeSet<String> {
    let there = told.iter().map(|t| &t.mark);
    there.filter(|m| marks.contains(*m)).cloned().collect()
}

fn not_installed<T>(id: &str) -> Result<T, Error> {
    error("not-installed", tr!("没有装 {id} 这个插件", id = id))
}

/// Puts the working plugins' rules, templates and colours to use in this process, or (`!on`) none.
fn use_content(on: bool, installed: &[Installed]) {
    let working: Vec<&Installed> = installed.iter().filter(|p| on && p.works()).collect();
    let name = |p: &Installed| {
        p.manifest
            .as_ref()
            .map(|m| m.name.clone())
            .unwrap_or_default()
    };
    crate::insights::set_packs(
        working
            .iter()
            .filter(|p| !p.content.rules.is_empty())
            .map(|p| crate::insights::Pack {
                id: p.id.clone(),
                name: name(p),
                rules: p.content.rules.clone(),
            })
            .collect(),
    );
    crate::export::set_packs(
        working
            .iter()
            .flat_map(|p| p.content.templates.iter().cloned())
            .collect(),
    );
    // the last one switched on wins, class by class
    let mut painters = working;
    painters.sort_by_key(|p| p.record.enabled_at);
    let mut paint = crate::classes::Paint::new();
    for p in painters {
        paint.extend(p.content.paint.clone());
    }
    crate::classes::set_paint(paint);
}

/// Removes a file or folder; one that isn't there is fine. A link is removed, not followed.
fn remove(path: &Path) -> io::Result<()> {
    let r = match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path),
        Ok(_) => std::fs::remove_file(path).or_else(|_| std::fs::remove_dir(path)),
        Err(e) => Err(e),
    };
    match r {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// A rename that waits out a virus scanner holding the new files for a moment (Windows).
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut tries = 0;
    loop {
        match std::fs::rename(from, to) {
            Err(e)
                if e.kind() == io::ErrorKind::PermissionDenied && cfg!(windows) && tries < 20 =>
            {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            r => return r,
        }
    }
}

/// What only the official plugins may call themselves, in one that isn't (or the other way round).
fn passed_off(m: &Manifest, content: &Content, official: bool) -> Vec<String> {
    let mut out = Vec::new();
    let rules = || {
        content.rules.iter().any(|r| {
            let own = [&r.text.title, &r.text.note, &r.text.app];
            let translated = r.i18n.values().flatten().filter(|(k, _)| *k != "reason");
            own.into_iter()
                .chain(translated.map(|(_, v)| v))
                .any(|v| manifest::names_us(v))
        })
    };
    if !official && (m.names_us() || rules()) {
        out.push(tr!(
            "插件、作者和各种标题的名字里不能有 SpaceKnife：会让人以为是我们做的"
        ));
    }
    out.extend(manifest::id_for(&m.id, official).err());
    out
}

/// `plugin check`: what is wrong with a plugin (a folder or a `.skplugin`), without installing or
/// running anything. The manifest when it could be read, and the problems. `official`: it is one of
/// this program's own.
pub fn check(
    path: &Path,
    host: &Host,
    official: bool,
) -> (Option<(Manifest, Content, Files)>, Vec<String>) {
    let files = match Files::read(path) {
        Ok(f) => f,
        Err(e) => return (None, vec![e.message]),
    };
    let m = match Manifest::read_for(&files, host) {
        Ok(m) => m,
        Err(r) => return (None, shown(r.problems)),
    };
    let (content, mut problems) = Content::read(&m, &files);
    problems.extend(page::unbuilt(&m, &files));
    problems.extend(passed_off(&m, &content, official));
    problems.extend(m.unfit(host));
    (Some((m, content, files)), shown(problems))
}

/// A `.skplugin` of a plugin's files; the same files always give the same bytes.
pub fn pack(files: &Files) -> Vec<u8> {
    zip::write(files)
}

#[cfg(test)]
mod tests;
