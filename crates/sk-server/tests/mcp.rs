//! MCP for AI assistants (docs/mcp.md): `spaceknife-cli mcp` over stdio as a subprocess (the
//! legacy handshake and the stateless 2026-07-28 form, the tools on a scanned folder, only protocol
//! on stdout, exit on stdin EOF), and the app's MCP server over HTTP (off until the setting turns
//! it on; the token, a foreign Origin; the app's scans and basket; nothing deleted).

mod common;

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use common::{Client, TOKEN, make_tree};
use serde_json::{Value, json};
use sk_server::ServeOptions;

// ---------------------------------------------------------------------------- stdio (CLI)

struct Stdio1 {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: mpsc::Receiver<String>,
    next: u64,
    /// `_meta` every request carries (2026-07-28), or none (legacy)
    meta: Option<Value>,
}

impl Stdio1 {
    fn spawn(home: &Path) -> Stdio1 {
        let mut c = Command::new(env!("CARGO_BIN_EXE_spaceknife-cli"));
        for (k, _) in std::env::vars() {
            if k.starts_with("SPACEKNIFE_") {
                c.env_remove(k);
            }
        }
        let mut child = c
            .arg("mcp")
            .env("SPACEKNIFE_HOME", home)
            .env("SPACEKNIFE_LANGUAGE", "en")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spaceknife-cli mcp starts");
        let out = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Stdio1 {
            stdin: child.stdin.take(),
            child,
            lines,
            next: 1,
            meta: None,
        }
    }

    fn send(&mut self, msg: &Value) {
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{msg}").unwrap();
        stdin.flush().unwrap();
    }

    /// A request and its answer (every line before it must be a JSON-RPC message too).
    fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next;
        self.next += 1;
        let mut params = params;
        if let Some(meta) = &self.meta {
            params["_meta"] = meta.clone();
        }
        self.send(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        loop {
            let line = self
                .lines
                .recv_timeout(Duration::from_secs(60))
                .unwrap_or_else(|_| panic!("no answer to {method}"));
            let msg: Value = serde_json::from_str(&line)
                .unwrap_or_else(|_| panic!("stdout carries only protocol, got {line:?}"));
            assert_eq!(msg["jsonrpc"], "2.0", "{line}");
            if msg["id"] == json!(id) {
                return msg;
            }
        }
    }

    fn tool(&mut self, name: &str, args: Value) -> Value {
        let r = self.request("tools/call", json!({"name": name, "arguments": args}));
        assert!(r["error"].is_null(), "{name}: {r}");
        r["result"].clone()
    }

