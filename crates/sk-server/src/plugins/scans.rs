//! The scans a plugin starts (docs/plugins.md, section 5.1). A large one is asked about first, by
//! the program and in its own words: neither the plugin nor a model can tell whether the user wants
//! a whole drive read or the name of a file said so. What nobody knows the size of is begun, and
//! stands still at a limit until the user says that it may go on. Every one gets a tab in the
//! window, where it can be seen and stopped.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{Value, json};
use sk_core::plugins::Installed;
use sk_core::plugins::manifest::{Permission, visible};
use sk_core::scan::ScanState;
use sk_core::volume;
use sk_protocol::plugins::{
    PluginAskEvent, PluginAskWhat, PluginScanAsk, PluginScanLast, PluginScanPlace,
    PluginScanPlaceKind as Kind,
};
use sk_protocol::scan::ScanSource;

use super::View;
use super::api::{self, CallError, CallResult, error};
use super::asking::{self, Meanwhile, NO_FOR};
use crate::app::Server;
use crate::scans::ScanHandle;
use crate::tools::STILL_SCANNING;

/// Known to be large: asked about before anything is read.
const MANY_ITEMS: i64 = 500_000;
const MANY_BYTES: i64 = 100 << 30;
/// What a plugin may read without having asked, in all its scans since the user was last asked (a
/// drive scanned folder by folder is a drive): so many items, or so long on a slow disk.
const FREE_ITEMS: i64 = 300_000;
const FREE_SECONDS: f64 = 60.0;
/// Places in one question: the user reads them all.
const PLACES: usize = 8;
/// Scans of one plugin that have a tab, whether or not the user has looked at them: each stays in
/// memory until its tab is closed.
const TABS: usize = 4;
const LOOK_EVERY: Duration = Duration::from_millis(200);

/// What the user said about the plugins' scans, for as long as the program runs.
pub struct Said {
    /// [`FREE_ITEMS`]; the tests set another
    pub free_items: AtomicI64,
    /// places a plugin needn't ask about: with the fingerprint of the files that asked, and the
    /// drive they are on (another one can be mounted in a folder of it)
    free: Mutex<Vec<(String, String, PathBuf, String)>>,
    /// scans nobody was asked about, by id: whose, and how much of each is in `spent`
    unasked: Mutex<HashMap<String, Unasked>>,
    no: Mutex<Vec<(String, PathBuf, Instant)>>,
    /// the scans in tabs, by plugin
    tabs: Mutex<HashMap<String, Vec<String>>>,
    spent: Mutex<HashMap<String, (i64, f64)>>,
}

struct Unasked {
    plugin: String,
    scan: Arc<ScanHandle>,
    items: i64,
    seconds: f64,
}

impl Default for Said {
    fn default() -> Said {
        Said {
            free_items: AtomicI64::new(FREE_ITEMS),
            free: Mutex::default(),
            unasked: Mutex::default(),
            no: Mutex::default(),
            tabs: Mutex::default(),
            spent: Mutex::default(),
        }
    }
}

impl Said {
    fn is_free(&self, plugin: &str, places: &[Place]) -> bool {
        let free = self.free.lock();
        places.iter().all(|p| {
            let on = p.drive();
            free.iter()
                .any(|(who, _, at, drive)| who == plugin && *drive == on && within(&p.real, at))
        })
    }

    /// The user said no to one of these places, or to one inside it, a moment ago.
    fn refused(&self, plugin: &str, places: &[Place]) -> bool {
        let mut no = self.no.lock();
        no.retain(|n| n.2.elapsed() < NO_FOR);
        let said = |p: &Place| no.iter().any(|n| n.0 == plugin && within(&n.1, &p.real));
        places.iter().any(said)
    }

    /// They said no to something that these places are inside of: that is asked about again.
    fn inside_refused(&self, plugin: &str, places: &[Place]) -> bool {
        let no = self.no.lock();
        let said = |p: &Place| no.iter().any(|n| n.0 == plugin && within(&p.real, &n.1));
        places.iter().any(said)
    }

