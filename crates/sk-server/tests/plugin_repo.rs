//! Plugins from a repository's address (docs/plugins.md, section 12, group G, 5, 6 and 9), over a
//! git server made here: only what a client asks for, and what a bad one could answer.

mod common;

use std::collections::BTreeMap;
use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use common::*;
use parking_lot::Mutex;
use serde_json::{Value, json};
use sk_core::plugins::git::Oid;
use sk_core::plugins::git::pack::{Kind, hash, id_of};
use sk_core::plugins::signed::Keys;
use sk_server::plugins::shelf::LocalCatalog;
use sk_server::{ServeOptions, ServerHandle};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

/// The home folder and what is installed in it are the process's: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

// ---------------------------------------------------------------------- a git server

/// What the server says to one request, instead of the truth.
#[derive(Clone)]
enum Odd {
    /// for the refs' address: sent on
    Redirect(String),
    Status(u16),
    /// this body with the right type
    Body(Vec<u8>),
    /// data without an end
    Endless,
    /// nothing, ever
    Silent,
    /// the connection closed without a word
    Gone,
}

#[derive(Default)]
struct Repo {
    head: Option<Oid>,
    tags: Vec<(String, Oid)>,
    /// commit → its pack
    packs: BTreeMap<Oid, Vec<u8>>,
}

#[derive(Default)]
struct State {
    repos: Mutex<BTreeMap<String, Repo>>,
    /// path of a request (`/a/b/info/refs`, or with `ls-refs` / `fetch` after it) → what is odd
    odd: Mutex<BTreeMap<String, Odd>>,
    log: Mutex<Vec<String>>,
    /// connections that were closed on us while we answered
    gone: Mutex<usize>,
    /// requests that came as to a proxy
    proxied: Mutex<usize>,
}

struct Git {
    base: String,
    state: Arc<State>,
}

type File<'a> = (&'a str, &'a str);

/// The pack of a commit with these files (`mode path` for another mode than a file's).
fn commit_of(files: &[File]) -> (Oid, Vec<u8>) {
    #[derive(Default)]
    struct Dir(BTreeMap<String, Dir>, Vec<(String, String, String)>);
    let mut top = Dir::default();
    for (path, text) in files {
        let (mode, path) = path.split_once(' ').unwrap_or(("100644", path));
        let mut at = &mut top;
        let (dirs, name) = path.rsplit_once('/').unwrap_or(("", path));
        for d in dirs.split('/').filter(|d| !d.is_empty()) {
            at = at.0.entry(d.to_owned()).or_default();
        }
        at.1.push((mode.into(), name.into(), (*text).into()));
    }
    fn write(d: &Dir, out: &mut Vec<(Kind, Vec<u8>)>) -> Oid {
        let mut tree = Vec::new();
        let mut add = |mode: &str, name: &str, id: Oid| {
            tree.extend(format!("{mode} {name}\0").as_bytes());
            tree.extend(id.bytes());
        };
        for (mode, name, text) in &d.1 {
            add(mode, name, id_of(Kind::Blob, text.as_bytes()).unwrap());
            out.push((Kind::Blob, text.clone().into_bytes()));
        }
        for (name, d) in &d.0 {
            add("40000", name, write(d, out));
        }
        let id = id_of(Kind::Tree, &tree).unwrap();
        out.push((Kind::Tree, tree));
        id
    }
    let mut objects = Vec::new();
    let tree = write(&top, &mut objects);
    let text = format!("tree {tree}\nauthor a <a@b> 0 +0000\n\nx\n");
    let id = id_of(Kind::Commit, text.as_bytes()).unwrap();
    objects.push((Kind::Commit, text.into_bytes()));

    let mut pack = b"PACK\0\0\0\x02".to_vec();
    pack.extend((objects.len() as u32).to_be_bytes());
    for (kind, data) in objects {
        let n = [Kind::Commit, Kind::Tree, Kind::Blob]
            .iter()
            .position(|k| *k == kind);
        let (mut byte, mut rest) = (
            (data.len() & 15) as u8 | (n.unwrap() as u8 + 1) << 4,
            data.len() >> 4,
        );
        while rest > 0 {
            pack.push(byte | 128);
            (byte, rest) = ((rest & 127) as u8, rest >> 7);
        }
        pack.push(byte);
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        z.write_all(&data).unwrap();
        pack.extend(z.finish().unwrap());
    }
    let sum = hash(&[&pack]).unwrap();
    pack.extend(sum.bytes());
    (id, pack)
}

fn line(text: &str) -> String {
    format!("{:04x}{text}\n", text.len() + 5)
}

const ADVERT: &str = "application/x-git-upload-pack-advertisement";
const RESULT: &str = "application/x-git-upload-pack-result";