    /// Closes stdin: the server ends by itself.
    fn finish(mut self) {
        drop(self.stdin.take());
        for _ in 0..200 {
            if let Some(status) = self.child.try_wait().unwrap() {
                assert!(status.success(), "exit status {status}");
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        panic!("spaceknife-cli mcp did not exit when stdin closed");
    }
}

fn tree(root: &Path) {
    make_tree(
        root,
        &[
            ("media/movie.iso", 300_000),
            ("logs/app.log", 40_000),
            ("proj/src/main.rs", 100),
            ("proj/node_modules/pkg/index.js", 120_000),
        ],
    );
}

fn tool_names(list: &Value) -> Vec<String> {
    list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn the_cli_answers_an_assistant_over_stdio() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("tree");
    tree(&root);
    let mut m = Stdio1::spawn(&tmp.path().join("home"));
    let init = m.request(
        "initialize",
        json!({"protocolVersion": "2025-11-25", "capabilities": {},
               "clientInfo": {"name": "test", "version": "0"}}),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(init["result"]["serverInfo"]["name"], "spaceknife");
    assert!(init["result"]["capabilities"]["tools"].is_object());
    assert!(
        init["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("Nothing here deletes anything")
    );
    m.send(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
    assert!(m.request("ping", json!({}))["result"].is_object());

    let list = m.request("tools/list", json!({}));
    let names = tool_names(&list);
    for t in [
        "list_drives",
        "scan",
        "describe",
        "find",
        "cleanup_candidates",
    ] {
        assert!(names.contains(&t.to_owned()), "{t} in {names:?}");
    }
    // the CLI has no basket: nothing to stage in, and never anything that deletes
    assert!(
        !names
            .iter()
            .any(|n| n.contains("delet") || n.contains("basket"))
    );
    for t in list["result"]["tools"].as_array().unwrap() {
        assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
        assert_eq!(t["annotations"]["destructiveHint"], false, "{}", t["name"]);
    }

    let scan = m.tool(
        "scan",
        json!({"paths": [root.to_string_lossy()], "wait_seconds": 120}),
    );
    let st = &scan["structuredContent"];
    assert_eq!(st["state"], "done", "{scan}");
    assert_eq!(st["files"], 4);
    let id = st["scan_id"].as_str().unwrap().to_owned();
    // the text block carries the same JSON
    let text: Value = serde_json::from_str(scan["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(&text, st);

    let d = m.tool("describe", json!({"scan_id": id, "top": 2}))["structuredContent"].clone();
    let largest = d["largest_files"][0]["path"].as_str().unwrap();
    assert!(largest.ends_with("movie.iso"), "{d}");
    assert!(Path::new(largest).is_file(), "absolute paths: {largest}");
    let nm = root.join("proj").join("node_modules");
    let about = m.tool(
        "describe",
        json!({"scan_id": id, "path": nm.to_string_lossy()}),
    )["structuredContent"]["about"]
        .clone();
    // node_modules is known, and may be a program's own; on Windows the test's folder is in the
    // user's temporary folder, and what is in there is known as that
    let known = [("node-modules", "review"), ("windows-temp", "safe")];
    assert!(
        known
            .iter()
            .any(|(rule, way)| about["rule"] == *rule && about["cleanup"] == *way),
        "{about}"
    );

    let kids = m.tool(
        "list_children",
        json!({"scan_id": id, "path": root.to_string_lossy()}),
    )["structuredContent"]
        .clone();
    assert_eq!(kids["items"][0]["name"], "media", "largest first: {kids}");

    let found =
        m.tool("find", json!({"scan_id": id, "query": "*.iso;*.log"}))["structuredContent"].clone();
    let paths: Vec<&str> = found["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths.len(), 2, "{found}");
    assert!(paths[0].ends_with("movie.iso") && Path::new(paths[0]).is_file());
    let under = m.tool(
        "find",
        json!({"scan_id": id, "query": "*", "path": root.join("logs").to_string_lossy()}),
    )["structuredContent"]
        .clone();
    assert_eq!(under["results"].as_array().unwrap().len(), 1, "{under}");

    // the other syntax: a folder that matches as a whole is one result
    let search = |m: &mut Stdio1, query: &str| {
        m.tool(
            "find",
            json!({"scan_id": id, "query": query, "syntax": "everything"}),
        )
    };
    let found = search(&mut m, "node_modules|ext:iso size:>0")["structuredContent"].clone();
    let rows = found["results"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "{found}");
    assert_eq!(found["syntax"], "everything");
    assert_eq!(found["matching_folders"], 1);
    let folder = rows.iter().find(|r| r["kind"] == "folder").unwrap();
    assert!(folder["path"].as_str().unwrap().ends_with("node_modules"));
    assert_eq!(folder["files"], 1);
    assert!(rows.iter().any(|r| r["name"] == "movie.iso"));
    let error = search(&mut m, "content:abc");
    assert_eq!(error["isError"], true, "{error}");
    let odd = m.tool(
        "find",
        json!({"scan_id": id, "query": "*", "syntax": "regex"}),
    );
    assert_eq!(odd["isError"], true, "{odd}");

    // a query that does not parse is the tool's error, an unknown tool the protocol's
    let bad = m.tool("find", json!({"scan_id": id, "query": ">abc"}));
    assert_eq!(bad["isError"], true, "{bad}");
    let unknown = m.request(
        "tools/call",
        json!({"name": "delete_everything", "arguments": {}}),
    );
    assert_eq!(unknown["error"]["code"], -32602);

    let closed = m.tool("close_scan", json!({"scan_id": id}));
    assert_eq!(closed["structuredContent"]["closed"], id.as_str());
    m.finish();
    // the scan read the folder: nothing in it changed
    assert!(root.join("media/movie.iso").is_file());
}

/// What the error text of a tool's answer says.
fn error_of(r: &Value) -> String {
    assert_eq!(r["isError"], true, "an error: {r}");
    r["content"][0]["text"].as_str().unwrap_or("").to_owned()
}

/// Beyond the simple cases: a file far below what a drawn frame shows, a file described, a scan
/// of two roots, arguments a tool can't use (its error, with why), snapshots, network paths.
#[test]
fn the_tools_hold_up_beyond_the_simple_cases() {
    let tmp = tempfile::tempdir().unwrap();
    let one = tmp.path().join("one");
    let two = tmp.path().join("two");
    make_tree(
        &one,
        &[
            ("a/b/c/d/e/f/g/h/deep.log", 5_000),
            ("a/top.log", 10),
            ("proj/node_modules/x/i.js", 50_000),
        ],
    );
    make_tree(
        &two,
        &[("web/node_modules/y/j.js", 70_000), ("notes.txt", 10)],
    );
    let mut m = Stdio1::spawn(&tmp.path().join("home"));
    m.request(
        "initialize",
        json!({"protocolVersion": "2025-11-25", "capabilities": {},
               "clientInfo": {"name": "test", "version": "0"}}),
    );
    m.send(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));

    // one path given as a string
    let scan = m.tool(
        "scan",
        json!({"paths": one.to_string_lossy(), "wait_seconds": 120}),
    );
    assert_eq!(scan["structuredContent"]["state"], "done", "{scan}");
    let id = scan["structuredContent"]["scan_id"]
        .as_str()
        .unwrap()
        .to_owned();

    // a match deep below the folder asked about (a drawn frame folds it into a block above)
    let deep = m.tool(
        "find",
        json!({"scan_id": id, "query": "*.log", "path": one.join("a/b/c/d/e/f").to_string_lossy()}),
    )["structuredContent"]
        .clone();
    assert_eq!(deep["matching_files"], 1, "{deep}");
    let p = deep["results"][0]["path"].as_str().unwrap();
    assert!(p.ends_with("deep.log") && Path::new(p).is_file(), "{deep}");
    let all = m.tool(
        "find",
        json!({"scan_id": id, "query": "*.log", "sort": "name"}),
    )["structuredContent"]
        .clone();
    assert_eq!(all["matching_files"], 2, "{all}");
    assert_eq!(all["results"][0]["name"], "deep.log", "by name: {all}");
    let page = m.tool(
        "find",
        json!({"scan_id": id, "query": "*.log", "offset": 1, "limit": 1}),
    )["structuredContent"]
        .clone();
    assert_eq!(page["results"].as_array().unwrap().len(), 1, "{page}");
    assert_eq!(page["more"], false, "{page}");

    // a file described: itself, with its class (no list of largest files: that is itself)
    let file = one.join("a/b/c/d/e/f/g/h/deep.log");
    let d = m.tool(
        "describe",
        json!({"scan_id": id, "path": file.to_string_lossy()}),
    )["structuredContent"]
        .clone();
    let at = d["path"].as_str().unwrap();
    assert!(
        at.matches("deep.log").count() == 1 && Path::new(at).is_file(),
        "{d}"
    );
    assert!(
        d["class"].is_string() && d["largest_files"].is_null(),
        "{d}"
    );
    // a folder with no folders in it: its largest files, not the same list twice
    let h = m.tool(
        "describe",
        json!({"scan_id": id, "path": one.join("a/b/c/d/e/f/g/h").to_string_lossy()}),
    )["structuredContent"]
        .clone();
    assert_eq!(h["largest_files"].as_array().unwrap().len(), 1, "{h}");
    assert!(h["largest_items"].is_null(), "{h}");

    // a scan of two roots: taken whole for cleanup; describe asks for one of them
    let both = m.tool(
        "scan",
        json!({"paths": [one.to_string_lossy(), two.to_string_lossy()], "wait_seconds": 120}),
    );
    let id2 = both["structuredContent"]["scan_id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(id2, id);
    let c = m.tool("cleanup_candidates", json!({"scan_id": id2}))["structuredContent"].clone();
    let found: Vec<&str> = c["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["path"].as_str().unwrap())
        .collect();
    // (under the system's temporary folder, a root may itself be the candidate)
    assert!(
        found.iter().any(|p| Path::new(p).starts_with(&one))
            && found.iter().any(|p| Path::new(p).starts_with(&two)),
        "both roots: {c}"
    );
    assert!(
        c["count"].as_u64().unwrap() >= 2 && c["about"].is_object(),
        "{c}"
    );
    assert!(
        c["candidates"][0]["why"].is_null(),
        "explained once, under about: {c}"
    );
    let only = m.tool(
        "cleanup_candidates",
        json!({"scan_id": id2, "cleanup": "tool"}),
    )["structuredContent"]
        .clone();
    assert!(
        only["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["cleanup"] == "tool"),
        "{only}"
    );
    let pick = error_of(&m.tool("describe", json!({"scan_id": id2})));
    assert!(pick.contains("2 roots"), "{pick}");
    let tops = m.tool("list_children", json!({"scan_id": id2}))["structuredContent"].clone();
    assert_eq!(tops["roots"], 2, "the roots are the top level: {tops}");

    // arguments a tool can't use: its error, with why (not the protocol's)
    let bad = m.tool("describe", json!({"scan_id": id, "depth": 3}));
    assert!(error_of(&bad).contains("depth"), "{bad}");
    // something added to a call of a tool without arguments is no matter
    let drives = m.tool("list_drives", json!({"random_string": "x"}));
    assert_ne!(drives["isError"], true, "{drives}");

    // an assistant's scans are not saved as snapshots; only SpaceKnife's snapshots open
    let snaps = m.tool("list_snapshots", json!({}))["structuredContent"]["snapshots"].clone();
    assert_eq!(snaps.as_array().unwrap().len(), 0, "{snaps}");
    let fake = m.tool(
        "open_snapshot",
        json!({"path": one.join("a/top.log").to_string_lossy()}),
    );
    assert!(error_of(&fake).contains("not one of SpaceKnife's snapshots"));

    // a network path is never opened (Windows would sign in to that computer)
    if cfg!(windows) {
        for start in ["", " ", "\n\t"] {
            let path = format!("{start}\\\\example.invalid\\share");
            let unc = m.tool("scan", json!({"paths": path, "wait_seconds": 0}));
            assert!(error_of(&unc).contains("network path"), "{unc}");
        }
    }
    m.finish();
}

/// A copy checked against its original: what is missing, extra or different, by path below
/// each folder; a folder missing counts once, with its files; times only when asked.
#[test]
fn an_assistant_compares_a_copy_with_its_original() {
    let tmp = tempfile::tempdir().unwrap();
    let orig = tmp.path().join("orig");
    let copy = tmp.path().join("copy");
    make_tree(
        &orig,
        &[
            ("docs/x.bin", 1000),
            ("docs/deep/y.txt", 10),
            ("left-only/z1.bin", 500),
            ("left-only/z2.bin", 300),
            ("same.txt", 5),
            ("grown.bin", 100),
            ("kind/inside.txt", 3),
        ],
    );
    make_tree(
        &copy,
        &[
            // the folder's name differs in case: on Windows it is the same folder
            (
                if cfg!(windows) {
                    "DOCS/x.bin"
                } else {
                    "docs/x.bin"
                },
                1000,
            ),
            (
                if cfg!(windows) {
                    "DOCS/deep/y.txt"
                } else {
                    "docs/deep/y.txt"
                },
                10,
            ),
            ("same.txt", 5),
            ("grown.bin", 101),
            ("extra.log", 7),
            ("kind", 4),
        ],
    );
    // the copy's same.txt has another modified time (its size is the same)
    let hour_ago = std::time::SystemTime::now() - Duration::from_secs(3600);
    std::fs::File::options()
        .write(true)
        .open(copy.join("same.txt"))
        .unwrap()
        .set_modified(hour_ago)
        .unwrap();
    let mut m = Stdio1::spawn(&tmp.path().join("home"));
    m.request(
        "initialize",
        json!({"protocolVersion": "2025-11-25", "capabilities": {},
               "clientInfo": {"name": "test", "version": "0"}}),
    );
    m.send(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
    let scan = m.tool(
        "scan",
        json!({"paths": [orig.to_string_lossy(), copy.to_string_lossy()], "wait_seconds": 120}),
    );
    let id = scan["structuredContent"]["scan_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let both = json!({"left_scan_id": id, "left_path": orig.to_string_lossy(),
                      "right_path": copy.to_string_lossy()});

    let c = m.tool("compare_folders", both.clone())["structuredContent"].clone();
    assert_eq!(c["identical"], false, "{c}");
    assert_eq!(c["same"]["files"], 3, "x.bin, y.txt and same.txt: {c}");
    let left = &c["only_left"];
    assert_eq!(
        (&left["count"], &left["files"], &left["size"]),
        (&json!(1), &json!(2), &json!(800)),
        "left-only, one folder of two files: {c}"
    );
    assert_eq!(left["items"][0]["path"], "left-only");
    assert_eq!(left["items"][0]["kind"], "folder");
    assert_eq!(c["only_right"]["count"], 1, "{c}");
    assert_eq!(c["only_right"]["items"][0]["path"], "extra.log");
    let diff: Vec<&str> = c["different"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["path"].as_str().unwrap())
        .collect();
    assert_eq!(c["different"]["count"], 2, "{c}");
    assert!(
        diff.contains(&"grown.bin") && diff.contains(&"kind"),
        "a size and a folder that became a file: {c}"
    );

    // with times: same.txt differs too
    let mut timed = both.clone();
    timed["check"] = json!("size_and_time");
    let t = m.tool("compare_folders", timed)["structuredContent"].clone();
    assert_eq!(t["different"]["count"], 3, "{t}");
    assert_eq!(t["same"]["files"], 2, "{t}");

    // the lists stop at the limit; the counts don't
    let mut one = both.clone();
    one["limit"] = json!(1);
    let o = m.tool("compare_folders", one)["structuredContent"].clone();
    assert_eq!(o["different"]["items"].as_array().unwrap().len(), 1, "{o}");
    assert_eq!(o["different"]["more"], 1, "{o}");

    // two folders alike: identical
    let sub = json!({"left_scan_id": id,
                     "left_path": orig.join("docs").to_string_lossy(),
                     "right_path": copy.join(if cfg!(windows) { "DOCS" } else { "docs" }).to_string_lossy()});
    let s = m.tool("compare_folders", sub)["structuredContent"].clone();
    assert_eq!(s["identical"], true, "{s}");
    assert_eq!(s["same"]["files"], 2, "{s}");

    // a file is not a folder; the same folder twice is no compare
    let file = json!({"left_scan_id": id, "left_path": orig.join("same.txt").to_string_lossy(),
                      "right_path": copy.to_string_lossy()});
    assert!(error_of(&m.tool("compare_folders", file)).contains("not a folder"));
    let twice = json!({"left_scan_id": id, "left_path": orig.to_string_lossy(),
                       "right_path": orig.to_string_lossy()});
    assert!(error_of(&m.tool("compare_folders", twice)).contains("same folder"));
    m.finish();
}

#[test]
fn the_cli_speaks_the_stateless_protocol_too() {
    let tmp = tempfile::tempdir().unwrap();
    let mut m = Stdio1::spawn(&tmp.path().join("home"));
    m.meta = Some(json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    }));
    let d = m.request("server/discover", json!({}));
    assert!(
        d["result"]["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&json!("2026-07-28")),
        "{d}"
    );
    let list = m.request("tools/list", json!({}));
    assert_eq!(list["result"]["resultType"], "complete");
    assert!(tool_names(&list).contains(&"scan".to_owned()));
    let drives = m.tool("list_drives", json!({}));
    assert_eq!(drives["resultType"], "complete");
    assert!(drives["structuredContent"]["drives"].is_array());
    m.finish();
}

// ---------------------------------------------------------------------------- HTTP (the app)

/// A POST to the MCP endpoint; (status, session id, the JSON-RPC answer in it).
async fn post(
    port: u16,
    body: &Value,
    headers: &[(&str, &str)],
) -> (u16, Option<String>, Option<Value>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let body = body.to_string();
    let mut req = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\
         Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\n\
         Content-Length: {}\r\n",
        body.len()
    );
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(&body);
    s.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    // an answer streamed as events ends with the response; the connection then closes
    let _ = tokio::time::timeout(Duration::from_secs(20), s.read_to_end(&mut buf)).await;
    let text = String::from_utf8_lossy(&buf).into_owned();
    let (head, rest) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    let session = head.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim()
            .eq_ignore_ascii_case("mcp-session-id")
            .then(|| v.trim().to_owned())
    });
    let msg = rest
        .lines()
        .filter_map(|l| {
            let l = l.trim();
            let j = l.strip_prefix("data:").map(str::trim).unwrap_or(l);
            serde_json::from_str::<Value>(j).ok()
        })
        .find(|m| m.get("id").is_some_and(|id| !id.is_null()));
    (status, session, msg)
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// One test, in order: the servers of this test binary share one settings file, and a server
/// that sees it change applies it (another test turning the setting on or off would move or stop
/// this one's MCP server under it).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_apps_mcp_server_needs_the_setting_and_the_token() {
    // tests' and `spaceknife-cli mcp`'s own backends: the setting on does not start it
    {
        let other = common::server().await;
        let c = Client::open(&other.url).await;
        c.ok(
            "settings.update",
            json!({"values": {"advanced.mcp_enabled": true, "advanced.mcp_port": free_port()}}),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        let st = c.ok("mcp.status", json!({})).await;
        assert_eq!(st["running"], false, "{st}");
        c.ok(
            "settings.update",
            json!({"values": {"advanced.mcp_enabled": false}}),
        )
        .await;
        other.shutdown();
    }

    let handle = common::server_tuned(
        ServeOptions {
            token: TOKEN.to_owned(),
            ..ServeOptions::default()
        },
        |t| t.mcp_server = true,
    )
    .await;
    let c = Client::open(&handle.url).await;
    let off = c.ok("mcp.status", json!({})).await;
    assert_eq!(
        (&off["enabled"], &off["running"]),
        (&json!(false), &json!(false))
    );

    let port = free_port();
    c.ok(
        "settings.update",
        json!({"values": {"advanced.mcp_enabled": true, "advanced.mcp_port": port}}),
    )
    .await;
    let mut on = Value::Null;
    for _ in 0..50 {
        on = c.ok("mcp.status", json!({})).await;
        if on["running"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(on["running"], true, "{on}");
    assert_eq!(on["url"], format!("http://127.0.0.1:{port}/mcp"));
    let token = c.ok("mcp.token", json!({})).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(token.len() >= 16);
    let auth = format!("Bearer {token}");

    // the user's scan, open in the app
    let tmp = tempfile::tempdir().unwrap();
    tree(tmp.path());
    let st = common::scan(&c, tmp.path()).await;
    let scan_id = st["scan_id"].as_str().unwrap().to_owned();

    let init = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-11-25", "capabilities": {},
                   "clientInfo": {"name": "test", "version": "0"}}});
    assert_eq!(post(port, &init, &[]).await.0, 401, "no token");
    assert_eq!(
        post(
            port,
            &init,
            &[("Authorization", "Bearer wrong-wrong-wrong-wrong")]
        )
        .await
        .0,
        401
    );
    assert_eq!(
        post(
            port,
            &init,
            &[("Authorization", &auth), ("Origin", "https://evil.example")]
        )
        .await
        .0,
        403,
        "a web page's request"
    );

    let (status, session, answer) = post(port, &init, &[("Authorization", &auth)]).await;
    assert_eq!(status, 200);
    assert_eq!(
        answer.unwrap()["result"]["serverInfo"]["name"],
        "spaceknife"
    );
    let session = session.expect("a legacy session");
    let with = [
        ("Authorization", auth.as_str()),
        ("Mcp-Session-Id", session.as_str()),
        ("MCP-Protocol-Version", "2025-11-25"),
    ];
    let (s, _, _) = post(
        port,
        &json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        &with,
    )
    .await;
    assert_eq!(s, 202);
    let (_, _, list) = post(
        port,
        &json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
        &with,
    )
    .await;
    let names = tool_names(&list.unwrap());
    assert!(
        names.contains(&"stage_for_deletion".to_owned()),
        "{names:?}"
    );

    // the app's scans are there, and staging puts into the app's basket: nothing is deleted
    let (_, _, scans) = post(
        port,
        &json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": {"name": "list_scans", "arguments": {}}}),
        &with,
    )
    .await;
    assert_eq!(
        scans.unwrap()["result"]["structuredContent"]["scans"][0]["scan_id"],
        scan_id.as_str()
    );
    let logs = tmp.path().join("logs");
    let (_, _, staged) = post(
        port,
        &json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call",
                "params": {"name": "stage_for_deletion",
                           "arguments": {"scan_id": scan_id, "paths": [logs.to_string_lossy()]}}}),
        &with,
    )
    .await;
    let staged = staged.unwrap();
    assert_eq!(
        staged["result"]["structuredContent"]["added"], 1,
        "{staged}"
    );
    let basket = c.ok("basket.list", json!({})).await;
    assert_eq!(basket["items"].as_array().unwrap().len(), 1);
    assert!(logs.join("app.log").is_file(), "staged, not deleted");
    // the user's scan is the user's to close
    let (_, _, closing) = post(
        port,
        &json!({"jsonrpc": "2.0", "id": 5, "method": "tools/call",
                "params": {"name": "close_scan", "arguments": {"scan_id": scan_id}}}),
        &with,
    )
    .await;
    assert_eq!(closing.unwrap()["result"]["isError"], true);

    // a new token locks out the old one
    let new = c.ok("mcp.token", json!({"regenerate": true})).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(new, token);
    assert_eq!(post(port, &init, &[("Authorization", &auth)]).await.0, 401);

    // off: the port closes
    c.ok(
        "settings.update",
        json!({"values": {"advanced.mcp_enabled": false}}),
    )
    .await;
    let mut closed = false;
    for _ in 0..50 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_err()
        {
            closed = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(closed, "the MCP server stops when the setting is off");
    handle.shutdown();
}
