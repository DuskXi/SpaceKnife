//! What comes from SpaceKnife itself, signed (docs/plugins.md, section 12, group G, 1 to 4 and 12),
//! from two places made here and with keys made here.

mod common;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use common::*;
use parking_lot::Mutex;
use ring::signature::{Ed25519KeyPair, KeyPair as _};
use serde_json::{Value, json};
use sk_core::plugins::package::{Files, sha256};
use sk_core::plugins::page::Addresses;
use sk_core::plugins::signed::{Key, Keys, Pair, Paper, message};
use sk_server::plugins::outside::Outside;
use sk_server::plugins::shelf::LocalCatalog;
use sk_server::plugins::updates::check_by_itself;
use sk_server::{ServeOptions, ServerHandle};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

/// The home folder is the process's: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn key(n: u8) -> Ed25519KeyPair {
    Ed25519KeyPair::from_seed_unchecked(&[n; 32]).unwrap()
}

fn keys() -> Keys {
    let key = |name, n| Key {
        name,
        public: key(n).public_key().as_ref().try_into().unwrap(),
    };
    Keys {
        official: Some(Pair {
            used: key("official-1", 1),
            spare: key("official-2", 2),
        }),
        listed: Some(Pair {
            used: key("listed-1", 3),
            spare: key("listed-2", 4),
        }),
    }
}

fn sign(paper: Paper, content: &Value) -> Vec<u8> {
    let (name, n) = match paper {
        Paper::Listed => ("listed-1", 3),
        _ => ("official-1", 1),
    };
    let text = content.to_string();
    let sig = key(n).sign(&message(paper, &text));
    let sig = base64::engine::general_purpose::STANDARD.encode(sig.as_ref());
    json!({"signed": text, "signatures": [{"key": name, "sig": sig}]})
        .to_string()
        .into_bytes()
}

#[derive(Default)]
struct Shared {
    files: Mutex<BTreeMap<String, Vec<u8>>>,
    /// a request for this path is never answered
    silent: Mutex<Option<String>>,
    log: Mutex<Vec<String>>,
}

/// One of the places the files are in.
struct Place {
    base: String,
    s: Arc<Shared>,
}

impl Place {
    async fn new() -> Place {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/plugins", listener.local_addr().unwrap());
        let s = Arc::new(Shared::default());
        let shared = s.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let s = shared.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut buf = [0u8; 4096];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        match stream.read(&mut buf).await {
                            Ok(n) if n > 0 => head.extend(&buf[..n]),
                            _ => return,
                        }
                    }
                    let head = String::from_utf8(head).unwrap();
                    let path = head.split(' ').nth(1).unwrap();
                    let path = path.strip_prefix("/plugins/").unwrap().to_owned();
                    assert!(!head.to_lowercase().contains("cookie"));
                    s.log.lock().push(path.clone());
                    if s.silent.lock().as_ref() == Some(&path) {
                        return std::future::pending().await;
                    }
                    let file = s.files.lock().get(&path).cloned();
                    let status = if file.is_some() {
                        "200 OK"
                    } else {
                        "404 Not Found"
                    };
                    let body = file.unwrap_or_default();
                    let head = format!(
                        "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        body.len()
                    );
                    stream.write_all(head.as_bytes()).await.ok();
                    stream.write_all(&body).await.ok();
                });
            }
        });
        Place { base, s }
    }

    fn put(&self, path: &str, bytes: &[u8]) {
        self.s.files.lock().insert(path.to_owned(), bytes.to_vec());
    }

    fn log(&self) -> Vec<String> {
        std::mem::take(&mut *self.s.log.lock())
    }
}

/// Both places, and what is in them.
struct Shop {
    places: [Place; 2],
}

const ID: &str = "spaceknife.helper";

