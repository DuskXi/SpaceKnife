//! identify.files over the protocol (docs/identify.md): by node and by path, its limits, and what
//! an answer never holds.

mod common;

use common::*;
use serde_json::{Value, json};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x01\0\0\0\0\x80 SECRET-IN-THE-FILE";

#[tokio::test]
async fn files_of_a_scan_and_by_path() {
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    std::fs::write(dir.path().join("sub/report.pdf"), PNG).unwrap();
    std::fs::write(
        dir.path().join("words"),
        "some words\nand more of them\n".repeat(9),
    )
    .unwrap();
    let st = scan(&c, dir.path()).await;
    let id = st["scan_id"].as_str().unwrap().to_owned();
    let node = async |p: &str| -> Value {
        let path = dir.path().join(p);
        let p = json!({"scan_id": id, "path": path.to_string_lossy()});
        c.ok("tree.find", p).await["node"]["id"].clone()
    };
    let (file, folder) = (node("sub/report.pdf").await, node("sub").await);
    let words = dir.path().join("words");
    let r = c
        .ok(
            "identify.files",
            json!({"scan_id": id, "nodes": [file, folder], "paths": [words.to_string_lossy()]}),
        )
        .await;
    let files = r["files"].as_array().unwrap();
    assert_eq!(files.len(), 3);
    assert_eq!(files[0]["node"], file);
    assert_eq!(files[0]["kind"], "png");
    assert_eq!(files[0]["class_id"], "image");
    assert_eq!(files[0]["extension_match"], "differs");
    assert_eq!(files[1]["state"], "not_file");
    assert_eq!(files[2]["kind"], "txt");
    assert_eq!(files[2]["node"], Value::Null);
    let details = files[0]["details"].as_array().unwrap();
    let size: Vec<_> = details.iter().map(|d| (&d["key"], &d["value"])).collect();
    assert_eq!(
        size,
        [
            (&json!("image.width"), &json!(256)),
            (&json!("image.height"), &json!(128))
        ]
    );
    assert_eq!(files[0]["texts"], json!([]));
    // a conclusion, not the contents
    assert!(!r.to_string().contains("SECRET"));
}

#[tokio::test]
async fn what_is_asked_wrongly() {
    let srv = server().await;
    let c = Client::open(&srv.url).await;
    let many: Vec<String> = (0..501).map(|i| format!("/tmp/{i}")).collect();
    for p in [
        json!({}),
        json!({"nodes": [1]}),
        json!({"paths": many}),
        json!({"paths": ["/tmp/a"], "bytes": true}),
    ] {
        let e = c.err("identify.files", p).await;
        assert_eq!(e.code, -32602, "{e:?}");
    }
    c.err("identify.files", json!({"scan_id": "none", "nodes": [1]}))
        .await;
    // a path that is none is an answer, not an error
    let r = c
        .ok("identify.files", json!({"paths": ["not absolute"]}))
        .await;
    assert_eq!(r["files"][0]["state"], "not_file");
}
