//! Port of tests/test_view_server.py and tests/test_robust_view_push.py: view.* over the real
//! WebSocket (frames, navigation, filter, tags, pushes, ownership), plus live changes (M5).

mod common;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::*;
use serde_json::{Value, json};
use sk_core::view::flag;
use sk_protocol::ErrorCode;
use sk_protocol::scan::ScanStateName;

fn code(e: ErrorCode) -> i64 {
    i64::from(e.code())
}

static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A decoded binary view frame.
struct Frame {
    header: Value,
    names: Vec<String>,
    cols: std::collections::HashMap<String, Vec<i64>>,
}

impl Frame {
    fn decode(buf: &[u8]) -> Frame {
        let d = sk_protocol::binary::decode_frame(buf).unwrap();
        let header = frame_header(buf);
        let mut cols = std::collections::HashMap::new();
        for name in header["columns"].as_object().unwrap().keys() {
            let c = d.column(name).unwrap();
            let v: Vec<i64> = (0..d.header.count as usize)
                .map(|i| match c.dtype {
                    sk_protocol::binary::Dtype::U1 => i64::from(c.get::<u8>(i)),
                    sk_protocol::binary::Dtype::U2 => i64::from(c.get::<u16>(i)),
                    sk_protocol::binary::Dtype::I4 => i64::from(c.get::<i32>(i)),
                    sk_protocol::binary::Dtype::U4 => i64::from(c.get::<u32>(i)),
                    sk_protocol::binary::Dtype::I8 => c.get::<i64>(i),
                    other => panic!("unexpected dtype {other:?}"),
                })
                .collect();
            cols.insert(name.clone(), v);
        }
        let blob = d.blob("names").unwrap_or(&[]);
        let mut names = Vec::new();
        let mut at = 0usize;
        for &n in &cols["name_len"] {
            names.push(String::from_utf8_lossy(&blob[at..at + n as usize]).into_owned());
            at += n as usize;
        }
        Frame {
            header,
            names,
            cols,
        }
    }

    fn len(&self) -> usize {
        self.header["count"].as_u64().unwrap() as usize
    }

    fn row(&self, name: &str) -> usize {
        self.names
            .iter()
            .position(|n| n == name)
            .unwrap_or_else(|| panic!("{name} not in {:?}", self.names))
    }

    fn col(&self, name: &str, row: usize) -> i64 {
        self.cols[name][row]
    }
}

/// A view call: the update and, when it changed something, its binary frame (paired by seq).
async fn vcall(c: &Client, method: &str, params: Value) -> Result<(Value, Option<Frame>), Remote> {
    let update = c.call(method, params).await?;
    let frame = match update.get("frame").filter(|f| !f.is_null()) {
        Some(info) => {
            let seq = info["seq"].as_u64().unwrap();
            let stream = format!("view:{}", info["view_id"].as_str().unwrap());
            loop {
                let buf = c.binary(10.0).await;
                let h = frame_header(&buf);
                if h["stream"] == stream.as_str() && h["seq"] == seq {
                    break Some(Frame::decode(&buf));
                }
            }
        }
        None => None,
    };
    Ok((update, frame))
}

async fn vok(c: &Client, method: &str, params: Value) -> (Value, Option<Frame>) {
    match vcall(c, method, params).await {
        Ok(x) => x,
        Err(e) => panic!("{method}: {e:?}"),
    }
}

/// The next pushed frame (view.frame event) and its binary frame.
async fn pushed(c: &Client) -> (Value, Frame) {
    let ev = c.event("view.frame", 10.0).await;
    let info = ev["frame"].clone();
    let seq = info["seq"].as_u64().unwrap();
    loop {
        let buf = c.binary(10.0).await;
        if frame_header(&buf)["seq"] == seq {
            return (info, Frame::decode(&buf));
        }
    }
}

/// A finished scan of a small tree that nothing watches: the monitor lists folders again that
/// changed within the scan's first second (Linux, macOS), and a frame of its own follows, among
/// the pushes these tests count.
async fn scanned(c: &Client, tmp: &Path) -> (String, TreeFacts) {
    scanned_with(c, tmp, false).await
}

/// [`scanned`], watched for changes or not (the setting outlives a test: they share a home).
async fn scanned_with(c: &Client, tmp: &Path, monitor: bool) -> (String, TreeFacts) {
    c.ok(
        "settings.update",
        json!({"values": {"scan.monitor": monitor}}),
    )
    .await;
    let facts = build_tree(&tmp.join("root"));
    let st = c
        .ok(
            "scan.start",
            json!({"roots": [facts.root], "workers": 0, "auto_snapshot": false}),
        )
        .await;
    let id = st["scan_id"].as_str().unwrap().to_owned();
    wait_final(c, &id, false).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    c.drain_events().await;
    (id, facts)
}

fn viewport(w: f64, h: f64) -> Value {
    json!({"width": w, "height": h, "dpr": 1.0})
}

