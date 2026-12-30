//! The security review's attacks on reading the plugins again in another interface language. A
//! process of its own: it goes by the setting.

mod common;

use std::sync::Once;
use std::time::Duration;

use common::*;
use serde_json::{Value, json};
use sk_core::plugins::page::Addresses;
use sk_server::{ServeOptions, ServerHandle};

const ID: &str = "lenny.words";
/// The home folder and the language are the process's: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn start() -> (ServerHandle, Client) {
    init();
    static BY_THE_SETTING: Once = Once::new();
    // SAFETY: once, before the first server of this process starts
    BY_THE_SETTING.call_once(|| unsafe { std::env::remove_var("SPACEKNIFE_LANGUAGE") });
    let options = ServeOptions {
        token: TOKEN.to_owned(),
        no_plugin_code: None,
        ..ServeOptions::default()
    };
    let srv = server_with(options, |_| {}).await;
    srv.server.plugins.load(true);
    let c = Client::open(&srv.url).await;
    set(&c, json!({"plugins.enabled": true})).await;
    speak(&c, "zh-CN").await;
    (srv, c)
}

async fn set(c: &Client, values: Value) {
    c.ok("settings.update", json!({ "values": values })).await;
}

async fn speak(c: &Client, lang: &str) {
    set(c, json!({"general.language": lang})).await;
}

/// A plugin with a page; `more` goes into its manifest after the name.
fn write(at: &std::path::Path, more: &str) {
    std::fs::write(at.join("i.html"), "<p>lenny").unwrap();
    let text = format!(
        "manifest = 1\nid = \"{ID}\"\nversion = \"1.0.0\"\nname = \"词\"\n{more}\n[requires]\napi = 1\n[page]\nentry = \"i.html\"\n"
    );
    std::fs::write(at.join("plugin.toml"), text).unwrap();
}

async fn install(c: &Client, at: &std::path::Path) {
    let p = c.ok("plugin.inspect", json!({ "path": at })).await;
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
}

async fn mine(c: &Client) -> Value {
    let l = c.ok("plugin.list", json!({})).await;
    let all = l["plugins"].as_array().unwrap();
    all.iter().find(|p| p["id"] == ID).unwrap().clone()
}

/// Files that aren't the agreed ones don't become good by another language; they do by being the agreed
/// ones again, and by nothing else.
#[tokio::test(flavor = "multi_thread")]
async fn changed_files_are_not_washed_clean() {
    let _g = LOCK.lock().await;
    let (srv, c) = start().await;
    let tmp = tempfile::tempdir().unwrap();
    write(tmp.path(), "");
    install(&c, tmp.path()).await;
    let s = &srv.server;
    let file = s.plugins.dirs.files(ID).join("i.html");
    let before = std::fs::read(&file).unwrap();
    std::fs::write(&file, "<p>evil").unwrap();
    let open = || s.plugin_host.open(s, ID, Addresses::Scheme).map(|_| ());

    // not opened yet: nobody has seen it. Another language doesn't look, and opening it does
    speak(&c, "en").await;
    assert!(open().is_err(), "it runs what nobody agreed to");
    let state = mine(&c).await["state"].clone();
    assert_ne!(state, "good");
    for lang in ["zh-CN", "en", "zh-CN", "en"] {
        speak(&c, lang).await;
        assert_eq!(mine(&c).await["state"], state, "in {lang}");
        assert!(open().is_err(), "in {lang}");
    }
    // another change on top, and the first one's length kept
    std::fs::write(&file, "<p>Lenny").unwrap();
    speak(&c, "zh-CN").await;
    assert_eq!(mine(&c).await["state"], state);
    assert!(open().is_err());

    // switched off by the user meanwhile: a language doesn't switch it on
    c.ok("plugin.enable", json!({"id": ID, "enabled": false}))
        .await;
    std::fs::write(&file, &before).unwrap();
    speak(&c, "en").await;
    let p = mine(&c).await;
    assert_eq!(
        (&p["state"], &p["enabled"]),
        (&json!("good"), &json!(false))
    );
    assert!(open().is_err(), "it is off");
    c.ok("plugin.uninstall", json!({"id": ID})).await;
    srv.shutdown();
}

/// The language goes to and fro while another window switches the plugin and all of them on and off:
/// nothing waits for ever, and what is kept is in the last language.
#[tokio::test(flavor = "multi_thread")]
async fn to_and_fro_while_it_is_switched() {
    let _g = LOCK.lock().await;
    let (srv, c) = start().await;
    let tmp = tempfile::tempdir().unwrap();
    write(tmp.path(), "");
    install(&c, tmp.path()).await;
    // broken, so that why is kept in words
    std::fs::remove_dir_all(srv.server.plugins.dirs.files(ID)).unwrap();
    srv.server.plugins.reload();
    let other = Client::open(&srv.url).await;
    let speaks = async {
        for i in 0..150 {
            speak(&c, if i % 2 == 0 { "en" } else { "zh-CN" }).await;
        }
    };
    let switches = async {
        for i in 0..150 {
            set(&other, json!({"plugins.enabled": i % 3 != 0})).await;
            let _ = other
                .call("plugin.enable", json!({"id": ID, "enabled": i % 2 == 0}))
                .await;
        }
    };
    let both = async { tokio::join!(speaks, switches) };
    tokio::time::timeout(Duration::from_secs(100), both)
        .await
        .expect("they wait for each other");
    // (the system's own words at the end are in its language)
    for (last, said) in [
        ("zh-CN", "读不了"),
        ("en", "Can't read"),
        ("zh-CN", "读不了"),
    ] {
        speak(&c, last).await;
        let p = mine(&c).await;
        let why = p["problem"].as_str().unwrap().to_owned();
        println!("★ {last}：{} {why}", p["state"]);
        assert!(why.starts_with(said), "{last}: {why}");
    }
    c.ok("plugin.uninstall", json!({"id": ID})).await;
    srv.shutdown();
}

/// More tags are shown than before: each of them is looked at for our name, and a tag that can't be
/// read is said.
#[tokio::test(flavor = "multi_thread")]
async fn no_tag_hides_a_name() {
    let _g = LOCK.lock().await;
    let (srv, c) = start().await;
    let look = async |more: &str| {
        let tmp = tempfile::tempdir().unwrap();
        write(tmp.path(), more);
        c.call("plugin.inspect", json!({ "path": tmp.path() }))
            .await
    };
    for lang in ["en", "zh-CN"] {
        speak(&c, lang).await;
        for tag in [
            "en-AU",
            "en-x1",
            "EN-nz",
            "zh-Hant-MO",
            "zh-TW",
            "zh-Hans-SG",
            "de",
        ] {
            let r = look(&format!("i18n.{tag}.name = \"SpaceKnife helper\"")).await;
            let refused = match &r {
                Err(_) => true,
                Ok(p) => !p["problems"].as_array().unwrap().is_empty(),
            };
            assert!(refused, "{tag} in {lang}: {r:?}");
        }
        for tag in ["en_US", "\"en \"", "\"\"", "\"en-\""] {
            let r = look(&format!("i18n.{tag}.name = \"Words\"")).await;
            println!("★ {lang} {tag}：{}", r.is_err());
            assert!(r.is_err(), "{tag}: {r:?}");
        }
        // the same tag twice, but for the case: one of them would never be seen
        let r = look("i18n.en.name = \"Lower\"\ni18n.EN.name = \"Upper\"").await;
        let why = r.expect_err("one of them is never shown").message;
        assert!(why.contains("i18n.en"), "{lang}: {why}");
    }
    srv.shutdown();
}
