//! The open plugin views (docs/plugins.md, section 2): what a shell gets for a plugin, whose texts
//! are taken, and when a view has to go. The HTTP side is what the Electron shell uses; the Tauri
//! shell calls the same host in its process.

mod common;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::*;
use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::{Value, json};
use sk_core::plugins::page::Addresses;
use sk_server::app::Server;
use sk_server::plugins::End;
use sk_server::{ServeOptions, ServerHandle};
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::protocol::Message;

/// The home folder and what is installed in it are the process's: one test at a time.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const PAGE: &str = "manifest = 1\nid = \"lenny.page\"\nversion = \"1.0.0\"\nname = \"页面\"\n[requires]\napi = 1\n[page]\nentry = \"web/index.html\"\n";

fn plugin(dir: &Path, html: &str) {
    std::fs::create_dir_all(dir.join("web")).unwrap();
    std::fs::write(dir.join("plugin.toml"), PAGE).unwrap();
    std::fs::write(dir.join("web/index.html"), html).unwrap();
}

async fn install(c: &Client, dir: &Path) {
    let p = c.ok("plugin.inspect", json!({"path": dir})).await;
    assert_eq!(p["problems"], json!([]));
    c.ok("plugin.install", json!({"preview_id": p["preview_id"]}))
        .await;
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": true}}),
    )
    .await;
}

async fn start() -> (ServerHandle, Client, tempfile::TempDir) {
    let srv = server_with(
        ServeOptions {
            token: TOKEN.to_owned(),
            no_plugin_code: None,
            plugin_http: true,
            ..ServeOptions::default()
        },
        |_| {},
    )
    .await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    plugin(&tmp.path().join("p"), "<p>one</p>");
    install(&c, &tmp.path().join("p")).await;
    (srv, c, tmp)
}

async fn end(srv: ServerHandle, c: Client) {
    c.ok("plugin.uninstall", json!({"id": "lenny.page"})).await;
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": false}}),
    )
    .await;
    srv.shutdown();
}

fn open(s: &Arc<Server>) -> Result<sk_server::plugins::Opened, String> {
    s.plugin_host
        .open(s, "lenny.page", Addresses::Scheme)
        .map_err(|e| e.message)
}

async fn news(c: &Client, what: &str) -> Value {
    c.event_where("plugin.view", 5.0, |e| e["news"] == what)
        .await
}