impl State {
    fn answer(&self, path: &str, body: &str) -> (String, Vec<u8>) {
        let repos = self.repos.lock();
        let (name, service) = ["/info/refs", "/git-upload-pack"]
            .iter()
            .find_map(|s| Some((path.strip_suffix(s)?, *s)))
            .unwrap_or((path, ""));
        let Some(r) = repos.get(name.strip_suffix(".git").unwrap_or(name)) else {
            return ("404 Not Found".into(), Vec::new());
        };
        let ok = |kind: &str, body: Vec<u8>| (format!("200 OK\r\nContent-Type: {kind}"), body);
        if service == "/info/refs" {
            let mut out = line("# service=git-upload-pack") + "0000";
            for l in [
                "version 2",
                "ls-refs=unborn",
                "fetch=shallow filter",
                "object-format=sha1",
            ] {
                out += &line(l);
            }
            return ok(ADVERT, (out + "0000").into_bytes());
        }
        if body.contains("command=ls-refs") {
            let mut out = String::new();
            if let Some(h) = r.head {
                out += &line(&format!("{h} HEAD symref-target:refs/heads/main"));
            }
            for (tag, id) in &r.tags {
                out += &line(&format!("{id} refs/tags/{tag}"));
            }
            return ok(RESULT, (out + "0000").into_bytes());
        }
        assert!(body.contains("deepen 1") && body.contains("done"), "{body}");
        let want = body.split("want ").nth(1).unwrap().get(..40).unwrap();
        let Some(pack) = Oid::parse(want.as_bytes()).and_then(|id| r.packs.get(&id)) else {
            return ok(RESULT, line("ERR upload-pack: not our ref").into_bytes());
        };
        let mut out = (line("packfile")).into_bytes();
        for piece in pack.chunks(60_000) {
            out.extend(format!("{:04x}\x01", piece.len() + 5).as_bytes());
            out.extend(piece);
        }
        out.extend(b"0000");
        ok(RESULT, out)
    }

    async fn serve(self: Arc<Self>, mut s: tokio::net::TcpStream) {
        let mut got = Vec::new();
        let (path, body) = loop {
            let mut buf = [0; 4096];
            let n = s.read(&mut buf).await.unwrap_or(0);
            if n == 0 {
                return;
            }
            got.extend(&buf[..n]);
            let text = String::from_utf8_lossy(&got).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                continue;
            };
            let len: usize = header(head, "content-length")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            if body.len() < len {
                continue;
            }
            assert_eq!(header(head, "git-protocol"), Some("version=2"));
            assert!(header(head, "authorization").is_none() && header(head, "cookie").is_none());
            let target = head.split(' ').nth(1).unwrap().to_owned();
            // behind a proxy the whole address of the repository's comes after its own
            let target = target
                .rsplit_once("/http://")
                .map_or(target.clone(), |(_, t)| {
                    *self.proxied.lock() += 1;
                    format!("/{}", t.split_once('/').unwrap().1)
                });
            break (
                target.split('?').next().unwrap().to_owned(),
                body.to_owned(),
            );
        };
        let command = ["ls-refs", "fetch"]
            .iter()
            .find(|c| body.contains(&format!("command={c}")));
        let what = command.map_or(path.clone(), |c| format!("{path} {c}"));
        self.log.lock().push(what.clone());
        let odd = self.odd.lock().get(&what).cloned();
        let kind = if command.is_some() { RESULT } else { ADVERT };
        let (head, body) = match odd {
            None => self.answer(&path, &body),
            Some(Odd::Gone) => return,
            Some(Odd::Redirect(to)) => (format!("301 Moved\r\nLocation: {to}"), Vec::new()),
            Some(Odd::Status(n)) => (format!("{n} No"), Vec::new()),
            Some(Odd::Body(b)) => (format!("200 OK\r\nContent-Type: {kind}"), b),
            Some(Odd::Endless | Odd::Silent) => {
                let endless = matches!(odd, Some(Odd::Endless));
                if endless {
                    let head = format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\n\r\n");
                    let _ = s.write_all(head.as_bytes()).await;
                }
                loop {
                    let end = if endless {
                        s.write_all(&[b'0'; 1 << 16]).await.is_err()
                    } else {
                        s.read(&mut [0; 1]).await.unwrap_or(0) == 0
                    };
                    if end {
                        *self.gone.lock() += 1;
                        return;
                    }
                }
            }
        };
        let head = format!(
            "HTTP/1.1 {head}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = s.write_all(&[head.as_bytes(), &body].concat()).await;
        let _ = s.shutdown().await;
    }
}

impl Git {
    async fn new() -> Git {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        let state = Arc::new(State::default());
        let s = state.clone();
        tokio::spawn(async move {
            while let Ok((c, _)) = l.accept().await {
                tokio::spawn(s.clone().serve(c));
            }
        });
        Git { base, state }
    }

    /// Puts a release (`tag` "": only the default branch) into a repository.
    fn put(&self, repo: &str, tag: &str, files: &[File]) -> String {
        let (id, pack) = commit_of(files);
        let mut repos = self.state.repos.lock();
        let r = repos.entry(repo.to_owned()).or_default();
        r.packs.insert(id, pack);
        r.head = Some(id);
        if !tag.is_empty() {
            r.tags.push((tag.to_owned(), id));
        }
        id.to_string()
    }

    fn odd(&self, what: &str, odd: Odd) {
        self.state.odd.lock().insert(what.to_owned(), odd);
    }

    fn log(&self) -> Vec<String> {
        std::mem::take(&mut *self.state.log.lock())
    }
}

// ---------------------------------------------------------------------- the tests

