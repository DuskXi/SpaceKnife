//! While somebody writes a plugin: the page runs what is in the folder they build into, and is loaded
//! again when that changes (docs/plugins.md, section 8.9; what may be taken from there is in
//! [`sk_core::plugins::follow`]). Switched on by the user for one plugin and one folder, until they
//! switch it off, the program ends, or anything about the installed plugin changes. Nothing of it is
//! kept.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

use parking_lot::Mutex;
use sk_core::plugins::Installed;
use sk_core::plugins::follow::{self, Anchor, Copy, No};
use sk_core::plugins::manifest::{Manifest, OFFICIAL_PREFIX};
use sk_core::plugins::package::{Files, MAX_FILES};
use sk_core::plugins::registry::{Record, Source};
use sk_core::tr;

use super::{End, PluginHost};
use crate::app::Server;

/// How often the folder is looked at; it has to be the same twice before it is read.
const LOOK_EVERY: Duration = Duration::from_millis(200);
/// Between two times that a page is loaded again.
const LOAD_EVERY: Duration = Duration::from_millis(500);

/// One plugin, and the folder it comes from now.
pub struct Followed {
    pub plugin: String,
    at: Anchor,
    /// what the user agreed to: everything new is compared with that
    agreed: (Arc<Manifest>, Files, String),
    now: Mutex<Copy>,
    over: AtomicBool,
}

impl Followed {
    /// Whether the installed plugin is still the one that this began with, and may run.
    fn holds(&self, server: &Server) -> bool {
        let fine = |p: &Installed| p.works() && self.is_of(&p.record);
        server.plugins.on() && server.plugins.get(&self.plugin).is_some_and(|p| fine(&p))
    }

    fn is_of(&self, record: &Record) -> bool {
        record.source == Source::File && record.fingerprint == self.agreed.2
    }

    pub fn folder(&self) -> String {
        self.at.chosen.display().to_string()
    }
}

/// How the files in the folder are, as far as names, sizes and times tell. None: it can't be told now.
fn stamp(folder: &Path) -> Option<Vec<(PathBuf, u64, Option<SystemTime>)>> {
    let mut out = Vec::new();
    let mut queue = vec![folder.to_owned()];
    while let Some(dir) = queue.pop() {
        for e in std::fs::read_dir(&dir).ok()? {
            // (not followed: a link is refused when it is read)
            let e = e.ok()?;
            let m = e.metadata().ok()?;
            if m.is_dir() {
                queue.push(e.path());
            }
            out.push((e.path(), m.len(), m.modified().ok()));
            if out.len() > MAX_FILES * 4 {
                return None;
            }
        }
    }
    out.sort();
    Some(out)
}

/// Whose cloud keeps the folder the same on other computers, "" for nobody's: those can write into it
/// too, which the user is told first.
pub fn synced_by(folder: &Path) -> String {
    let real = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_owned());
    let real = crate::tools::plain_path(&real.to_string_lossy());
    sk_core::cloud::sync_folders().service_of(&real)
}

/// A folder that others can write into is not for this: on another computer, or on a drive that goes
/// from one to the next.
fn at_home(real: &Path) -> Result<(), String> {
    // (`\\wsl.localhost` is one, too)
    if cfg!(windows) && real.to_string_lossy().starts_with(r"\\?\UNC\") {
        return Err(tr!("它在网络盘上：别的电脑也能往里写"));
    }
    let Ok(v) = sk_core::volume::volume_for(real) else {
        return Err(tr!("看不出这个文件夹在哪种盘上"));
    };
    if v.is_remote || v.place.away() {
        return Err(tr!("它在网络盘上：别的电脑也能往里写"));
    }
    if v.is_removable {
        return Err(tr!("它在可移动的盘上：先放到这台电脑自己的盘上"));
    }
    Ok(())
}