    /// More was read without asking; whether that is too much now, and how many items it is.
    fn spend(&self, plugin: &str, items: i64, seconds: f64) -> (bool, i64) {
        let mut spent = self.spent.lock();
        let s = spent.entry(plugin.to_owned()).or_default();
        s.0 += items;
        s.1 += seconds;
        let over = s.0 >= self.free_items.load(Ordering::Relaxed) || s.1 >= FREE_SECONDS;
        (over, s.0)
    }

    /// A scan nobody was asked about begins: what it reads counts, however short it is open.
    fn begins(&self, plugin: &str, scan: Arc<ScanHandle>) {
        let least = self.free_items.load(Ordering::Relaxed) / 600;
        self.spend(plugin, least, 0.0);
        let one = Unasked {
            plugin: plugin.to_owned(),
            scan,
            items: 0,
            seconds: 0.0,
        };
        self.unasked.lock().insert(one.scan.id.clone(), one);
    }

    /// Adds what it has read since the last time; `over`: it reads no more (closed, or at its end).
    pub fn count(&self, scan: &str, over: bool) {
        let mut all = self.unasked.lock();
        let Some(one) = all.get_mut(scan) else {
            return;
        };
        let now = one.scan.progress();
        let plugin = one.plugin.clone();
        let more = (now.items - one.items, now.elapsed_s - one.seconds);
        (one.items, one.seconds) = (now.items, now.elapsed_s);
        if over {
            all.remove(scan);
        }
        drop(all);
        self.spend(&plugin, more.0, more.1);
    }

    /// Whether the plugin has read as much as it may without asking.
    fn is_over(&self, plugin: &str) -> bool {
        let of = |(id, u): (&String, &Unasked)| (u.plugin == plugin).then(|| id.clone());
        let open: Vec<String> = self.unasked.lock().iter().filter_map(of).collect();
        for id in open {
            self.count(&id, false);
        }
        self.spend(plugin, 0, 0.0).0
    }

    /// Only a "yes" lets it read on without asking: after a "no" it stays at its limit, or every
    /// "no" would give it as much again. `print`: of the files that asked.
    fn answered(
        &self,
        plugin: &Installed,
        print: &str,
        places: &[Place],
        allow: bool,
        remember: bool,
    ) {
        let all = places.iter().map(|p| p.real.clone());
        if !allow {
            let now = Instant::now();
            self.spend(&plugin.id, 0, FREE_SECONDS);
            let mut no = self.no.lock();
            no.extend(all.map(|at| (plugin.id.clone(), at, now)));
        } else {
            self.spent.lock().remove(&plugin.id);
            self.no.lock().retain(|n| n.0 != plugin.id);
            if remember {
                let mut free = self.free.lock();
                let all = places.iter().map(|p| (p.real.clone(), p.drive()));
                free.extend(all.map(|(at, on)| (plugin.id.clone(), print.to_owned(), at, on)));
            }
        }
    }

    /// Whether one more scan of the plugin's may have a tab.
    pub fn room(&self, server: &Server, plugin: &str) -> bool {
        let mut tabs = self.tabs.lock();
        let Some(mine) = tabs.get_mut(plugin) else {
            return true;
        };
        mine.retain(|id| server.scans.lookup(id).is_some());
        mine.len() < TABS
    }

    pub fn tab(&self, plugin: &str, scan: &str) {
        let mut tabs = self.tabs.lock();
        let mine = tabs.entry(plugin.to_owned()).or_default();
        if !mine.iter().any(|id| id == scan) {
            mine.push(scan.to_owned());
        }
    }

    /// What was allowed for good ends with the plugin's permission, or when it is another version.
    pub fn recheck(&self, server: &Server) {
        self.free.lock().retain(|(id, print, ..)| {
            let p = server.plugins.get(id).filter(|_| server.plugins.on());
            p.is_some_and(|p| {
                p.works()
                    && server.plugin_host.runs(&p) == *print
                    && api::allows(&p, Permission::ScanStart)
            })
        });
    }
}

/// How the user answered about a scan that had been begun.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Asking,
    No,
}

/// A place to scan, and what is known of it.
struct Place {
    path: String,
    /// where that really is, links followed
    real: PathBuf,
    kind: Kind,
    volume: Option<volume::VolumeInfo>,
    last: Option<PluginScanLast>,
}

