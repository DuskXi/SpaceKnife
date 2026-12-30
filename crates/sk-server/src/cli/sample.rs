//! `spaceknife-cli plugin sample`: two snapshots of a disk that doesn't exist, a month apart, for
//! those who write plugins. The preview of a plugin (packages/plugin-sdk/vite.js) shows them, so that
//! nobody needs a scan of their own to begin with, and what is on their disk doesn't end up in a
//! screenshot. Every tool answers about them as about a real scan.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sk_store::snapshot::{self, SaveOptions};
use sk_store::{Entry, EntryBatch, Flags, Kind, NodeId, Store, Times};

const ROOT: &str = if cfg!(windows) { "S:\\" } else { "/mnt/sample" };
const TOTAL: i64 = 2_000_396_746_752;
const CLUSTER: i64 = 4096;
const MB: f64 = (1u64 << 20) as f64;

/// What is on it: path (`#`: a number), how many, about how many MB each, the month it is from, and
/// `was` when only the earlier snapshot has it, `new` when only the later one, `x1.4` when it has
/// grown so much.
const DISK: &str = "
Backups/Laptop 2025/image-#.bak             | 12  | 18000 | 2025-06 |
Backups/Laptop 2026/image-#.bak             | 14  | 18500 | 2026-06 |
Backups/Old phone/phone-#.tar               | 3   | 9000  | 2023-02 | was
Documents/Invoices/2026/invoice-#.pdf       | 140 | 0.4   | 2026-09 |
Documents/Invoices/2025/invoice-#.pdf       | 160 | 0.4   | 2025-09 |
Documents/Letters/letter-#.docx             | 60  | 0.1   | 2024-03 |
Documents/Scans/scan-#.pdf                  | 45  | 6     | 2024-11 |
Downloads/linux-desktop-#.iso               | 3   | 5900  | 2026-08 |
Downloads/setup-tools-#.exe                 | 14  | 210   | 2026-10 |
Downloads/dataset.zip                       | 1   | 14500 | 2026-12 | new
Games/Star Harbor/data/pak-#.pak            | 24  | 3100  | 2026-10 |
Games/Star Harbor/StarHarbor.exe            | 1   | 95    | 2026-10 |
Games/Hill Runner/data/level-#.pak          | 18  | 1900  | 2025-12 | was
Games/Deep Garden/data/world-#.pak          | 16  | 1400  | 2026-05 | x1.4
Models/speech/checkpoint-#.safetensors      | 6   | 4200  | 2026-11 |
Models/speech/checkpoint-late-#.safetensors | 4   | 4200  | 2026-12 | new
Models/vision/weights-#.onnx                | 5   | 1700  | 2026-04 |
Music/Albums/Album A/track-#.flac           | 90  | 32    | 2022-05 |
Music/Albums/Album B/track-#.flac           | 75  | 29    | 2023-08 |
Photos/2024/photo-#.dng                     | 900 | 42    | 2024-08 |
Photos/2025/photo-#.dng                     | 1100| 44    | 2025-08 |
Photos/2026/photo-#.dng                     | 700 | 45    | 2026-07 |
Photos/2026/December/snow-#.dng             | 260 | 46    | 2026-12 | new
Projects/photo-viewer/Cargo.toml            | 1   | 0.01  | 2026-11 |
Projects/photo-viewer/src/view-#.rs         | 40  | 0.02  | 2026-11 |
Projects/photo-viewer/target/debug/deps/unit-#.rlib | 220 | 38 | 2026-11 | x1.6
Projects/shop-app/package.json              | 1   | 0.01  | 2026-10 |
Projects/shop-app/src/page-#.vue            | 60  | 0.02  | 2026-10 |
Projects/shop-app/node_modules/lib-#/index.js | 700 | 0.6 | 2026-10 |
Projects/shop-app/node_modules/lib-#/package.json | 700 | 0.01 | 2026-10 |
Projects/notes-site/package.json            | 1   | 0.01  | 2025-02 |
Projects/notes-site/node_modules/dep-#/main.js | 400 | 0.5 | 2025-02 |
Videos/Family/clip-#.mp4                    | 60  | 1500  | 2025-04 |
Videos/Coastline trip/raw-#.mov             | 28  | 5200  | 2026-03 | was
Archive/Coastline trip/raw-#.mov            | 28  | 5200  | 2026-03 | new
Virtual machines/linux/disk.vhdx            | 1   | 64000 | 2026-11 | x1.2
Virtual machines/windows/disk.vhdx          | 1   | 82000 | 2026-02 |
";

enum Node {
    File { size: i64, modified: u32 },
    Dir(BTreeMap<String, Node>),
}

/// A moment, in seconds: the 15th of a month like `2026-08`, at noon.
fn month(text: &str) -> u32 {
    let day = chrono::NaiveDate::parse_from_str(&format!("{text}-15"), "%Y-%m-%d");
    let noon = day.ok().and_then(|d| d.and_hms_opt(12, 0, 0));
    noon.map_or(0, |t| t.and_utc().timestamp() as u32)
}

/// Between 0.6 and 1.4, the same for the same name: a file that was moved keeps its size.
fn about(name: &str) -> f64 {
    let hash = name.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    });
    0.6 + 0.8 * ((hash >> 20) % 1000) as f64 / 1000.0
}

fn put(tree: &mut BTreeMap<String, Node>, path: &[&str], file: Node) {
    match path {
        [name] => {
            tree.insert((*name).to_owned(), file);
        }
        [folder, rest @ ..] => {
            let folder = tree.entry((*folder).to_owned());
            if let Node::Dir(d) = folder.or_insert_with(|| Node::Dir(BTreeMap::new())) {
                put(d, rest, file);
            }
        }
        [] => {}
    }
}

