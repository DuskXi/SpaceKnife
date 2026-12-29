//! The class tree over the WebSocket (docs/class-tree-and-places.md, section 4): what the numbers
//! in frames, summaries and nodes stand for, that every level adds up, and paths in parts.

mod common;

use common::*;
use serde_json::{Value, json};
use sk_protocol::binary::decode_frame;
use sk_server::tools::{Mode, Toolbox};
use sk_store::testing::{Spec, build_with, d, f};

/// The class table is process-wide: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const MB: i64 = 1 << 20;

fn root() -> &'static str {
    if cfg!(windows) {
        r"D:\data"
    } else {
        "/srv/data"
    }
}

fn many(n: usize, ext: &str, size: i64) -> Spec {
    Spec::Dir((0..n).map(|i| (format!("f{i}.{ext}"), f(size))).collect())
}

async fn open(c: &Client, spec: &Spec) -> Value {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("tree.sks");
    let store = build_with(spec, root(), 4096, &[]);
    sk_store::snapshot::save(&store.read(), &file, &Default::default()).unwrap();
    c.ok("snapshot.load", json!({"path": file})).await["scan_id"].clone()
}

fn tree() -> Spec {
    let deep = |s: Spec| d([("a", d([("b", d([("c", d([("d", d([("e", s)]))]))]))]))]);
    d([
        ("photos", many(12, "jpg", 5 * MB)),
        ("logs", many(3000, "log", 20_000)),
        (
            "models",
            d([("big.safetensors", f(300 * MB)), ("notes.md", f(MB))]),
        ),
        // too deep to be drawn open: seven tenths Rust, three tenths Python
        (
            "code",
            deep(d([
                ("rs", many(7, "rs", 10 * MB)),
                ("py", many(3, "py", 10 * MB)),
            ])),
        ),
        (
            "mixed",
            d([("small", d([("x", many(3, "log", 9000))])), ("none", d([]))]),
        ),
    ])
}

fn index(tree: &Value, level: &str, id: &str) -> u64 {
    let list = tree[level].as_array().unwrap();
    let at = list.iter().position(|n| n["id"] == id);
    at.unwrap_or_else(|| panic!("no {id} in {level}")) as u64
}

#[tokio::test]
async fn frames_summaries_and_nodes_agree() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let t = c.ok("classes.tree", json!({})).await;
    let rust = index(&t, "details", "code/rust");
    let source = index(&t, "mids", "code/source");
    let code = index(&t, "tops", "code");
    assert_eq!(t["details"][rust as usize]["up"], source);
    assert_eq!(t["mids"][source as usize]["up"], code);
    let classes = c.ok("classes.get", json!({})).await;
    let ids = |v: &Value| -> Vec<Value> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].clone())
            .collect()
    };
    assert_eq!(ids(&t["tops"]), ids(&classes["classes"]));

    let scan = open(&c, &tree()).await;
    let update = c
        .ok(
            "view.open",
            json!({"scan_id": scan, "viewport": {"width": 1200, "height": 800}}),
        )
        .await;
    assert_eq!(update["frame"]["class_tree"], t["version"], "{update}");
    assert_eq!(update["frame"]["known"], json!([]));
    let buf = c.binary(5.0).await;
    let frame = decode_frame(&buf).unwrap();
    let u1 = |n: &str| -> Vec<u8> { frame.column(n).unwrap().to_vec().unwrap() };
    let (kind, cls) = (u1("kind"), u1("cls"));
    let (top, top_share) = (u1("top"), u1("top_share"));
    let (mid, detail, detail_share) = (u1("mid"), u1("detail"), u1("detail_share"));
    let place: Vec<u16> = frame.column("place").unwrap().to_vec().unwrap();
    assert!(place.iter().all(|p| *p == 0) && u1("place_part").iter().all(|p| *p == 0));
    let mut closed = 0;
    for i in 0..kind.len() {
        match kind[i] {
            0 => {
                // a file is all of its class, and that is the class it always had
                assert_eq!((top[i], top_share[i], detail_share[i]), (cls[i], 100, 100));
                assert_eq!(t["details"][detail[i] as usize]["up"], u64::from(mid[i]));
                assert_eq!(t["mids"][mid[i] as usize]["up"], u64::from(top[i]));
            }
            2 if u64::from(top[i]) == code => {
                closed += 1;
                assert_eq!(
                    (u64::from(detail[i]), detail_share[i], top_share[i]),
                    (rust, 70, 100)
                );
            }
            _ => {}
        }
    }
    assert_eq!(closed, 1, "{kind:?}");
    // small items have theirs too
    let small = kind.iter().position(|k| *k == 4).expect("small items");
    assert_eq!(t["details"][detail[small] as usize]["id"], "exec/log");

    // every level of the summary adds up to the same
    let s = c
        .ok("tree.summary", json!({"scan_id": scan, "node": 0}))
        .await;
    let levels = &s["levels"];
    assert_eq!(levels["version"], t["version"]);
    let sum = |level: &str, what: &str| -> i64 {
        levels[level]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x[what].as_i64().unwrap())
            .sum()
    };
    for what in ["files", "bytes"] {
        assert_eq!(sum("tops", what), sum("mids", what));
        assert_eq!(sum("mids", what), sum("details", what));
        assert!(sum("tops", what) > 0);
    }
    // the classes as before
    for old in s["classes"].as_array().unwrap() {
        let i = index(&t, "tops", old["class_id"].as_str().unwrap());
        let new = levels["tops"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["index"] == i);
        let new = new.unwrap_or_else(|| panic!("{old}"));
        assert_eq!(
            (&new["bytes"], &new["files"]),
            (&old["bytes"], &old["files"])
        );
    }

    let sep = if cfg!(windows) { '\\' } else { '/' };
    let path = format!("{}{sep}code", root());
    let node = c
        .ok("tree.find", json!({"scan_id": scan, "path": path}))
        .await["node"]["id"]
        .clone();
    let n = c
        .ok("tree.node", json!({"scan_id": scan, "node": node}))
        .await;
    assert_eq!(
        n["class_at"]["detail"],
        json!({"index": rust, "percent": 70}),
        "{n}"
    );
    assert_eq!(n["class_at"]["top"], json!({"index": code, "percent": 100}));
    let empty = format!("{}{sep}mixed{sep}none", root());
    let node = c
        .ok("tree.find", json!({"scan_id": scan, "path": empty}))
        .await["node"]["id"]
        .clone();
    let n = c
        .ok("tree.node", json!({"scan_id": scan, "node": node}))
        .await;
    assert_eq!(n["class_at"], Value::Null);
    srv.shutdown();
}

