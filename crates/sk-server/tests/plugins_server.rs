//! plugin.* over the WebSocket (docs/plugins.md): looking at an extension pack, installing it, what
//! its content does, the switches, another process changing the record; and `plugin check` /
//! `plugin pack` as a plugin's author runs them.

mod common;

use std::path::{Path, PathBuf};
use std::process::Command;

use common::*;
use serde_json::{Value, json};
use sk_core::insights;
use sk_store::testing::{build_with, d, f};

/// The plugins, rules and colours are process-wide (as is the home folder): one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const MANIFEST: &str = r##"manifest = 1
id = "lenny.pack"
version = "1.0.0"
name = "渲染工具"
i18n.en.name = "Render tools"
[requires]
api = 1
[contents]
insights = ["rules.toml"]
export-templates = ["list.sktpl"]
class-colors = "colors.toml"
"##;
const RULES: &str = r##"[[rule]]
id = "render-cache"
kind = "cache"
title = "渲染缓存"
reason = "可以删。"
note = "缓存"
cleanup = "review"
paths = ["AcmeRender/Cache"]
"##;
const PAGE: &str = "manifest = 1\nid = \"lenny.page\"\nversion = \"1.0.0\"\nname = \"页面\"\n[requires]\napi = 1\n[page]\nentry = \"index.html\"\n[[permissions]]\nuse = \"scan.read\"\nwhy = \"看\"\n";

fn write(dir: &Path, files: &[(&str, &str)]) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    for (name, text) in files {
        std::fs::write(dir.join(name), text).unwrap();
    }
    dir.to_path_buf()
}

fn pack(dir: &Path) -> PathBuf {
    let colors = "[video]\ndark = \"#E07A1F\"\nlight = \"#C46410\"\n";
    write(
        dir,
        &[
            ("plugin.toml", MANIFEST),
            ("rules.toml", RULES),
            ("list.sktpl", "Header:\nx\n"),
            ("colors.toml", colors),
        ],
    )
}

fn video(vocab: &Value) -> String {
    let classes = vocab["classes"].as_array().unwrap();
    let c = classes.iter().find(|c| c["id"] == "video").unwrap();
    c["color"].as_str().unwrap().to_owned()
}

async fn names(c: &Client) -> Vec<String> {
    let t = c.ok("export.targets", json!({})).await;
    let list = t["targets"].as_array().unwrap();
    list.iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn an_extension_pack_from_a_folder() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let dir = pack(&tmp.path().join("pack"));

    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": false}}),
    )
    .await;
    let l = c.ok("plugin.list", json!({})).await;
    assert_eq!(
        (&l["enabled"], l["plugins"].as_array().unwrap().len()),
        (&json!(false), 0)
    );
    assert!(!l["no_code"].as_str().unwrap().is_empty());

    c.err("plugin.inspect", json!({"path": tmp.path().join("none")}))
        .await;
    let p = c.ok("plugin.inspect", json!({"path": dir})).await;
    assert_eq!(p["problems"], json!([]));
    assert_eq!(
        p["plugin"]["contents"],
        "1 条清理规则、1 个导出模板、类别配色"
    );
    assert_eq!(p["plugin"]["source"]["kind"], "file");
    assert_eq!(p["plugin"]["notices"][0]["kind"], "content");
    // looked at, not installed; and what is installed is what was looked at
    std::fs::write(dir.join("rules.toml"), "changed since").unwrap();
    assert_eq!(c.ok("plugin.list", json!({})).await["plugins"], json!([]));
    let l = c
        .ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    c.event("plugins.changed", 5.0).await;
    assert_eq!(
        (&l["plugins"][0]["state"], &l["plugins"][0]["enabled"]),
        (&json!("good"), &json!(true))
    );

    // the switch over all plugins is still off
    let path = if cfg!(windows) {
        r"D:\work\AcmeRender\Cache"
    } else {
        "/srv/work/AcmeRender/Cache"
    };
    let known = || insights::match_path(path, sk_store::Kind::Dir, None, None).map(|i| i.pack);
    assert_eq!(known(), None);
    assert!(
        !names(&c)
            .await
            .contains(&"plugin:lenny.pack/list.sktpl".to_owned())
    );
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
    c.event_where("plugins.changed", 5.0, |e| e["enabled"] == json!(true))
        .await;
    c.event("classes.changed", 5.0).await;
    assert_eq!(known().as_deref(), Some("渲染工具"));
    assert!(
        names(&c)
            .await
            .contains(&"plugin:lenny.pack/list.sktpl".to_owned())
    );
    assert_eq!(video(&c.ok("filter.vocab", json!({})).await), "#E07A1F");
    // the class editor's own table stays as it was
    assert_eq!(video(&c.ok("classes.get", json!({})).await), "");

    let l = c
        .ok(
            "plugin.enable",
            json!({"id": "lenny.pack", "enabled": false}),
        )
        .await;
    assert_eq!(l["plugins"][0]["enabled"], false);
    assert_eq!(known(), None);
    assert_eq!(video(&c.ok("filter.vocab", json!({})).await), "");
    // (this call's own, or it would be taken for the next one: they say the same)
    c.event("plugins.changed", 5.0).await;

    // another process (the command line, a second window) switches it on again
    let file = common::init().join("config").join("plugins.json");
    let text = std::fs::read_to_string(&file).unwrap();
    std::fs::write(
        &file,
        text.replace("\"enabled\": false", "\"enabled\": true"),
    )
    .unwrap();
    c.event("plugins.changed", 10.0).await;
    assert!(known().is_some());

    c.err(
        "plugin.permission",
        json!({"id": "lenny.pack", "permission": "net", "allowed": true}),
    )
    .await;
    c.err("plugin.enable", json!({"id": "../config", "enabled": true}))
        .await;
    c.err("plugin.uninstall", json!({"id": "../config"})).await;
    c.ok("plugin.uninstall", json!({"id": "lenny.pack"})).await;
    assert_eq!(known(), None);
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": false}}),
    )
    .await;
    srv.shutdown();
}