impl Place {
    fn look(path: String) -> Result<Place, CallError> {
        let real = crate::tools::real_path(&path)?;
        let vol = volume::volume_for(&real).ok();
        let home = sk_core::paths::home_dir();
        let kind = match &vol {
            Some(v) if v.is_remote || v.place.away() => Kind::Network,
            Some(v) if volume::is_volume_root(&real, v) && v.is_removable => Kind::Removable,
            Some(v) if volume::is_volume_root(&real, v) => Kind::Volume,
            _ if within(&home, &real) => Kind::Home,
            _ => Kind::Folder,
        };
        let last = [path.as_str(), &real.to_string_lossy()];
        let last = last.iter().find_map(|p| crate::scans::last_scan(&[p]));
        let last = last.map(|h| {
            let n = |k: &str| h.stats.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            PluginScanLast {
                at: h.created_at as i64,
                items: (h.node_count as i64 - 1).max(0),
                bytes: n("bytes_alloc") as i64,
                seconds: n("elapsed_s"),
            }
        });
        Ok(Place {
            path,
            real,
            kind,
            volume: vol,
            last,
        })
    }

    /// The drive it is on.
    fn drive(&self) -> String {
        let v = self.volume.as_ref();
        v.map_or_else(String::new, |v| v.mount_point.clone())
    }

    fn large(&self) -> bool {
        let known = self.last.as_ref();
        self.kind != Kind::Folder
            || known.is_some_and(|l| l.items >= MANY_ITEMS || l.bytes >= MANY_BYTES)
    }

    /// For the question: where it really is, not how the plugin wrote it. (Names on the disk can
    /// hide what they are.)
    fn shown(&self) -> PluginScanPlace {
        let whole = matches!(self.kind, Kind::Volume | Kind::Removable);
        let vol = self.volume.as_ref().filter(|_| whole);
        PluginScanPlace {
            path: cut(&self.real),
            given: if same_place(&self.path, &self.real) {
                String::new()
            } else {
                cut(Path::new(&self.path))
            },
            kind: self.kind,
            label: vol.map_or_else(String::new, |v| visible(&v.label)),
            total: vol.map(|v| v.total),
            used: vol.map(volume::VolumeInfo::used),
            place: self
                .volume
                .as_ref()
                .map_or_else(Default::default, |v| v.place),
            service: visible(self.volume.as_ref().map_or("", |v| &v.service)),
            server: visible(self.volume.as_ref().map_or("", |v| &v.remote_path)),
            last: self.last.clone(),
        }
    }
}

/// A path for people: what nobody sees in it written out, and not longer than they read.
pub fn cut(path: &Path) -> String {
    const MOST: usize = 260;
    let text: Vec<char> = visible(&path.to_string_lossy()).chars().collect();
    if text.len() <= MOST {
        return text.into_iter().collect();
    }
    let (a, b) = text.split_at(MOST / 2);
    let b = &b[b.len() - MOST / 2..];
    format!(
        "{} … {}",
        a.iter().collect::<String>(),
        b.iter().collect::<String>()
    )
}

fn same_place(given: &str, real: &Path) -> bool {
    let bare = |p: &str| {
        p.trim_end_matches(['/', '\\'])
            .replace('/', "\\")
            .to_lowercase()
    };
    bare(given) == bare(&real.to_string_lossy())
}

/// Two ways to write one path.
pub fn same_name(a: &str, b: &str) -> bool {
    let (a, b) = (Path::new(a), Path::new(b));
    within(a, b) && within(b, a)
}

/// `a` is `b`, or somewhere in it, as the system compares names.
pub fn within(a: &Path, b: &Path) -> bool {
    let key = |p: &Path| {
        let norm = sk_store::names::normpath(p.to_string_lossy().as_bytes());
        let mut k = String::from_utf8_lossy(&sk_store::names::normcase(&norm)).into_owned();
        if !k.ends_with(std::path::MAIN_SEPARATOR) {
            k.push(std::path::MAIN_SEPARATOR);
        }
        k
    };
    key(a).starts_with(&key(b))
}