#[tokio::test]
async fn open_navigate_and_back() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let (update, frame) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": {"width": 1000, "height": 700, "dpr": 1.25}}),
    )
    .await;
    let frame = frame.expect("a frame");
    let info = &update["frame"];
    assert_eq!(frame.len() as i64, info["rows"].as_i64().unwrap());
    assert!(frame.len() > 0);
    assert_eq!(
        (info["width"].as_i64(), info["height"].as_i64()),
        (Some(1250), Some(875))
    );
    assert_eq!(frame.header["columns"]["x"]["dtype"], "<i4");
    assert_eq!(frame.header["columns"]["flags"]["dtype"], "<u2");
    assert!(
        frame.header["request_id"].is_u64(),
        "the binary frame names the request"
    );
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    assert_eq!(info["breadcrumb"].as_array().unwrap().len(), 1);
    assert_eq!(info["breadcrumb"][0]["key"], update["state"]["zoom_node"]);
    // zoom into "a" by its key
    let key = frame.col("key", frame.row("a"));
    let (update, frame) = vok(&c, "view.zoom", json!({"view_id": view_id, "key": key})).await;
    let frame = frame.unwrap();
    assert_eq!(update["state"]["zoom_node"], key);
    assert_eq!(update["state"]["can_back"], true);
    assert_eq!(
        update["frame"]["breadcrumb"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["label"],
        "a"
    );
    assert!(
        frame.names.contains(&"two.bin".to_owned()) && frame.names.contains(&"one.bin".to_owned())
    );
    let (update, frame) = vok(&c, "view.up", json!({"view_id": view_id})).await;
    let frame = frame.unwrap();
    assert_eq!(update["state"]["selected"], key);
    assert!(frame.col("flags", frame.row("a")) & i64::from(flag::SELECTED) != 0);
    let (update, _) = vok(&c, "view.back", json!({"view_id": view_id})).await;
    assert_eq!(update["state"]["zoom_node"], key);
    assert_eq!(update["state"]["can_forward"], true);
    let (update, _) = vok(&c, "view.forward", json!({"view_id": view_id})).await;
    assert_eq!(update["state"]["can_forward"], false);
    let (update, _) = vok(&c, "view.home", json!({"view_id": view_id})).await;
    assert_ne!(update["state"]["zoom_node"], key);
    // nothing to do: no frame
    let (update, frame) = vok(&c, "view.select", json!({"view_id": view_id, "key": null})).await;
    let (update, frame) = if update["changed"] == true {
        vok(&c, "view.select", json!({"view_id": view_id, "key": null})).await
    } else {
        (update, frame)
    };
    assert_eq!(update["changed"], false);
    assert!(frame.is_none());
    srv.shutdown();
}

/// Two filters sent in the same moment, each answered in a task of its own: the view keeps the one
/// that was sent last.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_last_filter_of_a_moment_stays() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let open = json!({"scan_id": scan_id, "viewport": viewport(600.0, 400.0)});
    let (update, _) = vok(&c, "view.open", open).await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let set = |text: &str| c.send("view.filter", json!({"view_id": view_id, "text": text}));
    for i in 0..60 {
        // one file, or nothing
        let texts = ["*.mp4", "*.none"];
        let (one, other) = (set(texts[i % 2]), set(texts[(i + 1) % 2]));
        let _ = (one.1.await, other.1.await);
        let res = c.ok("view.results", json!({"view_id": view_id})).await;
        assert_eq!(res["files"], json!(i % 2), "round {i}: {res}");
    }
    srv.shutdown();
}

#[tokio::test]
async fn filter_dim_errors_and_hide() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(1200.0, 900.0), "settings": {"detail": 8, "min_element": 3}}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let (update, frame) = vok(
        &c,
        "view.filter",
        json!({"view_id": view_id, "text": "*.mp4"}),
    )
    .await;
    let frame = frame.unwrap();
    let f = &update["filter"];
    assert_eq!(
        (
            f["active"].as_bool(),
            f["files"].as_i64(),
            f["size"].as_i64()
        ),
        (Some(true), Some(1), Some(123456))
    );
    assert!(frame.col("flags", frame.row("movie.mp4")) & i64::from(flag::MATCH) != 0);
    if frame.names.iter().any(|n| n == "c.txt") {
        assert!(frame.col("flags", frame.row("c.txt")) & i64::from(flag::DIM) != 0);
    }
    // an error keeps the last valid filter and sends no frame
    let (update, frame) = vok(
        &c,
        "view.filter",
        json!({"view_id": view_id, "text": "*.mp4;>500xb"}),
    )
    .await;
    assert!(frame.is_none());
    let f = &update["filter"];
    assert_eq!(f["stale"], true);
    assert_eq!(f["diagnostics"][0]["code"], "unknown_unit");
    assert_eq!(f["files"], 1);
    // hide mode: only the match is laid out
    let (_, frame) = vok(
        &c,
        "view.set",
        json!({"view_id": view_id, "settings": {"filter_mode": "hide"}}),
    )
    .await;
    assert!(frame.is_some());
    vok(
        &c,
        "view.filter",
        json!({"view_id": view_id, "text": "*.mp4"}),
    )
    .await;
    let (_, frame) = vok(&c, "view.render", json!({"view_id": view_id})).await;
    let frame = frame.unwrap();
    let leaves: Vec<&String> = frame
        .names
        .iter()
        .enumerate()
        .filter(|(i, n)| frame.col("kind", *i) == 0 && !n.is_empty())
        .map(|x| x.1)
        .collect();
    assert_eq!(leaves, vec!["movie.mp4"]);
    srv.shutdown();
}