#[tokio::test]
async fn paths_in_parts() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let scan = open(&c, &tree()).await;
    let elsewhere = if cfg!(windows) {
        r"E:\not\here"
    } else {
        "/not/here"
    };
    let models = if cfg!(windows) {
        r"D:\data\models"
    } else {
        "/srv/data/models"
    };
    let r = c
        .ok(
            "path.marks",
            json!({"scan_id": scan, "nodes": [1, 999_999], "paths": [models, elsewhere]}),
        )
        .await;
    let m = r["marks"].as_array().unwrap();
    assert_eq!(m.len(), 4);
    let parts = if cfg!(windows) {
        json!([r"D:\", "data"])
    } else {
        json!(["/", "srv", "data"])
    };
    assert_eq!((&m[0]["path"], &m[0]["parts"]), (&json!(root()), &parts));
    assert_eq!(m[1]["parts"], json!([]), "no such node");
    assert!(
        m[2]["node"].is_u64() && m[2]["parts"].as_array().unwrap().last() == Some(&json!("models"))
    );
    assert_eq!(m[3]["node"], Value::Null);
    assert_eq!(m[3]["parts"].as_array().unwrap().len(), 3);
    srv.shutdown();
}

fn path(rel: &str) -> String {
    let sep = if cfg!(windows) { "\\" } else { "/" };
    format!("{}{sep}{}", root(), rel.replace('/', sep))
}

fn places_tree() -> Spec {
    let game = || d([("Content", many(4, "pak", 90 * MB))]);
    d([
        (
            "SteamLibrary",
            d([(
                "steamapps",
                d([
                    ("appmanifest_1.acf", f(100)),
                    ("common", d([("One", game()), ("Two", game())])),
                ]),
            )]),
        ),
        (
            "app",
            d([
                ("Cargo.toml", f(100)),
                ("weights.safetensors", f(200 * MB)),
                (
                    "target",
                    d([("CACHEDIR.TAG", f(100)), ("a.png", f(100 * MB))]),
                ),
            ]),
        ),
        ("Docker", d([("notes.txt", f(MB))])),
    ])
}

#[tokio::test]
async fn known_places() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let scan = open(&c, &places_tree()).await;
    let update = c
        .ok(
            "view.open",
            json!({"scan_id": scan, "viewport": {"width": 1600, "height": 1000}}),
        )
        .await;
    let known = update["frame"]["known"].as_array().unwrap().clone();
    let at = |id: &str| known.iter().position(|k| k["id"] == id);
    let steam = at("steam-library").unwrap_or_else(|| panic!("{known:?}"));
    assert_eq!(known[steam]["note"], "2 个游戏");
    assert_eq!(known[steam]["kind"], "game");
    assert!(at("steam-game").is_some() && at("cargo-project").is_some());
    assert!(at("docker-desktop").is_none());
    let buf = c.binary(5.0).await;
    let frame = decode_frame(&buf).unwrap();
    let place: Vec<u16> = frame.column("place").unwrap().to_vec().unwrap();
    let part: Vec<u8> = frame.column("place_part").unwrap().to_vec().unwrap();
    let node: Vec<i32> = frame.column("node").unwrap().to_vec().unwrap();
    let of = |i: usize| -> Vec<(i32, u8)> {
        let rows = (0..place.len()).filter(|&r| usize::from(place[r]) == i + 1);
        rows.map(|r| (node[r], part[r])).collect()
    };
    // three folders are one place: the first, one between, the last
    let rows = of(steam);
    let id = |v: &Value| v.as_i64().unwrap() as i32;
    assert_eq!(rows.iter().map(|r| r.1).collect::<Vec<_>>(), [1, 0, 2]);
    assert_eq!(rows[0].0, id(&known[steam]["first"]));
    assert_eq!(rows[2].0, id(&known[steam]["last"]));

    let r = c
        .ok(
            "path.marks",
            json!({"scan_id": scan, "paths": [path("SteamLibrary/steamapps/common/One/Content"), path("app/target")]}),
        )
        .await;
    let spans = |i: usize| -> Vec<(String, i64, i64)> {
        let all = r["marks"][i]["spans"].as_array().unwrap();
        let one = |s: &Value| {
            let id = s["place"]["id"].as_str().unwrap().to_owned();
            (id, s["from"].as_i64().unwrap(), s["to"].as_i64().unwrap())
        };
        all.iter().map(one).collect()
    };
    let top = r["marks"][0]["parts"].as_array().unwrap().len() as i64 - 5;
    assert_eq!(
        spans(0),
        [
            ("steam-library".into(), top, top + 2),
            ("steam-game".into(), top + 3, top + 3)
        ]
    );
    assert_eq!(
        spans(1),
        [
            ("cargo-project".into(), top, top),
            ("cargo-target".into(), top + 1, top + 1)
        ]
    );

    // what an assistant gets: fixed words, places and numbers
    let tools = Toolbox::new(srv.server.clone(), Mode::App, "test");
    let v = tools
        .run(
            "describe".into(),
            json!({"scan_id": scan, "path": path("app/target")}),
        )
        .await
        .unwrap();
    assert_eq!(
        v["known_places"],
        json!([
            {"id": "cargo-project", "kind": "dev", "sure": "known", "path": path("app")},
            {"id": "cargo-target", "kind": "dev", "sure": "known", "path": path("app/target")},
        ])
    );
    assert_eq!(v["by_kind"][0]["kind"], "code/build-folder", "{v}");
    srv.shutdown();
}

