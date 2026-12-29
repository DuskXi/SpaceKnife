//! A scan of several drives: each one is read the fastest way there is for it, at the same time,
//! and each physical disk keeps to the load limit on its own.

mod common;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use serde_json::{Value, json};
use sk_core::scan::{ScanOptions, Scanner};
use sk_server::app::Tuning;

/// The tree of a root as its $MFT gives it: complete, all at once.
fn tree_of(path: &str) -> sk_store::Store {
    let s = Scanner::new(&[path], ScanOptions::default()).unwrap();
    s.run(None, Duration::from_millis(250));
    s.store().clone()
}

async fn serve(tune: impl FnOnce(&mut Tuning)) -> sk_server::ServerHandle {
    init();
    let opts = sk_server::ServeOptions {
        token: TOKEN.to_owned(),
        ..sk_server::ServeOptions::default()
    };
    server_tuned(opts, tune).await
}

struct Drives {
    _tmp: tempfile::TempDir,
    roots: Vec<String>,
    facts: TreeFacts,
}

fn drives(n: usize) -> Drives {
    let tmp = tempfile::tempdir().unwrap();
    let mut facts = None;
    let roots = (0..n)
        .map(|i| {
            let f = build_tree(&tmp.path().join(format!("drive{i}")));
            let root = f.root.to_string_lossy().into_owned();
            facts = Some(f);
            root
        })
        .collect();
    Drives {
        _tmp: tmp,
        roots,
        facts: facts.unwrap(),
    }
}

async fn start(c: &Client, roots: &[String]) -> String {
    let p = json!({"roots": roots, "auto_snapshot": false});
    let started = c.ok("scan.start", p).await;
    started["scan_id"].as_str().unwrap().to_owned()
}

fn root<'a>(status: &'a Value, path: &str) -> &'a Value {
    let all = status["roots"].as_array().unwrap();
    all.iter().find(|r| r["path"] == path).unwrap()
}

fn all_there(status: &Value, d: &Drives) {
    assert_eq!(status["state"], "done", "{status}");
    assert_eq!(
        status["files"],
        d.facts.files * d.roots.len() as i64,
        "{status}"
    );
    for r in status["roots"].as_array().unwrap() {
        assert_eq!(r["done"], true, "{r}");
        let items = r["items"].as_i64().unwrap();
        assert_eq!(items, d.facts.files + d.facts.dirs, "{r}");
        assert!(r["elapsed_s"].as_f64().unwrap() <= status["elapsed_s"].as_f64().unwrap() + 0.1);
    }
}

