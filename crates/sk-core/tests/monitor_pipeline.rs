//! The change pipeline against real folders (port of backend/tests/test_monitor_pipeline.py,
//! without the server around it).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(windows)]
use sk_core::monitor::pipeline::{ASK_FILES, ASK_SHARE, MonitorHandle, UsnRead};
use sk_core::monitor::pipeline::{MonitorHooks, MonitorOptions, ScanMonitor, UsnSource};
#[cfg(windows)]
use sk_core::monitor::win::RdcwWatcher;
use sk_core::monitor::{Change, ChangeKind, Sink, WatchState, WatchStatus, Watcher};
use sk_core::scan::{ScanOptions, Scanner};
#[cfg(any(windows, target_os = "linux"))]
use sk_protocol::scan::MonitorState;
use sk_store::testing::{build_disk_tree, check_invariants, facts};
#[cfg(windows)]
use sk_store::testing::{dirs_and_files, named_batch};
use sk_store::{Flags, NodeId, Store};
#[cfg(windows)]
use sk_store::{Kind, mutate, mutate::COMPACT_MIN};

fn scanned(roots: &[&Path]) -> Scanner {
    let roots: Vec<String> = roots
        .iter()
        .map(|r| r.to_string_lossy().into_owned())
        .collect();
    let s = Scanner::new(&roots, ScanOptions::default()).unwrap();
    s.run(None, Duration::from_millis(250));
    s
}

fn monitor(s: &Scanner, watch: bool, usn: Option<Arc<dyn UsnSource>>) -> ScanMonitor {
    let mut m = ScanMonitor::new(
        s.store().clone(),
        s.roots(),
        s.root_options(),
        MonitorOptions {
            watch,
            coalesce: Duration::from_millis(50),
            poll_interval: 0.2,
            usn,
            ..Default::default()
        },
    );
    m.start();
    m
}

/// The tree equals a fresh scan of the same roots.
fn same_as_disk(store: &Store, roots: &[&Path]) -> bool {
    let fresh = scanned(roots);
    let a = facts(&store.read());
    let b = facts(&fresh.store().read());
    a == b
}

#[derive(Default)]
struct Recorder {
    flashes: Arc<Mutex<Vec<HashMap<NodeId, i64>>>>,
    messages: Arc<Mutex<Vec<String>>>,
}

impl MonitorHooks for Recorder {
    fn applied(&mut self, f: &HashMap<NodeId, i64>) {
        self.flashes.lock().unwrap().push(f.clone());
    }
    fn message(&mut self, text: String) {
        self.messages.lock().unwrap().push(text);
    }
}

/// Steps the monitor (on this thread) until `cond` holds.
fn until(mon: &mut ScanMonitor, hooks: &mut dyn MonitorHooks, secs: u64, cond: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    loop {
        std::thread::sleep(Duration::from_millis(100));
        mon.step(hooks);
        if cond() {
            return;
        }
        assert!(
            Instant::now() < end,
            "the tree did not catch up: {:?}",
            mon.status()
        );
    }
}

fn tree(tmp: &Path) -> PathBuf {
    let root = tmp.join("root");
    std::fs::create_dir_all(&root).unwrap();
    build_disk_tree(&root).unwrap();
    root
}

fn deepest_dir(root: &Path) -> PathBuf {
    let mut best = root.to_path_buf();
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        if d.components().count() > best.components().count() {
            best = d.clone();
        }
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            if e.file_type().unwrap().is_dir() {
                stack.push(e.path());
            }
        }
    }
    best
}

#[test]
fn changes_reach_the_tree() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, true, None);
    let mut hooks = Recorder::default();
    mon.step(&mut hooks); // feed the folders to per-folder watchers
    std::thread::sleep(Duration::from_millis(300)); // polling baselines (where polling is used)
    let deep = deepest_dir(&root);
    std::fs::write(deep.join("new.bin"), vec![b'n'; 9000]).unwrap();
    std::fs::write(root.join("a/one.bin"), vec![b'g'; 101_000]).unwrap(); // bigger
    std::fs::remove_file(root.join("c.txt")).unwrap();
    std::fs::create_dir_all(root.join("fresh/inner")).unwrap();
    std::fs::write(root.join("fresh/inner/x.dat"), vec![b'x'; 4321]).unwrap();
    std::fs::rename(root.join("b"), root.join("renamed")).unwrap();
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    check_invariants(&s.store().read()).unwrap();
    let st = mon.status();
    assert!(st.changes > 0 && st.events > 0, "{st:?}");
    assert!(sk_store::mutate::gone_count(&s.store().read()) > 0);
    assert!(!hooks.flashes.lock().unwrap().is_empty());
    mon.stop();
}

/// A file written into a folder after the scan listed it, before its watch was placed, raised no
/// event: the check made when the watch is placed lists that folder again (Windows: the recursive
/// watch already runs and sees the write).
#[test]
fn a_change_before_a_folder_is_watched_reaches_the_tree() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, true, None); // the root is watched; no folder handed over yet
    std::fs::write(deepest_dir(&root).join("late.bin"), vec![b'l'; 500_000]).unwrap();
    let mut hooks = Recorder::default();
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    check_invariants(&s.store().read()).unwrap();
}

/// A per-folder watcher that records what it is handed (named "poll": the pipeline feeds it).
#[derive(Clone, Default)]
struct Handed(Arc<Mutex<Vec<HandedDir>>>);

/// A folder handed to the watcher, with the mtime the scan recorded.
type HandedDir = (PathBuf, Option<u32>);