/// Several classes inside a class in one condition are looked for at once: with others beside them,
/// and turned round, they hold for the same files as one by one.
#[tokio::test]
async fn several_kinds_in_one_filter() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let scan = open(&c, &tree()).await;
    let port = json!({"width": 1200, "height": 800});
    let v = c.ok("view.open", json!({"scan_id": scan, "viewport": port}));
    let view = v.await["state"]["view_id"].clone();
    let total = async |filter: &str| -> i64 {
        let ask = json!({"view_id": view, "filter": filter});
        c.ok("view.lit", ask).await["total"].as_i64().unwrap()
    };
    let (rust, python, logs) = (
        total(":class:code/rust").await,
        total(":class:code/python").await,
        total("*.log").await,
    );
    assert!(rust >= 70 * MB && python >= 30 * MB && logs > 0);
    let both = ":class:code/rust;:class:code/python";
    assert_eq!(total(both).await, rust + python);
    let all = total(":class:code/rust;|:class:code/python").await;
    assert_eq!(all, rust);
    srv.shutdown();
}

#[tokio::test]
async fn what_projects_count_as() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let scan = open(&c, &places_tree()).await;
    let classes = async || -> Value {
        let s = c
            .ok("tree.summary", json!({"scan_id": scan, "node": 0}))
            .await;
        let all = s["classes"].as_array().unwrap().iter();
        let mb = |c: &Value| c["bytes"].as_i64().unwrap() / MB;
        let named = all.map(|c| (c["class_id"].as_str().unwrap().to_owned(), json!(mb(c))));
        named
            .filter(|(k, _)| ["code", "data", "image"].contains(&&**k))
            .collect()
    };
    assert_eq!(classes().await, json!({"code": 100, "data": 200}));
    let version = c.ok("classes.tree", json!({})).await["version"].clone();
    for (way, want) in [
        ("all", json!({"code": 300})),
        ("files", json!({"code": 0, "data": 200, "image": 100})),
        ("files_and_output", json!({"code": 100, "data": 200})),
    ] {
        c.ok(
            "settings.update",
            json!({"values": {"classes.projects": way}}),
        )
        .await;
        c.event("classes.changed", 5.0).await;
        assert_eq!(classes().await, want, "{way}");
        // the numbers are of another tree now
        let now = c.ok("classes.tree", json!({})).await["version"].clone();
        assert_ne!(now, version);
    }
    srv.shutdown();
}