fn package(id: &str, version: &str) -> (Vec<u8>, Value) {
    let toml = format!(
        "manifest = 1\nid = \"{id}\"\nversion = \"{version}\"\nname = \"助手\"\n[requires]\napi = 1\n[page]\nentry = \"index.html\"\n"
    );
    let dir = tempfile::tempdir().unwrap();
    for (name, text) in [("plugin.toml", toml.as_str()), ("index.html", "<p>")] {
        std::fs::write(dir.path().join(name), text).unwrap();
    }
    let files = Files::read(dir.path()).unwrap();
    let bytes = sk_core::plugins::pack(&files);
    let sha = sha256(&bytes);
    let listed = json!({
        "version": version, "api": 1, "host": "", "platforms": [], "commit": "a".repeat(40),
        "file": format!("packages/{id}/{version}-{}.skplugin", &sha[..8]), "size": bytes.len(),
        "sha256": sha, "fingerprint": files.fingerprint(), "permissions": [], "hosts": [],
    });
    (bytes, listed)
}

impl Shop {
    async fn new() -> Shop {
        Shop {
            places: [Place::new().await, Place::new().await],
        }
    }

    fn put(&self, path: &str, bytes: &[u8]) {
        self.places.iter().for_each(|p| p.put(path, bytes));
    }

    fn say(&self, serial: u64, all: Value) {
        let list =
            json!({"serial": serial, "generated": "2026-12-28T00:00:00Z", "advisories": all});
        self.put(Paper::Advisories.path(), &sign(Paper::Advisories, &list));
    }

    fn catalog(&self, paper: Paper, serial: u64, id: &str, versions: &[&str]) {
        let mut all = Vec::new();
        for v in versions {
            let (bytes, listed) = package(id, v);
            self.put(listed["file"].as_str().unwrap(), &bytes);
            all.push(listed);
        }
        let c = json!({"format": 1, "serial": serial, "generated": "x", "plugins": [
            {"id": id, "name": "助手", "description": "回答问题", "repository": "https://github.com/lenny/tools", "versions": all}]});
        self.put(paper.path(), &sign(paper, &c));
    }

    fn log(&self) -> [Vec<String>; 2] {
        [self.places[0].log(), self.places[1].log()]
    }
}

async fn start(shop: &Shop) -> (ServerHandle, Client) {
    let srv = server_with(
        ServeOptions {
            token: TOKEN.to_owned(),
            no_plugin_code: None,
            local_catalog: Some(LocalCatalog {
                keys: keys(),
                places: shop.places.iter().map(|p| p.base.clone()).collect(),
                folder: None,
                start: Duration::from_millis(400),
            }),
            ..ServeOptions::default()
        },
        |_| {},
    )
    .await;
    // as on a computer that has seen nothing yet
    let _ = std::fs::remove_file(sk_core::paths::config_dir().join("plugin-catalog.json"));
    let _ = std::fs::remove_dir_all(sk_core::paths::data_dir().join("plugin-catalog"));
    srv.server.plugins.load(true);
    let c = Client::open(&srv.url).await;
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
    (srv, c)
}

async fn install(c: &Client, id: &str, version: &str) -> Value {
    let p = c
        .ok("plugin.inspect", json!({"catalog": id, "version": version}))
        .await;
    assert_eq!(p["problems"], json!([]));
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await
}