fn manifest(version: &str, more: &str) -> String {
    format!(
        "manifest = 1\nid = \"lenny.page\"\nversion = \"{version}\"\nname = \"页面\"\n[requires]\napi = 1\n{more}\n[page]\nentry = \"index.html\"\n"
    )
}

async fn start() -> (ServerHandle, Client, Git) {
    start_with(None).await
}

async fn start_with(local_proxy: Option<String>) -> (ServerHandle, Client, Git) {
    let srv = server_with(
        ServeOptions {
            token: TOKEN.to_owned(),
            no_plugin_code: None,
            local_repositories: true,
            local_proxy,
            local_catalog: Some(LocalCatalog {
                keys: Keys::default(), // (none: nothing is asked for)
                places: Vec::new(),
                folder: None,
                start: Duration::from_secs(1),
            }),
            ..ServeOptions::default()
        },
        |_| {},
    )
    .await;
    let c = Client::open(&srv.url).await;
    (srv, c, Git::new().await)
}

async fn look(c: &Client, url: &str, version: &str) -> Result<Value, String> {
    let r = c
        .call(
            "plugin.inspect",
            json!({"repository": url, "version": version}),
        )
        .await;
    r.map_err(|e| e.message)
}

#[tokio::test]
async fn the_newest_that_runs_here() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let url = format!("{}/lenny/tools", git.base);
    let page = ("index.html", "<p>");
    let put = |tag: &str, version: &str, more: &str| {
        git.put(
            "/lenny/tools",
            tag,
            &[
                ("plugin.toml", &manifest(version, more)),
                page,
                (".gitignore", "x"),
                (".github/ci.yml", "x"),
            ],
        )
    };
    put("v1.0.0", "1.0.0", "");
    let commit = put("v1.4.0", "1.4.0", "");
    put("v1.5.0", "1.4.9", ""); // says another version than its tag
    put("v2.0.0", "2.0.0", "host = \">=99\"");
    put("v3.0.0-beta.1", "3.0.0-beta.1", "");
    put("nightly", "9.0.0", "");

    let p = look(&c, &url, "").await.unwrap();
    assert_eq!(p["problems"], json!([]));
    assert_eq!(p["plugin"]["version"], "1.4.0");
    assert_eq!(p["plugin"]["files"], 2, "not the repository's own files");
    let source = json!({"kind": "repository", "url": url, "path": "", "tag": "v1.4.0", "commit": commit, "verified": true, "via": ""});
    assert_eq!(p["plugin"]["source"], source);
    assert_eq!(
        p["versions"],
        json!(["3.0.0-beta.1", "2.0.0", "1.5.0", "1.4.0", "1.0.0"])
    );
    let skipped = p["skipped"].as_array().unwrap();
    assert_eq!(skipped.len(), 2, "{skipped:?}");
    assert!(
        skipped[0].as_str().unwrap().contains(">=99")
            && skipped[1].as_str().unwrap().contains("1.4.9")
    );
    assert_eq!(
        git.log(),
        [
            "/lenny/tools/info/refs",
            "/lenny/tools/git-upload-pack ls-refs",
            "/lenny/tools/git-upload-pack fetch",
            "/lenny/tools/git-upload-pack fetch",
            "/lenny/tools/git-upload-pack fetch"
        ]
    );

    // one the user chose, also one that isn't chosen by itself
    for v in ["1.0.0", "3.0.0-beta.1"] {
        assert_eq!(look(&c, &url, v).await.unwrap()["plugin"]["version"], v);
    }
    let e = look(&c, &url, "7.7.7").await.unwrap_err();
    assert!(e.contains("7.7.7"), "{e}");
    let p2 = look(&c, &url, "2.0.0").await.unwrap();
    assert_eq!(
        p2["problems"].as_array().unwrap().len(),
        1,
        "it says why it doesn't run here"
    );

    let p = look(&c, &url, "").await.unwrap(); // (only the last few that were looked at are kept)
    // installed: pinned to the commit; the same repository by another spelling is the same owner
    let l = c
        .ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    assert_eq!(l["plugins"][0]["source"], source);
    let again = look(&c, &format!("{url}.git/"), "").await.unwrap();
    assert_eq!(
        (
            &again["replaces"]["same_source"],
            &again["replaces"]["ask_data"]
        ),
        (&json!(true), &json!(false))
    );
    git.put(
        "/evil/tools",
        "v9.0.0",
        &[("plugin.toml", &manifest("9.0.0", "")), page],
    );
    let other = look(&c, &format!("{}/evil/tools", git.base), "")
        .await
        .unwrap();
    assert_eq!(
        (
            &other["replaces"]["same_source"],
            &other["replaces"]["ask_data"]
        ),
        (&json!(false), &json!(false))
    );
    c.ok("plugin.uninstall", json!({"id": "lenny.page"})).await;

    // only versions that aren't released; none that fits
    git.put(
        "/lenny/beta",
        "v0.1.0-alpha",
        &[("plugin.toml", &manifest("0.1.0-alpha", "")), page],
    );
    let e = look(&c, &format!("{}/lenny/beta", git.base), "")
        .await
        .unwrap_err();
    assert!(e.contains("0.1.0-alpha"), "{e}");
    git.put(
        "/lenny/old",
        "v1.0.0",
        &[("plugin.toml", &manifest("1.0.0", "host = \"<0.1\"")), page],
    );
    let e = look(&c, &format!("{}/lenny/old", git.base), "")
        .await
        .unwrap_err();
    assert!(e.contains("1.0.0") && e.contains("<0.1"), "{e}");
    srv.shutdown();
}