impl Handed {
    fn has(&self, p: &Path) -> bool {
        self.0.lock().unwrap().iter().any(|(q, _)| q == p)
    }
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

impl Watcher for Handed {
    fn name(&self) -> &'static str {
        "poll"
    }
    fn start(&self, _sink: Sink) -> std::io::Result<()> {
        Ok(())
    }
    fn add_dirs(&self, dirs: Vec<PathBuf>, mtimes: Option<Vec<u32>>, _since_ns: i64) {
        let mut g = self.0.lock().unwrap();
        for (i, d) in dirs.into_iter().enumerate() {
            g.push((d, mtimes.as_ref().map(|m| m[i])));
        }
    }
    fn stop(&self) {}
    fn status(&self) -> WatchStatus {
        WatchStatus::new(WatchState::Degraded, "")
    }
}

fn recorded(s: &Scanner) -> (ScanMonitor, Handed) {
    let handed = Handed::default();
    let mut m = ScanMonitor::new(
        s.store().clone(),
        s.roots(),
        s.root_options(),
        MonitorOptions {
            coalesce: Duration::from_millis(50),
            ..Default::default()
        },
    );
    let h = handed.clone();
    m.start_with(&mut move |_| Box::new(h.clone()));
    (m, handed)
}

fn node(s: &Scanner, p: &Path) -> NodeId {
    s.store().read().find_path(p).unwrap()
}

/// A folder the scan could not list has nothing in the tree to keep up to date: it is not handed
/// to the watcher, and a change inside it does not open it; a rescan that lists it clears the
/// flag and hands it over.
#[test]
fn folders_the_scan_could_not_list_are_neither_watched_nor_polled() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let inner = root.join("b").join("inner");
    let locked = node(&s, &inner);
    s.store().write().mark(locked, Flags::ACCESS_DENIED); // as a listing that failed marks it
    let (mut mon, handed) = recorded(&s);
    let mut hooks = Recorder::default();
    mon.step(&mut hooks);
    assert!(mon.fed() && handed.has(&root.join("b")) && handed.has(&root));
    assert!(!handed.has(&inner));
    let dirs = handed.len();
    if cfg!(windows) {
        assert!(handed.0.lock().unwrap().iter().all(|(_, m)| m.is_none())); // no mtimes on Windows
    } else {
        assert!(handed.0.lock().unwrap().iter().all(|(_, m)| m.is_some()));
    }
    // a change inside it, as a recursive watcher reports one, does not open it
    std::fs::write(inner.join("new.txt"), b"n").unwrap();
    mon.handle().push(vec![
        Change::new(ChangeKind::Created, inner.join("new.txt"), Some(false)),
        Change::new(ChangeKind::Dir, inner.clone(), Some(true)),
    ]);
    mon.step(&mut hooks);
    assert!(s.store().read().find_path(&inner.join("new.txt")).is_none());
    assert_eq!(mon.status().changes, 0);
    // its parent's own changes are applied
    std::fs::write(root.join("b").join("sibling.txt"), b"s").unwrap();
    mon.handle().push(vec![Change::new(
        ChangeKind::Created,
        root.join("b").join("sibling.txt"),
        Some(false),
    )]);
    mon.step(&mut hooks);
    assert!(
        s.store()
            .read()
            .find_path(&root.join("b").join("sibling.txt"))
            .is_some()
    );
    // a rescan of it lists it (readable now): no longer marked, and watched from then on
    mon.handle().rescan(&inner);
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    assert!(handed.has(&inner));
    assert!(handed.len() > dirs);
    let n = node(&s, &inner);
    assert!(!s.store().read().flags(n).intersects(Flags::ACCESS_DENIED));
}

/// A folder is in the tree before the scan lists it (PENDING), and may then turn out unreadable:
/// it reaches the watcher only once listed.
#[test]
fn a_folder_is_handed_over_once_the_scan_has_listed_it() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let (inner, sub) = (root.join("b").join("inner"), root.join("a").join("sub"));
    let ids = [node(&s, &inner), node(&s, &sub)];
    {
        let mut w = s.store().write();
        for &i in &ids {
            w.mark(i, Flags::PENDING); // not listed yet, as in the middle of the scan
        }
    }
    let (mut mon, handed) = recorded(&s);
    let mut hooks = Recorder::default();
    mon.step(&mut hooks);
    assert!(handed.has(&root.join("b")));
    assert!(!handed.has(&inner) && !handed.has(&sub));
    assert!(mon.fed()); // a stopped scan's queue may wait
    {
        let mut w = s.store().write();
        w.clear(ids[0], Flags::PENDING);
        w.mark(ids[0], Flags::ACCESS_DENIED); // the scan could not list it after all
        w.clear(ids[1], Flags::PENDING); // listed
    }
    assert!(!mon.fed());
    mon.step(&mut hooks);
    assert!(handed.has(&sub) && !handed.has(&inner));
    assert!(mon.fed());
}

/// Running as soon as the root is watched, as on every platform: right after the scan, with its
/// folders still waiting for their watches. A write in that moment is not lost.
#[cfg(target_os = "linux")]
#[test]
fn the_status_is_running_while_folders_wait_for_their_watches() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("root");
    std::fs::create_dir_all(&root).unwrap();
    let facts = build_disk_tree(&root).unwrap();
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, true, None);
    let st = mon.status();
    assert_eq!(
        (st.state, st.watcher.as_str(), st.watched_dirs),
        (MonitorState::Running, "inotify", 1)
    );
    std::fs::write(deepest_dir(&root).join("late.bin"), vec![b'l'; 500_000]).unwrap(); // before its watch
    let mut hooks = Recorder::default();
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    let want = facts.dirs as i64 + 1;
    let end = Instant::now() + Duration::from_secs(10);
    while mon.status().watched_dirs != want {
        assert!(Instant::now() < end, "{:?}", mon.status());
        std::thread::sleep(Duration::from_millis(50));
        mon.step(&mut hooks);
    }
    assert_eq!(mon.status().state, MonitorState::Running);
}

