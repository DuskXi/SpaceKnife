//! What a scan shows apart from a cloud service or another drive (docs/places.md): the marks of a
//! frame's blocks and the facts about one item, over made-up folders and mounts.

use sk_core::cloud::{SyncFolder, set_sync_folders};
use sk_core::place::Place;
use sk_core::view::places::{Known, PlaceCache, facts};
use sk_core::view::state::flag;
use sk_core::volume::{MountPlace, VolumeInfo, set_mount_places};
use sk_protocol::place::{NotEntered, PlaceKind, SyncRelation};
use sk_store::testing::{build_with, d, f, find};
use sk_store::{Flags, NodeId, Store};

/// The made-up folders and mounts are the process's: one test at a time.
static ONE: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        set_sync_folders(None);
        set_mount_places(None);
    }
}

fn sync(path: &str, service: &str) -> SyncFolder {
    SyncFolder {
        path: path.into(),
        service: service.into(),
        free_up: service == "OneDrive",
    }
}

fn mark(store: &Store, path: &str, flags: Flags) {
    let id = find(&store.read(), path);
    store.write().mark(id, flags);
}

fn known(store: &Store) -> std::sync::Arc<Known> {
    PlaceCache::new().known(&store.read())
}

fn marks(k: &Known, store: &Store, path: &str) -> u16 {
    let r = store.read();
    k.marks(&r, find(&r, path))
}

const ROOT: &str = if cfg!(windows) { "C:\\" } else { "/" };

fn at(path: &str) -> String {
    if cfg!(windows) {
        format!("C:\\{}", path.replace('/', "\\"))
    } else {
        format!("/{path}")
    }
}

#[test]
fn synced_folders_and_files_only_online() {
    let _one = ONE.lock();
    let _reset = Reset;
    let store = build_with(
        &d([(
            "home",
            d([
                (
                    "OneDrive",
                    d([
                        ("here.txt", f(5000)),
                        ("online.mp4", f(900_000)),
                        ("empty.mp4", f(0)),
                        ("sub", d([("x.bin", f(10))])),
                    ]),
                ),
                ("other", d([("odd.mp4", f(70_000)), ("y.bin", f(10))])),
            ]),
        )]),
        ROOT,
        4096,
        &[],
    );
    mark(&store, "home/OneDrive/online.mp4", Flags::CLOUD);
    mark(&store, "home/OneDrive/empty.mp4", Flags::CLOUD);
    mark(&store, "home/other/odd.mp4", Flags::CLOUD);
    set_sync_folders(Some(vec![sync(&at("home/OneDrive"), "OneDrive")]));
    set_mount_places(Some(Vec::new()));

    let k = known(&store);
    assert_eq!(marks(&k, &store, "home/OneDrive"), flag::SYNCED);
    assert_eq!(marks(&k, &store, "home/OneDrive/sub"), 0); // the top one only
    assert_eq!(marks(&k, &store, "home/OneDrive/here.txt"), 0);
    // the test store gives it space: part of it is here
    let partly = flag::ONLINE | flag::SYNCED;
    assert_eq!(marks(&k, &store, "home/OneDrive/online.mp4"), partly);
    assert_eq!(marks(&k, &store, "home/OneDrive/empty.mp4"), flag::ONLINE);
    assert_eq!(marks(&k, &store, "home"), 0);

    let r = store.read();
    let of = |path: &str| facts(&r, find(&r, path), Some(&VolumeInfo::default()), None);
    let p = of("home/OneDrive/sub/x.bin").unwrap();
    assert_eq!(p.synced.len(), 1);
    assert_eq!(
        (p.synced[0].service.as_str(), p.synced[0].relation),
        ("OneDrive", SyncRelation::Inside)
    );
    assert!(p.synced[0].free_up);
    let p = of("home").unwrap();
    assert_eq!(p.synced[0].relation, SyncRelation::Contains);
    // a service nobody knows: still, the file is only online
    let p = of("home/other/odd.mp4").unwrap();
    assert!(p.synced.is_empty());
    assert_eq!(p.online_files, Some(1));
    assert!(p.online_bytes.unwrap() <= 70_000);
    assert_eq!(of("home/other/y.bin"), None); // nothing to tell
    // a folder with the files counted by the summary
    let id = find(&r, "home/other");
    let sum = sk_store::subtree::summarize(&r, id, |_| 0, 1, 0, None, 1 << 10).unwrap();
    assert_eq!(sum.online_files, 1);
    let p = facts(&r, id, None, Some((sum.online_files, sum.online_bytes))).unwrap();
    assert_eq!(p.online_files, Some(1));
}