/// Nothing is asked for before the plugins page is there or a plugin is installed; then the
/// advisories first, of both places.
#[tokio::test]
async fn when_it_is_asked_for() {
    let _g = LOCK.lock().await;
    let shop = Shop::new().await;
    shop.say(1, json!([]));
    shop.catalog(Paper::Official, 1, ID, &["1.0.0"]);
    let (srv, c) = start(&shop).await;
    check_by_itself(&Outside::of(&srv.server)).await;
    let l = c.ok("plugin.list", json!({})).await;
    let k = &l["catalog"];
    assert_eq!(
        (
            &k["due"],
            &k["advisories_at"],
            &k["catalog_at"],
            &k["nowhere"]
        ),
        (&json!(true), &json!(0), &json!(0), &json!(false))
    );
    // (what the program knows by itself; none of it can be installed)
    let offers = k["offers"].as_array().unwrap();
    assert!(
        offers
            .iter()
            .all(|o| o["by_name"] == true && o["version"] == "")
    );
    assert_eq!(shop.log(), [vec![], Vec::<String>::new()]);

    let l = c.ok("plugin.catalog", json!({})).await;
    let k = &l["catalog"];
    let offer = &k["offers"][0];
    assert_eq!(
        (
            &offer["id"],
            &offer["name"],
            &offer["description"],
            &offer["version"]
        ),
        (
            &json!(ID),
            &json!("助手"),
            &json!("回答问题"),
            &json!("1.0.0")
        )
    );
    assert_eq!(
        (&offer["installed"], &offer["by_name"]),
        (&json!(""), &json!(false))
    );
    assert!(offer["size"].as_i64() > Some(0));
    assert_eq!(
        (&offer["listed"], &k["due"], &k["old"], &k["problem"]),
        (&json!(false), &json!(false), &json!(false), &json!(""))
    );
    assert!(
        k["advisories_at"].as_i64().unwrap() > 0 && k["advisories_made"] == "2026-12-28T00:00:00Z"
    );
    let all = ["advisories.json", "v1/official.json", "v1/listed.json"];
    assert_eq!(shop.log(), [all, all]);
    // not again the same day, but when the user says so
    c.ok("plugin.catalog", json!({})).await;
    assert_eq!(shop.log(), [vec![], Vec::<String>::new()]);
    c.ok("plugin.catalog", json!({"force": true})).await;
    assert_eq!(shop.log(), [all, all]);
    // with a plugin: along with the program's own check for updates
    install(&c, ID, "").await;
    shop.log();
    check_by_itself(&Outside::of(&srv.server)).await;
    assert_eq!(shop.log(), [all, all]);

    // no good advisories: the catalogs, which may be signed with a lost key, are not
    // looked at
    shop.put("advisories.json", b"{}");
    shop.catalog(Paper::Official, 2, ID, &["1.0.0", "1.1.0"]);
    let l = c.ok("plugin.catalog", json!({"force": true})).await;
    assert_ne!(l["catalog"]["problem"], "");
    assert_eq!(l["plugins"][0]["update"]["version"], "");
    assert_eq!(shop.log(), [["advisories.json"], ["advisories.json"]]);
    // one place has older advisories and an older catalog: the newer ones count
    shop.say(3, json!([]));
    let older = json!({"serial": 2, "generated": "", "advisories": [{"entry": 1, "kind": "official", "id": ID}]});
    shop.places[0].put("advisories.json", &sign(Paper::Advisories, &older));
    shop.places[0].put("v1/official.json", b"no");
    let l = c.ok("plugin.catalog", json!({"force": true})).await;
    assert_eq!(
        (
            &l["catalog"]["problem"],
            &l["plugins"][0]["update"]["version"]
        ),
        (&json!(""), &json!("1.1.0"))
    );
    assert_eq!(l["plugins"][0]["advisories"], json!([]));

    // without the program's check for updates it is only asked for when the user says so, and an old
    // list is said to be old
    c.ok(
        "settings.update",
        json!({"values": {"general.update_check": false}}),
    )
    .await;
    let notes = sk_core::paths::config_dir().join("plugin-catalog.json");
    let mut n: Value = serde_json::from_slice(&std::fs::read(&notes).unwrap()).unwrap();
    n["advisories_at"] = json!(n["advisories_at"].as_i64().unwrap() - 15 * 86_400);
    std::fs::write(&notes, n.to_string()).unwrap();
    srv.server.plugins.load(true);
    let l = c.ok("plugin.list", json!({})).await;
    assert_eq!(
        (&l["catalog"]["old"], &l["catalog"]["due"]),
        (&json!(true), &json!(false))
    );
    c.ok(
        "settings.update",
        json!({"values": {"general.update_check": true}}),
    )
    .await;
    c.ok("plugin.uninstall", json!({"id": ID})).await;
    srv.shutdown();
}