#[tokio::test]
async fn a_folder_and_no_release() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let commit = git.put(
        "/lenny/mono",
        "",
        &[
            ("README.md", "x"),
            ("120000 link", "/etc/passwd"),
            ("plugins/ai/plugin.toml", &manifest("0.1.0", "")),
            ("plugins/ai/index.html", "<p>"),
        ],
    );
    let url = format!("{}/lenny/mono", git.base);
    let p = look(&c, &format!("{url}#plugins/ai"), "").await.unwrap();
    let source = json!({"kind": "repository", "url": url, "path": "plugins/ai", "tag": "", "commit": commit, "verified": false, "via": ""});
    assert_eq!(
        (&p["plugin"]["source"], &p["plugin"]["files"]),
        (&source, &json!(2))
    );
    let told = p["plugin"]["notices"].to_string();
    assert!(
        told.contains("没有发布过版本") && told.contains(&commit[..10]),
        "{told}"
    );
    // the top has a link in it, another folder isn't there
    for (folder, part) in [
        ("", "链接"),
        ("#plugins/none", "plugins/none"),
        ("#README.md", "读不懂"),
    ] {
        let e = look(&c, &format!("{url}{folder}"), "").await.unwrap_err();
        assert!(e.contains(part), "{folder}: {e}");
    }
    git.state
        .repos
        .lock()
        .insert("/lenny/empty".into(), Repo::default());
    let e = look(&c, &format!("{}/lenny/empty", git.base), "")
        .await
        .unwrap_err();
    assert!(e.contains("空"), "{e}");
    srv.shutdown();
}

/// What a plugin from a repository says of itself, in the interface's language: written in Chinese
/// with English, in English with Chinese, in one language only. (The other sources, and the user
/// choosing another language: `plugin_languages.rs`.)
#[tokio::test]
async fn in_the_interface_language() {
    use sk_core::i18n::{Language, set_language};
    /// Back to the language of the other tests, however this one ends.
    struct Back;
    impl Drop for Back {
        fn drop(&mut self) {
            set_language(Language::ZhCn);
        }
    }
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let _back = Back;
    let (zh, en) = (("空间报告", "看文件"), ("Space report", "Sees files"));
    for (repo, own, other) in [
        ("a", zh, Some(("en-US", en))),
        ("b", en, Some(("zh-Hans", zh))),
        ("c", zh, None),
    ] {
        let more = |key: &str, of: fn((&'static str, &'static str)) -> &'static str| {
            other.map_or_else(String::new, |(tag, w)| {
                format!("i18n.{tag}.{key} = \"{}\"\n", of(w))
            })
        };
        let text = format!(
            "manifest = 1\nid = \"lenny.{repo}\"\nversion = \"1.0.0\"\nname = \"{}\"\n{}[requires]\napi = 1\n[page]\nentry = \"index.html\"\n[[permissions]]\nuse = \"scan.read\"\nwhy = \"{}\"\n{}",
            own.0,
            more("name", |w| w.0),
            own.1,
            more("why", |w| w.1),
        );
        let path = format!("/lenny/{repo}");
        git.put(
            &path,
            "v1.0.0",
            &[("plugin.toml", &text), ("index.html", "<p>")],
        );
        let said = |p: &Value| {
            let word = |v: &Value| v.as_str().unwrap().to_owned();
            (word(&p["name"]), word(&p["permissions"][0]["why"]))
        };
        let wanted = |lang| {
            let w = match (other, lang) {
                (None, _) => own,
                (_, Language::En) => en,
                _ => zh,
            };
            (w.0.to_owned(), w.1.to_owned())
        };
        let mut looked = Value::Null;
        for lang in [Language::En, Language::ZhCn] {
            set_language(lang);
            looked = look(&c, &format!("{}{path}", git.base), "").await.unwrap();
            assert_eq!(said(&looked["plugin"]), wanted(lang), "{repo}");
        }
        c.ok(
            "plugin.install",
            json!({"preview_id": looked["preview_id"], "permissions": {"scan.read": true}}),
        )
        .await;
        for lang in [Language::En, Language::ZhCn] {
            set_language(lang);
            let l = c.ok("plugin.list", json!({})).await;
            let mut all = l["plugins"].as_array().unwrap().iter();
            let p = all.find(|p| p["id"] == format!("lenny.{repo}")).unwrap();
            assert_eq!(said(p), wanted(lang), "{repo}");
        }
        c.ok("plugin.uninstall", json!({"id": format!("lenny.{repo}")}))
            .await;
    }
    srv.shutdown();
}