/// A plain user's scan meets folders it cannot read: inotify cannot watch them either (EACCES),
/// and they used to be polled (「部分轮询」). Nothing below them is in the tree, so the monitor is
/// running with no folder polled; made readable and rescanned, the folder is watched like the rest.
#[cfg(target_os = "linux")]
#[test]
fn a_plain_users_scan_with_unreadable_folders_is_fully_watched() {
    use std::os::unix::fs::PermissionsExt;
    // SAFETY: plain syscall
    if unsafe { libc::geteuid() } == 0 {
        eprintln!("skipped: the superuser reads every folder");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("root");
    std::fs::create_dir_all(&root).unwrap();
    let facts = build_disk_tree(&root).unwrap();
    let locked = root.join("locked");
    std::fs::create_dir_all(locked.join("inside")).unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    struct Restore(PathBuf);
    impl Drop for Restore {
        fn drop(&mut self) {
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
        }
    }
    let _restore = Restore(locked.clone());
    let s = scanned(&[&root]);
    assert!(
        s.store()
            .read()
            .flags(node(&s, &locked))
            .intersects(Flags::ACCESS_DENIED)
    );
    let mut mon = monitor(&s, true, None);
    let mut hooks = Recorder::default();
    let watched = |mon: &mut ScanMonitor, hooks: &mut Recorder, want: i64| {
        let end = Instant::now() + Duration::from_secs(10);
        while mon.status().watched_dirs != want {
            assert!(Instant::now() < end, "{:?}", mon.status());
            std::thread::sleep(Duration::from_millis(50));
            mon.step(hooks);
        }
    };
    // the root and every listed folder (the fixture's, plus "locked" itself is not handed)
    watched(&mut mon, &mut hooks, facts.dirs as i64 + 1);
    let st = mon.status();
    assert_eq!(
        (st.state, st.polled_dirs),
        (MonitorState::Running, 0),
        "{}",
        st.detail
    );
    // readable later: a chmod moves no mtime and raises no event for it; a rescan lists it
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(locked.join("found.bin"), vec![b'f'; 4096]).unwrap();
    mon.handle().rescan(&locked);
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    assert!(
        !s.store()
            .read()
            .flags(node(&s, &locked))
            .intersects(Flags::ACCESS_DENIED)
    );
    watched(&mut mon, &mut hooks, facts.dirs as i64 + 3); // it and the folder inside
    std::fs::write(locked.join("later.bin"), vec![b'l'; 4096]).unwrap(); // seen through its own watch
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    let st = mon.status();
    assert_eq!(
        (st.state, st.polled_dirs),
        (MonitorState::Running, 0),
        "{}",
        st.detail
    );
}

#[test]
fn storm_rescans_quietly() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Recorder::default();
    for i in 0..6 {
        let d = root.join(format!("storm{i}"));
        std::fs::create_dir(&d).unwrap();
        std::fs::write(d.join("f.txt"), vec![b's'; 100 + i]).unwrap();
    }
    std::fs::remove_dir_all(root.join("deep")).unwrap();
    // more events than a batch takes one by one: the common folder is rescanned once quiet
    let storm: Vec<Change> = (0..20_001)
        .map(|i| {
            Change::new(
                ChangeKind::Created,
                root.join(format!("storm{}/f.txt", i % 6)),
                Some(false),
            )
        })
        .collect();
    mon.handle().push(storm);
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
    assert_eq!(hooks.messages.lock().unwrap().len(), 1);
    check_invariants(&s.store().read()).unwrap();
}

/// Names of a file that come and go while the tree is monitored: always counted once, by the name
/// a fresh scan would count.
#[test]
fn hard_links_stay_counted_once_while_files_change() {
    let tmp = tempfile::tempdir().unwrap();
    let known = |v: sk_core::volume::VolumeInfo| {
        !v.is_remote && matches!(v.fs_type.as_str(), "NTFS" | "ReFS")
    };
    if cfg!(windows) && !sk_core::volume::volume_for(tmp.path()).is_ok_and(known) {
        return; // no usable file ids in its listings
    }
    let root = tmp.path().join("root");
    for d in ["cache", "env", "other"] {
        std::fs::create_dir_all(root.join(d)).unwrap();
    }
    let write = |p: &str, n: usize| std::fs::write(root.join(p), vec![b'x'; n]).unwrap();
    let link = |a: &str, b: &str| std::fs::hard_link(root.join(a), root.join(b)).unwrap();
    write("cache/big", 100_000);
    write("cache/small", 20_000);
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Recorder::default();
    let mut check = |folders: &[&str], what: &str| {
        for f in folders {
            mon.handle().relist(&root.join(f));
        }
        mon.step(&mut hooks);
        check_invariants(&s.store().read()).unwrap();
        assert!(same_as_disk(s.store(), &[&root]), "{what}");
    };
    // an environment made of links to the cache adds nothing
    link("cache/big", "env/big");
    link("cache/small", "env/small");
    check(&["env"], "new names");
    // a new folder of them neither
    std::fs::create_dir(root.join("other/new")).unwrap();
    link("cache/big", "other/new/big");
    check(&["other"], "new names in a new folder");
    // the counted name goes: another one counts, the space is still taken
    std::fs::remove_file(root.join("cache/big")).unwrap();
    check(&["cache"], "the counted name removed");
    // a name that did not count is saved as a new file
    write("env/tmp", 50_000);
    std::fs::rename(root.join("env/tmp"), root.join("env/small")).unwrap();
    check(&["env", "cache"], "a name that is a new file now");
    // moved from folder to folder
    std::fs::rename(root.join("other/new/big"), root.join("cache/big")).unwrap();
    check(&["other/new", "cache"], "a name moved");
    // a whole folder with the counted names
    link("env/small", "other/small");
    check(&["other"], "one more name");
    std::fs::remove_dir_all(root.join("env")).unwrap();
    check(&["."], "a folder with counted names removed");
    drop(check);
    // files whose size did not change anything did not flash by it either
    let flashes = hooks.flashes.lock().unwrap();
    assert!(flashes[0].values().all(|&d| d == 0), "{:?}", flashes[0]);
}