/// Before anything was ever published: that is no mistake, and isn't asked again and again.
#[tokio::test]
async fn before_there_is_any() {
    let _g = LOCK.lock().await;
    let shop = Shop::new().await;
    let (srv, c) = start(&shop).await;
    let none = [vec![], Vec::<String>::new()];
    assert_eq!(shop.log(), none, "nothing at the start");
    let state = async |force: bool| {
        let l = c.ok("plugin.catalog", json!({"force": force})).await;
        let k = &l["catalog"];
        let offers = k["offers"].as_array().unwrap();
        let version = offers.iter().find(|o| o["id"] == ID);
        assert_eq!((&k["old"], &k["due"]), (&json!(false), &json!(false)));
        (
            k["nowhere"].as_bool().unwrap(),
            k["problem"].as_str().unwrap().to_owned(),
            version.map(|o| o["version"].as_str().unwrap().to_owned()),
        )
    };
    let (nowhere, problem, _) = state(false).await;
    assert!(nowhere && problem.is_empty(), "{problem}");
    let both = ["advisories.json", "v1/official.json"];
    assert_eq!(shop.log(), [both, both]);
    assert!(state(false).await.0);
    assert_eq!(shop.log(), none, "not again at once");
    // one of the places doesn't say: then nobody knows
    for file in both {
        *shop.places[1].s.silent.lock() = Some(file.to_owned());
        let (nowhere, problem, _) = state(true).await;
        assert!(!nowhere && !problem.is_empty(), "{file}");
    }
    *shop.places[1].s.silent.lock() = None;
    assert!(state(true).await.0);
    // the catalog is there, in one place at least, and only the advisories are gone
    shop.catalog(Paper::Official, 1, ID, &["1.0.0"]);
    for p in &shop.places {
        let (nowhere, problem, version) = state(true).await;
        assert!(!nowhere && problem.contains("没有风险提示"), "{problem}");
        assert_eq!(version, None, "it isn't used");
        p.s.files.lock().clear();
    }
    assert!(state(true).await.0);

    shop.say(1, json!([]));
    shop.catalog(Paper::Official, 1, ID, &["1.0.0"]);
    let there = (false, String::new(), Some("1.0.0".to_owned()));
    assert_eq!(state(true).await, there);
    // gone from everywhere: there was something, so this is one
    for p in &shop.places {
        p.s.files.lock().clear();
    }
    let (nowhere, problem, version) = state(true).await;
    assert!(!nowhere && !problem.is_empty());
    assert_eq!(version, there.2);
    srv.shutdown();
}

/// A package comes from the first place that has the right one.
#[tokio::test]
async fn from_the_other_place() {
    let _g = LOCK.lock().await;
    let shop = Shop::new().await;
    shop.say(1, json!([]));
    shop.catalog(Paper::Official, 1, ID, &["1.0.0", "1.1.0", "2.0.0-rc.1"]);
    let (srv, c) = start(&shop).await;
    c.ok("plugin.catalog", json!({})).await;
    let (_, listed) = package(ID, "1.1.0");
    let file = listed["file"].as_str().unwrap();
    let look = || c.call("plugin.inspect", json!({"catalog": ID}));
    let good = shop.places[0].s.files.lock()[file].clone();

    let p = look().await.unwrap();
    assert_eq!(
        (&p["plugin"]["version"], &p["plugin"]["source"]["kind"]),
        (&json!("1.1.0"), &json!("official"))
    );
    assert_eq!(p["versions"], json!(["2.0.0-rc.1", "1.1.0", "1.0.0"]));
    shop.log();
    look().await.unwrap();
    assert_eq!(shop.log(), [vec![file], vec![]], "one place is enough");
    // changed, longer, gone, silent: the other place
    let mut other = good.clone();
    other[30] ^= 1;
    for bytes in [
        Some(other),
        Some([good.clone(), vec![0; 100]].concat()),
        None,
    ] {
        match bytes {
            Some(b) => shop.places[0].put(file, &b),
            None => drop(shop.places[0].s.files.lock().remove(file)),
        }
        look().await.unwrap();
        assert_eq!(shop.log(), [[file], [file]]);
    }
    *shop.places[0].s.silent.lock() = Some(file.to_owned());
    look().await.unwrap();
    assert_eq!(shop.log(), [[file], [file]]);
    // both wrong
    shop.places[1].put(file, b"PK");
    let e = look().await.unwrap_err();
    assert!(e.message.contains("不一样"), "{}", e.message);
    for id in ["spaceknife.other", "lenny.other"] {
        c.call("plugin.inspect", json!({"catalog": id}))
            .await
            .unwrap_err();
    }
    srv.shutdown();
}