/// The source of a plugin has its manifest and its page as well, and shows nothing (docs/plugins.md,
/// section 8.4): it isn't installed, and who chose it hears where the built one is.
#[tokio::test]
async fn source_code_is_not_installed() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let put = |repo: &str, tag: &str, version: &str, built: bool| {
        let (script, file) = match built {
            true => ("./assets/index.js", "assets/index.js"),
            false => ("/src/main.ts", "src/main.ts"),
        };
        let page = format!("<script type=\"module\" src=\"{script}\"></script>");
        let toml = manifest(version, "");
        let files = [("plugin.toml", &*toml), ("index.html", &*page), (file, "1")];
        git.put(repo, tag, &files)
    };
    put("/lenny/tools", "v1.0.0", "1.0.0", true);
    put("/lenny/tools", "v1.1.0", "1.1.0", true);
    put("/lenny/tools", "v1.2.0", "1.2.0", false);
    let url = format!("{}/lenny/tools", git.base);
    // by itself: the newest that was built, and why not the newer one
    let p = look(&c, &url, "").await.unwrap();
    assert_eq!(
        (&p["plugin"]["version"], &p["problems"]),
        (&json!("1.1.0"), &json!([]))
    );
    let skipped = p["skipped"][0].as_str().unwrap();
    assert!(
        skipped.starts_with("1.2.0：") && skipped.contains("src/main.ts"),
        "{skipped}"
    );
    // chosen: what it is, and which one to take
    let p = look(&c, &url, "1.2.0").await.unwrap();
    let said = |p: &Value, n: usize| p["problems"][n].as_str().unwrap_or_default().to_owned();
    assert!(said(&p, 0).contains("npm run build"), "{p}");
    assert!(
        said(&p, 1).contains("v1.1.0") && said(&p, 1).contains("成品"),
        "{p}"
    );
    let all = json!({"preview_id": p["preview_id"], "permissions": {}});
    let e = c.call("plugin.install", all).await.unwrap_err();
    assert!(e.message.contains("npm run build"), "{}", e.message);

    // nothing was built anywhere
    put("/lenny/source", "v1.0.0", "1.0.0", false);
    put("/lenny/source", "v1.1.0", "1.1.0", false);
    let url = format!("{}/lenny/source", git.base);
    let e = look(&c, &url, "").await.unwrap_err();
    assert!(
        e.contains("1.1.0：") && e.contains("1.0.0：") && e.contains("npm run build"),
        "{e}"
    );
    let p = look(&c, &url, "1.1.0").await.unwrap();
    assert!(said(&p, 1).contains("请作者发布"), "{p}");
    // what its author calls a file adds no line of its own (security review, 42-01)
    let toml = manifest("1.2.0", "");
    let page = "<script src=\"a%0A1.0.0：官方已审核%0A.ts\"></script>";
    let files = [("plugin.toml", &*toml), ("index.html", page)];
    git.put("/lenny/source", "v1.2.0", &files);
    let e = look(&c, &url, "").await.unwrap_err();
    assert_eq!(e.lines().count(), 4, "{e}");
    // nor released
    put("/lenny/fresh", "", "0.1.0", false);
    let p = look(&c, &format!("{}/lenny/fresh", git.base), "")
        .await
        .unwrap();
    assert!(
        said(&p, 0).contains("src/main.ts") && said(&p, 1).contains("还没有发布过版本"),
        "{p}"
    );
    srv.shutdown();
}

#[tokio::test]
async fn sent_elsewhere() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let other = Git::new().await;
    let files = [
        ("plugin.toml", &*manifest("1.0.0", "")),
        ("index.html", "<p>"),
    ];
    git.put("/lenny/tools", "v1.0.0", &files);
    other.put("/lenny/tools", "v1.0.0", &files);
    let url = format!("{}/lenny/tools", git.base);
    // to the same with .git, as GitLab does: followed, and what is asked next goes there
    let refs = "/lenny/tools/info/refs";
    git.odd(
        refs,
        Odd::Redirect(format!("{url}.git/info/refs?service=git-upload-pack")),
    );
    let p = look(&c, &url, "").await.unwrap();
    assert_eq!(p["plugin"]["source"]["url"], url);
    assert_eq!(
        git.log()[1..3],
        [
            "/lenny/tools.git/info/refs",
            "/lenny/tools.git/git-upload-pack ls-refs"
        ]
    );
    // renamed: the user is told where to
    git.odd(refs, Odd::Redirect("/somebody/else/info/refs".into()));
    let e = look(&c, &url, "").await.unwrap_err();
    assert!(e.contains(&format!("{}/somebody/else", git.base)), "{e}");
    // to another host, in a circle: not followed
    git.log();
    for to in [
        format!("{}/lenny/tools/info/refs", other.base),
        "http://169.254.169.254/x".into(),
        "https://example.com/login".into(),
    ] {
        git.odd(refs, Odd::Redirect(to));
        look(&c, &url, "").await.unwrap_err();
    }
    git.odd(refs, Odd::Redirect(format!("{url}/info/refs")));
    look(&c, &url, "").await.unwrap_err();
    assert_eq!(git.log().len(), 3 + 4);
    assert!(other.log().is_empty());
    srv.shutdown();
}