#[tokio::test]
async fn results_and_reveal() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, facts) = scanned(&c, tmp.path()).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(1200.0, 900.0), "settings": {"detail": 1}}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let empty = c.ok("view.results", json!({"view_id": view_id})).await;
    assert_eq!(
        (empty["active"].as_bool(), empty["total"].as_i64()),
        (Some(false), Some(0))
    );
    assert_eq!(empty["rows"], json!([]));
    let (update, _) = vok(
        &c,
        "view.filter",
        json!({"view_id": view_id, "text": "*.mp4;*.txt"}),
    )
    .await;
    let res = c
        .ok(
            "view.results",
            json!({"view_id": view_id, "sort": "name", "limit": 500}),
        )
        .await;
    assert_eq!(res["active"], true);
    assert_eq!(res["sort"], "name");
    assert_eq!(res["seq"], update["frame"]["seq"]);
    let rows = res["rows"].as_array().unwrap();
    let count: i64 = rows.iter().map(|r| r["count"].as_i64().unwrap()).sum();
    assert_eq!(count, res["files"].as_i64().unwrap());
    assert_eq!(count, update["filter"]["files"].as_i64().unwrap());
    let alloc: i64 = rows.iter().map(|r| r["alloc"].as_i64().unwrap()).sum();
    assert_eq!(alloc, res["alloc"].as_i64().unwrap());
    assert_eq!(
        res["max_alloc"].as_i64(),
        rows.iter().map(|r| r["alloc"].as_i64().unwrap()).max()
    );
    let page = c
        .ok(
            "view.results",
            json!({"view_id": view_id, "offset": 1, "limit": 1}),
        )
        .await;
    assert_eq!(page["sort"], "name");
    assert_eq!(page["offset"], 1);
    assert_eq!(page["rows"], json!(rows[1..2]));
    let list = c.ok("view.list", json!({})).await;
    assert_eq!(list["views"][0]["results_sort"], "name");
    // locate the movie: at detail 1 it is folded away, so the view navigates to show it
    let movie = c
        .ok(
            "tree.find",
            json!({"scan_id": scan_id, "path": facts.root.join("a").join("sub").join("movie.mp4")}),
        )
        .await;
    let id = movie["node"]["id"].clone();
    let (update, frame) = vok(&c, "view.reveal", json!({"view_id": view_id, "key": id})).await;
    let frame = frame.unwrap();
    assert_eq!(update["state"]["selected"], id);
    assert_eq!(update["state"]["can_back"], true);
    assert!(frame.col("flags", frame.row("movie.mp4")) & i64::from(flag::SELECTED) != 0);
    srv.shutdown();
}

#[tokio::test]
async fn tag_the_selection() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let (update, frame) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(1000.0, 700.0)}),
    )
    .await;
    let frame = frame.unwrap();
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let key = frame.col("key", frame.row("a"));
    vok(&c, "view.select", json!({"view_id": view_id, "key": key})).await;
    let (_, frame) = vok(&c, "view.tag", json!({"view_id": view_id, "color": "red"})).await;
    let frame = frame.unwrap();
    assert_eq!(frame.col("tag", frame.row("a")), 1);
    let (update, _) = vok(
        &c,
        "view.filter",
        json!({"view_id": view_id, "text": ":red"}),
    )
    .await;
    assert_eq!(
        update["filter"]["files"], 3,
        "everything in a inherits the tag"
    );
    let (_, frame) = vok(&c, "view.tag", json!({"view_id": view_id, "color": null})).await;
    let frame = frame.unwrap();
    assert_eq!(frame.col("tag", frame.row("a")), 0);
    srv.shutdown();
}

#[tokio::test]
async fn scan_status_pushes_frames_and_marks_scanning() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let host = srv.server.views.lookup(&view_id).unwrap();
    assert!(!host.view.lock().scanning, "opened after the scan ended");
    let server = srv.server.clone();
    server
        .views
        .on_scan(&server, &scan_id, ScanStateName::Scanning);
    assert!(host.view.lock().scanning);
    let (info, frame) = pushed(&c).await;
    assert_eq!(info["reason"], "scan");
    assert_eq!(frame.len() as i64, info["rows"].as_i64().unwrap());
    server.views.on_scan(&server, &scan_id, ScanStateName::Done);
    let (info, frame) = pushed(&c).await;
    assert_eq!(info["reason"], "scan-final");
    assert_eq!(info["view_id"], view_id.as_str());
    assert_eq!(frame.len() as i64, info["rows"].as_i64().unwrap());
    assert!(!host.view.lock().scanning);
    srv.shutdown();
}

