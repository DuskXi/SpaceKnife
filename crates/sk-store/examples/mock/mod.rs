//! What the examples that make up a drive share (`mock_snapshot`, `mock_dev_pc`): dates, a tree of
//! names and sizes, a seeded generator, and the snapshot written from them.

#![allow(dead_code)] // each example uses its part

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::{Value, json};
use sk_store::snapshot::{self, SaveOptions};
use sk_store::{Entry, EntryBatch, Flags, Kind, NodeId, Store, Times};

pub const GB: f64 = (1u64 << 30) as f64;
pub const MB: f64 = (1u64 << 20) as f64;
pub const KB: f64 = 1024.0;
pub const GIB: i64 = 1 << 30;
const CLUSTER: i64 = 4096;

/// The made-up drive.
pub struct Volume {
    /// A letter that is rarely mounted: the start page matches records to live drives.
    pub root: &'static str,
    pub label: &'static str,
    pub total: i64,
}

// ------------------------------------------------------------------ dates

/// A moment in UTC: (year, month, day, hour, minute).
#[derive(Clone, Copy)]
pub struct At(pub i64, pub u32, pub u32, pub u32, pub u32);

impl At {
    pub fn secs(self, second: u32) -> i64 {
        days_from_civil(self.0, self.1, self.2) * 86400
            + (self.3 * 3600 + self.4 * 60 + second) as i64
    }
    /// ISO 8601 with offset, like Python's `datetime.isoformat()` of an aware UTC time.
    pub fn iso(self, second: u32) -> String {
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}+00:00",
            self.0, self.1, self.2, self.3, self.4, second
        )
    }
}

pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Noon UTC of a day (days past the 28th are clamped to it).
pub fn ts(year: i64, month: u32, day: u32) -> u32 {
    (days_from_civil(year, month, day.min(28)) * 86400 + 12 * 3600) as u32
}

pub fn ts15(year: i64, month: u32) -> u32 {
    ts(year, month, 15)
}

// ------------------------------------------------------------------ the tree

/// A file is (size, mtime); a folder maps names to files and folders.
#[derive(Clone, Debug)]
pub enum Node {
    File(i64, u32),
    /// only online: a cloud service's placeholder, nothing of it on the drive
    Online(i64, u32),
    Dir(Tree),
}

pub type Tree = BTreeMap<String, Node>;

pub fn f(size: i64, mtime: u32) -> Node {
    Node::File(size, mtime)
}

pub fn d<K: Into<String>>(items: impl IntoIterator<Item = (K, Node)>) -> Node {
    Node::Dir(tree(items))
}

pub fn tree<K: Into<String>>(items: impl IntoIterator<Item = (K, Node)>) -> Tree {
    items.into_iter().map(|(k, v)| (k.into(), v)).collect()
}

// ------------------------------------------------------------------ the generator

/// SplitMix64: small, seeded, the same sequence on every platform.
pub struct Gen {
    state: u64,
}

impl Gen {
    pub fn new(seed: u64) -> Gen {
        Gen { state: seed }
    }

    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in [0, 1).
    pub fn random(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// Uniform integer in [lo, hi] (both included, like Python's `randint`).
    pub fn randint(&mut self, lo: i64, hi: i64) -> i64 {
        lo + (self.next_u64() % (hi - lo + 1) as u64) as i64
    }

    pub fn choice<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[self.randint(0, items.len() as i64 - 1) as usize]
    }

    /// `k` distinct items in random order.
    pub fn sample<'a>(&mut self, items: &[&'a str], k: usize) -> Vec<&'a str> {
        let mut pool = items.to_vec();
        for i in 0..k.min(pool.len()) {
            let j = self.randint(i as i64, pool.len() as i64 - 1) as usize;
            pool.swap(i, j);
        }
        pool.truncate(k);
        pool
    }

    /// Log-uniform between lo and hi bytes.
    pub fn size(&mut self, lo: f64, hi: f64) -> i64 {
        let (a, b) = (lo.ln(), hi.ln());
        (a + (b - a) * self.random()).exp() as i64
    }

    pub fn split(&mut self, share: f64, n: usize) -> Vec<f64> {
        let w: Vec<f64> = (0..n).map(|_| self.random().powi(2) + 0.05).collect();
        let s: f64 = w.iter().sum();
        w.iter().map(|x| share * x / s).collect()
    }
}

// ------------------------------------------------------------------ store and snapshot

pub fn newest(v: &Node) -> u32 {
    match v {
        Node::File(_, m) | Node::Online(_, m) => *m,
        Node::Dir(t) => t.values().map(newest).max().unwrap_or(0),
    }
}