fn disk(later: bool) -> BTreeMap<String, Node> {
    let mut tree = BTreeMap::new();
    for line in DISK.lines().filter(|l| !l.is_empty()) {
        let cells: Vec<&str> = line.split('|').map(str::trim).collect();
        let [pattern, many, size, modified, when] = cells[..] else {
            unreachable!("five cells: {line}")
        };
        if when == if later { "was" } else { "new" } {
            continue;
        }
        let grown = when.strip_prefix('x').filter(|_| later);
        let grown: f64 = grown.map_or(1.0, |x| x.parse().expect("a number"));
        let size: f64 = size.parse().expect("a number");
        for n in 1..=many.parse::<u32>().expect("a number") {
            let path = pattern.replace('#', &format!("{n:03}"));
            let path: Vec<&str> = path.split('/').collect();
            let size = (size * MB * grown * about(path[path.len() - 1])) as i64;
            let modified = month(if grown > 1.0 { "2026-12" } else { modified });
            put(&mut tree, &path, Node::File { size, modified });
        }
    }
    tree
}

fn newest(node: &Node) -> u32 {
    match node {
        Node::File { modified, .. } => *modified,
        Node::Dir(d) => d.values().map(newest).max().unwrap_or(0),
    }
}

/// The tree as a store, one listing for each folder, like a scan.
fn store(tree: &BTreeMap<String, Node>) -> anyhow::Result<Store> {
    let store = Store::new();
    {
        let mut a = store.appender();
        let root = a.add_root(ROOT.as_bytes(), Kind::Dir, Flags::PENDING, Times::default())?;
        let mut queue: Vec<(NodeId, &BTreeMap<String, Node>)> = vec![(root, tree)];
        while let Some((node, children)) = queue.pop() {
            let mut batch = EntryBatch::with_capacity(children.len(), 0);
            for (name, value) in children {
                let t = newest(value);
                let mut e = match value {
                    Node::Dir(_) => Entry::dir(name.as_bytes()),
                    Node::File { size, .. } => {
                        let on_disk = (size + CLUSTER - 1) / CLUSTER * CLUSTER;
                        let ext = name.rsplit_once('.').map_or("", |(_, e)| e);
                        Entry {
                            ext: a.ext_id(ext),
                            ..Entry::file(name.as_bytes(), *size, on_disk)
                        }
                    }
                };
                (e.mtime, e.ctime, e.atime) = (t, t, t);
                batch.push(e);
            }
            let first = a.ingest_listing(node, &batch)?;
            for (i, value) in children.values().enumerate() {
                if let Node::Dir(d) = value {
                    queue.push((first + i as NodeId, d));
                }
            }
        }
        a.compact();
    }
    Ok(store)
}

/// Writes both snapshots where SpaceKnife looks for them with `SPACEKNIFE_HOME=home`; their paths,
/// the later one last. Those that are there already stay.
pub fn write(home: &Path) -> anyhow::Result<Vec<PathBuf>> {
    let base = home.join("data").join("snapshots");
    let days = [
        ("2026-11-20T09:30:00Z", false),
        ("2026-12-20T09:30:00Z", true),
    ];
    let mut paths = Vec::new();
    for (day, later) in days {
        let at = chrono::DateTime::parse_from_rfc3339(day)?;
        let secs = at.timestamp() as u64;
        let roots = vec![ROOT.to_owned()];
        // (one that is there already would get another name)
        let first = snapshot::auto_path(&roots, Some(secs), Path::new("nowhere"));
        let path = base.join(first.strip_prefix("nowhere")?);
        paths.push(path.clone());
        if path.exists() {
            continue;
        }
        let store = store(&disk(later))?;
        let nodes = store.read();
        let used = nodes.tot_alloc(0);
        let volume = json!({
            "mount_point": ROOT, "device": "", "fs_type": if cfg!(windows) { "NTFS" } else { "ext4" },
            "label": "Sample", "total": TOTAL, "free": TOTAL - used, "used": used,
            "cluster_size": CLUSTER, "is_remote": false, "is_removable": false,
        });
        let stats = json!({
            "roots": [{ "path": ROOT, "whole_volume": true }], "method": "hard", "state": "done",
            "items": nodes.len() as i64 - 1, "files": nodes.tot_files(0), "dirs": nodes.tot_dirs(0),
            "bytes_alloc": used, "bytes_size": nodes.tot_size(0), "elapsed_s": 6.8, "errors": 0,
            "denied": [], "started_at": at.to_rfc3339(), "finished_at": at.to_rfc3339(),
        });
        let Value::Object(stats) = stats else {
            unreachable!()
        };
        let options = SaveOptions {
            roots,
            volumes: vec![volume],
            stats,
            created_at: Some(secs),
            ..SaveOptions::default()
        };
        std::fs::create_dir_all(path.parent().expect("a folder"))?;
        snapshot::save(&nodes, &path, &options)?;
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_scans_of_a_disk_that_does_not_exist() {
        let home = tempfile::tempdir().unwrap();
        let first = write(home.path()).unwrap();
        assert_eq!(first.len(), 2);
        let used = |p: &Path| {
            let header = snapshot::read_header(p).unwrap();
            (header.stats["bytes_alloc"].as_i64().unwrap(), header.roots)
        };
        let ((before, a), (now, b)) = (used(&first[0]), used(&first[1]));
        assert_eq!((a, before > 0), (b, true));
        assert!(before != now && now < TOTAL, "{before} {now}");
        // again: the same files, not two more
        let times = |all: &[PathBuf]| {
            let time = |p: &PathBuf| p.metadata().unwrap().modified().unwrap();
            all.iter().map(time).collect::<Vec<_>>()
        };
        let was = times(&first);
        assert_eq!(write(home.path()).unwrap(), first);
        assert_eq!(times(&first), was);
    }
}