/// test_robust_view_push: a final status that arrives while a progress push renders still gets
/// its final frame, exactly once; a closed view gets nothing.
#[tokio::test]
async fn final_status_during_a_push_renders_the_final_frame_once() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let host = srv.server.views.lookup(&view_id).unwrap();
    let server = srv.server.clone();
    // hold the view: the progress push waits, the final status arrives meanwhile
    let guard = host.lock.lock().await;
    server
        .views
        .on_scan(&server, &scan_id, ScanStateName::Scanning);
    server.views.on_scan(&server, &scan_id, ScanStateName::Done);
    server.views.on_scan(&server, &scan_id, ScanStateName::Done);
    drop(guard);
    let (a, _) = pushed(&c).await;
    let (b, _) = pushed(&c).await;
    assert_eq!(
        (a["reason"].as_str(), b["reason"].as_str()),
        (Some("scan"), Some("scan-final"))
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    let more: Vec<_> = c
        .drain_events()
        .await
        .into_iter()
        .filter(|(m, _)| m == "view.frame")
        .collect();
    assert!(more.is_empty(), "the final frame is not repeated: {more:?}");
    // a closed view gets no pushes
    c.ok("view.close", json!({"view_id": view_id})).await;
    server.views.on_scan(&server, &scan_id, ScanStateName::Done);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        c.drain_events()
            .await
            .iter()
            .all(|(m, _)| m != "view.frame")
    );
    srv.shutdown();
}

#[tokio::test]
async fn views_belong_to_their_session_and_scan() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    let view_id = update["state"]["view_id"].clone();
    let list = c.ok("view.list", json!({})).await;
    assert_eq!(list["views"].as_array().unwrap().len(), 1);
    assert_eq!(list["views"][0]["view_id"], view_id);
    let other = Client::open(&srv.url).await;
    assert_eq!(
        other
            .err("view.render", json!({"view_id": view_id}))
            .await
            .code,
        code(ErrorCode::UnknownView)
    );
    other.close().await;
    c.ok("view.close", json!({"view_id": view_id})).await;
    assert_eq!(
        c.err("view.render", json!({"view_id": view_id})).await.code,
        code(ErrorCode::UnknownView)
    );
    // closing the scan closes its views
    vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    c.ok("scan.close", json!({"scan_id": scan_id})).await;
    assert!(srv.server.views.is_empty());
    let e = c
        .err(
            "view.open",
            json!({"scan_id": scan_id, "viewport": viewport(8.0, 8.0)}),
        )
        .await;
    assert_eq!(e.code, code(ErrorCode::UnknownScan));
    // a session's views go with it
    let (scan_id, _) = scanned(&c, &tmp.path().join("again")).await;
    let third = Client::open(&srv.url).await;
    vok(
        &third,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(80.0, 60.0)}),
    )
    .await;
    assert_eq!(srv.server.views.len(), 1);
    third.close().await;
    for _ in 0..100 {
        if srv.server.views.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(srv.server.views.is_empty());
    srv.shutdown();
}

#[tokio::test]
async fn switching_the_visualization_keeps_each_colour_mode() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let vp = viewport(800.0, 600.0);
    let (update, _) = vok(&c, "view.open", json!({"scan_id": scan_id, "viewport": vp})).await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    vok(
        &c,
        "view.set",
        json!({"view_id": view_id, "settings": {"color_mode": "time"}}),
    )
    .await;
    let (update, frame) = vok(
        &c,
        "view.set",
        json!({"view_id": view_id, "settings": {"visual": "flame", "color_mode": "flat"}}),
    )
    .await;
    let info = &update["frame"];
    assert_eq!(info["reason"], "visual");
    assert_eq!(info["layout"], "flame.v1");
    assert_eq!(info["geometry"]["kind"], "flame");
    assert!(info["root"].is_object());
    assert_eq!(frame.unwrap().header["layout"], "flame.v1");
    let st = update["state"].clone();
    assert_eq!(st["colors"]["treemap"], "time");
    assert_eq!(st["colors"]["flame"], "flat");
    // a split pane / a reconnect opens with what the old view carried
    let like =
        json!({"visual": st["visual"], "colors": st["colors"], "color_mode": st["color_mode"]});
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": vp, "settings": like}),
    )
    .await;
    assert_eq!(
        (
            update["state"]["visual"].as_str(),
            update["state"]["color_mode"].as_str()
        ),
        (Some("flame"), Some("flat"))
    );
    let vid = update["state"]["view_id"].clone();
    let (update, _) = vok(
        &c,
        "view.set",
        json!({"view_id": vid, "settings": {"visual": "treemap"}}),
    )
    .await;
    assert_eq!(update["state"]["color_mode"], "time");
    // unknown visualizations in the map are left out; unknown visuals are INVALID_PARAMS
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": vp, "settings": {"colors": {"pie": "flat"}}}),
    )
    .await;
    assert!(update["state"]["colors"].get("pie").is_none());
    let e = c
        .err(
            "view.set",
            json!({"view_id": vid, "settings": {"visual": "pie"}}),
        )
        .await;
    assert_eq!(e.code, code(ErrorCode::InvalidParams));
    let vis = c.ok("visual.list", json!({})).await;
    let ids: Vec<&str> = vis["visuals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["treemap", "flame", "flame_polar"]);
    assert!(
        vis["visuals"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["available"] == true)
    );
    srv.shutdown();
}