/// A scan that is open and has all of these folders in it, read to its end.
fn already(server: &Server, places: &[Place]) -> Option<(String, Option<String>)> {
    server.scans.list().into_iter().rev().find_map(|h| {
        if h.source != ScanSource::Scan || h.running() || h.progress().state != ScanState::Done {
            return None;
        }
        let roots = h.root_os_paths();
        let nodes = h.store.read();
        let there = |p: &Place| {
            roots
                .iter()
                .any(|r| within(&p.real, r) || within(Path::new(&p.path), r))
                && [Path::new(&p.path), p.real.as_path()]
                    .iter()
                    .any(|at| nodes.find_shown(at).is_some_and(|n| nodes.is_dir(n)))
        };
        let all = places.iter().all(there);
        let when = h.progress().finished_at.map(|t| t.to_rfc3339());
        all.then(|| (h.id.clone(), when))
    })
}

/// The user said no to this. (Which scans there are is for those who may read them.)
pub fn declined<T>(p: &Installed, places: &str) -> Result<T, CallError> {
    let instead = match api::allows(p, Permission::ScanRead) {
        true => " `list_scans` has the scans that are open.",
        false => "",
    };
    error(
        "DECLINED",
        format!(
            "The user was asked and does not want {places} scanned now. Don't ask for it again \
             unless they bring it up.{instead}"
        ),
    )
}

/// All that a plugin learns of a scan when it may start scans but not read them: whether what it asked
/// for is being scanned or has been, and since when. A scan that is open can be of other places as
/// well, and how large something is, where a snapshot of it lies or what went wrong in it is for those
/// who may read. (A list of what is told, not of what isn't: a new field stays out by itself.)
fn begun_only(mut of: Value, places: &[String]) -> Value {
    let mut out = json!({ "roots": places });
    for told in ["scan_id", "state", "finished_at", "note"] {
        if !of[told].is_null() {
            out[told] = of[told].take();
        }
    }
    out
}

fn names(places: &[Place]) -> String {
    let all: Vec<&str> = places.iter().map(|p| p.path.as_str()).collect();
    all.join(", ")
}

/// The tab of a scan that nobody looked at goes with it.
pub fn untab(server: &Server, plugin: &str, scan: &str) {
    let e = PluginAskEvent {
        view: String::new(),
        plugin: plugin.to_owned(),
        request: 0,
        what: PluginAskWhat::Untab,
        name: String::new(),
        scan_id: scan.to_owned(),
        path: String::new(),
        scan: None,
        stage: None,
        show: None,
        hover: None,
        front: false,
    };
    server.broadcast::<sk_protocol::methods::PluginAsk>(&e, None);
}

/// Asks the user; `Err` with `DECLINED` when they don't want it, or nobody answers. `begun`: the
/// scan that stands still meanwhile, and its items.
async fn allow(
    server: &Arc<Server>,
    view: &View,
    p: &Installed,
    places: &[Place],
    begun: Option<(&str, i64)>,
) -> Result<(), CallError> {
    let said = &server.plugin_host.said;
    let ask = PluginScanAsk {
        places: places.iter().map(Place::shown).collect(),
        items: begun.map(|b| b.1),
        together: said.spend(&view.plugin, 0, 0.0).1,
        quiet: server.plugin_host.lately.quiet(&view.plugin),
    };
    // the user may also go on with it, or stop it, in its tab
    let meanwhile = || {
        let h = server.scans.lookup(begun?.0);
        match h {
            None => Some(Meanwhile::No),
            // what had been asked of the disk already was the rest of it: nobody decided anything
            Some(h) if !h.running() => Some(Meanwhile::Moot),
            Some(h) => (!h.progress().paused).then_some(Meanwhile::Yes),
        }
    };
    let need = Permission::ScanStart;
    let fill = |e: &mut PluginAskEvent| e.scan = Some(ask);
    let answer = asking::may(server, view, need, PluginAskWhat::Scan, fill, meanwhile).await?;
    let (allow, remember) = match answer {
        asking::Said::Moot => return Ok(()),
        asking::Said::Nobody => return declined(p, &names(places)),
        asking::Said::No => (false, false),
        asking::Said::Yes { remember } => (true, remember),
    };
    said.answered(p, &view.fingerprint, places, allow, remember);
    if !allow {
        return declined(p, &names(places));
    }
    Ok(())
}