/// A monitor without watchers whose dirty subtrees wait at most `dirty_max_wait`.
fn monitor_waiting(s: &Scanner, dirty_max_wait: Duration) -> ScanMonitor {
    let mut m = ScanMonitor::new(
        s.store().clone(),
        s.roots(),
        s.root_options(),
        MonitorOptions {
            watch: false,
            coalesce: Duration::from_millis(50),
            dirty_max_wait,
            ..Default::default()
        },
    );
    m.start();
    m
}

/// Steps the monitor until `cond` holds, a change somewhere else coming in before every step
/// (a system drive, where something always changes: never quiet).
fn until_busy(
    mon: &mut ScanMonitor,
    hooks: &mut dyn MonitorHooks,
    elsewhere: &Path,
    secs: u64,
    cond: impl Fn() -> bool,
) {
    let end = Instant::now() + Duration::from_secs(secs);
    loop {
        mon.handle()
            .push(vec![Change::new(ChangeKind::Dir, elsewhere, Some(true))]);
        std::thread::sleep(Duration::from_millis(100));
        mon.step(hooks);
        if cond() {
            return;
        }
        assert!(Instant::now() < end, "the tree did not catch up");
    }
}

/// F5 on a volume that is never quiet: done at the next turn, not once quiet.
#[test]
fn an_asked_rescan_is_done_while_changes_keep_coming() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor_waiting(&s, Duration::from_secs(3600));
    let mut hooks = Recorder::default();
    std::fs::write(deepest_dir(&root).join("new.bin"), vec![b'n'; 4321]).unwrap();
    mon.handle().rescan(&root);
    let store = s.store().clone();
    let r2 = root.clone();
    until_busy(&mut mon, &mut hooks, &root, 3, move || {
        same_as_disk(&store, &[&r2])
    });
    check_invariants(&s.store().read()).unwrap();
}

/// A storm's subtree on a volume that is never quiet: listed again at the latest after
/// `dirty_max_wait` (it waited for a quiet moment for good: deleted items stayed, issue 29).
#[test]
fn a_storms_subtree_is_listed_again_at_the_latest_on_a_busy_volume() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor_waiting(&s, Duration::from_millis(500));
    let mut hooks = Recorder::default();
    let gone = deepest_dir(&root);
    std::fs::remove_dir_all(&gone).unwrap();
    let storm: Vec<Change> = (0..20_001)
        .map(|i| {
            Change::new(
                ChangeKind::Deleted,
                gone.join(format!("f{i}.txt")),
                Some(false),
            )
        })
        .collect();
    mon.handle().push(storm);
    let store = s.store().clone();
    let r2 = root.clone();
    let t0 = Instant::now();
    until_busy(&mut mon, &mut hooks, &root, 5, move || {
        same_as_disk(&store, &[&r2])
    });
    assert!(
        t0.elapsed() >= Duration::from_millis(400),
        "not before the wait"
    );
    assert_eq!(hooks.messages.lock().unwrap().len(), 1);
    check_invariants(&s.store().read()).unwrap();
}

/// 20 001 events in `dir`: a storm, whose subtree is marked dirty.
fn storm_in(dir: &Path) -> Vec<Change> {
    (0..20_001)
        .map(|i| {
            Change::new(
                ChangeKind::Deleted,
                dir.join(format!("f{i}.txt")),
                Some(false),
            )
        })
        .collect()
}

/// A volume that stays busy: a storm's subtree listed without a quiet moment makes the next one
/// wait twice as long (a storm's subtree is often a whole drive, which would be read again every
/// `dirty_max_wait` for as long as the drive stays busy).
#[test]
fn listings_without_a_quiet_moment_back_off() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor_waiting(&s, Duration::from_millis(300));
    let mut hooks = Recorder::default();
    let deep = deepest_dir(&root);
    let mut waited = Vec::new();
    for name in ["a.bin", "b.bin"] {
        // a file only a listing of the storm's subtree finds (the busy events list the root)
        std::fs::write(deep.join(name), vec![b'x'; 1000]).unwrap();
        mon.handle().push(storm_in(&deep));
        let t0 = Instant::now();
        let store = s.store().clone();
        let r2 = root.clone();
        until_busy(&mut mon, &mut hooks, &root, 5, move || {
            same_as_disk(&store, &[&r2])
        });
        waited.push(t0.elapsed());
    }
    assert!(waited[0] >= Duration::from_millis(250), "{waited:?}");
    assert!(
        waited[1] >= Duration::from_millis(550),
        "the second storm's subtree waits twice as long: {waited:?}"
    );
    check_invariants(&s.store().read()).unwrap();
}