impl PluginHost {
    /// The user's folder for `plugin` from now on. The error is for them.
    pub fn follow(&self, server: &Arc<Server>, plugin: &str, folder: &Path) -> Result<(), String> {
        let plugins = &server.plugins;
        let p = plugins
            .get(plugin)
            .ok_or_else(|| tr!("没有装 {id} 这个插件", id = plugin))?;
        let manifest = match &p.manifest {
            // (where plugins can't bring code, there is nothing to follow)
            Some(m) if plugins.on() && p.works() && m.page.is_some() && plugins.code.is_ok() => {
                m.clone()
            }
            _ => return Err(tr!("先启用这个插件：它要有自己的页面")),
        };
        if p.record.source != Source::File || plugin.starts_with(OFFICIAL_PREFIX) {
            return Err(tr!("只有从文件安装的插件能这样开发"));
        }
        let at = Anchor::of(folder)?;
        at_home(&at.real)?;
        let files = plugins
            .verified_files(plugin, &p.record)
            .map_err(|_| tr!("它的文件和你同意的不一样了：看过再启用"))?;
        let first = follow::read(&at, (&manifest, &files), &plugins.host);
        let first = first.map_err(|(No::Yet(why) | No::More(why))| why)?;
        let it = Arc::new(Followed {
            plugin: plugin.to_owned(),
            at,
            agreed: (manifest, files, p.record.fingerprint.clone()),
            now: Mutex::new(first),
            over: AtomicBool::new(false),
        });
        self.unfollow(server, None);
        *self.following.lock() = Some(it.clone());
        let mut since = self.followed.lock();
        if !since.iter().any(|p| p == plugin) {
            since.push(plugin.to_owned());
        }
        drop(since);
        self.said.recheck(server);
        self.note(
            plugin,
            "info",
            tr!("开发：跟着 {path} 的改动", path = it.folder()),
        );
        self.load_again(server, plugin);
        let weak = Arc::downgrade(server);
        let look = move || watch(&weak, &it);
        std::thread::Builder::new()
            .name("sk-plugin-follow".into())
            .spawn(look)
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// It is over, with a word in the plugin's output when that wasn't the user's wish. The page goes,
    /// as what it runs is nobody's any more; the next time it is the installed one.
    pub fn unfollow(&self, server: &Arc<Server>, why: Option<String>) {
        self.stop_following(server, why, End::Closed);
    }

    fn stop_following(&self, server: &Arc<Server>, why: Option<String>, how: End) {
        let Some(f) = self.following.lock().take() else {
            return;
        };
        f.over.store(true, Ordering::Release);
        let level = if why.is_some() { "warn" } else { "info" };
        let why = why.map_or_else(String::new, |w| format!("：{w}"));
        self.note(
            &f.plugin,
            level,
            tr!("开发：不再跟着文件夹了{why}", why = why),
        );
        self.end_all(server, &f.plugin, how);
    }

    /// Stops when the installed plugin is another one now, or may not run any more.
    pub(super) fn check_following(&self, server: &Arc<Server>) {
        let now = self.following.lock().clone();
        if now.is_some_and(|f| !f.holds(server)) {
            self.unfollow(server, Some(tr!("插件关掉了，或者换过了")));
        }
    }

    /// The folder a plugin is followed from; "" for none.
    pub fn followed_from(&self, plugin: &str) -> String {
        let now = self.following.lock();
        now.as_ref()
            .filter(|f| f.plugin == plugin)
            .map_or_else(String::new, |f| f.folder())
    }

    /// What runs instead of the installed files.
    pub(super) fn copy_of(&self, plugin: &str, record: &Record) -> Option<Copy> {
        let now = self.following.lock();
        let f = now
            .as_ref()
            .filter(|f| f.plugin == plugin && f.is_of(record))?;
        let copy = f.now.lock().clone();
        Some(copy)
    }

    /// The fingerprint of the files that run: what the user said for good to one is not said to the
    /// next.
    pub fn runs(&self, p: &Installed) -> String {
        let copy = self.copy_of(&p.id, &p.record);
        copy.map_or_else(|| p.record.fingerprint.clone(), |c| c.fingerprint)
    }

    /// A plugin's name wherever the program says it: one that is being written is marked, as nobody
    /// has looked at what runs. In the program's words, so the plugin has no say in it.
    pub fn name_of(&self, plugin: &str, manifest: &Manifest) -> String {
        self.marked(
            manifest.name.shown(),
            !self.followed_from(plugin).is_empty(),
        )
    }

    /// The same for what it did earlier, as long as the program runs: what it put into the Delete
    /// basket meanwhile stays there.
    pub fn name_since(&self, plugin: &str, manifest: &Manifest) -> String {
        let since = self.followed.lock().iter().any(|p| p == plugin);
        self.marked(manifest.name.shown(), since)
    }

    fn marked(&self, name: String, writing: bool) -> String {
        match writing {
            true => tr!("{name}（开发中）", name = name),
            false => name,
        }
    }

    /// The page that is open goes, with everything it was asking the user, and the interface opens it
    /// again where it was. One that isn't open stays closed.
    fn load_again(&self, server: &Arc<Server>, plugin: &str) {
        self.end_all(server, plugin, End::Changed);
    }

    fn end_all(&self, server: &Arc<Server>, plugin: &str, how: End) {
        let _one = self.opening.lock();
        for v in self.all().iter().filter(|v| v.plugin == plugin) {
            self.end(server, &v.id, how);
        }
    }
}

fn watch(server: &std::sync::Weak<Server>, f: &Arc<Followed>) {
    let mut read = stamp(&f.at.real);
    let mut before = read.clone();
    let mut loaded = Instant::now();
    let mut said = String::new();
    loop {
        std::thread::sleep(LOOK_EVERY);
        let Some(server) = server.upgrade() else {
            return;
        };
        if f.over.load(Ordering::Acquire) {
            return;
        }
        let host = &server.plugin_host;
        if !f.holds(&server) {
            host.check_following(&server);
            crate::handlers::plugins::changed(&server);
            return;
        }
        let now = stamp(&f.at.real);
        let quiet = now == before;
        before.clone_from(&now);
        if !quiet || now == read || loaded.elapsed() < LOAD_EVERY {
            continue;
        }
        read = now;
        let agreed = (&*f.agreed.0, &f.agreed.1);
        match follow::read(&f.at, agreed, &server.plugins.host) {
            Ok(copy) => {
                said.clear();
                let print = copy.fingerprint.clone();
                if f.now.lock().fingerprint == print {
                    continue;
                }
                *f.now.lock() = copy;
                host.said.recheck(&server);
                loaded = Instant::now();
                host.note(
                    &f.plugin,
                    "info",
                    tr!(
                        "开发：重新载入，指纹 {print}",
                        print = print[..12].to_owned()
                    ),
                );
                host.load_again(&server, &f.plugin);
            }
            // (the same reason once: a tool may take a while to build)
            Err(No::Yet(why)) if why == said => (),
            Err(No::Yet(why)) => {
                host.note(
                    &f.plugin,
                    "warn",
                    tr!("开发：还用着上一份：{why}", why = why.clone()),
                );
                said = why;
            }
            Err(No::More(why)) => {
                let why = tr!("{why}。要用新的，请重新安装一次", why = why);
                host.stop_following(&server, Some(why), End::Refused);
                crate::handlers::plugins::changed(&server);
                return;
            }
        }
    }
}