/// A Mac's folders are told by their paths, also in a snapshot opened elsewhere.
#[test]
fn cloud_folders_of_a_mac() {
    let _one = ONE.lock();
    let _reset = Reset;
    set_sync_folders(Some(Vec::new()));
    set_mount_places(Some(Vec::new()));
    let store = build_with(
        &d([(
            "lenny",
            d([(
                "Library",
                d([
                    (
                        "Mobile Documents",
                        d([(
                            "com~apple~CloudDocs",
                            d([("a.txt", f(5000)), ("Archive", d([]))]),
                        )]),
                    ),
                    (
                        "CloudStorage",
                        d([("GoogleDrive-lenny@example.com", d([("b.txt", f(5000))]))]),
                    ),
                    ("Caches", d([("Mobile Documents", d([("c.txt", f(1))]))])),
                ]),
            )]),
        )]),
        "/Users",
        4096,
        &[],
    );
    mark(
        &store,
        "lenny/Library/Mobile Documents/com~apple~CloudDocs/Archive",
        Flags::CLOUD,
    );
    let k = known(&store);
    let lib = "lenny/Library";
    assert_eq!(
        marks(&k, &store, &format!("{lib}/Mobile Documents")),
        flag::SYNCED
    );
    assert_eq!(marks(&k, &store, &format!("{lib}/CloudStorage")), 0);
    assert_eq!(
        marks(
            &k,
            &store,
            &format!("{lib}/CloudStorage/GoogleDrive-lenny@example.com")
        ),
        flag::SYNCED
    );
    assert_eq!(
        marks(&k, &store, &format!("{lib}/Caches/Mobile Documents")),
        0
    );
    let archive = format!("{lib}/Mobile Documents/com~apple~CloudDocs/Archive");
    assert_eq!(marks(&k, &store, &archive), flag::ONLINE);
    let r = store.read();
    let p = facts(&r, find(&r, &archive), None, None).unwrap();
    assert_eq!(p.not_entered, Some(NotEntered::Online));
    assert_eq!(p.synced[0].service, "iCloud");
    let p = facts(
        &r,
        find(
            &r,
            &format!("{lib}/CloudStorage/GoogleDrive-lenny@example.com/b.txt"),
        ),
        None,
        None,
    );
    assert_eq!(p.unwrap().synced[0].service, "Google Drive"); // never the account
}

#[test]
fn drives_mounted_below_a_scan() {
    let _one = ONE.lock();
    let _reset = Reset;
    let store = build_with(
        &d([(
            "mnt",
            d([
                ("nas", d([])),
                ("disk2", d([])),
                ("gone", d([])),
                ("entered", d([("movie.mkv", f(9000))])),
                ("plain", d([])),
            ]),
        )]),
        "/",
        4096,
        &[],
    );
    for m in ["nas", "disk2", "gone"] {
        mark(&store, &format!("mnt/{m}"), Flags::MOUNT);
    }
    let lan = || Place::new(PlaceKind::Lan, "SMB");
    set_sync_folders(Some(Vec::new()));
    set_mount_places(Some(vec![
        MountPlace::new("/", Place::local(), "/dev/sda2"),
        MountPlace::new("/mnt/nas", lan(), "//lenny@nas/media"),
        MountPlace::new("/mnt/disk2", Place::local(), "/dev/sdb1"),
        MountPlace::new("/mnt/entered", lan(), "//nas/films"),
    ]));
    let k = known(&store);
    assert_eq!(marks(&k, &store, "mnt/nas"), flag::NOT_ENTERED | flag::AWAY);
    assert_eq!(marks(&k, &store, "mnt/disk2"), flag::NOT_ENTERED);
    assert_eq!(marks(&k, &store, "mnt/gone"), flag::NOT_ENTERED);
    assert_eq!(marks(&k, &store, "mnt/entered"), flag::AWAY); // the scan went in
    assert_eq!(marks(&k, &store, "mnt/plain"), 0);

    let r = store.read();
    let root = VolumeInfo {
        mount_point: "/".into(),
        ..VolumeInfo::default()
    };
    let of = |path: &str| facts(&r, find(&r, path), Some(&root), None);
    let nas = of("mnt/nas").unwrap();
    assert_eq!(
        (nas.drive, nas.server.as_str()),
        (PlaceKind::Lan, "//nas/media")
    );
    assert_eq!(nas.not_entered, Some(NotEntered::Mount));
    // some drive, or one that is gone now: not called a network drive
    for m in ["mnt/disk2", "mnt/gone"] {
        let p = of(m).unwrap();
        assert_eq!(
            (p.drive, p.not_entered),
            (PlaceKind::Local, Some(NotEntered::Mount))
        );
    }
    assert_eq!(of("mnt/entered/movie.mkv").unwrap().drive, PlaceKind::Lan);
    assert_eq!(of("mnt/plain"), None);

    // the summary of the folder names them, the server first; not the one that is gone
    let id = find(&r, "mnt");
    let sum = sk_store::subtree::summarize(&r, id, |_| 0, 1, 0, None, 1 << 10).unwrap();
    assert_eq!(sum.skipped.len(), 3);
    let told = sk_core::view::places::skipped(&r, &sum.skipped);
    let paths: Vec<&str> = told.iter().map(|t| t.1.as_str()).collect();
    assert_eq!(paths, ["/mnt/nas", "/mnt/disk2"]);
}

/// A drive's place comes with the volume of the scan's root.
#[test]
fn items_of_a_drive_that_is_not_this_computers() {
    let _one = ONE.lock();
    let _reset = Reset;
    set_sync_folders(Some(Vec::new()));
    set_mount_places(Some(Vec::new()));
    let root = if cfg!(windows) { "Z:\\" } else { "/srv/nas" };
    let store = build_with(&d([("a.bin", f(5000))]), root, 4096, &[]);
    let r = store.read();
    let volume = VolumeInfo {
        mount_point: root.into(),
        remote_path: r"\\nas\media".into(),
        ..VolumeInfo::default()
    }
    .at(Place::new(PlaceKind::Lan, "SMB"));
    let p = facts(&r, find(&r, "a.bin"), Some(&volume), None).unwrap();
    assert_eq!(p.drive, PlaceKind::Lan);
    assert_eq!(
        (p.service.as_str(), p.server.as_str()),
        ("SMB", r"\\nas\media")
    );
    let top: Vec<NodeId> = r.roots().collect();
    assert!(facts(&r, top[0], Some(&volume), None).is_some());
    assert_eq!(facts(&r, 0, Some(&volume), None), None);
}