/// F5 on a folder whose subtree holds a dirty one: listed once with it, nothing left waiting.
#[test]
fn an_asked_rescan_takes_the_dirty_subtrees_inside_it_along() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor_waiting(&s, Duration::from_secs(3600));
    let mut hooks = Recorder::default();
    mon.handle().push(storm_in(&deepest_dir(&root)));
    std::thread::sleep(Duration::from_millis(100));
    mon.step(&mut hooks);
    assert!(mon.status().pending > 0, "the storm's subtree waits");
    mon.handle().rescan(&root);
    std::thread::sleep(Duration::from_millis(100));
    mon.step(&mut hooks);
    assert_eq!(mon.status().pending, 0, "listed with the subtree asked for");
}

/// A folder an operation of ours changed (a deletion from the basket) is listed again at the
/// next turn, also when the same turn's changes are a storm whose subtree waits.
#[test]
fn a_relist_is_done_at_once_even_in_a_storm() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor_waiting(&s, Duration::from_secs(3600));
    let mut hooks = Recorder::default();
    let gone = deepest_dir(&root);
    let parent = gone.parent().unwrap().to_path_buf();
    std::fs::remove_dir_all(&gone).unwrap();
    // the deletion as a storm of events, and the folder that held it asked for
    let storm: Vec<Change> = (0..20_001)
        .map(|i| {
            Change::new(
                ChangeKind::Deleted,
                gone.join(format!("f{i}.txt")),
                Some(false),
            )
        })
        .collect();
    mon.handle().push(storm);
    mon.handle().relist(&parent);
    std::thread::sleep(Duration::from_millis(100));
    mon.step(&mut hooks);
    assert!(
        same_as_disk(s.store(), &[&root]),
        "the folder that held it was listed again in the same turn"
    );
    assert_eq!(
        hooks.messages.lock().unwrap().len(),
        1,
        "the storm was seen"
    );
    check_invariants(&s.store().read()).unwrap();
}

#[test]
fn rescan_a_folder_without_monitoring_and_several_roots() {
    let tmp = tempfile::tempdir().unwrap();
    let one = tmp.path().join("one");
    let two = tmp.path().join("two");
    for r in [&one, &two] {
        std::fs::create_dir_all(r).unwrap();
        build_disk_tree(r).unwrap();
    }
    let s = scanned(&[&one, &two]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Recorder::default();
    std::fs::write(one.join("later.bin"), vec![b'l'; 12345]).unwrap();
    std::fs::write(deepest_dir(&two).join("also.bin"), vec![b'a'; 999]).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    mon.step(&mut hooks);
    assert!(!same_as_disk(s.store(), &[&one, &two])); // not watched: nothing seen
    for r in [&one, &two] {
        mon.handle().rescan(r);
    }
    let store = s.store().clone();
    let (a, b) = (one.clone(), two.clone());
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&a, &b])
    });
    assert!(mon.status().watcher.is_empty());
}

#[test]
fn concurrent_writers_end_consistent() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, true, None);
    let handle = mon.handle();
    let store = s.store().clone();
    let runner = std::thread::spawn(move || {
        let mut hooks = Recorder::default();
        mon.run(&mut hooks);
        mon
    });
    let writers: Vec<_> = (0..4)
        .map(|seed: u64| {
            let mine = root.join(format!("w{seed}"));
            std::thread::spawn(move || {
                let mut rnd = sk_store::testing::Rng::new(seed + 1);
                std::fs::create_dir(&mine).unwrap();
                let mut made: Vec<PathBuf> = Vec::new();
                for step in 0..150 {
                    let op = rnd.below(100);
                    if op < 40 || made.is_empty() {
                        let f = mine.join(format!("f{step}.bin"));
                        std::fs::write(&f, vec![b'w'; rnd.below(20_000) as usize]).unwrap();
                        made.push(f);
                    } else if op < 60 {
                        use std::io::Write;
                        let f = &made[rnd.below(made.len() as u64) as usize];
                        let mut h = std::fs::OpenOptions::new().append(true).open(f).unwrap();
                        h.write_all(&vec![b'a'; 1 + rnd.below(9000) as usize])
                            .unwrap();
                    } else if op < 75 {
                        let f = made.remove(rnd.below(made.len() as u64) as usize);
                        std::fs::remove_file(f).unwrap();
                    } else if op < 90 {
                        let f = made.remove(rnd.below(made.len() as u64) as usize);
                        let to = mine.join(format!("r{step}.bin"));
                        std::fs::rename(f, &to).unwrap();
                        made.push(to);
                    } else {
                        let sub = mine.join(format!("d{step}"));
                        std::fs::create_dir(&sub).unwrap();
                        std::fs::write(sub.join("inner.txt"), vec![b'i'; rnd.below(3000) as usize])
                            .unwrap();
                    }
                    std::thread::sleep(Duration::from_millis(2));
                }
            })
        })
        .collect();
    for w in writers {
        w.join().unwrap();
    }
    let end = Instant::now() + Duration::from_secs(30);
    while !same_as_disk(&store, &[&root]) {
        assert!(Instant::now() < end, "the tree did not catch up");
        std::thread::sleep(Duration::from_millis(200));
    }
    handle.stop();
    let mon = runner.join().unwrap();
    check_invariants(&store.read()).unwrap();
    drop(mon);
}