/// The tool `scan`, for a plugin.
pub async fn scan(server: &Arc<Server>, view: &Arc<View>, p: &Installed, a: Value) -> CallResult {
    let (paths, wait) = crate::tools::scan_places(&a)?;
    if paths.len() > PLACES {
        return error(
            "BAD_REQUEST",
            format!("at most {PLACES} places in one scan"),
        );
    }
    let look = move || {
        paths
            .into_iter()
            .map(Place::look)
            .collect::<Result<Vec<_>, _>>()
    };
    let places = crate::compute::blocking(look).await??;
    let said = &server.plugin_host.said;
    let status = |id: String| {
        view.toolbox
            .run("scan_status".into(), json!({ "scan_id": id }))
    };
    let own: Vec<String> = places.iter().map(|p| p.path.clone()).collect();
    // (as it is when it is answered: the user may take a permission back meanwhile)
    let told = |out: Value| {
        let now = server.plugins.get(&p.id);
        let reads = |p: &Installed| api::allows(p, Permission::ScanRead);
        match reads(p) && now.is_some_and(|p| reads(&p)) {
            true => out,
            false => begun_only(out, &own),
        }
    };

    let (s, all) = (server.clone(), places);
    let (places, open) = crate::compute::blocking(move || {
        let open = already(&s, &all);
        (all, open)
    })
    .await?;
    if let Some((id, when)) = open {
        let mut out = status(id.clone()).await?;
        out["finished_at"] = json!(when);
        out["note"] = json!(
            "This place was scanned before (finished_at) and that scan is still open: it is used, \
             nothing was read again. It is the user's, not yours to close. If it has to be newer, \
             they can scan it again in the app."
        );
        return Ok(told(out));
    }
    if said.refused(&view.plugin, &places) {
        return declined(p, &names(&places));
    }
    if !said.room(server, &view.plugin) {
        return error(
            "BUSY",
            format!(
                "{TABS} scans of this plugin are open in tabs: the user has to close one first"
            ),
        );
    }
    let free = said.is_free(&view.plugin, &places);
    let over = said.is_over(&view.plugin);
    let large = |at: &Place| at.large() || (over && at.last.is_none());
    let large = places.iter().any(large) || said.inside_refused(&view.plugin, &places);
    let asked = large && !free;
    let mut places = places;
    if asked {
        let lately = &server.plugin_host.lately;
        if lately.shut(&view.plugin, Permission::ScanStart) {
            return asking::not_now("They can start this scan themselves in the app.");
        }
        allow(server, view, p, &places, None).await?;
        // still where it was when the user read it?
        let again = move || {
            let same = |p: &Place| crate::tools::real_path(&p.path).is_ok_and(|r| r == p.real);
            (places.iter().all(same), places)
        };
        let (same, all) = crate::compute::blocking(again).await?;
        places = all;
        if !same {
            return error("FAILED", "the folder leads somewhere else now");
        }
    }
    // from here to its end, also when the page doesn't wait any more: a scan always has its tab,
    // and one that nobody was asked about its limit
    let (s, v, p2) = (server.clone(), view.clone(), p.clone());
    let mut begin = a;
    begin["wait_seconds"] = json!(0);
    let begun = server.rt.spawn(async move {
        let out = v.toolbox.run("scan".into(), begin).await?;
        let id = out["scan_id"].as_str().unwrap_or_default().to_owned();
        // (the same scan may have been running already: the user's, or an earlier call's)
        if v.toolbox.show(&id, asked || free) {
            s.plugin_host.said.tab(&v.plugin, &id);
            api::ask(&s, &v, PluginAskWhat::Tab, |e| {
                e.scan_id = id.clone();
                e.name = s.plugin_host.name_of(&v.plugin, &v.manifest);
                e.front = asked;
            });
            if asked {
                v.toolbox.taken(&id); // the user's from now on
            } else if !free && let Some(h) = s.scans.lookup(&id) {
                s.plugin_host.said.begins(&v.plugin, h);
                s.rt.clone().spawn(guard(s, v, p2, id, places));
            }
        }
        Ok::<_, crate::rpc::RpcError>(out)
    });
    let first = begun
        .await
        .map_err(|e| crate::rpc::RpcError::internal(e.to_string()))??;
    let id = first["scan_id"].as_str().unwrap_or_default().to_owned();
    let until = Instant::now() + wait;
    let running = loop {
        match view.verdict(&id) {
            Some(Verdict::No) => return declined(p, first["roots"][0].as_str().unwrap_or("this")),
            // (the time it stands still for the question doesn't count)
            Some(Verdict::Asking) => {}
            None => {
                let running = server.scans.lookup(&id).is_some_and(|h| h.running());
                if !running || Instant::now() >= until {
                    break running;
                }
            }
        }
        tokio::time::sleep(LOOK_EVERY).await;
    };
    let mut out = status(id).await?;
    let note = first["note"].as_str().unwrap_or("");
    let note = if running {
        note
    } else {
        note.trim_end_matches(STILL_SCANNING).trim_end()
    };
    if !note.is_empty() {
        out["note"] = json!(note);
    }
    Ok(told(out))
}