/// The user is told, in the list, in the dialog and before going back; the plugin is theirs and goes
/// on working, also a view of it that is open.
#[tokio::test]
async fn told_from_afar() {
    let _g = LOCK.lock().await;
    let shop = Shop::new().await;
    shop.say(1, json!([]));
    shop.catalog(Paper::Official, 1, ID, &["1.0.0", "1.1.0"]);
    shop.catalog(Paper::Listed, 1, "lenny.helper", &["1.0.0"]);
    let (srv, c) = start(&shop).await;
    let l = c.ok("plugin.catalog", json!({})).await;
    let offers = l["catalog"]["offers"].as_array().unwrap();
    let offers = offers.iter().filter(|o| o["by_name"] == false);
    let listed: Vec<_> = offers.map(|o| o["listed"] == true).collect();
    assert_eq!(listed, [false, true]);
    let l = install(&c, "lenny.helper", "").await;
    assert_eq!(l["plugins"][0]["source"]["kind"], "listed");
    install(&c, ID, "1.0.0").await;
    let open = srv
        .server
        .plugin_host
        .open(&srv.server, ID, Addresses::Scheme);
    open.map_err(|e| e.message).unwrap();
    let find = |l: &Value| {
        let mut all = l["plugins"].as_array().unwrap().iter();
        all.find(|p| p["id"] == ID).unwrap().clone()
    };
    let entries = |all: &Value| {
        let all = all.as_array().unwrap().iter();
        all.map(|a| (a["entry"].as_i64().unwrap(), a["seen"] == true))
            .collect::<Vec<_>>()
    };

    let entry = |n: u64, version: &str| json!({"entry": n, "kind": "official", "id": ID, "versions": [version], "why": "broken", "date": "2026-12-28", "reason": {"zh": "会算错大小", "en": "wrong sizes"}});
    shop.say(2, json!([entry(1, "1.1.0"), entry(2, "1.0.0")]));
    let l = c.ok("plugin.catalog", json!({"force": true})).await;
    let p = find(&l);
    let a = &p["advisories"][0];
    assert_eq!(
        (&a["entry"], &a["reason"], &a["date"], &a["seen"]),
        (
            &json!(2),
            &json!("会算错大小"),
            &json!("2026-12-28"),
            &json!(false)
        )
    );
    assert_eq!(a["advice"], "换一个版本");
    assert_eq!(
        (&p["enabled"], &p["state"], &p["update"]["version"]),
        (&json!(true), &json!("good"), &json!("1.1.0"))
    );
    assert!(srv.server.plugins.get(ID).unwrap().works());
    assert_eq!(srv.server.plugin_host.all().len(), 1, "the open view stays");
    // read and put away
    let l = c
        .ok("plugin.seen", json!({"id": ID, "marks": [a["mark"]]}))
        .await;
    assert_eq!(entries(&find(&l)["advisories"]), [(2, true)]);

    // the version there is to update to: told first, and it can be had
    let p = c.ok("plugin.inspect", json!({"catalog": ID})).await;
    assert_eq!(
        (&p["plugin"]["version"], entries(&p["plugin"]["advisories"])),
        (&json!("1.1.0"), vec![(1, false)])
    );
    let l = c
        .ok(
            "plugin.install",
            json!({"preview_id": p["preview_id"], "seen": [p["plugin"]["advisories"][0]["mark"]]}),
        )
        .await;
    let p = find(&l);
    assert_eq!(
        (
            entries(&p["advisories"]),
            entries(&p["previous_advisories"])
        ),
        (vec![(1, true)], vec![(2, true)])
    );
    let l = c.ok("plugin.rollback", json!({"id": ID})).await;
    assert_eq!(
        (&find(&l)["version"], &find(&l)["enabled"]),
        (&json!("1.0.0"), &json!(true))
    );
    assert_eq!(
        (&p["previous_apart"], &find(&l)["previous_apart"]),
        (&json!(false), &json!(true))
    );
    // to the same version again: its data of then would go
    let p = c.ok("plugin.inspect", json!({"catalog": ID})).await;
    let r = &p["replaces"];
    assert_eq!(
        (&r["version"], &r["loses"]),
        (&json!("1.0.0"), &json!("1.1.0"))
    );
    for id in [ID, "lenny.helper"] {
        c.ok("plugin.uninstall", json!({"id": id})).await;
    }
    srv.shutdown();
}