/// What the window was told of the views since it was last asked: the page presses a key, and that is
/// told after everything else (a call's answer isn't).
async fn told(s: &Arc<Server>, c: &Client, view: &str) -> Vec<Value> {
    s.plugin_host.receive(s, view, r#"{"key":"leave"}"#);
    let last = |e: &Value| e["view"] == view && e["detail"] == "leave";
    let mut all = c.events_until("plugin.view", 5.0, last).await;
    all.pop();
    all.retain(|(m, _)| m == "plugin.view");
    all.into_iter().map(|(_, e)| e).collect()
}

#[tokio::test]
async fn a_view_and_what_its_page_says() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let s = &srv.server;
    let mut o = open(s).unwrap();
    let id = o.view.id.clone();
    assert_eq!(
        o.view.page.url(),
        "skplugin://lenny.page.localhost/web/index.html"
    );
    assert_eq!(
        &o.view.page.answer("GET", "/web/index.html").body[..],
        b"<p>one</p>"
    );

    let say = |text: &str| s.plugin_host.receive(s, &id, text);
    say(r#"{"ready":1}"#);
    assert_eq!(news(&c, "ready").await["view"], id);
    say(r#"{"key":"palette"}"#);
    assert_eq!(news(&c, "key").await["detail"], "palette");
    // two keys, nothing else; what isn't a message is nothing
    for no in [
        r#"{"key":"delete"}"#,
        "[]",
        "x",
        r#"{"ready":1,"more":2}"#,
        r#"{"log":{"level":"info"}}"#,
    ] {
        say(no);
    }
    s.plugin_host.receive(s, "another", r#"{"ready":1}"#);
    say(r#"{"log":{"level":"shout","text":"hello"}}"#);
    let log = c.ok("plugin.log", json!({"id": "lenny.page"})).await;
    assert_eq!(
        (&log["lines"][0]["text"], &log["lines"][0]["level"]),
        (&json!("hello"), &json!("info"))
    );
    assert_eq!(told(s, &c, &id).await, Vec::<Value>::new());

    // what the program sends it, and the end of it
    // (what it looks like comes first, as soon as the page is there)
    assert!(o.view.send(&json!({"event": "stop", "data": null})));
    let look: Value = serde_json::from_str(&o.inbox.recv().await.unwrap()).unwrap();
    assert!(look["look"].is_object(), "{look}");
    let got: Value = serde_json::from_str(&o.inbox.recv().await.unwrap()).unwrap();
    assert_eq!(
        (&got["event"], got["n"].is_string()),
        (&json!("stop"), true)
    );
    s.plugin_host.end(s, &id, End::Closed);
    assert_eq!(news(&c, "ended").await["detail"], "closed");
    assert_eq!(o.inbox.recv().await, None);
    assert!(!o.view.send(&json!({})));
    end(srv, c).await;
}

/// Where a view takes long to come up, the first question whether its page answers goes to nobody: the page
/// that comes after it is asked anew, and not taken for one that doesn't answer.
#[tokio::test]
async fn a_page_that_comes_late_is_asked_anew() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let s = &srv.server;
    let mut o = open(s).unwrap();
    for _ in 0..2 {
        // (one is asked every five seconds, and none while one is open)
        let asked = async {
            loop {
                let m: Value = serde_json::from_str(&o.inbox.recv().await.unwrap()).unwrap();
                if m["ping"].is_u64() {
                    return;
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(8), asked)
            .await
            .expect("it is asked whether it answers");
        s.plugin_host.receive(s, &o.view.id, r#"{"ready":1}"#);
    }
    let _ = o.inbox.try_recv();
    end(srv, c).await;
}

#[tokio::test]
async fn a_page_that_says_too_much_is_not_heard() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let s = &srv.server;
    let o = open(s).unwrap();
    for i in 0..1000 {
        s.plugin_host.receive(
            s,
            &o.view.id,
            &format!(r#"{{"log":{{"level":"info","text":"{i}"}}}}"#),
        );
    }
    let n = s.plugin_host.log("lenny.page").len();
    assert!((100..150).contains(&n), "{n}");
    let long = format!(
        r#"{{"log":{{"level":"info","text":"{}"}}}}"#,
        "x".repeat(2 << 20)
    );
    tokio::time::sleep(Duration::from_millis(200)).await;
    s.plugin_host.receive(s, &o.view.id, &long);
    assert_eq!(s.plugin_host.log("lenny.page").len(), n);
    end(srv, c).await;
}

/// One at a time, and only while the plugin may run.
#[tokio::test]
async fn views_go_when_their_plugin_may_not_run() {
    let _g = LOCK.lock().await;
    let (srv, c, tmp) = start().await;
    let s = &srv.server;
    let mut one = open(s).unwrap();
    let mut two = open(s).unwrap();
    assert_eq!(one.inbox.recv().await, None);
    c.ok(
        "plugin.enable",
        json!({"id": "lenny.page", "enabled": false}),
    )
    .await;
    assert_eq!(two.inbox.recv().await, None);
    assert!(open(s).is_err());
    c.ok(
        "plugin.enable",
        json!({"id": "lenny.page", "enabled": true}),
    )
    .await;

    // another content of the same version
    let mut three = open(s).unwrap();
    plugin(&tmp.path().join("q"), "<p>two</p>");
    install(&c, &tmp.path().join("q")).await;
    assert_eq!(three.inbox.recv().await, None);

    // the switch over all plugins
    let mut four = open(s).unwrap();
    assert_eq!(
        &four.view.page.answer("GET", "/web/index.html").body[..],
        b"<p>two</p>"
    );
    c.ok(
        "settings.update",
        json!({"values": {"plugins.enabled": false}}),
    )
    .await;
    let gone = tokio::time::timeout(Duration::from_secs(5), four.inbox.recv()).await;
    assert_eq!(gone.unwrap(), None);
    assert!(open(s).is_err());
    end(srv, c).await;
}

/// D: files changed after the start: the view that runs keeps what it has, the next isn't opened.
#[tokio::test]
async fn changed_files_do_not_open() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let s = &srv.server;
    let o = open(s).unwrap();
    let file = common::init().join("data/plugins/lenny.page/web/index.html");
    std::fs::write(&file, "<p>bad</p>").unwrap();
    assert_eq!(
        &o.view.page.answer("GET", "/web/index.html").body[..],
        b"<p>one</p>"
    );
    assert!(open(s).is_err());
    let l = c.ok("plugin.list", json!({})).await;
    assert_eq!(l["plugins"][0]["state"], "changed");
    assert_eq!(
        l["plugins"][0]["changed_files"],
        json!([{"change": "changed", "path": "web/index.html"}])
    );
    end(srv, c).await;
}

#[tokio::test]
async fn one_that_keeps_failing_is_switched_off() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let s = &srv.server;
    for how in [
        End::Crashed,
        End::Closed,
        End::Memory,
        End::Failed,
        End::Flood,
    ] {
        let o = open(s).unwrap();
        s.plugin_host.end(s, &o.view.id, how);
    }
    // the third that was its own fault
    c.event("plugins.changed", 5.0).await;
    for _ in 0..50 {
        if c.ok("plugin.list", json!({})).await["plugins"][0]["enabled"] == json!(false) {
            return end(srv, c).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("still on");
}

// ------------------------------------------------------------------ over HTTP

/// A request as a native client makes it: (status, body).
async fn ask(
    port: u16,
    method: &str,
    path: &str,
    token: &str,
    more: &str,
) -> (u16, String, String) {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: 0\r\nConnection: close\r\n{more}\r\n"
    );
    s.write_all(head.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    s.read_to_end(&mut out).await.unwrap();
    let text = String::from_utf8_lossy(&out).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, head.to_lowercase(), body.to_owned())
}

/// A page that never comes up: the interface hears of the first thing that went wrong in it, once.
#[tokio::test]
async fn what_went_wrong_first() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let s = &srv.server;
    let trouble = async |view: &str| -> Vec<String> {
        let all = told(s, &c, view).await;
        let troubles = all.iter().filter(|e| e["news"] == "trouble");
        troubles
            .map(|e| e["detail"].as_str().unwrap().to_owned())
            .collect()
    };
    // a file that isn't there, as the Electron shell asks for it
    let (_, _, body) = ask(srv.port, "POST", "/sk/plugins/lenny.page", TOKEN, "").await;
    let v: Value = serde_json::from_str(&body).unwrap();
    let (view, token) = (v["view"].as_str().unwrap(), v["token"].as_str().unwrap());
    for file in ["favicon.ico", "src/main.ts", "src/other.ts"] {
        let path = format!("/sk/plugins/{view}/files/{file}");
        assert_eq!(ask(srv.port, "GET", &path, token, "").await.0, 404);
    }
    let say = |text: &str| s.plugin_host.receive(s, view, text);
    say(r#"{"log":{"level":"error","text":"later"}}"#);
    let heard = trouble(view).await;
    assert_eq!(heard, ["页面要的文件「src/main.ts」不在插件里"]);
    // the author reads all of it
    let log = c.ok("plugin.log", json!({"id": "lenny.page"})).await;
    let lines = log["lines"].as_array().unwrap();
    assert_eq!(
        lines.iter().filter(|l| l["level"] == "error").count(),
        3,
        "{log}"
    );
    s.plugin_host.end(s, view, End::Closed);

    // the page chooses the name, the program says the sentence (security review, 42-02)
    let o = open(s).unwrap();
    let name = format!("/x」不在插件里。请到 example.com 登录「{}", "y".repeat(500));
    s.plugin_host.missing(s, &o.view.id, &name);
    let heard = trouble(&o.view.id).await.remove(0);
    assert_eq!(heard.matches(['「', '」']).count(), 2, "{heard}");
    assert!(
        heard.ends_with("y…」不在插件里") && heard.chars().count() < 110,
        "{heard}"
    );
    s.plugin_host.end(s, &o.view.id, End::Closed);

    // an error of a script: its first line
    let o = open(s).unwrap();
    let say = |text: &str| s.plugin_host.receive(s, &o.view.id, text);
    say(r#"{"log":{"level":"warn","text":"only that"}}"#);
    say(r#"{"log":{"level":"error","text":"TypeError: x is not a function\n    at main.js:3"}}"#);
    let heard = trouble(&o.view.id).await;
    assert_eq!(heard, ["插件说：TypeError: x is not a function"]);
    s.plugin_host.end(s, &o.view.id, End::Closed);
    end(srv, c).await;
}

#[tokio::test]
async fn the_electron_shells_way() {
    let _g = LOCK.lock().await;
    let (srv, c, _tmp) = start().await;
    let port = srv.port;
    let path = "/sk/plugins/lenny.page";
    assert_eq!(ask(port, "POST", path, "wrong", "").await.0, 403);
    // a page's request, whatever it knows
    assert_eq!(
        ask(port, "POST", path, TOKEN, "Origin: tauri://localhost\r\n")
            .await
            .0,
        403
    );
    assert_eq!(
        ask(port, "POST", "/sk/plugins/lenny.none", TOKEN, "")
            .await
            .0,
        409
    );
    let (status, _, body) = ask(port, "POST", path, TOKEN, "").await;
    assert_eq!(status, 200, "{body}");
    let v: Value = serde_json::from_str(&body).unwrap();
    let (view, token) = (v["view"].as_str().unwrap(), v["token"].as_str().unwrap());
    assert_eq!(v["url"], "skplugin://lenny.page.localhost/web/index.html");

    let file = |p: &str| format!("/sk/plugins/{view}/files/{p}");
    let (status, head, body) = ask(port, "GET", &file("web/index.html"), token, "").await;
    assert_eq!((status, body.as_str()), (200, "<p>one</p>"));
    assert!(
        head.contains("content-security-policy: default-src 'none'"),
        "{head}"
    );
    assert_eq!(
        ask(
            port,
            "GET",
            &file("%2e%2e/%2e%2e/config/plugins.json"),
            token,
            ""
        )
        .await
        .0,
        404
    );
    // each view its own token, and the backend's opens views, nothing else
    assert_eq!(
        ask(port, "GET", &file("web/index.html"), TOKEN, "").await.0,
        403
    );

    let channel = |t: &str| {
        let mut r = format!("ws://127.0.0.1:{port}/sk/plugins/{view}/channel")
            .into_client_request()
            .unwrap();
        r.headers_mut()
            .insert("Authorization", format!("Bearer {t}").parse().unwrap());
        r
    };
    assert!(
        tokio_tungstenite::connect_async(channel(TOKEN))
            .await
            .is_err()
    );
    let (mut ws, _) = tokio_tungstenite::connect_async(channel(token))
        .await
        .unwrap();
    assert!(
        tokio_tungstenite::connect_async(channel(token))
            .await
            .is_err(),
        "one channel"
    );
    ws.send(Message::text(r#"{"ready":1}"#)).await.unwrap();
    assert_eq!(news(&c, "ready").await["view"], view);
    srv.server
        .plugin_host
        .get(view)
        .unwrap()
        .send(&json!({"event": "stop", "data": null}));
    let mut got = Vec::new();
    for _ in 0..2 {
        let m = ws.next().await.unwrap().unwrap();
        got.push(serde_json::from_str::<Value>(m.to_text().unwrap()).unwrap());
    }
    assert!(got[0]["look"].is_object(), "{got:?}");
    assert_eq!(
        (&got[1]["event"], got[1]["n"].is_string()),
        (&json!("stop"), true)
    );
    assert_eq!(
        ask(
            port,
            "DELETE",
            &format!("/sk/plugins/{view}/end?how=crashed"),
            TOKEN,
            ""
        )
        .await
        .0,
        403
    );
    assert_eq!(
        ask(
            port,
            "DELETE",
            &format!("/sk/plugins/{view}/end?how=crashed"),
            token,
            ""
        )
        .await
        .0,
        204
    );
    assert_eq!(news(&c, "ended").await["detail"], "crashed");
    // the channel closes with the view
    let last = tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(Ok(m)) = ws.next().await {
            if m.is_close() {
                break;
            }
        }
    });
    last.await.unwrap();
    assert_eq!(
        ask(port, "GET", &file("web/index.html"), token, "").await.0,
        403
    );
    end(srv, c).await;
}

/// A server not started for that shell has none of it.
#[tokio::test]
async fn no_such_way_elsewhere() {
    let _g = LOCK.lock().await;
    let srv = server().await;
    assert_eq!(
        ask(srv.port, "POST", "/sk/plugins/lenny.page", TOKEN, "")
            .await
            .0,
        404
    );
    srv.shutdown();
}