#[cfg(windows)]
#[test]
fn sizes_follow_the_hard_scan_rule() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, true, None);
    let mut hooks = Recorder::default();
    std::fs::write(root.join("c.txt"), vec![b'r'; 600]).unwrap(); // resident? the hard scan's rule
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 20, move || {
        same_as_disk(&store, &[&r2])
    });
}

/// A volume that refuses the extended change information (ReFS, network shares) reports that a
/// file changed, without its numbers: the file is asked. Forced here, so that it is tested on
/// NTFS too.
#[cfg(windows)]
#[test]
fn modified_files_reach_the_tree_without_extended_information() {
    use std::io::Write;
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = ScanMonitor::new(
        s.store().clone(),
        s.roots(),
        s.root_options(),
        MonitorOptions {
            coalesce: Duration::from_millis(50),
            ..Default::default()
        },
    );
    mon.start_with(&mut |r| {
        let w = RdcwWatcher::new(Path::new(&r.path), None);
        w.use_extended
            .store(false, std::sync::atomic::Ordering::SeqCst);
        Box::new(w)
    });
    let mut hooks = Recorder::default();
    let end = Instant::now() + Duration::from_secs(10);
    while mon.status().state != MonitorState::Running {
        assert!(Instant::now() < end, "{:?}", mon.status());
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut follows = |what: &str| {
        eprintln!("{what}");
        let store = s.store().clone();
        let r2 = root.clone();
        until(&mut mon, &mut hooks, 10, move || {
            same_as_disk(&store, &[&r2])
        });
        check_invariants(&s.store().read()).unwrap();
    };
    let items = s.progress().items;
    let one = root.join("a/one.bin");
    std::fs::write(&one, vec![b'g'; 101_000]).unwrap();
    follows("written over, with another size");
    {
        let mut f = std::fs::OpenOptions::new().append(true).open(&one).unwrap();
        f.write_all(&[b'h'; 50_000]).unwrap();
    }
    follows("appended to");
    let f = std::fs::OpenOptions::new().write(true).open(&one).unwrap();
    f.set_len(10).unwrap();
    drop(f);
    follows("cut short");
    let f = std::fs::OpenOptions::new().write(true).open(&one).unwrap();
    f.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000))
        .unwrap();
    drop(f);
    follows("only its time");
    // sizes the file system keeps in the file's record, whole clusters, and in between
    for size in [0, 1, 600, 900, 4096, 4097, 70_000] {
        std::fs::write(&one, vec![b'i'; size]).unwrap();
        follows(&format!("{size} bytes"));
    }
    assert_eq!(s.progress().items, items);
    assert!(mon.status().changes >= 3, "{:?}", mon.status());
}

/// Changes without numbers, as [`modified_files_reach_the_tree_without_extended_information`].
#[cfg(windows)]
fn modified(files: &[PathBuf]) -> Vec<Change> {
    files
        .iter()
        .map(|f| Change::new(ChangeKind::Modified, f, None))
        .collect()
}

/// One file of a folder is asked for its numbers: its row stays where it is, whatever else the
/// folder holds. A folder that says it changed has other events for what changed in it.
#[cfg(windows)]
#[test]
fn a_file_changed_without_numbers_is_updated_in_place() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Told::default();
    let (a, one) = (root.join("a"), root.join("a/one.bin"));
    let (row, rows) = (node(&s, &one), s.store().len());
    std::fs::write(&one, vec![b'g'; 101_000]).unwrap();
    mon.handle().push(modified(&[one.clone(), a]));
    mon.step(&mut hooks);
    assert_eq!(hooks.0, ["applied"]);
    assert!(same_as_disk(s.store(), &[&root]));
    // written again without taking more space: nothing to draw
    std::fs::write(&one, vec![b'h'; 101_000]).unwrap();
    mon.handle().push(modified(std::slice::from_ref(&one)));
    mon.step(&mut hooks);
    assert_eq!(hooks.0, ["applied"]);
    assert_eq!((node(&s, &one), s.store().len()), (row, rows));
    // gone meanwhile: its folder is listed
    std::fs::remove_file(&one).unwrap();
    mon.handle().push(modified(&[one]));
    mon.step(&mut hooks);
    assert!(same_as_disk(s.store(), &[&root]));
    check_invariants(&s.store().read()).unwrap();
}

/// A file somebody goes on writing to: its folder's listing has the new size only once the file
/// is flushed or closed, the file itself has it at once.
#[cfg(windows)]
#[test]
fn a_file_that_stays_open_is_followed() {
    use std::io::Write;
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Recorder::default();
    let log = root.join("a/one.bin");
    let row = node(&s, &log);
    let mut size = s.store().read().size(row);
    let mut f = std::fs::OpenOptions::new().append(true).open(&log).unwrap();
    for _ in 0..3 {
        f.write_all(&[b'l'; 50_000]).unwrap();
        size += 50_000;
        mon.handle().push(modified(std::slice::from_ref(&log)));
        mon.step(&mut hooks);
        assert_eq!(s.store().read().size(row), size);
    }
    drop(f);
    mon.handle().push(modified(&[log]));
    mon.step(&mut hooks);
    assert!(same_as_disk(s.store(), &[&root]));
}