#[tokio::test]
async fn older_frontends_stay_on_the_treemap() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let old = Client::open_caps(&srv.url, &["binary-frames.v1", "subscriptions"]).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&old, tmp.path()).await;
    let (update, frame) = vok(
        &old,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0), "settings": {"visual": "flame", "color_mode": "branch"}}),
    )
    .await;
    assert!(frame.is_some());
    let st = &update["state"];
    assert_eq!(
        (st["visual"].as_str(), st["color_mode"].as_str()),
        (Some("treemap"), Some("class"))
    );
    assert_eq!(update["frame"]["layout"], "drawlist.v1");
    let view_id = st["view_id"].clone();
    for settings in [json!({"visual": "flame"}), json!({"color_mode": "branch"})] {
        let e = old
            .err(
                "view.set",
                json!({"view_id": view_id, "settings": settings}),
            )
            .await;
        assert_eq!(e.code, code(ErrorCode::InvalidParams));
    }
    let host = srv.server.views.lookup(view_id.as_str().unwrap()).unwrap();
    {
        let v = host.view.lock();
        assert_eq!(
            (v.visual.as_str(), v.color_mode().as_str()),
            ("treemap", "class")
        );
    }
    let vis = old.ok("visual.list", json!({})).await;
    let avail: Vec<bool> = vis["visuals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["available"].as_bool().unwrap())
        .collect();
    assert_eq!(avail, [true, false, false]);
    srv.shutdown();
}

/// Live changes (M5): a file deleted while the scan is watched leaves the tree, the open view gets
/// a pushed frame without it, and node ids that moved are followed.
#[tokio::test]
async fn monitored_changes_reach_open_views() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, facts) = scanned_with(&c, tmp.path(), true).await;
    let handle = srv.server.scans.get(&scan_id).unwrap();
    for _ in 0..250 {
        if srv
            .server
            .monitors
            .status(&scan_id)
            .is_some_and(|s| matches!(s.state, sk_protocol::scan::MonitorState::Running))
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    // zoom into a/sub: its id must follow when "a" is listed again
    let sub = c
        .ok(
            "tree.find",
            json!({"scan_id": scan_id, "path": facts.root.join("a").join("sub")}),
        )
        .await;
    let sub_id = sub["node"]["id"].as_u64().unwrap();
    vok(&c, "view.zoom", json!({"view_id": view_id, "key": sub_id})).await;
    c.drain_events().await;
    c.drain_binary().await;
    std::fs::remove_file(facts.root.join("a").join("one.bin")).unwrap();
    std::fs::write(facts.root.join("a").join("added.bin"), vec![1u8; 70_000]).unwrap();
    let one = facts.root.join("a").join("one.bin");
    let mut ok = false;
    for _ in 0..100 {
        let gone = c
            .ok("tree.find", json!({"scan_id": scan_id, "path": one}))
            .await["node"]
            .is_null();
        let added = !c
            .ok(
                "tree.find",
                json!({"scan_id": scan_id, "path": facts.root.join("a").join("added.bin")}),
            )
            .await["node"]
            .is_null();
        if gone && added {
            ok = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(ok, "the monitor applied the changes");
    let (info, _) = pushed(&c).await;
    assert_eq!(info["reason"], "change");
    // the view still shows a/sub (by path), whatever its id is now
    let (update, _) = vok(&c, "view.render", json!({"view_id": view_id})).await;
    let zoom = update["state"]["zoom_node"].as_u64().unwrap() as u32;
    let path = handle.store.read().path(zoom);
    assert_eq!(path, facts.root.join("a").join("sub"));
    let st = c.ok("scan.status", json!({"scan_id": scan_id})).await;
    assert!(st["monitor"]["changes"].as_i64().unwrap() > 0);
    srv.shutdown();
}

#[tokio::test]
async fn new_views_take_the_settings_and_follow_live_geometry() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, _) = scanned(&c, tmp.path()).await;
    let st = c.ok("settings.get", json!({})).await;
    let version = st["version"].clone();
    c.ok("settings.update", json!({"values": {"treemap.initial_detail": 3, "appearance.default_visual": "flame"}, "version": version}))
        .await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    assert_eq!(update["state"]["detail"], 3);
    assert_eq!(update["state"]["visual"], "flame");
    c.drain_events().await;
    c.ok(
        "settings.update",
        json!({"values": {"treemap.sort_by_size": false}}),
    )
    .await;
    let ev = c.event("settings.changed", 5.0).await;
    assert_eq!(ev["state"]["values"]["treemap.sort_by_size"], false);
    let (info, _) = pushed(&c).await;
    assert_eq!(info["reason"], "settings");
    let e = c
        .err(
            "settings.update",
            json!({"values": {"treemap.sort_by_size": true}, "version": 0}),
        )
        .await;
    assert_eq!(e.code, code(ErrorCode::SettingsConflict));
    c.ok("settings.reset", json!({})).await;
    let _ = Arc::strong_count(&srv.server);
    srv.shutdown();
}