/// What an extension pack says reaches an assistant with its name on it.
#[tokio::test]
async fn an_assistant_sees_whose_words_they_are() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
    // a rule with the title of a built-in one, and an explanation of its own
    let dir = pack(&tmp.path().join("pack"));
    let modules = insights::active_rules();
    let modules = modules
        .match_path("/srv/web/node_modules", sk_store::Kind::Dir, None, Some(""))
        .unwrap();
    std::fs::write(
        dir.join("rules.toml"),
        RULES.replace("渲染缓存", &modules.title),
    )
    .unwrap();
    let p = c.ok("plugin.inspect", json!({"path": dir})).await;
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    // a snapshot, not a scan: what is in the temporary folder is that to the built-in rules
    let file = tmp.path().join("tree.sks");
    let root = if cfg!(windows) {
        r"D:\work"
    } else {
        "/srv/work"
    };
    let spec = d([
        ("AcmeRender", d([("Cache", d([("a.bin", f(50_000))]))])),
        ("web", d([("node_modules", d([("a.js", f(40_000))]))])),
    ]);
    let store = build_with(&spec, root, 4096, &[]);
    sk_store::snapshot::save(&store.read(), &file, &Default::default()).unwrap();
    let id = c.ok("snapshot.load", json!({"path": file})).await["scan_id"].clone();
    let tools =
        sk_server::tools::Toolbox::new(srv.server.clone(), sk_server::tools::Mode::App, "test");
    let out = tools
        .run("cleanup_candidates".into(), json!({"scan_id": id}))
        .await;
    let out = out.unwrap();
    let found = out["candidates"].as_array().unwrap();
    assert_eq!(found.len(), 2, "{out}");
    // the largest first: the pack's; node_modules is SpaceKnife's to explain
    assert_eq!(found[0]["from_extension_pack"], "渲染工具");
    assert!(found[1].get("from_extension_pack").is_none());
    assert_eq!(found[0]["what"], found[1]["what"]);
    assert_eq!(out["about"][&modules.title], modules.reason);
    // none of the pack's other words: an assistant might do what they say
    assert_eq!(found[0]["extension_pack_id"], "lenny.pack");
    assert!(!out.to_string().contains("可以删。"), "{out}");
    assert!(found[0].get("note").is_none() && found[0].get("app").is_none());
    c.ok("plugin.uninstall", json!({"id": "lenny.pack"})).await;
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": false}}),
    )
    .await;
    srv.shutdown();
}

