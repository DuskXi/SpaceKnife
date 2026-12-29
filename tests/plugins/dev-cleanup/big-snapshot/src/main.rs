//! 造一份假的大扫描，直接写成快照，盘上不建那些文件：一块盘上有几百个项目，其余是系统文件。
//! 名字、大小、日期都是编的。日期从造的那一刻往前算，放久了「多久没动」会变，所以用的时候现造。
//!
//!   cargo run --release -- <新的 SPACEKNIFE_HOME> [项目数=400] [每个前端项目几个包=600] [每个包几个文件=40] [系统文件几万项=0]
//!
//! 每个包都有自己的 package.json，三成的包里还多一个。真的 node_modules 每个包约 45 项；写 0 个文件就是
//! 最坏的情形：几乎每个文件夹都像一个项目。前端项目占八分之三，写 `npm:900` 就全是前端项目。

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use sk_store::snapshot::{self, SaveOptions};
use sk_store::{Entry, EntryBatch, Flags, Kind, NodeId, Store, Times};

/// 一个文件夹里有什么，轮到它的时候才展开。
enum Fill {
    /// 写明的文件夹和文件
    Of(Vec<(String, Fill)>, Vec<(&'static str, i64)>),
    /// 一棵规整的树：还有几层，每层几个文件夹、几个文件
    Tree {
        depth: u32,
        dirs: u64,
        files: u64,
        size: i64,
        ext: &'static str,
    },
    /// 装好的依赖：几个包，每个包几个文件
    Packages(u64, u64),
    /// 一个包：第几个，几个文件
    Package(u64, u64),
}
use Fill::*;

fn dir(name: &str, fill: Fill) -> (String, Fill) {
    (name.into(), fill)
}

fn project(kind: u64, packages: u64, files: u64) -> Fill {
    let tree = |depth, dirs, files, size, ext| Tree {
        depth,
        dirs,
        files,
        size,
        ext,
    };
    let src = || dir("src", tree(2, 4, 9, 4000, "ts"));
    let git = || {
        dir(
            ".git",
            Of(
                vec![dir("objects", tree(1, 64, 12, 3000, ""))],
                vec![("HEAD", 41), ("index", 9000)],
            ),
        )
    };
    let debug = |ext| vec![dir("Debug", tree(1, 4, 30, 40_000, ext))];
    match kind {
        0..=2 => Of(
            vec![
                dir("node_modules", Packages(packages, files)),
                src(),
                git(),
                dir("dist", tree(0, 0, 20, 90_000, "js")),
            ],
            vec![("package.json", 900), ("package-lock.json", 90_000)],
        ),
        3 => Of(
            vec![
                dir(
                    "target",
                    Of(
                        vec![dir("debug", tree(2, 12, 20, 60_000, "rlib"))],
                        vec![("CACHEDIR.TAG", 177)],
                    ),
                ),
                src(),
                git(),
            ],
            vec![("Cargo.toml", 400), ("Cargo.lock", 40_000)],
        ),
        4 => Of(
            vec![
                dir(
                    ".venv",
                    Of(
                        vec![dir("Lib", tree(2, 25, 14, 7000, "py"))],
                        vec![("pyvenv.cfg", 200)],
                    ),
                ),
                src(),
            ],
            vec![("requirements.txt", 300)],
        ),
        5 => Of(
            vec![
                dir(
                    "build",
                    Of(
                        vec![dir("CMakeFiles", tree(1, 20, 20, 30_000, "obj"))],
                        vec![("CMakeCache.txt", 30_000)],
                    ),
                ),
                src(),
                git(),
            ],
            vec![("CMakeLists.txt", 900)],
        ),
        6 => Of(
            vec![
                dir("bin", Of(debug("dll"), vec![])),
                dir("obj", Of(debug("dll"), vec![("project.assets.json", 9000)])),
                src(),
            ],
            vec![("App.csproj", 900)],
        ),
        _ => Of(
            vec![
                dir("dist", tree(1, 5, 20, 90_000, "js")),
                dir("out", tree(1, 5, 20, 90_000, "js")),
                src(),
                git(),
            ],
            vec![("package.json", 900)],
        ),
    }
}

/// 一个文件夹里直接有的：文件夹（名字、里面怎么填）和文件（名字、大小）；`k` 让名字各不相同。
type Listing = (Vec<(String, Fill)>, Vec<(String, i64)>);
fn open(fill: Fill, k: u64) -> Listing {
    let file = |i: u64, ext: &str| {
        if ext.is_empty() {
            format!("{k:08x}{i:02}")
        } else {
            format!("file-{k:x}-{i}.{ext}")
        }
    };
    match fill {
        Of(dirs, files) => (
            dirs,
            files
                .into_iter()
                .map(|(n, size)| (n.into(), size))
                .collect(),
        ),
        Tree {
            depth,
            dirs,
            files,
            size,
            ext,
        } => {
            let inner = if depth == 0 { 0 } else { dirs };
            let below = || Tree {
                depth: depth - 1,
                dirs: dirs.min(8),
                files,
                size,
                ext,
            };
            (
                (0..inner)
                    .map(|i| (format!("part-{k:x}-{i}"), below()))
                    .collect(),
                (0..files).map(|i| (file(i, ext), size)).collect(),
            )
        }
        Packages(n, files) => (
            (0..n)
                .map(|i| (format!("package-{i:04}"), Package(i, files)))
                .collect(),
            vec![(".package-lock.json".into(), 90_000)],
        ),
        Package(i, files) => {
            let mut dist = vec![("index.mjs", 5000)];
            if i % 10 < 3 {
                dist.push(("package.json", 30));
            }
            let lib = (files > 0).then(|| {
                dir(
                    "lib",
                    Tree {
                        depth: 0,
                        dirs: 0,
                        files,
                        size: 3000,
                        ext: "js",
                    },
                )
            });
            (
                std::iter::once(dir("dist", Of(vec![], dist)))
                    .chain(lib)
                    .collect(),
                vec![
                    ("package.json".into(), 1200),
                    ("index.js".into(), 5000),
                    ("README.md".into(), 3000),
                ],
            )
        }
    }
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let home = a.first().expect("要一个新的 SPACEKNIFE_HOME");
    let number = |i: usize, or: u64| a.get(i).map_or(or, |x| x.parse().expect("要一个数"));
    let only_npm = a.get(1).is_some_and(|x| x.starts_with("npm:"));
    let projects: u64 = a.get(1).map_or(400, |x| {
        x.trim_start_matches("npm:").parse().expect("要一个数")
    });
    let (packages, files, system) = (
        number(2, 600),
        number(3, 40),
        number(4, 0) * 10_000 / 20_000,
    );

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as u32;
    let store = Store::new();
    {
        let mut app = store.appender();
        let root = app
            .add_root(b"S:\\", Kind::Dir, Flags::PENDING, Times::default())
            .unwrap();
        // 一个里面约两万项
        let windows = Of(
            (0..system)
                .map(|i| {
                    (
                        format!("component-{i:05}"),
                        Tree {
                            depth: 4,
                            dirs: 6,
                            files: 12,
                            size: 20_000,
                            ext: "dll",
                        },
                    )
                })
                .collect(),
            vec![],
        );
        let top = app
            .ingest_listing(
                root,
                &batch(&["code".into(), "Windows".into()], &[], now, 1, |_| 0),
            )
            .unwrap();
        let names: Vec<String> = (0..projects).map(|i| format!("project-{i:05}")).collect();
        let first = app
            .ingest_listing(top, &batch(&names, &[], now, 1, |_| 0))
            .unwrap();
        let mut queue: Vec<(NodeId, Fill, u32)> = vec![(top + 1, windows, 300)];
        queue.extend((0..projects).map(|i| {
            (
                first + i as NodeId,
                project(if only_npm { 0 } else { i % 8 }, packages, files),
                (i * 37 % 900) as u32,
            )
        }));
        let mut k = 0;
        while let Some((node, fill, days)) = queue.pop() {
            k += 1;
            let (dirs, files) = open(fill, k);
            let (names, fills): (Vec<String>, Vec<Fill>) = dirs.into_iter().unzip();
            let listing = batch(&names, &files, now, days, |ext| app.ext_id(ext));
            let first = app.ingest_listing(node, &listing).unwrap();
            queue.extend(
                fills
                    .into_iter()
                    .enumerate()
                    .map(|(i, fill)| (first + i as NodeId, fill, days)),
            );
        }
        app.compact();
    }

    let nodes = store.read();
    let Value::Object(stats) = json!({
        "roots": [{"path": "S:\\", "whole_volume": true}], "method": "mft", "state": "done", "items": nodes.len() - 1,
        "files": nodes.tot_files(0), "dirs": nodes.tot_dirs(0), "bytes_alloc": nodes.tot_alloc(0),
        "bytes_size": nodes.tot_size(0), "elapsed_s": 20.0, "errors": 0, "denied": [],
    }) else {
        unreachable!()
    };
    let roots = vec!["S:\\".to_string()];
    let path = snapshot::auto_path(
        &roots,
        Some(now.into()),
        &Path::new(home).join("data/snapshots"),
    );
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    snapshot::save(
        &nodes,
        &path,
        &SaveOptions {
            roots,
            stats,
            created_at: Some(now.into()),
            ..SaveOptions::default()
        },
    )
    .unwrap();
    println!(
        "{} 项，{} 个文件夹，快照 {} MB",
        nodes.len() - 1,
        nodes.tot_dirs(0),
        std::fs::metadata(&path).unwrap().len() >> 20
    );
}

/// 一个文件夹的列表，几天前改的。
fn batch(
    dirs: &[String],
    files: &[(String, i64)],
    now: u32,
    days: u32,
    mut ext_id: impl FnMut(&str) -> u16,
) -> EntryBatch {
    let mut b = EntryBatch::with_capacity(dirs.len() + files.len(), 0);
    let at = now - days * 86_400 - 60;
    for name in dirs {
        b.push(Entry {
            mtime: at,
            ctime: at,
            atime: at,
            ..Entry::dir(name.as_bytes())
        });
    }
    for (name, size) in files {
        let ext = ext_id(name.rsplit_once('.').map_or("", |x| x.1));
        b.push(Entry {
            mtime: at,
            ctime: at,
            atime: at,
            ext,
            ..Entry::file(name.as_bytes(), *size, (size + 4095) / 4096 * 4096)
        });
    }
    b
}