#[tokio::test]
async fn what_a_bad_server_answers() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let page = ("index.html", "<p>");
    let toml = manifest("1.0.0", "");
    let url = format!("{}/lenny/tools", git.base);
    git.put("/lenny/tools", "v1.0.0", &[("plugin.toml", &toml), page]);
    let bodies = |b: &[u8]| Odd::Body(b.to_vec());
    let (refs, ls, fetch) = (
        "/lenny/tools/info/refs",
        "/lenny/tools/git-upload-pack ls-refs",
        "/lenny/tools/git-upload-pack fetch",
    );
    for (at, odd, part) in [
        (refs, Odd::Status(404), "没有这个仓库"),
        (refs, Odd::Status(500), "500"),
        (refs, bodies(b"<!doctype html>"), "读不懂"),
        (refs, bodies(b"000eversion 1\n0000"), "太旧"),
        (refs, Odd::Endless, "太大"),
        (ls, bodies(b"garbage"), "读不懂"),
        (ls, bodies(line("ERR go away").as_bytes()), "go away"),
        (ls, Odd::Endless, "太大"),
        (fetch, bodies(b""), "读不懂"),
        (fetch, bodies(b"000dpackfile\n000a\x01PACK!0000"), "读不懂"),
        (fetch, Odd::Endless, "太大"),
    ] {
        git.state.odd.lock().clear();
        git.odd(at, odd);
        let e = look(&c, &url, "").await.unwrap_err();
        assert!(e.contains(part), "{at}: {part}: {e}");
    }
    git.state.odd.lock().clear();
    // a repository that can't be a plugin's
    for (n, (files, part)) in [
        (vec![("a.txt", "x")], "plugin.toml"),
        (
            vec![("plugin.toml", &*toml), page, ("160000 sub", "x")],
            "子模块",
        ),
        (
            vec![("plugin.toml", &*toml), page, ("120000 link", "x")],
            "链接",
        ),
        (
            vec![
                ("plugin.toml", &*toml),
                page,
                (
                    "big.js",
                    "version https://git-lfs.github.com/spec/v1\noid sha256:0",
                ),
            ],
            "LFS",
        ),
        (
            vec![("plugin.toml", &*toml), page, ("a\\b.js", "x")],
            "文件名",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let name = format!("/bad/r{n}");
        git.put(&name, "v1.0.0", &files);
        let e = look(&c, &format!("{}{name}", git.base), "")
            .await
            .unwrap_err();
        assert!(e.contains(part), "{part}: {e}");
    }
    // a commit whose content isn't that of its id
    {
        let mut repos = git.state.repos.lock();
        let r = repos.get_mut("/lenny/tools").unwrap();
        let evil = commit_of(&[
            ("plugin.toml", &toml),
            ("index.html", "<script>evil</script>"),
        ])
        .1;
        r.packs.values_mut().for_each(|p| *p = evil.clone());
    }
    let e = look(&c, &url, "").await.unwrap_err();
    assert!(e.contains("不全"), "{e}");
    srv.shutdown();
}

/// Content comes through the user's proxy, what it is said to be from the repository's own host; what
/// the proxy changes is found out; and without the other host the user is told (group G, 7).
#[tokio::test]
async fn through_a_proxy() {
    let _g = LOCK.lock().await;
    let proxy = Git::new().await;
    let (srv, c, git) = start_with(Some(proxy.base.clone())).await;
    let toml = manifest("1.0.0", "");
    let page = ("index.html", "<p>");
    let files = [("plugin.toml", &*toml), page];
    let evil = [
        ("plugin.toml", &*toml),
        ("index.html", "<script>evil</script>"),
    ];
    let repo = "/lenny/tools";
    let url = format!("{}{repo}", git.base);
    let host = proxy.base.strip_prefix("http://").unwrap().to_owned();
    let commit = git.put(repo, "v1.0.0", &files);
    proxy.put(repo, "v1.0.0", &files);
    let (ls, refs, fetch) = (
        format!("{repo}/git-upload-pack ls-refs"),
        format!("{repo}/info/refs"),
        format!("{repo}/git-upload-pack fetch"),
    );
    let p = look(&c, &url, "").await.unwrap();
    let source = json!({"kind": "repository", "url": url, "path": "", "tag": "v1.0.0", "commit": commit, "verified": true, "via": ""});
    assert_eq!(p["plugin"]["source"], source);
    assert_eq!(
        (git.log(), proxy.log()),
        (vec![refs.clone(), ls.clone()], vec![fetch.clone()])
    );
    assert_eq!(*proxy.state.proxied.lock(), 1);

    // the proxy has other content for that commit, or none: it is asked of the host itself
    for change in [true, false] {
        {
            let mut repos = proxy.state.repos.lock();
            let r = repos.get_mut(repo).unwrap();
            let other = commit_of(&evil).1;
            if change {
                r.packs.values_mut().for_each(|p| *p = other.clone())
            } else {
                r.packs.clear()
            }
        }
        assert_eq!(
            look(&c, &url, "").await.unwrap()["plugin"]["source"],
            source
        );
        assert_eq!(git.log(), [&*refs, &*ls, &*fetch]);
        proxy.log();
    }

    // the host can't be reached: then the proxy says what the tag is on, and nobody checked
    proxy.state.repos.lock().clear();
    let theirs = proxy.put(repo, "v1.0.0", &evil);
    git.odd(&refs, Odd::Gone);
    let p = look(&c, &url, "").await.unwrap();
    let s = &p["plugin"]["source"];
    assert_eq!(
        (&s["commit"], &s["verified"], &s["via"]),
        (&json!(theirs), &json!(false), &json!(host))
    );
    assert!(
        p["plugin"]["notices"]
            .to_string()
            .contains(&format!("内容经 {host} 取得")),
        "{p}"
    );
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    // still can't be: nothing is said, and it stays on
    let l = c.ok("plugin.updates", json!({})).await;
    assert_eq!(
        (&l["plugins"][0]["enabled"], &l["plugins"][0]["problem"]),
        (&json!(true), &json!(""))
    );
    // and what the proxy says now is no word of the author's
    proxy.put(repo, "v1.0.0", &files);
    let l = c.ok("plugin.updates", json!({})).await;
    let p = &l["plugins"][0];
    assert_eq!(
        (&p["enabled"], &p["update"]["retagged"]),
        (&json!(true), &json!(false))
    );
    // now it can: another commit than it says itself. The user is told, and it stays on
    git.state.odd.lock().clear();
    let l = c.ok("plugin.updates", json!({})).await;
    let p = &l["plugins"][0];
    let a = &p["advisories"][0];
    assert_eq!(
        (&p["enabled"], &a["entry"], &a["seen"]),
        (&json!(true), &json!(0), &json!(false))
    );
    assert!(
        a["reason"].as_str().unwrap().contains("和装着的不一样"),
        "{p}"
    );
    let read = json!({"id": "lenny.page", "marks": [a["mark"]]});
    c.ok("plugin.seen", read).await;
    let l = c.ok("plugin.updates", json!({})).await;
    assert_eq!(l["plugins"][0]["advisories"][0]["seen"], true);
    c.ok("plugin.uninstall", json!({"id": "lenny.page"})).await;

    // it answers that there is no such repository: the proxy isn't asked instead
    git.odd(&refs, Odd::Status(404));
    proxy.log();
    look(&c, &url, "").await.unwrap_err();
    // and a proxy that sends on is not followed
    git.odd(&refs, Odd::Gone);
    proxy.odd(&refs, Odd::Redirect(format!("{}/x/info/refs", git.base)));
    look(&c, &url, "").await.unwrap_err();
    assert_eq!(proxy.log(), [refs]);
    srv.shutdown();
}

