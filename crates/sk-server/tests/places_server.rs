//! What is not (only) on this computer (docs/places.md), over the protocol and through the tools: a
//! folder a cloud service keeps in sync, from the scan to the delete basket; a drive on a server.

mod common;

use common::*;
use serde_json::{Value, json};
use sk_core::cloud::{SyncFolder, set_sync_folders};
use sk_core::place::Place;
use sk_core::volume::{VolumeInfo, set_volumes};
use sk_protocol::place::PlaceKind;
use sk_server::tools::{Mode, Toolbox};

/// The made-up folders and drives are the process's: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        set_sync_folders(None);
        set_volumes(None);
    }
}

async fn node(c: &Client, scan: &str, path: &std::path::Path) -> Value {
    let p = json!({"scan_id": scan, "path": path.to_string_lossy()});
    c.ok("tree.find", p).await["node"].clone()
}

#[tokio::test]
async fn a_synced_folder_from_the_scan_to_the_basket() {
    let _one = LOCK.lock().await;
    let _reset = Reset;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let dir = tempfile::tempdir().unwrap();
    make_tree(
        dir.path(),
        &[
            ("OneDrive/a.txt", 5000),
            ("OneDrive/sub/b.txt", 3000),
            ("own/c.txt", 2000),
        ],
    );
    let cloud = dir.path().join("OneDrive");
    set_sync_folders(Some(vec![SyncFolder {
        path: cloud.to_string_lossy().into_owned(),
        service: "OneDrive".into(),
        free_up: true,
    }]));
    let st = scan(&c, dir.path()).await;
    let id = st["scan_id"].as_str().unwrap().to_owned();
    assert_eq!(st["roots"][0]["synced_by"], "");
    let at = |p: &str| dir.path().join(p);

    let of = async |p: &str| {
        let n = node(&c, &id, &at(p)).await["id"].clone();
        c.ok("tree.node", json!({"scan_id": id, "node": n})).await["place"].clone()
    };
    let inside = of("OneDrive/sub/b.txt").await;
    assert_eq!(
        inside["synced"],
        json!([{"service": "OneDrive", "relation": "inside", "free_up": true}])
    );
    assert_eq!(of("own/c.txt").await, Value::Null);
    assert_eq!(of("OneDrive").await["synced"][0]["relation"], "root");

    // the basket says it of the items it is true of, and drops it with the item
    let mut nodes = Vec::new();
    for p in ["OneDrive/a.txt", "own/c.txt"] {
        nodes.push(node(&c, &id, &at(p)).await["id"].clone());
    }
    let r = c
        .ok("basket.add", json!({"scan_id": id, "nodes": nodes}))
        .await;
    let places: Vec<(&str, &Value)> = r["state"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["name"].as_str().unwrap(), &i["place"]))
        .collect();
    assert_eq!(places.len(), 2);
    for (name, place) in places {
        assert_eq!(place.is_null(), name == "c.txt", "{name}: {place}");
    }

    // an assistant is told, and what deleting it means
    let tools = Toolbox::new(srv.server.clone(), Mode::App, "test");
    let run = async |name: &str, args: Value| tools.run(name.into(), args).await.unwrap();
    let top = dir.path().to_string_lossy().into_owned();
    let d = run("describe", json!({"scan_id": id, "path": top})).await;
    assert_eq!(d["location"]["holds_synced_folder_of"], json!(["OneDrive"]));
    let own = at("own").to_string_lossy().into_owned();
    let d = run("describe", json!({"scan_id": id, "path": own})).await;
    assert!(d.get("location").is_none());
    let b = run("deletion_basket", json!({})).await;
    let text = b["items"].to_string();
    assert_eq!(text.matches("if_deleted").count(), 1);
    assert!(text.contains("other devices"), "{text}");
    c.ok("basket.clear", json!({})).await;

    // the synced folder scanned on its own: the root says who syncs it
    let st = scan(&c, &cloud).await;
    assert_eq!(st["roots"][0]["synced_by"], "OneDrive");
}

#[tokio::test]
async fn a_drive_on_a_server() {
    let _one = LOCK.lock().await;
    let _reset = Reset;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let dir = tempfile::tempdir().unwrap();
    make_tree(dir.path(), &[("a.txt", 5000)]);
    let volume = VolumeInfo {
        mount_point: dir.path().to_string_lossy().into_owned(),
        fs_type: "NTFS".into(),
        total: 1 << 40,
        free: 1 << 39,
        is_remote: true,
        remote_path: r"\\nas\media".into(),
        ..VolumeInfo::default()
    }
    .at(Place::new(PlaceKind::Lan, "SMB"));
    set_volumes(Some(vec![volume]));
    let list = c.ok("volume.list", json!({})).await;
    let v = &list["volumes"][0];
    assert_eq!(
        (v["place"].as_str(), v["service"].as_str()),
        (Some("lan"), Some("SMB"))
    );

    let st = scan(&c, dir.path()).await;
    let id = st["scan_id"].as_str().unwrap().to_owned();
    assert_eq!(st["roots"][0]["volume"]["place"], "lan");
    let n = node(&c, &id, &dir.path().join("a.txt")).await["id"].clone();
    let r = c
        .ok("basket.add", json!({"scan_id": id, "nodes": [n]}))
        .await;
    let place = &r["state"]["items"][0]["place"];
    assert_eq!(
        (place["drive"].as_str(), place["server"].as_str()),
        (Some("lan"), Some(r"\\nas\media"))
    );
    assert_eq!(r["state"]["volumes"][0]["place"], "lan");

    let tools = Toolbox::new(srv.server.clone(), Mode::App, "test");
    let drives = tools.run("list_drives".into(), json!({})).await.unwrap();
    assert_eq!(
        drives["drives"][0]["location"],
        r"on \\nas\media, a server in the local network (SMB)"
    );
    // its volume is not one of this computer's in the page's totals
    let m = c.ok("machine.disks", json!({})).await;
    assert_eq!(m["volumes"][0]["volume"]["place"], "lan");
    assert_eq!(m["classes"], Value::Null);
    c.ok("basket.clear", json!({})).await;
}
