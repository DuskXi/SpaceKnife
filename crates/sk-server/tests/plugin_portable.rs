//! Plugins in a portable copy: all of them is in the `data` folder beside the program, so that they
//! are there after a start, on another drive and after an update (docs/plugins.md, section 10). The
//! program is the built one, started as the Electron shell starts it; no key goes to the credential
//! store of whoever runs this.

mod common;

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::{Client, all_caps};
use serde_json::{Value, json};

const TOKEN: &str = "portable-token-0123456789abcdef";
const PLUGIN: &str = "manifest = 1\nid = \"lenny.page\"\nversion = \"1.0.0\"\nname = \"页面\"\n[requires]\napi = 1\n[page]\nentry = \"index.html\"\n[[permissions]]\nuse = \"net\"\nwhy = \"要\"\n[[endpoints]]\nid = \"model\"\ntitle = \"模型\"\n[[secrets]]\nid = \"key\"\ntitle = \"密钥\"\nendpoint = \"model\"\nheader = \"X-Key\"\n[[settings]]\nkey = \"n\"\ntype = \"number\"\ntitle = \"个数\"\ndefault = 3\n";

/// The program running in a folder.
struct Copy {
    child: Child,
    c: Client,
}

async fn start(folder: &Path) -> Copy {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_spaceknife-cli"));
    for (k, _) in std::env::vars() {
        if k.starts_with("SPACEKNIFE_") {
            cmd.env_remove(k);
        }
    }
    let mut child = cmd
        .args(["serve", "--token-stdin", "--plugin-views"])
        .args(["--install-kind", "portable"])
        .env("SPACEKNIFE_HOME", folder.join("data"))
        .env("SPACEKNIFE_LANGUAGE", "zh-CN")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    writeln!(child.stdin.as_mut().unwrap(), "{TOKEN}").unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let ready: Value = serde_json::from_str(&line).unwrap();
    let url = ready["url"].as_str().unwrap();
    let c = Client::open_with(url, TOKEN, all_caps(), None).await;
    Copy {
        child,
        c: c.unwrap(),
    }
}

impl Copy {
    async fn stop(mut self) {
        drop(self.child.stdin.take()); // the shell is gone
        let end = Instant::now() + Duration::from_secs(15);
        while self.child.try_wait().unwrap().is_none() {
            assert!(Instant::now() < end, "it did not end");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn plugin(&self) -> Value {
        self.c.ok("plugin.list", json!({})).await["plugins"][0].clone()
    }
}

/// Every file below a folder, and what is in it.
fn files(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut out = BTreeMap::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        match e.path() {
            p if p.is_dir() => out.extend(files(&p)),
            p => drop(out.insert(p.clone(), std::fs::read(&p).unwrap_or_default())),
        }
    }
    out
}

/// A folder as the portable zip unpacks, with a plugin that has all a plugin can have.
async fn set_up(tmp: &Path) -> PathBuf {
    let folder = tmp.join("SpaceKnife");
    std::fs::create_dir_all(folder.join("data")).unwrap();
    std::fs::write(folder.join("SpaceKnife.exe"), "the program").unwrap();
    let src = tmp.join("src");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("plugin.toml"), PLUGIN).unwrap();
    std::fs::write(src.join("index.html"), "<p>").unwrap();
    let p = start(&folder).await;
    let look = p.c.ok("plugin.inspect", json!({"path": src})).await;
    assert_eq!(look["problems"], json!([]));
    p.c.ok(
        "plugin.install",
        json!({"preview_id": look["preview_id"], "permissions": {"net": true}}),
    )
    .await;
    p.c.ok(
        "plugin.endpoint",
        json!({"id": "lenny.page", "endpoint": "model", "url": "http://127.0.0.1:9/v1"}),
    )
    .await;
    p.c.ok(
        "plugin.setting",
        json!({"id": "lenny.page", "key": "n", "value": 7}),
    )
    .await;
    p.stop().await;
    folder
}

fn as_it_was(p: &Value) {
    assert_eq!(
        (&p["state"], &p["enabled"], &p["version"]),
        (&json!("good"), &json!(true), &json!("1.0.0"))
    );
    assert_eq!(p["endpoints"][0]["url"], "http://127.0.0.1:9/v1");
    assert_eq!(p["settings"][0]["value"], 7);
}

#[tokio::test]
async fn there_after_a_start_and_on_another_drive() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = set_up(tmp.path()).await;
    // all plugins are off: what is installed is there from the first look, not some seconds later
    let p = start(&folder).await;
    let l = p.c.ok("plugin.list", json!({})).await;
    assert_eq!(l["enabled"], false);
    as_it_was(&l["plugins"][0]);
    assert_eq!(l["keys"]["portable"], true);
    p.c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
    p.stop().await;

    let moved = tmp.path().join("一个 盘").join("Moved");
    std::fs::create_dir_all(moved.parent().unwrap()).unwrap();
    std::fs::rename(&folder, &moved).unwrap();
    let p = start(&moved).await;
    as_it_was(&p.plugin().await);
    p.c.ok("plugin.uninstall", json!({"id": "lenny.page"}))
        .await;
    p.stop().await;
    // nothing beside `data` was written
    let outside: Vec<PathBuf> = files(&moved)
        .into_keys()
        .filter(|f| !f.starts_with(moved.join("data")))
        .collect();
    assert_eq!(outside, [moved.join("SpaceKnife.exe")]);
}