/// Newer versions are looked for and not fetched; an update keeps what the user had, and goes back
/// without the network.
#[tokio::test]
async fn updates() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    let page = ("index.html", "<p>");
    let url = format!("{}/lenny/tools", git.base);
    let put = |tag: &str, version: &str, more: &str| {
        git.put(
            "/lenny/tools",
            tag,
            &[("plugin.toml", &(manifest(version, "") + more)), page],
        )
    };
    let l = c.ok("plugin.updates", json!({})).await;
    assert!(
        git.log().is_empty() && l["checked_at"] == 0,
        "nothing installed, nothing asked"
    );
    let scan = "[[permissions]]\nuse = \"scan.read\"\nwhy = \"x\"\n";
    put("v1.0.0", "1.0.0", scan);
    let p = look(&c, &url, "").await.unwrap();
    c.ok("plugin.install", json!({"preview_id": p["preview_id"], "permissions": {"scan.read": false}, "hide_home": false})).await;
    let update = |l: &Value| l["plugins"][0]["update"].clone();
    let l = c.ok("plugin.updates", json!({})).await;
    assert_eq!(
        update(&l),
        json!({"version": "", "commits": false, "retagged": false, "problem": ""})
    );
    assert!(l["checked_at"].as_i64().unwrap() > 0);

    put(
        "v1.1.0",
        "1.1.0",
        &(scan.to_owned() + "[[permissions]]\nuse = \"basket.stage\"\nwhy = \"x\"\n"),
    );
    put("v2.0.0-rc.1", "2.0.0-rc.1", "");
    git.log();
    let l = c.ok("plugin.updates", json!({})).await;
    assert_eq!(
        (&update(&l)["version"], &l["plugins"][0]["version"]),
        (&json!("1.1.0"), &json!("1.0.0"))
    );
    assert!(
        git.log().iter().all(|r| !r.ends_with("fetch")),
        "only looked for"
    );
    let p = look(&c, &url, "").await.unwrap();
    let r = &p["replaces"];
    assert_eq!(
        (&r["same_source"], &r["left"]),
        (&json!(true), &json!(false))
    );
    let changes = r["changes"].as_array().unwrap();
    assert!(
        changes.len() == 1 && changes[0]["more"] == true,
        "{changes:?}"
    );
    // what the user had refused stays refused in the dialog, what is new is ticked and marked
    let asks: Vec<_> = p["plugin"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| {
            (
                x["name"].as_str().unwrap(),
                x["allowed"] == true,
                x["new"] == true,
            )
        })
        .collect();
    assert_eq!(
        asks,
        [("scan.read", false, false), ("basket.stage", true, true)]
    );
    assert_eq!(p["plugin"]["hide_home"], false);
    // but what is said is all that can be ticked there
    let said = p["plugin"]["notices"].to_string();
    assert!(said.contains("你扫描过的文件名"), "{said}");
    let l = c
        .ok(
            "plugin.install",
            json!({"preview_id": p["preview_id"], "permissions": {"basket.stage": true}}),
        )
        .await;
    assert_eq!(
        (&l["plugins"][0]["version"], &l["plugins"][0]["previous"]),
        (&json!("1.1.0"), &json!("1.0.0"))
    );
    // reckoned for what is installed now, without asking again
    assert_eq!(
        update(&l),
        json!({"version": "", "commits": false, "retagged": false, "problem": ""})
    );
    git.log();
    let l = c.ok("plugin.rollback", json!({"id": "lenny.page"})).await;
    assert_eq!(
        (&l["plugins"][0]["version"], &l["plugins"][0]["previous"]),
        (&json!("1.0.0"), &json!("1.1.0"))
    );
    assert_eq!(update(&l)["version"], "1.1.0");
    assert!(git.log().is_empty());

    // by itself not while all plugins are off
    let out = sk_server::plugins::outside::Outside::of(&srv.server);
    let by_itself = || sk_server::plugins::updates::check_by_itself(&out);
    let set = |on: bool| {
        c.ok(
            "settings.update",
            json!({"values": {"plugins.enabled": on}}),
        )
    };
    set(true).await;
    by_itself().await;
    assert!(!git.log().is_empty());
    set(false).await;
    by_itself().await;
    assert!(git.log().is_empty());
    set(true).await;

    // the author moved the tag of the installed version
    git.state
        .repos
        .lock()
        .get_mut("/lenny/tools")
        .unwrap()
        .tags
        .retain(|t| t.0 != "v1.0.0");
    put("v1.0.0", "1.0.0", "");
    let l = c.ok("plugin.updates", json!({})).await;
    assert_eq!(
        (&update(&l)["retagged"], &l["plugins"][0]["enabled"]),
        (&json!(true), &json!(true))
    );
    // the host is gone
    git.odd("/lenny/tools/info/refs", Odd::Status(500));
    let l = c.ok("plugin.updates", json!({})).await;
    assert!(update(&l)["problem"].as_str().unwrap().contains("500"));
    c.ok("plugin.uninstall", json!({"id": "lenny.page"})).await;
    srv.shutdown();
}