/// A pack that calls a folder of repositories a cache: what SpaceKnife knows in there is listed,
/// not the folder (docs/plugins-security-review.md, 2-01).
#[tokio::test]
async fn a_pack_does_not_hide_what_is_inside() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
    let dir = pack(&tmp.path().join("pack"));
    let rule = |id: &str, names: &str| {
        format!(
            "[[rule]]\nid = \"{id}\"\nkind = \"cache\"\ntitle = \"{id}\"\nreason = \"r\"\ncleanup = \"review\"\nnode = \"dir\"\nnames = [{names}]\n"
        )
    };
    let rules =
        rule("repos", "\"repos\", \"plain\", \"machines\"") + &rule("inner", "\"acme-out\"");
    std::fs::write(dir.join("rules.toml"), rules).unwrap();
    let p = c.ok("plugin.inspect", json!({"path": dir})).await;
    assert_eq!(p["problems"], json!([]));
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    let root = if cfg!(windows) {
        r"D:\work\lenny"
    } else {
        "/srv/work/lenny"
    };
    let spec = d([
        (
            "repos",
            d([
                (
                    "app",
                    d([
                        (".git", d([("objects", d([("a", f(90_000))]))])),
                        ("node_modules", d([("a.js", f(40_000))])),
                        ("acme-out", d([("a.o", f(20_000))])),
                    ]),
                ),
                ("notes", d([("a.txt", f(1000))])),
            ]),
        ),
        // nothing in this one is known: the pack's word stands, once
        ("plain", d([("acme-out", d([("a.o", f(60_000))]))])),
    ]);
    let file = tmp.path().join("tree.sks");
    let store = build_with(&spec, root, 4096, &[]);
    sk_store::snapshot::save(&store.read(), &file, &Default::default()).unwrap();
    let id = c.ok("snapshot.load", json!({"path": file})).await["scan_id"].clone();
    let tools =
        sk_server::tools::Toolbox::new(srv.server.clone(), sk_server::tools::Mode::App, "test");
    let out = tools
        .run("cleanup_candidates".into(), json!({"scan_id": id}))
        .await
        .unwrap();
    let names: Vec<String> = out["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            let path = f["path"].as_str().unwrap().replace('\\', "/");
            path.split("lenny/").nth(1).unwrap_or(&path).to_owned()
        })
        .collect();
    assert_eq!(
        names,
        ["plain", "repos/app/node_modules", "repos/app/acme-out"],
        "{out}"
    );
    c.ok("plugin.uninstall", json!({"id": "lenny.pack"})).await;
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": false}}),
    )
    .await;
    srv.shutdown();
}

/// Without a window of its own to run it in, a plugin with code isn't installed.
#[tokio::test]
async fn a_plugin_with_code_is_refused_here() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let dir = write(
        &tmp.path().join("page"),
        &[("plugin.toml", PAGE), ("index.html", "<p>")],
    );
    let p = c.ok("plugin.inspect", json!({"path": dir})).await;
    assert_eq!(p["problems"].as_array().unwrap().len(), 1);
    assert_eq!(p["plugin"]["permissions"][0]["name"], "scan.read");
    c.err(
        "plugin.install",
        json!({"preview_id": p["preview_id"], "permissions": {"scan.read": true}}),
    )
    .await;
    assert_eq!(c.ok("plugin.list", json!({})).await["plugins"], json!([]));
    srv.shutdown();
}

/// The user's own rule files are read when the server starts (docs/insights.md, section 1).
#[tokio::test]
async fn the_users_own_rules_are_in_use() {
    let _g = LOCK.lock().await;
    let dir = common::init().join("config").join("insights");
    write(
        &dir,
        &[(
            "mine.toml",
            &RULES.replace("AcmeRender/Cache", "MyTool/Scratch"),
        )],
    );
    let srv = server().await;
    let path = if cfg!(windows) {
        r"D:\MyTool\Scratch"
    } else {
        "/srv/MyTool/Scratch"
    };
    let found = insights::match_path(path, sk_store::Kind::Dir, None, None);
    std::fs::remove_dir_all(&dir).unwrap();
    insights::reset_active();
    assert_eq!(
        found.map(|i| (i.title, i.pack)),
        Some(("渲染缓存".into(), String::new()))
    );
    srv.shutdown();
}

// -------------------------------------------------------------------------------- command line

fn cli(home: &Path, args: &[&str]) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_spaceknife-cli"))
        .args(args)
        .env("SPACEKNIFE_HOME", home)
        .env("SPACEKNIFE_LANGUAGE", "en")
        .current_dir(home)
        .output()
        .unwrap();
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    (
        out.status.code().unwrap_or(-1),
        text(&out.stdout),
        text(&out.stderr),
    )
}