/// Each way of keeping a key, over a start: there or not, and said so.
#[tokio::test]
async fn keys_over_a_start() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = set_up(tmp.path()).await;
    let has = |text: &str| {
        files(&folder)
            .values()
            .any(|b| b.windows(text.len()).any(|w| w == text.as_bytes()))
    };
    let secret = |p: &Value| {
        (
            p["secrets"][0]["set"] == true,
            p["secrets"][0]["gone"] == true,
            p["secrets"][0]["kept"].as_str().unwrap().to_owned(),
        )
    };
    for (place, stays) in [("memory", false), ("file", true), ("sealed", true)] {
        let p = start(&folder).await;
        p.c.ok(
            "plugin.keys",
            json!({"place": place, "passphrase": "eine Losung"}),
        )
        .await;
        let l =
            p.c.ok(
                "plugin.secret",
                json!({"id": "lenny.page", "secret": "key", "value": "sk-portable-1"}),
            )
            .await;
        assert_eq!(secret(&l["plugins"][0]), (true, false, place.to_owned()));
        assert_eq!(l["keys"]["place"], place);
        assert_eq!(has("sk-portable"), place == "file");
        p.stop().await;
        let p = start(&folder).await;
        let l = p.c.ok("plugin.list", json!({})).await;
        assert_eq!(
            secret(&l["plugins"][0]),
            (stays, !stays, place.to_owned()),
            "{place}"
        );
        assert_eq!(
            (&l["keys"]["place"], l["keys"]["locked"] == true),
            (&json!(place), place == "sealed")
        );
        if place == "sealed" {
            let e =
                p.c.call("plugin.unlock", json!({"passphrase": "keine"}))
                    .await
                    .unwrap_err();
            assert!(e.message.contains("口令"), "{}", e.message);
            let l =
                p.c.ok("plugin.unlock", json!({"passphrase": "eine Losung"}))
                    .await;
            assert_eq!(l["keys"]["locked"], false);
        }
        p.stop().await;
    }
    assert!(!has("eine Losung"));
    let p = start(&folder).await;
    let l =
        p.c.ok("plugin.forget_keys", json!({"sealed_only": true}))
            .await;
    assert_eq!(
        (secret(&l["plugins"][0]).1, &l["keys"]["sealed"]),
        (true, &json!(false))
    );
    p.stop().await;
}

/// A drive nothing can be written to: the program starts, shows what there is, and says why an
/// installation doesn't work.
#[cfg(unix)]
#[tokio::test]
async fn a_folder_nothing_can_be_written_to() {
    use std::os::unix::fs::PermissionsExt as _;
    // SAFETY: a plain query
    if unsafe { libc::geteuid() } == 0 {
        return; // root writes anywhere
    }
    let tmp = tempfile::tempdir().unwrap();
    let folder = set_up(tmp.path()).await;
    fn set(dir: &Path, mode: u32) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            if e.path().is_dir() {
                set(&e.path(), mode);
            }
        }
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap();
    }
    set(&folder.join("data"), 0o555);
    let p = start(&folder).await;
    as_it_was(&p.plugin().await);
    let look =
        p.c.ok("plugin.inspect", json!({"path": tmp.path().join("src")}))
            .await;
    let e =
        p.c.call("plugin.install", json!({"preview_id": look["preview_id"]}))
            .await
            .unwrap_err();
    assert!(e.message.contains("写不了"), "{}", e.message);
    as_it_was(&p.plugin().await);
    p.stop().await;
    set(&folder.join("data"), 0o755);
}

/// What an update of the portable copy replaces: everything but `data`, where all of it is.
#[tokio::test]
async fn an_update_leaves_them() {
    let tmp = tempfile::tempdir().unwrap();
    let folder = set_up(tmp.path()).await;
    let entries = sk_core::update::swap::entries(&folder, &["data".to_owned()]).unwrap();
    assert_eq!(entries, [folder.join("SpaceKnife.exe")]);
    let before = files(&folder.join("data").join("data"));
    assert!(
        before
            .keys()
            .any(|f| f.ends_with("plugins/lenny.page/index.html")),
        "{:?}",
        before.keys()
    );
    for e in entries {
        std::fs::remove_file(e).unwrap();
    }
    std::fs::write(folder.join("SpaceKnife.exe"), "the next program").unwrap();
    let p = start(&folder).await;
    as_it_was(&p.plugin().await);
    p.stop().await;
}