/// `view.lit`: what is named elsewhere, found in the picture; the view stays as it is.
#[tokio::test(flavor = "multi_thread")]
async fn what_is_lit() {
    let _g = SERIAL.lock().await;
    let tmp = tempfile::tempdir().unwrap();
    let write = |rel: &str, kb: usize| {
        let p = tmp.path().join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, vec![1u8; kb << 10]).unwrap();
    };
    for (rel, kb) in [
        ("v/one.mp4", 900),
        ("v/two.mp4", 700),
        ("mix/a.mp4", 300),
        ("mix/deep/er/b.txt", 900),
    ] {
        write(rel, kb);
    }
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let id = scan(&c, tmp.path()).await["scan_id"].clone();
    let port = json!({"width": 900, "height": 700, "dpr": 1});
    let v = c
        .ok(
            "view.open",
            json!({"scan_id": id, "viewport": port, "settings": {"detail": 1}}),
        )
        .await;
    let view = v["state"]["view_id"].clone();
    let node = async |rel: &str| {
        c.ok(
            "tree.find",
            json!({"scan_id": id, "path": tmp.path().join(rel)}),
        )
        .await["node"]["id"]
            .clone()
    };
    let (videos, mix) = (node("v").await, node("mix").await);
    let lit = async |mut p: Value| {
        p["view_id"] = view.clone();
        c.ok("view.lit", p).await
    };
    let r = lit(json!({"class_id": "video"})).await;
    assert_eq!(r["nodes"], json!([videos]), "{r}");
    assert_eq!(r["inside"][0]["key"], mix);
    let part = r["inside"][0]["part"].as_f64().unwrap();
    assert!((0.2..0.3).contains(&part), "{r}");
    assert_eq!((&r["levels"], &r["seen"]), (&json!(1), &r["total"]));
    // in a folder; by number, and only in the numbering they were read in
    let r = lit(json!({"class_id": "video", "paths": [tmp.path().join("mix")]})).await;
    assert_eq!(
        (
            r["nodes"].as_array().unwrap().len(),
            r["inside"].as_array().unwrap().len()
        ),
        (0, 1)
    );
    let deep = node("mix/deep/er/b.txt").await;
    let r = lit(json!({"nodes": [deep], "generation": r["generation"]})).await;
    let i = &r["inside"][0];
    assert_eq!(
        (&i["key"], &i["level"], &i["name"]),
        (&mix, &json!(4), &json!("b.txt"))
    );
    let r = lit(json!({"nodes": [deep], "generation": 9_000_000})).await;
    assert_eq!((&r["nodes"], &r["inside"]), (&json!([]), &json!([])));
    for bad in [
        json!({}),
        json!({"nodes": [1]}),
        json!({"special": "free", "class_id": "video"}),
        json!({"filter": ":nosuch:x"}),
    ] {
        let mut p = bad.clone();
        p["view_id"] = view.clone();
        c.err("view.lit", p).await;
    }
    let after = c.ok("view.render", json!({"view_id": view})).await;
    assert_eq!(after["state"]["filter"], v["state"]["filter"]);
}

/// What the user set in an open view stays there when a setting changes: hiding a folder changes one
/// (treemap.hidden_folders), and so do the defaults for new views. Both panes of a split.
#[tokio::test]
async fn what_was_set_in_a_view_stays_when_the_settings_change() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, facts) = scanned(&c, tmp.path()).await;
    let own = [
        json!({"detail": 7, "color_mode": "time", "show_free": false, "show_unknown": false, "show_trash": false}),
        json!({"visual": "flame", "color_mode": "flat", "detail": 2, "filter_mode": "hide", "hide_folders": false}),
    ];
    let mut before = Vec::new();
    for settings in own {
        let p = json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)});
        let (update, _) = vok(&c, "view.open", p).await;
        let p = json!({"view_id": update["state"]["view_id"], "settings": settings});
        let (update, _) = vok(&c, "view.set", p).await;
        for (key, v) in settings.as_object().unwrap() {
            assert_eq!(&update["state"][key], v, "{key}");
        }
        before.push(update["state"].clone());
    }
    let hidden = facts.root.join("a");
    for values in [
        json!({"treemap.hidden_folders": hidden.to_string_lossy()}),
        json!({"treemap.font_scale": 120, "treemap.initial_detail": 4}),
        json!({"treemap.show_free": true, "treemap.show_unknown": true, "treemap.show_trash": true}),
        json!({"appearance.default_visual": "flame_polar", "appearance.class_level": "fine"}),
    ] {
        c.ok("settings.update", json!({"values": values})).await;
        for was in &before {
            let p = json!({"view_id": was["view_id"]});
            let (update, _) = vok(&c, "view.render", p).await;
            let mut now = update["state"].clone();
            assert_eq!(now["hidden_folders"], 1);
            now["hidden_folders"] = was["hidden_folders"].clone();
            assert_eq!(&now, was, "{values}");
        }
    }
    c.ok("settings.reset", json!({})).await;
    srv.shutdown();
}

