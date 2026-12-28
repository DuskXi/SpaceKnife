//! Plugins (docs/plugins.md): what is installed, from where, what the user agreed to, and the
//! content of extension packs. Nothing in here runs a plugin's code.
//!
//! - [`manifest`] `plugin.toml`, read strictly; which versions fit this program
//! - [`package`], `zip` a plugin's files in memory, within limits; their fingerprint
//! - [`registry`] `config/plugins.json`, shared between processes
//! - [`content`] rules, export templates and colours of extension packs
//! - [`explain`] what the user is told before switching one on
//! - [`page`] what a plugin's view may load, and with which policy
//!
//! The rule everything here keeps: what is used is what the user agreed to. The files are read
//! into memory and compared with the fingerprint of the agreed ones before anything in them is
//! used, and what is used afterwards is that memory, never the disk again.

pub mod address;
pub mod content;
pub mod explain;
pub mod manifest;
pub mod package;
pub mod page;
pub mod registry;
pub mod storage;
pub mod vault;
mod zip;

use std::collections::{BTreeMap, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use parking_lot::Mutex;

use crate::i18n::t;
use crate::tr;
use address::{Address, Reach};
use content::Content;
use explain::Notice;
use manifest::{Host, Manifest, OFFICIAL_PREFIX, Permission};
pub use package::PackageError as Error;
use package::{Digests, Files};
use registry::{Bound, Filled, Record, Registry, Source, Stamp};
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

    pub fn storage(&self, id: &str) -> PathBuf {
        self.data.join("plugin-data").join(id)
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
}

impl Installed {
    /// Switched on, and nothing against it (the switch over all plugins aside).
    pub fn works(&self) -> bool {
        self.record.enabled && self.state == State::Good
    }

    pub fn notices(&self) -> Vec<Notice> {
        self.manifest.as_ref().map_or_else(Vec::new, |m| {
            let allows = |p| self.record.allows(p);
            explain::notices(m, &self.content, &self.record.source, allows, |e| {
                self.address(e)
            })
        })
    }
}

impl Installed {
    /// The address of an endpoint, and the kind of machine it may be; None while the user has not
    /// typed it.
    pub fn address(&self, endpoint: &str) -> Option<(Address, Reach)> {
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
        let to = self
            .manifest
            .as_ref()
            .and_then(|m| m.secret(id))
            .and_then(|s| self.address(&s.endpoint));
        if to.is_some_and(|(a, _)| a.url() == b.to) {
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
    /// typed for another address than the endpoint has now: not sent until the user says so
    OtherAddress,
}

/// An icon's bytes and type (`image/svg+xml`, `image/png`).
pub type Icon = Option<(&'static str, Arc<[u8]>)>;

fn icon_of(m: &Manifest, files: &Files) -> Icon {
    let path = &m.page.as_ref()?.icon;
    let bytes = files.get(path)?.clone();
    let png = path.to_ascii_lowercase().ends_with(".png");
    Some((if png { "image/png" } else { "image/svg+xml" }, bytes))
}

/// What an install over an installed plugin replaces.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replaces {
    pub version: String,
    pub source: Source,
    /// the same source: its data and keys go on
    pub same_owner: bool,
    /// not known to be the same author's (both from files): the user may say so
    pub ask_data: bool,
    /// permissions the installed one did not ask for
    pub new_permissions: Vec<Permission>,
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
}

/// What the user said in the dialog.
#[derive(Clone, Debug, Default)]
pub struct Consent {
    /// permission name → allowed; one not named is not allowed
    pub permissions: BTreeMap<String, bool>,
    /// give it paths with the user's folder as `~`
    pub hide_home: bool,
    /// hand it the data and keys of the one it replaces, where [`Replaces::ask_data`]
    pub keep_data: bool,
}

#[derive(Default)]
struct Inner {
    /// the switch over all plugins
    on: bool,
    stamp: Stamp,
    /// why the registry can't be read; "" when it can
    problem: String,
    installed: Vec<Installed>,
    previews: VecDeque<Arc<Preview>>,
}

pub struct Plugins {
    pub dirs: Dirs,
    pub host: Host,
    pub code: Result<(), NoCode>,
    pub vault: Vault,
    inner: Mutex<Inner>,
}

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
    pub fn new(dirs: Dirs, host: Host, code: Result<(), NoCode>, vault: Vault) -> Plugins {
        Plugins {
            dirs,
            host,
            code,
            vault,
            inner: Mutex::default(),
        }
    }

    /// Every installed plugin by name; why there is none when the registry can't be read.
    pub fn list(&self) -> (Vec<Installed>, String) {
        let g = self.inner.lock();
        (g.installed.clone(), g.problem.clone())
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
        let mut g = self.inner.lock();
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
        let before = std::mem::take(&mut g.installed);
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
                        record: record.clone(),
                        ..p.clone()
                    },
                    None => self.read_installed(id, record),
                }
            })
            .collect();
        let same = g.on == on
            && g.problem == problem
            && before.len() == installed.len()
            && before
                .iter()
                .zip(&installed)
                .all(|(a, b)| a.id == b.id && a.record == b.record && a.state == b.state);
        g.on = on;
        g.stamp = stamp;
        g.problem = problem;
        g.installed = installed;
        if !same {
            use_content(on, &g.installed);
        }
        !same
    }

    /// Whether another process changed the registry since it was read.
    pub fn stale(&self) -> bool {
        registry::stamp(&self.dirs.registry) != self.inner.lock().stamp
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
        };
        let files = match self.verified_files(id, record) {
            Ok(f) => f,
            Err(state) => {
                out.state = state;
                return out;
            }
        };
        (out.files, out.bytes) = (files.len(), files.bytes());
        match Manifest::read(&files) {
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
                        tracing::warn!("plugin {id}: {p}");
                    }
                    out.content = Arc::new(content);
                }
                out.manifest = Some(Arc::new(m));
            }
            // a manifest this version can't read: an older program after a newer one
            Err(r) if r.newer => out.state = State::Unfit(r.problems.join(" ")),
            Err(r) => out.state = State::Broken(r.problems.join(t("；"))),
        }
        out
    }

    /// A plugin's files were found to be otherwise than they were read.
    pub fn found(&self, id: &str, state: State) {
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
        let manifest = Manifest::read(&files).map_err(|r| Error {
            code: if r.newer { "newer" } else { "manifest" },
            message: r.problems.join("\n"),
        })?;
        let (content, mut problems) = Content::read(&manifest, &files);
        problems.extend(self.objections(&manifest, &source));
        let replaces = self.get(&manifest.id).map(|old| {
            let owner = old.record.source.owner() == source.owner();
            let both_files = owner && source == Source::File;
            Replaces {
                version: old.record.version.clone(),
                same_owner: owner && !both_files,
                ask_data: both_files,
                new_permissions: manifest
                    .permissions
                    .iter()
                    .map(|a| a.permission)
                    .filter(|p| !old.record.permissions.contains_key(p.as_str()))
                    .collect(),
                source: old.record.source,
            }
        });
        let preview = Arc::new(Preview {
            id: unique(),
            icon: icon_of(&manifest, &files),
            fingerprint: files.fingerprint(),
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
    fn objections(&self, m: &Manifest, source: &Source) -> Vec<String> {
        let mut out = Vec::new();
        if (*source == Source::Official) != m.id.starts_with(OFFICIAL_PREFIX) {
            out.push(tr!(
                "{prefix} 开头的 id 只给官方插件用",
                prefix = OFFICIAL_PREFIX
            ));
        }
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
        let dir = self.dirs.plugins();
        std::fs::create_dir_all(&dir).map_err(|e| io_error(&e))?;
        self.sweep();
        let (new, old) = (
            dir.join(format!(".new-{}", unique())),
            dir.join(format!(".old-{}", unique())),
        );
        let written = p.files.write(&new).and_then(|()| {
            registry::change(&self.dirs.registry, |r| {
                self.put(r, &p, consent, &new, &old)
            })
        });
        for left in [&new, &old] {
            remove(left).ok();
        }
        written.map_err(|e| io_error(&e))?;
        self.inner.lock().previews.retain(|q| q.id != preview);
        self.load(self.on());
        Ok(id)
    }

    /// Under the registry's lock: the new files in place, the old ones moved to `old`, the record.
    fn put(
        &self,
        r: &mut Registry,
        p: &Preview,
        consent: &Consent,
        new: &Path,
        old: &Path,
    ) -> io::Result<()> {
        let id = &p.manifest.id;
        let before = r.plugins.get(id);
        // asked again here: another process may have installed one since the dialog opened
        let keep = before.is_some_and(|b| {
            b.source.owner() == p.source.owner() && (p.source != Source::File || consent.keep_data)
        });
        if !keep {
            remove(&self.dirs.storage(id))?;
            for secret in before.iter().flat_map(|b| b.secrets.keys()) {
                self.vault.forget(id, secret);
            }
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
            s.retain(|k, _| {
                let asked = m.secret(k).is_some();
                if !asked {
                    self.vault.forget(id, k);
                }
                asked
            });
            s
        });
        let settings = kept.map_or_else(BTreeMap::new, |b| {
            let mut v = b.settings.clone();
            v.retain(|k, v| m.settings.iter().any(|s| s.key == *k && s.takes(v)));
            v
        });
        let place = self.dirs.files(id);
        if std::fs::symlink_metadata(&place).is_ok() {
            rename(&place, old)?;
        }
        crate::update::write_atomic(
            &self.dirs.digests(id),
            &serde_json::to_string(&p.files.digests())?,
        )?;
        if let Err(e) = rename(new, &place) {
            rename(old, &place).ok(); // as it was; its digests no longer match, so: no file list
            return Err(e);
        }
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
                hide_home: consent.hide_home,
                installed_at: now,
                enabled_at: now,
                endpoints,
                secrets,
                settings,
                extra: Default::default(),
            },
        );
        Ok(())
    }

    /// Folders an interrupted install left, a day old or more.
    fn sweep(&self) {
        let Ok(entries) = std::fs::read_dir(self.dirs.plugins()) else {
            return;
        };
        for e in entries.flatten() {
            let left = e.file_name().to_string_lossy().starts_with(['.']);
            let old = e
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t.elapsed().is_ok_and(|d| d.as_secs() > 86_400));
            if left && old {
                remove(&e.path()).ok();
            }
        }
    }

    // ------------------------------------------------------------------ switches

    /// Changes one installed plugin's record.
    fn edit(&self, id: &str, f: impl FnOnce(&mut Record) -> bool) -> Result<(), Error> {
        let done = registry::change(&self.dirs.registry, |r| Ok(r.plugins.get_mut(id).map(f)));
        let (done, _) = done.map_err(|e| io_error(&e))?;
        self.load(self.on());
        match done {
            None => not_installed(id),
            Some(false) => error("refused", tr!("清单里没有要这个权限")),
            Some(true) => Ok(()),
        }
    }

    /// Switches a plugin on or off. On: its files are read and compared again first.
    pub fn enable(&self, id: &str, on: bool) -> Result<(), Error> {
        if on {
            let Some(p) = self.get(id) else {
                return not_installed(id);
            };
            let fresh = self.read_installed(id, &p.record);
            let state = fresh.state.clone();
            let mut g = self.inner.lock();
            if let Some(slot) = g.installed.iter_mut().find(|q| q.id == id) {
                *slot = fresh;
            }
            drop(g);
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

    pub fn allow(&self, id: &str, permission: Permission, allowed: bool) -> Result<(), Error> {
        self.edit(id, |r| match r.permissions.get_mut(permission.as_str()) {
            Some(p) => {
                *p = allowed;
                true
            }
            None => false,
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
            self.vault.forget(id, secret);
            return self.fill(id, |_, r| {
                r.secrets.remove(secret);
                true
            });
        };
        if value.len() > vault::MAX_BYTES
            || !value.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
        {
            return error("refused", tr!("密钥太长，或者有不能放进请求头的字符"));
        }
        let Some((to, _)) = p.address(&s.endpoint) else {
            return error("refused", tr!("先填地址，再填密钥"));
        };
        let kept = self
            .vault
            .set(id, secret, value)
            .map_err(|e| io_error(&e))?;
        self.fill(id, |_, r| {
            r.secrets.insert(
                secret.to_owned(),
                Bound {
                    to: to.url(),
                    kept: kept.as_str().to_owned(),
                },
            );
            true
        })
    }

    /// The user says that a key may go to the address its endpoint has now.
    pub fn confirm_secret(&self, id: &str, secret: &str) -> Result<(), Error> {
        let to = self.get(id).and_then(|p| {
            let endpoint = p.manifest.as_ref()?.secret(secret)?.endpoint.clone();
            Some(p.address(&endpoint)?.0.url())
        });
        self.fill(id, |_, r| match (r.secrets.get_mut(secret), to) {
            (Some(b), Some(to)) => {
                b.to = to;
                true
            }
            _ => false,
        })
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

    /// Takes a plugin out: its files, its record, and what it stored unless `keep_data`.
    pub fn uninstall(&self, id: &str, keep_data: bool) -> Result<(), Error> {
        // the id becomes a path
        if !manifest::id_ok(id) {
            return not_installed(id);
        }
        let old = self.dirs.plugins().join(format!(".old-{}", unique()));
        let done = registry::change(&self.dirs.registry, |r| {
            let place = self.dirs.files(id);
            if std::fs::symlink_metadata(&place).is_ok() {
                rename(&place, &old)?;
            }
            remove(&self.dirs.digests(id))?;
            if !keep_data {
                remove(&self.dirs.storage(id))?;
            }
            let gone = r.plugins.remove(id);
            // keys go in any case: nothing is left to say what they are for
            for secret in gone.iter().flat_map(|g| g.secrets.keys()) {
                self.vault.forget(id, secret);
            }
            Ok(gone.is_some())
        });
        remove(&old).ok();
        let (there, _) = done.map_err(|e| io_error(&e))?;
        self.load(self.on());
        if there { Ok(()) } else { not_installed(id) }
    }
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

/// `plugin check`: what is wrong with a plugin (a folder or a `.skplugin`), without installing or
/// running anything. The manifest when it could be read, and the problems.
pub fn check(path: &Path, host: &Host) -> (Option<(Manifest, Content, Files)>, Vec<String>) {
    let files = match Files::read(path) {
        Ok(f) => f,
        Err(e) => return (None, vec![e.message]),
    };
    let m = match Manifest::read(&files) {
        Ok(m) => m,
        Err(r) => return (None, r.problems),
    };
    let (content, mut problems) = Content::read(&m, &files);
    problems.extend(m.unfit(host));
    (Some((m, content, files)), problems)
}

/// A `.skplugin` of a plugin's files; the same files always give the same bytes.
pub fn pack(files: &Files) -> Vec<u8> {
    zip::write(files)
}

#[cfg(test)]
mod tests;
