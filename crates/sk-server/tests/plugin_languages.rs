//! What is said of plugins, theirs and the program's words, is in the interface language, and in
//! another one as soon as the user switches (docs/plugins.md, section 4). The other tests' process
//! has its language forced; this one goes by the setting, as the program does. (Plugins from a git
//! repository: `plugin_repo.rs`, where there is one.)

mod common;

use std::path::Path;
use std::sync::Once;
use std::time::Duration;

use base64::Engine as _;
use common::*;
use ring::signature::{Ed25519KeyPair, KeyPair as _};
use serde_json::{Value, json};
use sk_core::plugins::package::{Files, sha256};
use sk_core::plugins::signed::{Key, Keys, Pair, Paper, message};
use sk_server::plugins::shelf::LocalCatalog;
use sk_server::{ServeOptions, ServerHandle};

/// The home folder and the language are the process's: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// All the words an author can write.
struct Words {
    name: &'static str,
    description: &'static str,
    why: &'static str,
    address: &'static str,
    setting: &'static str,
    more: &'static str,
    choice: &'static str,
    command: &'static str,
}

const ZH: Words = Words {
    name: "空间报告",
    description: "看空间用在哪里",
    why: "要看有哪些文件",
    address: "报告的服务",
    setting: "报告多长",
    more: "长的看得细",
    choice: "短的",
    command: "写一份报告",
};
const EN: Words = Words {
    name: "Space report",
    description: "Where the space went",
    why: "It has to see the files",
    address: "Report service",
    setting: "Length",
    more: "A long one goes into detail",
    choice: "Short",
    command: "Write a report",
};

/// The three ways to write one: Chinese with English, English with Chinese, one language only. (With
/// tags that aren't quite the interface's.)
type Way = (
    &'static str,
    &'static Words,
    Option<(&'static str, &'static Words)>,
);
const WAYS: [Way; 3] = [
    ("a", &ZH, Some(("en-US", &EN))),
    ("b", &EN, Some(("zh-Hans", &ZH))),
    ("c", &ZH, None),
];

fn manifest(id: &str, version: &str, (_, own, other): &Way) -> String {
    type Word = fn(&Words) -> &'static str;
    let more = |of: &[(&str, Word)]| {
        let Some((tag, w)) = other else {
            return String::new();
        };
        let all = of.iter();
        all.map(|(key, f)| format!("i18n.{tag}.{key} = \"{}\"\n", f(w)))
            .collect()
    };
    let head = more(&[("name", |w| w.name), ("description", |w| w.description)]);
    let why = more(&[("why", |w| w.why)]);
    let address = more(&[("title", |w| w.address)]);
    let setting = more(&[("title", |w| w.setting), ("description", |w| w.more)]);
    let choice = more(&[("title", |w| w.choice)]);
    let command = more(&[("title", |w| w.command)]);
    format!(
        "manifest = 1\nid = \"{id}\"\nversion = \"{version}\"\nname = \"{}\"\ndescription = \"{}\"\n{head}\
         [requires]\napi = 1\n[page]\nentry = \"index.html\"\n\
         [[permissions]]\nuse = \"scan.read\"\nwhy = \"{}\"\n{why}\
         [[permissions]]\nuse = \"net\"\nwhy = \"{}\"\n{why}\
         [[endpoints]]\nid = \"service\"\ntitle = \"{}\"\nurl = \"https://api.example.com/v1\"\n{address}\
         [[settings]]\nkey = \"length\"\ntype = \"choice\"\ntitle = \"{}\"\ndescription = \"{}\"\ndefault = \"s\"\n{setting}\
         [[settings.options]]\nvalue = \"s\"\ntitle = \"{}\"\n{choice}\
         [[settings.options]]\nvalue = \"a4\"\ntitle = \"A4\"\n\
         [[commands]]\nid = \"write\"\ntitle = \"{}\"\nwhen = \"always\"\n{command}",
        own.name,
        own.description,
        own.why,
        own.why,
        own.address,
        own.setting,
        own.more,
        own.choice,
        own.command
    )
}

fn files(id: &str, version: &str, way: &Way) -> Files {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("plugin.toml"), manifest(id, version, way)).unwrap();
    std::fs::write(dir.path().join("index.html"), "<p>").unwrap();
    Files::read(dir.path()).unwrap()
}

/// What is to be read of such a one in a language.
fn wanted(way: &Way, lang: &str) -> &'static Words {
    match (way.2, lang) {
        (None, _) => way.1,
        (_, "en") => &EN,
        _ => &ZH,
    }
}

// ------------------------------------------------------------------ the two catalogs, in a folder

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