/// Lower-case extension of a name ("" if none, or longer than 16), as the scanners compute it.
pub fn ext_of(name: &str) -> String {
    match name.rfind('.') {
        Some(dot) if dot > 0 && name.len() - dot <= 17 => name[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// The tree as a store, one listing per folder, like a scan.
pub fn build_store(root: &str, t: &Tree) -> Store {
    let store = Store::new();
    {
        let mut a = store.appender();
        let root = a
            .add_root(root.as_bytes(), Kind::Dir, Flags::PENDING, Times::default())
            .expect("root");
        let mut queue: Vec<(NodeId, &Tree)> = vec![(root, t)];
        while let Some((node, children)) = queue.pop() {
            let mut batch = EntryBatch::with_capacity(children.len(), 0);
            for (name, value) in children {
                let e = match value {
                    Node::Dir(sub) => {
                        let m = if sub.is_empty() {
                            ts15(2024, 1)
                        } else {
                            newest(value)
                        };
                        Entry {
                            mtime: m,
                            ctime: m,
                            atime: m,
                            ..Entry::dir(name.as_bytes())
                        }
                    }
                    Node::File(size, m) => Entry {
                        mtime: *m,
                        ctime: *m,
                        atime: *m,
                        ext: a.ext_id(&ext_of(name)),
                        ..Entry::file(
                            name.as_bytes(),
                            *size,
                            (size + CLUSTER - 1) / CLUSTER * CLUSTER,
                        )
                    },
                    Node::Online(size, m) => Entry {
                        mtime: *m,
                        ctime: *m,
                        atime: *m,
                        ext: a.ext_id(&ext_of(name)),
                        flags: Flags::CLOUD | Flags::SPARSE,
                        ..Entry::file(name.as_bytes(), *size, 0)
                    },
                };
                batch.push(e);
            }
            let first = a.ingest_listing(node, &batch).expect("ingest");
            for (i, value) in children.values().enumerate() {
                if let Node::Dir(sub) = value {
                    queue.push((first + i as NodeId, sub));
                }
            }
        }
        a.compact();
    }
    store
}

pub fn thousands(n: i64) -> String {
    let s = n.abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if n < 0 { format!("-{out}") } else { out }
}

/// Writes one snapshot of the drive under `home`, as if a scan of `elapsed` seconds had made it; returns its path.
pub fn write(
    home: &Path,
    volume: &Volume,
    when: At,
    elapsed: f64,
    t: &Tree,
) -> std::io::Result<PathBuf> {
    let store = build_store(volume.root, t);
    let nodes = store.read();
    let alloc = nodes.tot_alloc(0);
    let unknown = 9 * GIB; // system files and metadata the scan does not see
    let at = json!({
        "mount_point": volume.root,
        "device": "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\",
        "fs_type": "NTFS",
        "label": volume.label,
        "total": volume.total,
        "free": volume.total - alloc - unknown,
        "cluster_size": CLUSTER,
        "is_remote": false,
        "is_removable": false,
        "used": alloc + unknown,
    });
    let stats = json!({
        "roots": [{"path": volume.root, "whole_volume": true}],
        "method": "mft",
        "state": "done",
        "items": nodes.len() as i64 - 1,
        "files": nodes.tot_files(0),
        "dirs": nodes.tot_dirs(0),
        "bytes_alloc": alloc,
        "bytes_size": nodes.tot_size(0),
        "elapsed_s": elapsed,
        "started_at": when.iso(0),
        "finished_at": when.iso(7),
        "errors": 0,
        "denied": [],
    });
    let Value::Object(stats) = stats else {
        unreachable!()
    };
    let secs = when.secs(0) as u64;
    let roots = vec![volume.root.to_string()];
    let base = home.join("data").join("snapshots");
    let path = snapshot::auto_path(&roots, Some(secs), &base);
    std::fs::create_dir_all(path.parent().expect("parent"))?;
    let opts = SaveOptions {
        roots,
        volumes: vec![at],
        stats,
        created_at: Some(secs),
        ..SaveOptions::default()
    };
    snapshot::save(&nodes, &path, &opts).map_err(std::io::Error::other)?;
    let file = std::fs::File::options().write(true).open(&path)?;
    file.set_modified(UNIX_EPOCH + Duration::from_secs(secs))?;
    drop(file);
    println!(
        "{}  {} items, {} GB",
        path.display(),
        thousands(nodes.len() as i64 - 1),
        thousands((alloc as f64 / GB).round() as i64)
    );
    Ok(path)
}