async fn until(c: &Client, id: &str, what: &str, ok: impl Fn(&Value) -> bool) -> Value {
    let mut status = json!(null);
    for _ in 0..800 {
        status = c.ok("scan.status", json!({"scan_id": id})).await;
        if ok(&status) {
            return status;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("{what}: {status}");
}

#[tokio::test]
async fn a_drive_that_can_be_read_fast_is_and_one_that_cannot_is_listed() {
    // 「drive1」 can't be read that way; the last one comes in while the listing is long through
    let hold = Arc::new(AtomicBool::new(true));
    let held = hold.clone();
    let srv = serve(move |t| {
        t.fast_read = Some(Arc::new(move |path: &str| {
            if path.ends_with("drive1") {
                return Err("no rights here".into());
            }
            while path.ends_with("drive2") && held.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(tree_of(path))
        }));
    })
    .await;
    let c = Client::open(&srv.url).await;
    let d = drives(3);
    let id = start(&c, &d.roots).await;
    let going = until(&c, &id, "the first two", |s| {
        root(s, &d.roots[0])["done"] == true && root(s, &d.roots[1])["done"] == true
    })
    .await;
    assert_eq!(going["state"], "scanning", "{going}");
    assert_eq!(going["method"], "hard", "{going}");
    assert_eq!(root(&going, &d.roots[2])["done"], false, "{going}");
    assert_eq!(root(&going, &d.roots[2])["phase"], "mft", "{going}");
    hold.store(false, Ordering::SeqCst);
    let status = wait_done(&c, &id).await;
    all_there(&status, &d);
    for (i, way) in ["mft", "hard", "mft"].into_iter().enumerate() {
        let r = root(&status, &d.roots[i]);
        assert_eq!(r["method"], way, "{r}");
        assert_eq!(r["phase"], "", "{r}");
        let why = r["fallback"].as_str().unwrap();
        assert_eq!(why.contains("no rights here"), i == 1, "{r}");
    }
    // the scan says which one, and why
    let fallback = status["fallback"].as_str().unwrap();
    assert!(fallback.contains("drive1") && fallback.contains("no rights here"));
    srv.shutdown();
}

#[tokio::test]
async fn every_drive_read_fast_makes_a_fast_scan() {
    let srv = serve(|t| t.fast_read = Some(Arc::new(|p: &str| Ok(tree_of(p))))).await;
    let c = Client::open(&srv.url).await;
    let d = drives(2);
    let id = start(&c, &d.roots).await;
    let status = wait_done(&c, &id).await;
    all_there(&status, &d);
    assert_eq!(status["method"], "mft");
    assert_eq!(status["fallback"], "");
    // asked for a hard scan, none of them is
    let p = json!({"roots": d.roots, "method": "hard", "auto_snapshot": false});
    let id = c.ok("scan.start", p).await["scan_id"].clone();
    let status = wait_done(&c, id.as_str().unwrap()).await;
    all_there(&status, &d);
    assert_eq!(status["method"], "hard");
    assert!(d.roots.iter().all(|r| root(&status, r)["method"] == "hard"));
    srv.shutdown();
}

#[tokio::test]
async fn a_bug_in_a_fast_read_costs_that_drive_its_speed_only() {
    let srv = serve(|t| t.fast_read = Some(Arc::new(|_: &str| panic!("injected read bug")))).await;
    let c = Client::open(&srv.url).await;
    let d = drives(2);
    let id = start(&c, &d.roots).await;
    let status = wait_done(&c, &id).await;
    all_there(&status, &d);
    for r in &d.roots {
        let r = root(&status, r);
        assert_eq!(r["method"], "hard", "{r}");
        assert!(
            r["fallback"]
                .as_str()
                .unwrap()
                .contains("injected read bug")
        );
    }
    srv.shutdown();
}

#[tokio::test]
async fn stopped_while_a_drive_is_read_and_continued() {
    let hold = Arc::new(AtomicBool::new(true));
    let reads = Arc::new(Mutex::new(Vec::<String>::new()));
    let (held, seen) = (hold.clone(), reads.clone());
    let srv = serve(move |t| {
        t.fast_read = Some(Arc::new(move |path: &str| {
            seen.lock().unwrap().push(path.to_owned());
            while path.ends_with("drive1") && held.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(tree_of(path))
        }));
    })
    .await;
    let c = Client::open(&srv.url).await;
    let d = drives(2);
    let id = start(&c, &d.roots).await;
    until(&c, &id, "the first drive", |s| {
        root(s, &d.roots[0])["done"] == true && reads.lock().unwrap().len() == 2
    })
    .await;
    c.ok("scan.cancel", json!({"scan_id": id})).await;
    hold.store(false, Ordering::SeqCst);
    // stopped at once; what was being read is given back a moment later
    let h = srv.server.scans.get(&id).unwrap();
    let status = until(&c, &id, "stopped", |s| {
        s["state"] == "cancelled" && !h.running()
    })
    .await;
    assert_eq!(root(&status, &d.roots[0])["done"], true, "{status}");
    assert_eq!(root(&status, &d.roots[1])["done"], false, "{status}");
    assert!(status["pending_dirs"].as_i64().unwrap() > 0, "{status}");
    c.ok("scan.continue", json!({"scan_id": id})).await;
    let status = until(&c, &id, "continued", |s| s["state"] == "done").await;
    all_there(&status, &d);
    // the drive that was through is not read again
    let reads = reads.lock().unwrap().clone();
    let first = reads.iter().filter(|p| **p == d.roots[0]).count();
    assert_eq!((first, reads.len()), (1, 3), "{reads:?}");
    srv.shutdown();
}

/// Says every path is on the disk it knows; counts nothing.
struct OneDisk(sk_core::io::sampler::RefSet);

impl sk_core::io::DiskSampler for OneDisk {
    fn name(&self) -> &'static str {
        "one"
    }
    fn sample(
        &mut self,
    ) -> std::collections::HashMap<sk_core::io::DiskId, sk_core::io::DiskSample> {
        std::collections::HashMap::new()
    }
    fn refs(&self) -> Vec<sk_core::io::DiskRef> {
        self.0.refs()
    }
    fn disk_ref(&self, disk: &str) -> Option<sk_core::io::DiskRef> {
        self.0.get(disk)
    }
    fn watch(&mut self, r: sk_core::io::DiskRef) {
        self.0.watch(r)
    }
}

#[tokio::test]
async fn roots_on_one_disk_share_its_limit() {
    let made = Arc::new(AtomicUsize::new(0));
    let count = made.clone();
    let srv = serve(move |t| {
        t.io_sampling = true;
        t.io_sampler = Some(Arc::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
            Box::new(OneDisk(Default::default())) as Box<dyn sk_core::io::DiskSampler>
        }));
    })
    .await;
    let c = Client::open(&srv.url).await;
    for _ in 0..400 {
        if srv.server.scans.io.running() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(made.load(Ordering::SeqCst), 1);
    let d = drives(3);
    let id = start(&c, &d.roots).await;
    let h = srv.server.scans.get(&id).unwrap();
    assert_eq!(h.disks.len(), 1, "one physical disk");
    assert_eq!(h.disks[0].roots, [0, 1, 2]);
    let status = wait_done(&c, &id).await;
    all_there(&status, &d);
    let disk = root(&status, &d.roots[0])["disk"].clone();
    assert_ne!(disk, "");
    assert!(d.roots.iter().all(|r| root(&status, r)["disk"] == disk));
    srv.shutdown();
}