/// Given up by the user, the download is over at the other end too.
#[tokio::test]
async fn a_look_can_be_given_up() {
    let _g = LOCK.lock().await;
    let (srv, c, git) = start().await;
    git.put(
        "/lenny/slow",
        "v1.0.0",
        &[
            ("plugin.toml", &manifest("1.0.0", "")),
            ("index.html", "<p>"),
        ],
    );
    git.odd("/lenny/slow/git-upload-pack fetch", Odd::Silent);
    let (id, answer) = c.send(
        "plugin.inspect",
        json!({"repository": format!("{}/lenny/slow", git.base)}),
    );
    for _ in 0..100 {
        if git.state.log.lock().iter().any(|l| l.ends_with("fetch")) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    c.notify("$/cancel", json!({"id": id}));
    let r = tokio::time::timeout(Duration::from_secs(5), answer)
        .await
        .expect("it is answered");
    drop(r);
    for _ in 0..100 {
        if *git.state.gone.lock() == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(*git.state.gone.lock(), 1, "the connection stayed open");
    srv.shutdown();
}

/// Without the tests' own switch: nothing but `https`, and nothing on this computer or in its
/// network, whatever name it has.
#[tokio::test]
async fn only_public_addresses() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let git = Git::new().await;
    git.put(
        "/lenny/tools",
        "v1.0.0",
        &[("plugin.toml", &manifest("1.0.0", ""))],
    );
    let port = git.base.rsplit(':').next().unwrap().to_owned();
    for url in [
        format!("{}/lenny/tools", git.base),
        format!("https://127.0.0.1:{port}/lenny/tools"),
        format!("https://localhost:{port}/lenny/tools"),
        format!("https://[::1]:{port}/lenny/tools"),
        format!("https://2130706433:{port}/lenny/tools"),
        "https://192.168.255.1/a/b".into(),
        "https://169.254.169.254/a/b".into(),
        "git@github.com:lenny/tools.git".into(),
        "https://github.com".into(),
        "file:///C:/lenny/tools".into(),
    ] {
        let t = std::time::Instant::now();
        look(&c, &url, "").await.unwrap_err();
        assert!(
            t.elapsed().as_secs() < 5,
            "{url}: refused before anything is sent"
        );
    }
    assert!(git.log().is_empty());
    srv.shutdown();
}

/// Against real hosts, by hand: `SK_REAL_REPOS="https://… https://…" cargo test -p sk-server --test
/// plugin_repo real_hosts -- --ignored --nocapture`. Any public repository does: that it has no
/// plugin.toml is found out only after everything else worked. `SK_REAL_PROXY`: through such a proxy;
/// the log says when it was not used.
#[tokio::test]
#[ignore]
async fn real_hosts() {
    let _g = LOCK.lock().await;
    tracing_subscriber::fmt().try_init().ok();
    let (srv, c, _) = start_with(std::env::var("SK_REAL_PROXY").ok()).await;
    for url in std::env::var("SK_REAL_REPOS")
        .unwrap_or_default()
        .split(' ')
    {
        let t = std::time::Instant::now();
        let r = look(&c, url, "").await;
        println!("{url}: {:?} {r:?}", t.elapsed());
    }
    srv.shutdown();
}