/// A folder hidden from the picture goes with what is put in the delete basket, and the basket says
/// so: of the folder around it, and of the 「+N 项」 that one is among once it looks small. Nothing
/// is deleted here.
#[tokio::test]
async fn the_basket_says_what_is_hidden_in_its_items() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("root");
    // (each of the little ones is too small for a block, all of them together large enough for one)
    let little = (0..15).map(|i| (format!("little{i}/x.txt"), 20_000));
    let others = [
        ("plain/b.bin", 16 << 20),
        ("outer/films/a.mp4", 4 << 20),
        ("outer/note.txt", 20_000),
    ];
    for (rel, size) in others
        .map(|(p, n)| (p.to_owned(), n))
        .into_iter()
        .chain(little)
    {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, vec![7u8; size]).unwrap();
    }
    c.ok(
        "settings.update",
        json!({"values": {"scan.monitor": false, "treemap.min_element": 20}}),
    )
    .await;
    let st = c
        .ok(
            "scan.start",
            json!({"roots": [root], "workers": 0, "auto_snapshot": false}),
        )
        .await;
    let scan_id = st["scan_id"].as_str().unwrap().to_owned();
    wait_final(&c, &scan_id, false).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(500.0, 500.0)}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let films = root.join("outer").join("films");
    let add = async |rel: &str| {
        let path = root.join(rel);
        let r = c
            .ok(
                "tree.find",
                json!({"scan_id": scan_id, "path": path.to_string_lossy()}),
            )
            .await;
        c.ok("basket.clear", json!({})).await;
        let nodes = json!([r["node"]["id"]]);
        let r = c.ok("basket.add", json!({"scan_id": scan_id, "nodes": nodes}));
        r.await["state"]["items"][0]["hidden"].clone()
    };
    let hide = async |list: &str| {
        c.ok(
            "settings.update",
            json!({"values": {"treemap.hidden_folders": list}}),
        )
        .await;
    };

    // nothing is hidden; then it is, and the basket says it anew by itself
    assert_eq!(add("outer").await, 0);
    c.drain_events().await;
    hide(&films.to_string_lossy()).await;
    let ev = c.event("basket.changed", 10.0).await;
    assert_eq!(ev["state"]["items"][0]["hidden"], 1);
    // the hidden folder itself was chosen as such, and nothing hidden is in the others
    assert_eq!(add("outer/films").await, 0);
    assert_eq!(add("plain").await, 0);

    // without the films the folder around them is small, and drawn as one of 「+N 项」
    let (info, frame) = {
        let p = json!({"view_id": view_id});
        let (u, f) = vok(&c, "view.render", p).await;
        (u["frame"].clone(), f.expect("a frame"))
    };
    let more = (0..frame.len()).find(|&i| frame.col("kind", i) == 5);
    let more = more.unwrap_or_else(|| panic!("{:?} {:?}", frame.names, frame.cols["kind"]));
    let key = frame.col("key", more);
    c.ok("basket.clear", json!({})).await;
    let p = json!({"scan_id": scan_id, "view_id": view_id, "key": key, "generation": info["generation"]});
    let r = c.ok("basket.add", p).await;
    let item = &r["state"]["items"][0];
    assert_eq!(
        (&item["kind"], &item["members"]),
        (&json!("group"), &json!(16))
    );
    assert_eq!(item["hidden"], 1);

    // its scan is closed: what was known of it stays
    c.ok("scan.close", json!({"scan_id": scan_id})).await;
    let items = &c.ok("basket.list", json!({})).await["items"];
    assert_eq!(items[0]["hidden"], 1);
    c.ok("basket.clear", json!({})).await;
    c.ok("settings.reset", json!({})).await;
    srv.shutdown();
}