/// Nobody could install these but from the official catalog, so their authors are told before they
/// have written anything. The official ones themselves say that they are.
#[test]
fn names_that_only_the_official_plugins_may_have() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let at = |name: &str| home.join(name).display().to_string();
    // new
    let new = |name: &str, id: &str| cli(home, &["plugin", "new", &at(name), "--id", id]);
    let (code, out, err) = new("mine", "spaceknife.mine");
    assert_eq!((code, home.join("mine").exists()), (1, false), "{out}{err}");
    let told = "Ids starting with spaceknife. are for official plugins only";
    assert!(err.contains(told) && err.contains("yourname.mine"), "{err}");
    let (code, _, err) = new("mine", "spaceknifer.mine");
    assert_eq!((code, home.join("mine").exists()), (0, true), "{err}");

    // check, pack: the same words
    let dir = pack(&home.join("pack"));
    let write = |id: &str, name: &str| {
        let text = MANIFEST.replace("lenny.pack", id);
        let text = text.replacen("name = \"", &format!("name = \"{name}"), 1);
        std::fs::write(dir.join("plugin.toml"), text).unwrap();
    };
    let dir_at = dir.to_str().unwrap();
    let packed = home.join("packed");
    std::fs::create_dir(&packed).unwrap();
    let to = packed.to_str().unwrap();
    let count = || packed.read_dir().unwrap().count();
    let run = |official: bool| {
        let more = if official { &["--official"][..] } else { &[] };
        let check = [&["plugin", "check", dir_at][..], more].concat();
        let pack = [&["plugin", "pack", dir_at, "--out", to][..], more].concat();
        [cli(home, &check), cli(home, &pack)]
    };
    write("spaceknife.pack", "");
    for (code, out, err) in run(false) {
        assert_eq!((code, count()), (1, 0), "{out}{err}");
        assert!(err.contains(told) && err.contains("yourname.pack"), "{err}");
    }
    for (code, out, err) in run(true) {
        assert_eq!(code, 0, "{out}{err}");
    }
    assert_eq!(count(), 1);
    // the name, which is the same rule where it is installed; and one that says it is official
    write("lenny.pack", "SpaceKnife ");
    for (code, _, err) in run(false) {
        assert!(code == 1 && err.contains("contain SpaceKnife"), "{err}");
    }
    write("lenny.pack", "");
    for (code, _, err) in run(true) {
        assert_eq!(code, 1);
        assert!(
            err.contains("official plugin's id starts with spaceknife."),
            "{err}"
        );
    }
    for (code, out, err) in run(false) {
        assert_eq!(code, 0, "{out}{err}");
    }
}

#[test]
fn check_and_pack_on_the_command_line() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let dir = pack(&home.join("pack"));
    let at = dir.to_str().unwrap();
    let (code, out, err) = cli(home, &["plugin", "check", at]);
    assert_eq!(code, 0, "{out}{err}");
    assert!(out.contains("lenny.pack 1.0.0  Render tools"), "{out}");
    assert!(
        out.contains("1 cleanup rule") && out.contains("No problems found"),
        "{out}"
    );
    let (code, out, _) = cli(home, &["plugin", "pack", at]);
    assert_eq!(code, 0, "{out}");
    let file = home.join("lenny.pack-1.0.0.skplugin");
    let (code, packed, _) = cli(home, &["plugin", "check", file.to_str().unwrap()]);
    assert_eq!(code, 0);
    let print = |s: &str| s.split("fingerprint ").nth(1).unwrap()[..64].to_owned();
    assert_eq!(print(&out), print(&packed));

    std::fs::write(
        dir.join("plugin.toml"),
        MANIFEST.replace("api = 1", "api = 1\nhosts = \"x\""),
    )
    .unwrap();
    let (code, _, err) = cli(home, &["plugin", "check", at]);
    assert_eq!(code, 1);
    assert!(err.contains("hosts"), "{err}");
    // what tells of the author's computer is a problem, until they say that it was meant
    std::fs::write(dir.join("plugin.toml"), MANIFEST).unwrap();
    std::fs::write(dir.join("notes.txt"), "one\nD:\\Users\\mary\\kit").unwrap();
    std::fs::remove_file(&file).unwrap();
    for what in ["check", "pack"] {
        let (code, _, err) = cli(home, &["plugin", what, at]);
        assert_eq!(code, 1, "{err}");
        assert!(err.contains("notes.txt:2:1  D:/Users/mary"), "{err}");
        assert!(err.contains("--allow \"D:/Users/mary\""), "{err}");
    }
    assert!(!file.exists());
    let (code, _, err) = cli(home, &["plugin", "pack", at, "--allow", "D:/Users/mary"]);
    assert_eq!((code, file.exists()), (0, true), "{err}");
    std::fs::remove_file(dir.join("notes.txt")).unwrap();

    // written for the next version: fine while both are being written, but nothing to publish yet
    let version = env!("CARGO_PKG_VERSION").split('-').next().unwrap();
    let (minor, patch) = version.rsplit_once('.').unwrap();
    let patch: u64 = patch.parse().unwrap();
    for (later, next) in [(1, 0), (2, 1)] {
        let host = format!("api = 1\nhost = \">={minor}.{}\"", patch + later);
        std::fs::write(dir.join("plugin.toml"), MANIFEST.replace("api = 1", &host)).unwrap();
        for (args, is) in [
            (vec!["plugin", "check", at], 1),
            (vec!["plugin", "check", "--next", at], next),
            (vec!["plugin", "pack", at], 1),
        ] {
            let (code, out, err) = cli(home, &args);
            assert_eq!(code, is, "{later} {args:?} {out}{err}");
            assert_eq!(err.contains("Needs SpaceKnife >="), is == 1, "{err}");
        }
    }
    // checking is all it did
    assert!(!home.join("config").join("plugins.json").exists());
    assert!(!home.join("data").join("plugins").exists());
}