/// A few changed files are asked, more only in a large folder; otherwise it is listed once.
#[cfg(windows)]
#[test]
fn many_files_changed_without_numbers_are_one_listing() {
    let many = ASK_FILES + 1;
    for (entries, cases) in [
        (many, [(ASK_FILES, false), (many, true)]),
        (many * ASK_SHARE, [(many, false), (many + 1, true)]),
    ] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("root");
        std::fs::create_dir(&root).unwrap();
        let files: Vec<PathBuf> = (0..entries)
            .map(|i| root.join(format!("{i}.bin")))
            .collect();
        for f in &files {
            std::fs::write(f, b"").unwrap();
        }
        let s = scanned(&[&root]);
        let mut mon = monitor(&s, false, None);
        let mut hooks = Recorder::default();
        for (count, listed) in cases {
            let rows = s.store().len();
            for f in &files[..count] {
                std::fs::write(f, vec![b'x'; 1000 * count]).unwrap();
            }
            mon.handle().push(modified(&files[..count]));
            mon.step(&mut hooks);
            assert!(same_as_disk(s.store(), &[&root]), "{count} of {entries}");
            assert_eq!(s.store().len() > rows, listed, "{count} of {entries}");
        }
        check_invariants(&s.store().read()).unwrap();
    }
}

/// What a compressed file occupies is its folder's listing to tell.
#[cfg(windows)]
#[test]
fn a_compressed_file_changed_without_numbers_is_right_too() {
    use std::os::windows::fs::MetadataExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let file = root.join("a").join("one.bin");
    let done = std::process::Command::new("compact")
        .args(["/c", "/q"])
        .arg(&file)
        .output()
        .unwrap();
    if std::fs::metadata(&file).unwrap().file_attributes() & 0x800 == 0 {
        eprintln!("skipped: no compression here ({done:?})");
        return;
    }
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Recorder::default();
    std::fs::write(&file, vec![b'c'; 1_000_000]).unwrap();
    mon.handle().push(modified(&[file]));
    mon.step(&mut hooks);
    assert!(same_as_disk(s.store(), &[&root]));
}

/// Too many folders in one batch are a storm, as for any other change.
#[cfg(windows)]
#[test]
fn many_modified_files_without_numbers_are_a_storm() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    // folders the tree does not know: what counts is how many the batch names
    let files: Vec<PathBuf> = (0..2001).map(|i| root.join(format!("{i}/f"))).collect();
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Recorder::default();
    mon.handle().push(modified(&files));
    mon.step(&mut hooks);
    assert_eq!(hooks.messages.lock().unwrap().len(), 1);
}

/// What the pipeline told the views, in order.
#[cfg(windows)]
#[derive(Default)]
struct Told(Vec<&'static str>);

#[cfg(windows)]
impl MonitorHooks for Told {
    fn remapped(&mut self, _: &sk_store::Nodes, _: &sk_core::monitor::pipeline::IdRemap) {
        self.0.push("remapped");
    }
    fn compacted(&mut self, _: &sk_store::Nodes, _: &[i32]) {
        self.0.push("compacted");
    }
    fn applied(&mut self, _: &HashMap<NodeId, i64>) {
        self.0.push("applied");
    }
    fn level_listed(&mut self) {
        self.0.push("level");
    }
}

/// A subtree is listed again level by level, a whole drive for minutes: the views hear of it after every
/// level, not at the end of it all (till then they had no picture to look in).
#[cfg(windows)]
#[test]
fn every_level_of_a_subtree_that_is_listed_again_is_told_at_once() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    std::fs::create_dir_all(root.join("one/two/three")).unwrap();
    std::fs::write(root.join("one/two/three/file"), vec![0; 5000]).unwrap();
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    /// Whether the monitor says that it is reading when the views hear of it.
    struct Reads(MonitorHandle, Vec<bool>);
    impl MonitorHooks for Reads {
        fn applied(&mut self, _: &HashMap<NodeId, i64>) {
            self.1.push(self.0.reading());
        }
        fn level_listed(&mut self) {
            self.1.push(self.0.reading());
        }
    }
    let mut reads = Reads(mon.handle(), Vec::new());
    mon.handle().rescan(&root);
    mon.step(&mut reads);
    // (all but the last: that is when it is over)
    assert_eq!(reads.1.pop(), Some(false));
    assert!(
        reads.1.len() >= 4 && reads.1.iter().all(|r| *r),
        "{:?}",
        reads.1
    );
    let mut hooks = Told::default();
    mon.handle().rescan(&root);
    mon.step(&mut hooks);
    let levels = hooks.0.iter().filter(|x| **x == "remapped").count();
    assert!(levels >= 4, "{:?}", hooks.0);
    for (i, what) in hooks.0.iter().enumerate() {
        if *what == "remapped" {
            assert_eq!(hooks.0.get(i + 1), Some(&"level"), "{:?}", hooks.0);
        }
    }
    // (the sizes at the end)
    assert_eq!(hooks.0.iter().filter(|x| **x == "applied").count(), 1);
    assert!(same_as_disk(s.store(), &[&root]));
}