/// 「在画面中隐藏这个文件夹」 / 「不再隐藏这个文件夹」 (UI-W5-53): the menu's question, the change
/// to treemap.hidden_folders, the view following it, and the palette's commands.
#[tokio::test]
async fn a_folder_is_hidden_and_shown_again_from_the_view() {
    let _g = SERIAL.lock().await;
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let tmp = tempfile::tempdir().unwrap();
    let (scan_id, facts) = scanned(&c, tmp.path()).await;
    let (update, _) = vok(
        &c,
        "view.open",
        json!({"scan_id": scan_id, "viewport": viewport(800.0, 600.0)}),
    )
    .await;
    let view_id = update["state"]["view_id"].as_str().unwrap().to_owned();
    let find = async |rel: &str| {
        let r = c
            .ok(
                "tree.find",
                json!({"scan_id": scan_id, "path": facts.root.join(rel).to_string_lossy()}),
            )
            .await;
        r["node"]["id"].as_u64().unwrap()
    };
    let (a, file) = (find("a").await, find("c.txt").await);
    let generation = update["frame"]["generation"].as_u64().unwrap();
    let root = c
        .ok(
            "tree.find",
            json!({"scan_id": scan_id, "path": facts.root.to_string_lossy()}),
        )
        .await["node"]["id"]
        .as_u64()
        .unwrap();
    let ask = async |node: u64| {
        c.ok(
            "view.hidden_folder",
            json!({"view_id": view_id, "node": node, "generation": generation}),
        )
        .await
    };
    // a folder not listed: hiding it adds its path
    let info = ask(a).await;
    let path = facts.root.join("a").to_string_lossy().into_owned();
    assert_eq!(info, json!({"listed": [], "path": path, "reason": ""}));
    // the root and a file: not, and why
    assert_eq!(ask(root).await["reason"], "扫描的根不能隐藏");
    assert_eq!(ask(file).await["reason"], "只有文件夹可以隐藏");
    // in another numbering of the tree that number may be another folder's: nothing is hidden for it
    let old = json!({"view_id": view_id, "node": a, "generation": generation + 1});
    let old = c.ok("view.hidden_folder", old).await;
    assert_eq!(
        old,
        json!({"listed": [], "path": "", "reason": "这个块已经不在视图里了，请再试一次"})
    );
    let e = c
        .err(
            "view.hide_folder",
            json!({"view_id": view_id, "node": a, "generation": generation + 1, "hide": true}),
        )
        .await;
    assert_eq!(e.code, code(ErrorCode::InvalidParams));
    let e = c
        .err(
            "view.hide_folder",
            json!({"view_id": view_id, "node": root, "generation": generation, "hide": true}),
        )
        .await;
    assert_eq!(e.code, code(ErrorCode::InvalidParams));
    assert_eq!(e.message, "扫描的根不能隐藏");

    // hide it: the setting has it, every client hears of it, the view redraws without it
    c.drain_events().await;
    let st = c
        .ok(
            "view.hide_folder",
            json!({"view_id": view_id, "node": a, "generation": generation, "hide": true}),
        )
        .await;
    assert_eq!(st["values"]["treemap.hidden_folders"], path.as_str());
    let ev = c.event("settings.changed", 5.0).await;
    assert_eq!(
        ev["state"]["values"]["treemap.hidden_folders"],
        path.as_str()
    );
    let (info, frame) = pushed(&c).await;
    assert_eq!(info["hidden_folders"], 1);
    assert!(!frame.names.iter().any(|n| n == "a"), "{:?}", frame.names);
    // what is in it is nowhere in the picture: it isn't lit as a part of the folder around it
    let movie = facts.root.join("a").join("sub").join("movie.mp4");
    for what in [
        json!({"paths": [movie.to_string_lossy()]}),
        json!({"filter": "*.mp4"}),
    ] {
        let mut p = what.clone();
        p["view_id"] = json!(view_id);
        let r = c.ok("view.lit", p).await;
        assert_eq!((&r["nodes"], &r["inside"]), (&json!([]), &json!([])), "{r}");
        assert_eq!((&r["seen"], &r["hidden"]), (&json!(0), &r["total"]), "{r}");
        assert!(r["hidden"].as_i64().unwrap() >= 123456, "{r}");
    }
    // asked again (the menu, a second click): listed, and hiding it again changes nothing
    assert_eq!(
        ask(a).await,
        json!({"listed": [path], "path": "", "reason": ""})
    );
    let again = c
        .ok(
            "view.hide_folder",
            json!({"view_id": view_id, "node": a, "generation": generation, "hide": true}),
        )
        .await;
    assert_eq!(again["values"]["treemap.hidden_folders"], path.as_str());

    // the palette offers 「不再隐藏这个文件夹」 for it once it is selected
    vok(&c, "view.select", json!({"view_id": view_id, "key": a})).await;
    let on_scan = json!({"tab": "scan", "scan_id": scan_id, "view_id": view_id});
    let check = async |id: &str| {
        c.ok("palette.check", json!({"id": id, "context": on_scan}))
            .await
    };
    let show = check("item.unhide_folder").await;
    assert_eq!(
        (&show["enabled"], &show["status"]),
        (&json!(true), &json!("a"))
    );
    let hide = check("item.hide_folder").await;
    assert_eq!(hide["enabled"], false);
    assert_eq!(hide["status"], "设置里已经列出了这个文件夹");

    // shown again: the entries naming it go, the others stay
    let other = facts.root.join("deep").to_string_lossy().into_owned();
    let both = format!("{path}\n{other}");
    c.ok(
        "settings.update",
        json!({"values": {"treemap.hidden_folders": both}}),
    )
    .await;
    let st = c
        .ok(
            "view.hide_folder",
            json!({"view_id": view_id, "node": a, "generation": generation, "hide": false}),
        )
        .await;
    assert_eq!(st["values"]["treemap.hidden_folders"], other.as_str());
    assert_eq!(ask(a).await["path"], path.as_str());
    assert_eq!(check("item.hide_folder").await["enabled"], true);
    c.ok("settings.reset", json!({})).await;
    srv.shutdown();
}