/// Stays with a scan that nobody was asked about, until it is over or the user was asked.
async fn guard(server: Arc<Server>, view: Arc<View>, p: Installed, id: String, places: Vec<Place>) {
    let said = &server.plugin_host.said;
    loop {
        tokio::time::sleep(LOOK_EVERY).await;
        let running = server.scans.lookup(&id).filter(|h| h.running());
        said.count(&id, running.is_none());
        let Some(h) = running else {
            return; // closed or at its end; all it read is counted
        };
        let now = h.progress();
        if !asking::still(&server, &view, Permission::ScanStart) {
            return view.toolbox.drop_scan(&id).await;
        }
        if !said.is_over(&p.id) {
            continue;
        }
        view.verdicts.lock().insert(id.clone(), Verdict::Asking);
        let _ = server.scans.pause(&server, &id);
        let answer = loop {
            let begun = Some((id.as_str(), now.items));
            match allow(&server, &view, &p, &places, begun).await {
                // the user is just being asked something else
                Err(e) if e.code == "BUSY" => tokio::time::sleep(Duration::from_secs(1)).await,
                r => break r,
            }
        };
        let still = server.scans.lookup(&id).is_some_and(|h| h.running());
        said.count(&id, !still || answer.is_ok());
        if answer.is_ok() && !still {
            // it had read all there is while the question was up
            view.verdicts.lock().remove(&id);
        } else if answer.is_ok() {
            view.verdicts.lock().remove(&id);
            view.toolbox.taken(&id);
            let _ = server.scans.resume(&server, &id);
            api::ask(&server, &view, PluginAskWhat::Tab, |e| {
                e.scan_id = id;
                e.name = server.plugin_host.name_of(&view.plugin, &view.manifest);
                e.front = true;
            });
        } else {
            view.verdicts.lock().insert(id.clone(), Verdict::No);
            view.toolbox.drop_scan(&id).await;
        }
        return;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_place_is() {
        let home = sk_core::paths::home_dir();
        let root = home.ancestors().last().unwrap().to_owned();
        let kind = |at: &Path| Place::look(at.to_string_lossy().into_owned()).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(kind(&home).kind, Kind::Home);
        assert_eq!(kind(home.parent().unwrap()).kind, Kind::Home);
        let small = kind(tmp.path());
        assert_eq!((small.kind, small.large()), (Kind::Folder, false));
        let drive = kind(&root);
        assert!(drive.large() && drive.kind != Kind::Folder);
        // by where it leads, not by what it is called
        let link = tmp.path().join("small");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&home, &link).unwrap();
        #[cfg(windows)]
        std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([&link, &home])
            .output()
            .unwrap();
        assert_eq!(kind(&link).kind, Kind::Home, "{link:?}");
    }

    #[test]
    fn places_in_places() {
        let within = |a: &str, b: &str| within(Path::new(a), Path::new(b));
        #[cfg(windows)]
        {
            assert!(
                within(r"C:\a\b", r"c:\A") && within(r"C:\a", r"C:\") && within(r"C:\", r"C:\")
            );
            assert!(
                !within(r"C:\ab", r"C:\a") && !within(r"C:\", r"C:\a") && !within(r"D:\", r"C:\")
            );
            assert!(within(r"C:/a/../b/c", r"C:\b"));
        }
        #[cfg(unix)]
        {
            assert!(within("/a/b", "/a") && within("/a", "/") && within("/", "/"));
            assert!(!within("/ab", "/a") && !within("/", "/a"));
        }
    }
}