/// A folder listed again moves its rows: the views get a frame with the new ids, and the old rows
/// are cleared away, although no size changed.
#[cfg(windows)]
#[test]
fn a_listing_that_changes_no_size_is_seen_and_cleaned_up_after() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    std::fs::create_dir(root.join("busy")).unwrap();
    std::fs::write(root.join("busy/db"), b"").unwrap();
    let s = scanned(&[&root]);
    let mut mon = monitor(&s, false, None);
    let mut hooks = Told::default();
    let written = vec![Change::new(ChangeKind::Dir, root.join("busy"), Some(true))];
    let old = node(&s, &root.join("busy/db"));
    mon.handle().push(written.clone());
    mon.step(&mut hooks);
    assert_ne!(node(&s, &root.join("busy/db")), old);
    assert_eq!(hooks.0, ["remapped", "applied"]);
    {
        // what many listings leave behind: rows of a large folder that is back to its one file
        let busy = node(&s, &root.join("busy"));
        let mut w = s.store().write();
        let many = dirs_and_files("old", 0, COMPACT_MIN);
        mutate::relist(&mut w, busy, &many).unwrap();
        let one = named_batch(&["db"], &[Kind::File], &[0], &[]);
        mutate::relist(&mut w, busy, &one).unwrap();
        assert!(mutate::needs_compaction(&w));
    }
    hooks.0.clear();
    mon.handle().push(written);
    mon.step(&mut hooks);
    assert_eq!(hooks.0, ["remapped", "applied", "compacted", "applied"]);
    assert_eq!(mon.status().changes, 0);
    assert_eq!(mutate::gone_count(&s.store().read()), 0);
    assert!(same_as_disk(s.store(), &[&root]));
    check_invariants(&s.store().read()).unwrap();
}

#[cfg(windows)]
#[test]
fn overflow_replays_the_usn_journal() {
    struct Journal {
        ino: u64,
        calls: Mutex<Vec<(String, u64, u64)>>,
    }
    impl UsnSource for Journal {
        fn query(&self, _volume: &str) -> Result<(u64, u64), String> {
            Ok((42, 1000))
        }
        fn read(&self, volume: &str, start: u64, jid: u64, _max: usize) -> Result<UsnRead, String> {
            self.calls.lock().unwrap().push((volume.into(), start, jid));
            Ok(UsnRead {
                parent_frn: vec![self.ino | (7 << 48)],
                truncated: false,
            })
        }
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tree(tmp.path());
    let s = scanned(&[&root]);
    if !s.roots()[0]
        .volume
        .as_ref()
        .is_some_and(|v| v.is_local_ntfs())
    {
        eprintln!("skipped: not a local NTFS volume");
        return;
    }
    let target = deepest_dir(&root);
    let ino = {
        let r = s.store().read();
        r.ino(r.find_path(&target).unwrap())
    };
    // the hard scan's rows carry the NTFS file reference the journal names folders by
    assert_ne!(ino, 0, "hard-scanned folders carry their file id");
    let journal = Arc::new(Journal {
        ino,
        calls: Mutex::new(Vec::new()),
    });
    let mut mon = monitor(&s, false, Some(journal.clone()));
    mon.start_usn();
    let mut hooks = Recorder::default();
    std::fs::write(target.join("lost.bin"), vec![b'l'; 7000]).unwrap();
    mon.handle().push(vec![Change::overflow(root.clone())]);
    let store = s.store().clone();
    let r2 = root.clone();
    until(&mut mon, &mut hooks, 10, move || {
        same_as_disk(&store, &[&r2])
    });
    let vol = root.to_string_lossy()[..2].to_uppercase();
    assert_eq!(*journal.calls.lock().unwrap(), vec![(vol, 1000, 42)]); // from the safe checkpoint
    assert_eq!(mon.status().pending, 0);
    // the journal named the one folder: it was listed again, not the root's whole subtree
    let messages = hooks.messages.lock().unwrap().clone();
    let replay = sk_core::tr!(
        "变化通知溢出：按 USN 日志补齐 {count} 个文件夹",
        count = 1usize
    );
    assert!(messages.contains(&replay), "{messages:?}");
}

/// A scan of two roots, one read from elsewhere: what changes there meanwhile is not in the tree
/// that comes in, so it waits for it; the other root's changes don't wait.
#[test]
fn changes_in_a_root_read_elsewhere_wait_for_its_tree() {
    struct Away(Arc<Scanner>);
    impl MonitorHooks for Away {
        fn scan_running(&self) -> bool {
            !self.0.taken_roots().is_empty()
        }
        fn roots_read_elsewhere(&self) -> Vec<usize> {
            self.0.taken_roots()
        }
    }
    let tmp = tempfile::tempdir().unwrap();
    let roots: Vec<PathBuf> = ["one", "two"]
        .iter()
        .map(|n| {
            let r = tmp.path().join(n);
            std::fs::create_dir_all(r.join("sub")).unwrap();
            std::fs::write(r.join("sub/first.bin"), vec![1u8; 9000]).unwrap();
            r
        })
        .collect();
    let read_early = scanned(&[&roots[1]]).store().clone();
    let names: Vec<String> = roots
        .iter()
        .map(|r| r.to_string_lossy().into_owned())
        .collect();
    let s = Arc::new(Scanner::new(&names, ScanOptions::default()).unwrap());
    assert!(s.take_root(1));
    let mut mon = monitor(&s, true, None);
    let mut hooks = Away(s.clone());
    let s2 = s.clone();
    let running = std::thread::spawn(move || s2.run(None, Duration::from_millis(50)));
    until(&mut mon, &mut hooks, 20, || s.root_progress()[0].done);
    for r in &roots {
        std::fs::write(r.join("sub/second.bin"), vec![2u8; 50_000]).unwrap();
    }
    let has = |r: &Path| {
        s.store()
            .read()
            .find_path(&r.join("sub/second.bin"))
            .is_some()
    };
    until(&mut mon, &mut hooks, 20, || has(&roots[0]));
    assert!(!has(&roots[1]));
    s.graft_root(1, read_early).unwrap();
    running.join().unwrap();
    until(&mut mon, &mut hooks, 20, || has(&roots[1]));
    let all: Vec<&Path> = roots.iter().map(PathBuf::as_path).collect();
    assert!(same_as_disk(s.store(), &all));
    mon.stop();
}