fn put(shop: &Path, paper: Paper, content: &Value) {
    let (name, n) = match paper {
        Paper::Listed => ("listed-1", 3),
        _ => ("official-1", 1),
    };
    let text = content.to_string();
    let sig = key(n).sign(&message(paper, &text));
    let sig = base64::engine::general_purpose::STANDARD.encode(sig.as_ref());
    let all = json!({"signed": text, "signatures": [{"key": name, "sig": sig}]});
    let file = shop.join(paper.path());
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, all.to_string()).unwrap();
}

/// One plugin of each way, with its package.
fn catalog(shop: &Path, paper: Paper, owner: &str) {
    let plugins = WAYS.iter().map(|way| {
        let id = format!("{owner}.{}", way.0);
        let files = files(&id, "1.0.0", way);
        let bytes = sk_core::plugins::pack(&files);
        let sha = sha256(&bytes);
        let file = format!("packages/{id}/1.0.0-{}.skplugin", &sha[..8]);
        let at = shop.join(&file);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, &bytes).unwrap();
        let i18n = way.2.map_or_else(
            || json!({}),
            |(tag, w)| json!({tag: {"name": w.name, "description": w.description}}),
        );
        json!({"id": id, "name": way.1.name, "description": way.1.description, "i18n": i18n,
        "repository": "https://github.com/lenny/tools", "versions": [{
            "version": "1.0.0", "api": 1, "host": "", "platforms": [], "commit": "a".repeat(40),
            "file": file, "size": bytes.len(), "sha256": sha, "fingerprint": files.fingerprint(),
            "permissions": ["net", "scan.read"], "hosts": ["api.example.com"],
        }]})
    });
    let plugins: Vec<Value> = plugins.collect();
    put(
        shop,
        paper,
        &json!({"format": 1, "serial": 1, "generated": "x", "plugins": plugins}),
    );
}

async fn start(shop: &Path) -> (ServerHandle, Client) {
    init();
    static BY_THE_SETTING: Once = Once::new();
    // SAFETY: once, before the first server of this process starts
    BY_THE_SETTING.call_once(|| unsafe { std::env::remove_var("SPACEKNIFE_LANGUAGE") });
    let srv = server_with(
        ServeOptions {
            token: TOKEN.to_owned(),
            no_plugin_code: None,
            local_catalog: Some(LocalCatalog {
                keys: keys(),
                places: Vec::new(),
                folder: Some(shop.to_owned()),
                start: Duration::from_secs(1),
            }),
            ..ServeOptions::default()
        },
        |_| {},
    )
    .await;
    // as on a computer that has seen no catalog yet
    let _ = std::fs::remove_file(sk_core::paths::config_dir().join("plugin-catalog.json"));
    let _ = std::fs::remove_dir_all(sk_core::paths::data_dir().join("plugin-catalog"));
    srv.server.plugins.load(true);
    let c = Client::open(&srv.url).await;
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
    speak(&c, "zh-CN").await;
    (srv, c)
}

/// The user chooses the interface language.
async fn speak(c: &Client, lang: &str) {
    let s = c
        .ok(
            "settings.update",
            json!({"values": {"general.language": lang}}),
        )
        .await;
    assert_eq!(s["language"], lang);
}

fn of<'a>(all: &'a Value, id: &str) -> &'a Value {
    let mut all = all.as_array().unwrap().iter();
    all.find(|p| p["id"] == id)
        .unwrap_or_else(|| panic!("{id}"))
}

/// Nothing in it that only a reader of Chinese could read.
fn all_english(what: &Value) {
    let text = what.to_string();
    let han = |c: char| matches!(c, '\u{3000}'..='\u{303f}' | '\u{3400}'..='\u{9fff}' | '\u{ff00}'..='\u{ffef}');
    let at = text.char_indices().find(|(_, c)| han(*c));
    if let Some((at, _)) = at {
        let from = text[..at].char_indices().rev().nth(80).map_or(0, |x| x.0);
        panic!(
            "not translated: {}",
            text[from..].chars().take(200).collect::<String>()
        );
    }
}

/// The dialog before it is installed.
fn in_the_dialog(p: &Value, w: &Words) {
    let p = &p["plugin"];
    assert_eq!(
        (&p["name"], &p["description"]),
        (&json!(w.name), &json!(w.description))
    );
    assert_eq!(p["permissions"][0]["why"], w.why);
    assert_eq!(p["endpoints"][0]["title"], w.address);
    assert_eq!(p["commands"][0]["title"], w.command);
}

/// The plugins page, and what the title bar, the menus and the palette make of it.
fn on_the_page(p: &Value, w: &Words) {
    in_the_dialog(&json!({ "plugin": p }), w);
    let s = &p["settings"][0];
    assert_eq!(
        (&s["title"], &s["description"], &s["options"][0]["title"]),
        (&json!(w.setting), &json!(w.more), &json!(w.choice))
    );
}

