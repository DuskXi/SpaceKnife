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
use tokio::sync::oneshot;

use super::api::{self, CallError, CallResult, error};
use super::{Answer, View};
use crate::app::Server;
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
/// After a "no" the same place isn't asked about again for a while.
const NO_FOR: Duration = Duration::from_secs(300);
const LOOK_EVERY: Duration = Duration::from_millis(200);

/// What the user said about the plugins' scans, for as long as the program runs.
pub struct Said {
    /// [`FREE_ITEMS`]; the tests set another
    pub free_items: AtomicI64,
    /// places a plugin needn't ask about: with the fingerprint of the files that asked
    free: Mutex<Vec<(String, String, PathBuf)>>,
    no: Mutex<Vec<(String, PathBuf, Instant)>>,
    /// the scans in tabs, by plugin
    tabs: Mutex<HashMap<String, Vec<String>>>,
    spent: Mutex<HashMap<String, (i64, f64)>>,
}

impl Default for Said {
    fn default() -> Said {
        Said {
            free_items: AtomicI64::new(FREE_ITEMS),
            free: Mutex::default(),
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
            free.iter()
                .any(|(who, _, at)| who == plugin && within(&p.real, at))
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

    fn lately_no(&self, plugin: &str) -> bool {
        let no = self.no.lock();
        no.iter().any(|n| n.0 == plugin && n.2.elapsed() < NO_FOR)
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

    /// Only a "yes" lets it read on without asking: after a "no" it stays at its limit, or every
    /// "no" would give it as much again.
    fn answered(&self, plugin: &Installed, places: &[Place], allow: bool, remember: bool) {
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
                let print = &plugin.record.fingerprint;
                let mut free = self.free.lock();
                free.extend(all.map(|at| (plugin.id.clone(), print.clone(), at)));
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
        self.free.lock().retain(|(id, print, _)| {
            let p = server.plugins.get(id).filter(|_| server.plugins.on());
            p.is_some_and(|p| {
                p.works()
                    && p.record.fingerprint == *print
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
        let last = crate::scans::last_scan(std::slice::from_ref(&path)).map(|h| {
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

    fn large(&self) -> bool {
        let known = self.last.as_ref();
        self.kind != Kind::Folder
            || known.is_some_and(|l| l.items >= MANY_ITEMS || l.bytes >= MANY_BYTES)
    }

    /// For the question: names on the disk can hide what they are.
    fn shown(&self) -> PluginScanPlace {
        let whole = matches!(self.kind, Kind::Volume | Kind::Removable);
        let vol = self.volume.as_ref().filter(|_| whole);
        PluginScanPlace {
            path: visible(&self.path),
            kind: self.kind,
            label: vol.map_or_else(String::new, |v| visible(&v.label)),
            total: vol.map(|v| v.total),
            used: vol.map(volume::VolumeInfo::used),
            last: self.last.clone(),
        }
    }
}

/// `a` is `b`, or somewhere in it, as the system compares names.
fn within(a: &Path, b: &Path) -> bool {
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
        front: false,
    };
    server.broadcast::<sk_protocol::methods::PluginAsk>(&e, None);
}

/// The question goes when nobody waits for its answer any more.
struct Question<'a> {
    server: &'a Server,
    view: &'a View,
    request: u64,
}

impl Drop for Question<'_> {
    fn drop(&mut self) {
        if self.view.answers.lock().remove(&self.request).is_some() {
            let id = self.request;
            api::ask(self.server, self.view, PluginAskWhat::Gone, |e| {
                e.request = id
            });
        }
    }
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
    let (tx, mut rx) = oneshot::channel();
    let request = {
        let mut answers = view.answers.lock();
        if !answers.is_empty() {
            return error("BUSY", "the user is still being asked something else");
        }
        let request = api::ask(server, view, PluginAskWhat::Scan, |e| {
            e.scan = Some(PluginScanAsk {
                places: places.iter().map(Place::shown).collect(),
                items: begun.map(|b| b.1),
                together: said.spend(&view.plugin, 0, 0.0).1,
                quiet: said.lately_no(&view.plugin),
            });
        });
        answers.insert(request, tx);
        request
    };
    let _question = Question {
        server,
        view,
        request,
    };
    let until = tokio::time::Instant::now() + api::ANSWER_WAIT;
    let (allow, remember) = loop {
        tokio::select! {
            a = &mut rx => match a {
                Ok(Answer::Scan { allow, remember }) => break (allow, remember),
                // the page is gone: nobody said anything
                _ => return declined(p, &names(places)),
            },
            () = tokio::time::sleep_until(until) => break (false, false),
            () = tokio::time::sleep(LOOK_EVERY) => {
                if !may_scan(server, view) {
                    return declined(p, &names(places));
                }
                // the user may also have gone on with it, or stopped it, in its tab
                let Some((id, _)) = begun else { continue };
                match server.scans.lookup(id).filter(|h| h.running()) {
                    None => break (false, false),
                    Some(h) if !h.progress().paused => break (true, false),
                    Some(_) => {}
                }
            }
        }
    };
    said.answered(p, places, allow, remember);
    if !allow {
        return declined(p, &names(places));
    }
    Ok(())
}

fn may_scan(server: &Server, view: &View) -> bool {
    !view.ended.load(Ordering::Acquire)
        && api::plugin_of(server, view).is_ok_and(|p| api::allows(&p, Permission::ScanStart))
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
        return Ok(out);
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
    let over = said.spend(&view.plugin, 0, 0.0).0;
    let large = |at: &Place| at.large() || (over && at.last.is_none());
    let large = places.iter().any(large) || said.inside_refused(&view.plugin, &places);
    let asked = large && !free;
    let mut places = places;
    if asked {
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
                e.front = asked;
            });
            if asked {
                v.toolbox.taken(&id); // the user's from now on
            } else if !free {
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
    Ok(out)
}

/// Stays with a scan that nobody was asked about, until it is over or the user was asked.
async fn guard(server: Arc<Server>, view: Arc<View>, p: Installed, id: String, places: Vec<Place>) {
    let said = &server.plugin_host.said;
    let mut last = (0, 0.0);
    loop {
        tokio::time::sleep(LOOK_EVERY).await;
        let Some(h) = server.scans.lookup(&id) else {
            return;
        };
        let (now, running) = (h.progress(), h.running());
        let (over, _) = said.spend(&p.id, now.items - last.0, now.elapsed_s - last.1);
        last = (now.items, now.elapsed_s);
        if !running {
            return;
        }
        if !may_scan(&server, &view) {
            return view.toolbox.drop_scan(&id).await;
        }
        if !over {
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
        if answer.is_ok() {
            view.verdicts.lock().remove(&id);
            view.toolbox.taken(&id);
            let _ = server.scans.resume(&server, &id);
            api::ask(&server, &view, PluginAskWhat::Tab, |e| {
                e.scan_id = id;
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