async fn in_the_palette(c: &Client, id: &str, w: &Words) {
    let r = c
        .ok(
            "palette.query",
            json!({"text": w.command, "context": {"tab": "start"}}),
        )
        .await;
    let row = of(&r["commands"], &format!("plugin:{id}/write"));
    assert_eq!(row["name"], w.command);
    assert!(row["status"].as_str().unwrap().contains(w.name), "{row}");
}

/// Of the official plugins, the listed ones and a `.skplugin` file: in the lists, in the dialog, once
/// installed, and in the palette.
#[tokio::test]
async fn everywhere_it_is_named() {
    let _g = LOCK.lock().await;
    let shop = tempfile::tempdir().unwrap();
    put(
        shop.path(),
        Paper::Advisories,
        &json!({"serial": 1, "generated": "2026-12-30T00:00:00Z", "advisories": []}),
    );
    catalog(shop.path(), Paper::Official, "spaceknife");
    catalog(shop.path(), Paper::Listed, "lenny");
    let (srv, c) = start(shop.path()).await;
    c.ok("plugin.catalog", json!({"force": true})).await;

    let mut asks: Vec<(String, &Way, Value)> = Vec::new();
    for way in &WAYS {
        for owner in ["spaceknife", "lenny"] {
            let id = format!("{owner}.{}", way.0);
            asks.push((id.clone(), way, json!({"catalog": id})));
        }
        let id = format!("file.{}", way.0);
        let file = shop.path().join(format!("{id}.skplugin"));
        let packed = sk_core::plugins::pack(&files(&id, "1.0.0", way));
        std::fs::write(&file, packed).unwrap();
        asks.push((id, way, json!({"path": file})));
    }

    for (id, way, ask) in &asks {
        let mut looked = Value::Null;
        for lang in ["zh-CN", "en"] {
            speak(&c, lang).await;
            let l = c.ok("plugin.list", json!({})).await;
            if ask["catalog"].is_string() {
                let o = of(&l["catalog"]["offers"], id);
                let w = wanted(way, lang);
                assert_eq!(
                    (&o["name"], &o["description"]),
                    (&json!(w.name), &json!(w.description)),
                    "{id} in {lang}"
                );
            }
            looked = c.ok("plugin.inspect", ask.clone()).await;
            in_the_dialog(&looked, wanted(way, lang));
            if lang == "en" && way.0 != "c" {
                all_english(&looked);
            }
        }
        c.ok(
            "plugin.install",
            json!({"preview_id": looked["preview_id"], "permissions": {"scan.read": true, "net": true}, "addresses": {"service": true}}),
        )
        .await;
        for lang in ["zh-CN", "en"] {
            speak(&c, lang).await;
            let l = c.ok("plugin.list", json!({})).await;
            let p = of(&l["plugins"], id);
            on_the_page(p, wanted(way, lang));
            in_the_palette(&c, id, wanted(way, lang)).await;
            if lang == "en" && way.0 != "c" {
                all_english(p);
            }
        }
        c.ok("plugin.uninstall", json!({"id": id})).await;
    }
    srv.shutdown();
}

/// SpaceKnife's advisories, which are kept with the plugin they are about; the windows are told that
/// there is something new. (Why one doesn't work is kept as well: `sk_core::plugins`' tests.)
#[tokio::test]
async fn what_is_kept_is_said_again() {
    let _g = LOCK.lock().await;
    let shop = tempfile::tempdir().unwrap();
    let id = "spaceknife.a";
    put(
        shop.path(),
        Paper::Advisories,
        &json!({"serial": 1, "generated": "2026-12-30T00:00:00Z", "advisories": [
            {"entry": 1, "kind": "official", "id": id, "versions": ["1.0.0"], "why": "broken", "date": "2026-12-30",
             "reason": {"zh": "会算错大小", "en": "wrong sizes"}}]}),
    );
    catalog(shop.path(), Paper::Official, "spaceknife");
    let (srv, c) = start(shop.path()).await;
    c.ok("plugin.catalog", json!({"force": true})).await;
    let p = c.ok("plugin.inspect", json!({"catalog": id})).await;
    let reason = |p: &Value| p["advisories"][0]["reason"].as_str().unwrap().to_owned();
    assert_eq!(reason(&p["plugin"]), "会算错大小");
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    for (lang, want) in [("en", "wrong sizes"), ("zh-CN", "会算错大小")] {
        speak(&c, lang).await;
        c.event_where("settings.changed", 10.0, |e| e["state"]["language"] == lang)
            .await;
        c.event("plugins.changed", 10.0).await;
        let l = c.ok("plugin.list", json!({})).await;
        assert_eq!(reason(of(&l["plugins"], id)), want);
        if lang == "en" {
            all_english(of(&l["plugins"], id));
        }
    }
    c.ok("plugin.uninstall", json!({"id": id})).await;
    srv.shutdown();
}
