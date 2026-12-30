//! A made-up developer's computer, for the pictures of the plugins and for trying them: no real disk
//! data. Lenny's 2 TB drive has some fifty projects (web, Rust, Python, Java, .NET, Unity, model
//! training …, many of them not touched for years), what the package managers, Docker and the models
//! keep, games, footage, photos, old installers and a cloud folder.
//!
//! `cargo run --release -p sk-store --example mock_dev_pc -- --home DIR`
//!
//! writes two snapshots of the drive `S:\` into DIR's snapshot folder (DIR is a `SPACEKNIFE_HOME`),
//! `2026-11-25` and `2026-12-28`, so that there is a month to compare. The same bytes every run.
//!
//! `cargo run --release -p sk-store --example mock_dev_pc -- --tree DIR`
//!
//! makes Lenny's projects and the caches next to them as real files instead, to be scanned: DIR
//! becomes the user folder. For what a snapshot is no good for, such as how long ago something was
//! or the Delete basket. The files have sizes and dates and hold nothing, but on NTFS they take the
//! space all the same (some 60 GB): look whether the drive has it to spare, and delete DIR afterwards.
//! They are fewer than in the snapshot and smaller, dated back from today; training data, checkpoints
//! and what could be run are left out.
//!
//! The names of tools and of their folders are the real ones, or nothing would be recognised. All
//! others are made up: projects, packages, games, models, people.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

mod mock;
use mock::{At, GB, Gen, KB, MB, Node, Tree, Volume, days_from_civil};

const DRIVE: Volume = Volume {
    root: "S:\\",
    label: "Work",
    total: 2_000_396_746_752,
};
const MONTH_AGO: At = At(2026, 11, 25, 21, 40);
const NOW: At = At(2026, 12, 28, 21, 40);

const LENNY: &str = "Users/lenny";
/// Of Lenny's folder, what `--tree` makes.
const ON_DISK: [&str; 4] = ["Projects", ".cargo", ".gradle", "AppData/Local/npm-cache"];
/// Folders in it that are left out: a training's.
const NOT_ON_DISK: [&str; 2] = ["data", "checkpoints"];
/// So many times fewer files there, and so much of their size.
const THIN: usize = 16;
const SCALE: f64 = 0.4;
/// It takes the space of a real drive: never more than this.
const MOST_ON_DISK: i64 = 70 << 30;

// ------------------------------------------------------------------ names

#[rustfmt::skip]
const FIRST: [&str; 24] = [
    "amber", "birch", "cobalt", "dune", "ember", "fern", "granite", "hazel", "indigo", "juniper",
    "kelp", "lichen", "marble", "nettle", "onyx", "poppy", "quartz", "reed", "slate", "thistle",
    "umber", "violet", "willow", "zephyr",
];
#[rustfmt::skip]
const SECOND: [&str; 24] = [
    "kit", "core", "router", "forms", "query", "icons", "motion", "charts", "dates", "parser",
    "styles", "loader", "cache", "schema", "hooks", "fonts", "tests", "logger", "colors", "stream",
    "tables", "grid", "locale", "worker",
];
#[rustfmt::skip]
const SOURCES: [&str; 24] = [
    "main", "app", "config", "router", "store", "utils", "api", "models", "views", "parser",
    "cache", "worker", "session", "layout", "theme", "queue", "events", "client", "server",
    "schema", "format", "errors", "search", "export",
];
#[rustfmt::skip]
const PLACES: [&str; 8] = [
    "Harbor", "Old Town", "North Pier", "Lighthouse", "Orchard", "Ridge", "Night Market", "Dunes",
];

fn package(i: usize) -> String {
    let name = format!("{}-{}", FIRST[i * 7 % 24], SECOND[i / 24 % 24]);
    match i / 576 {
        0 => name,
        n => format!("{name}-{n}"),
    }
}

/// So many hexadecimal digits.
fn hex(g: &mut Gen, digits: usize) -> String {
    let mut s = String::new();
    while s.len() < digits {
        s += &format!("{:016x}", g.next_u64());
    }
    s.truncate(digits);
    s
}

// ------------------------------------------------------------------ the projects

enum Made {
    /// The framework's own folder, and whether the packages are pnpm's
    Web(&'static str, bool),
    Rust,
    /// The file with the dependencies
    Python(&'static str),
    /// GB of training data, and of checkpoints
    Training(f64, f64),
    Maven,
    Gradle,
    Android,
    DotNet,
    /// GB of assets
    Unity(f64),
    Unreal(f64),
    CMake,
    Go,
    Flutter,
    Php,
    /// A folder `build` or `dist` of somebody's own
    Own(&'static str),
    Nothing,
}
use Made::*;

/// Where, what, days since the sources were changed, GB that the tools made, MB of history.
type Project = (&'static str, Made, i64, f64, f64);

#[rustfmt::skip]
const PROJECTS: [Project; 48] = [
    ("web/tide-shop", Web(".next", false), 1, 2.6, 184.0),
    ("web/harbor-dashboard", Web(".vite", true), 3, 1.5, 96.0),
    ("web/lantern-docs", Web(".docusaurus", false), 26, 0.86, 41.0),
    ("web/paper-atlas-site", Web(".nuxt", true), 74, 1.7, 132.0),
    ("web/pine-storybook", Web(".vite", false), 163, 1.2, 58.0),
    ("web/maple-booking", Web(".next", false), 212, 2.3, 211.0),
    ("web/owl-notes", Web(".svelte-kit", false), 388, 0.74, 23.0),
    ("web/glacier-admin", Web(".angular", false), 541, 1.9, 149.0),
    ("web/recipe-box", Web(".vite", false), 905, 0.62, 12.0),
    ("web/kite-landing", Web(".parcel-cache", false), 1290, 0.38, 9.0),
    ("rust/ferrite", Rust, 0, 9.7, 320.0),
    ("rust/brook-indexer", Rust, 9, 5.2, 74.0),
    ("rust/moss-parser", Rust, 121, 2.1, 18.0),
    ("rust/cinder-engine", Rust, 236, 11.3, 265.0),
    ("rust/tiny-raytracer", Rust, 411, 3.4, 15.0),
    ("rust/advent-2025", Rust, 379, 1.1, 3.0),
    ("rust/hexpad", Rust, 760, 1.6, 21.0),
    ("python/heron-api", Python("uv.lock"), 2, 0.92, 37.0),
    ("python/map-tiles", Python("pyproject.toml"), 95, 1.3, 66.0),
    ("python/ledger-scripts", Python("requirements.txt"), 322, 0.44, 4.0),
    ("python/lab-notebooks", Python(""), 498, 2.4, 88.0),
    ("python/scrape-weather", Python("requirements.txt"), 611, 0.36, 2.0),
    ("ml/brook-7b-finetune", Training(62.0, 84.0), 6, 5.6, 29.0),
    ("ml/bird-call-classifier", Training(21.0, 4.2), 301, 4.9, 17.0),
    ("ml/handwriting-ocr", Training(11.0, 2.6), 692, 4.1, 26.0),
    ("java/orchard-billing", Maven, 14, 0.71, 143.0),
    ("java/kiln-gateway", Gradle, 47, 1.4, 92.0),
    ("java/sparrow-inventory", Maven, 833, 0.52, 77.0),
    ("mobile/trail-mate", Flutter, 141, 3.2, 54.0),
    ("mobile/lamplight-android", Android, 268, 3.9, 118.0),
    ("dotnet/Quarry.Desktop", DotNet, 33, 1.1, 83.0),
    ("dotnet/InvoiceTool", DotNet, 1012, 0.58, 14.0),
    ("games/Skerry", Unity(6.4), 5, 13.6, 940.0),
    ("games/Paper Fox", Unity(3.1), 455, 8.3, 610.0),
    ("games/Night Ferry", Unity(0.9), 640, 4.2, 122.0),
    ("games/Cairn", Unreal(4.8), 371, 8.1, 380.0),
    ("cpp/pebble-firmware", CMake, 61, 0.67, 31.0),
    ("cpp/wavelet-bench", CMake, 718, 1.8, 11.0),
    ("go/ferry-proxy", Go, 18, 0.12, 27.0),
    ("go/dns-toy", Go, 984, 0.05, 1.5),
    ("clients/bluebell-bakery", Web(".next", false), 1498, 0.94, 47.0),
    ("clients/harborview-clinic", Web(".vite", false), 1131, 0.81, 62.0),
    ("clients/old-mill-hotel", Php, 1722, 0.24, 35.0),
    ("clients/photo-booth", Own("build"), 1405, 0.33, 120.0),
    ("clients/seaside-library", Own("dist"), 1180, 0.21, 8.0),
    ("dotfiles", Nothing, 40, 0.0, 1.2),
    ("notes", Nothing, 1, 0.0, 6.0),
    ("talks", Nothing, 77, 0.0, 210.0),
];

// ------------------------------------------------------------------ the computer

struct Computer {
    tree: Tree,
    /// Days since 1970
    today: i64,
    thin: usize,
    scale: f64,
}

impl Computer {
    /// Some moment of the day that was so many days ago.
    fn at(&self, days: i64, g: &mut Gen) -> u32 {
        let evening = if days == 0 { 18 } else { 23 };
        ((self.today - days) * 86400 + g.randint(8 * 3600, evening * 3600)) as u32
    }

    fn since(&self, year: i64, month: u32) -> i64 {
        self.today - days_from_civil(year, month, 1)
    }

    fn put(&mut self, path: &str, item: Node) {
        let mut at = &mut self.tree;
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        for part in folder.split('/').filter(|p| !p.is_empty()) {
            let sub = at
                .entry(part.into())
                .or_insert_with(|| Node::Dir(Tree::new()));
            let Node::Dir(sub) = sub else {
                panic!("{part} in {path} is a file")
            };
            at = sub;
        }
        at.insert(name.into(), item);
    }

    /// One file, of a day so many days ago.
    fn one(&mut self, path: &str, bytes: f64, days: i64) {
        let when = self.at(days, &mut seeded(path));
        self.put(path, Node::File((bytes * self.scale) as i64, when));
    }

    /// Some files right in a folder.
    fn some(&mut self, folder: &str, names: &[(&str, f64)], days: i64) {
        for (name, bytes) in names {
            self.one(&format!("{folder}/{name}"), *bytes, days);
        }
    }

    /// `n` files of `bytes` together, a few of them with most of it, written between so many and so
    /// many days ago. `path`: that of the i-th in `folder`. What is drawn depends on nothing but the
    /// folder and on what is asked for, so another project more changes no other.
    fn fill(
        &mut self,
        folder: &str,
        bytes: f64,
        n: usize,
        days: (i64, i64),
        path: impl Fn(&mut Gen, usize) -> String,
    ) {
        let n = (n / self.thin).max(n.min(14));
        let mut g = seeded(&format!("{folder} {n} {bytes}"));
        let weights: Vec<f64> = (0..n).map(|_| 0.004 + g.random().powi(9)).collect();
        let all: f64 = weights.iter().sum();
        for (i, w) in weights.into_iter().enumerate() {
            let to = format!("{folder}/{}", path(&mut g, i));
            let ago = g.randint(days.0, days.1);
            let when = self.at(ago, &mut g);
            self.put(
                &to,
                Node::File((bytes * self.scale * w / all) as i64 + 97, when),
            );
        }
    }

    /// Files of about the same size: photos, footage, parts of a data set.
    fn even(
        &mut self,
        folder: &str,
        each: (f64, f64),
        n: usize,
        days: (i64, i64),
        path: impl Fn(&mut Gen, usize) -> String,
    ) {
        let mut g = seeded(&format!("{folder} {n}"));
        for i in 0..n {
            let to = format!("{folder}/{}", path(&mut g, i));
            let ago = g.randint(days.0, days.1);
            let when = self.at(ago, &mut g);
            let size = g.size(each.0, each.1) as f64 * self.scale;
            self.put(&to, Node::File(size as i64, when));
        }
    }

    // -------------------------------------------------------------- what tools make

    fn node_modules(&mut self, to: &str, gb: f64, days: (i64, i64), pnpm: bool) {
        let kept = if pnpm {
            ".modules.yaml"
        } else {
            ".package-lock.json"
        };
        self.one(&format!("{to}/{kept}"), 412.0 * KB, days.0);
        self.fill(to, gb * GB, (gb * 15_000.0) as usize, days, |g, i| {
            const FILES: [&str; 9] = [
                "package.json",
                "README.md",
                "LICENSE",
                "index.js",
                "index.d.ts",
                "dist/bundle.js",
                "dist/bundle.js.map",
                "dist/bundle.min.js",
                "lib/binding.node",
            ];
            let p = package(i / 30);
            let scope = if i / 30 % 6 == 0 { "@quillfern/" } else { "" };
            match i % 30 {
                k if k < 9 => format!("{scope}{p}/{}", FILES[k]),
                k => format!(
                    "{scope}{p}/{}/{}-{k}.js",
                    g.choice(&["lib", "esm", "cjs", "src"]),
                    g.choice(&SOURCES)
                ),
            }
        });
    }

    fn target(&mut self, to: &str, name: &str, gb: f64, days: (i64, i64)) {
        self.some(
            to,
            &[(".rustc_info.json", 1.9 * KB), ("CACHEDIR.TAG", 177.0)],
            days.0,
        );
        let name = name.replace('-', "_");
        let deps = |g: &mut Gen, i: usize| {
            let end = ["rlib", "rmeta", "d", "o"][i % 4];
            format!(
                "deps/lib{}-{}.{end}",
                package(i / 4).replace('-', "_"),
                hex(g, 16)
            )
        };
        let n = |share: f64| (gb * share * 900.0) as usize + 40;
        self.fill(&format!("{to}/debug"), gb * 0.43 * GB, n(0.43), days, deps);
        self.fill(
            &format!("{to}/debug/incremental"),
            gb * 0.29 * GB,
            n(0.5),
            days,
            |g, i| {
                format!(
                    "{name}-{:013x}/s-h{:07x}/{}.o",
                    i / 60 * 7919 + 4096,
                    i / 60 + 77,
                    hex(g, 20)
                )
            },
        );
        self.fill(
            &format!("{to}/debug/build"),
            gb * 0.06 * GB,
            n(0.1),
            days,
            |g, i| format!("{}-sys-{:016x}/out/{}.o", package(i / 9), i / 9, hex(g, 8)),
        );
        self.fill(&format!("{to}/release"), gb * 0.22 * GB, n(0.2), days, deps);
    }

    fn venv(&mut self, to: &str, gb: f64, days: (i64, i64)) {
        self.some(
            to,
            &[
                ("pyvenv.cfg", 214.0),
                ("Scripts/activate", 2.1 * KB),
                ("Scripts/python.exe", 268.0 * KB),
            ],
            days.1,
        );
        self.fill(
            &format!("{to}/Lib/site-packages"),
            gb * GB,
            (gb * 5200.0) as usize + 300,
            days,
            |g, i| {
                let p = package(i / 40).replace('-', "_");
                let name = g.choice(&SOURCES);
                match i % 40 {
                    0 => format!("{p}/__init__.py"),
                    1 => format!("{p}/lib/{p}.lib"),
                    k if k < 22 => format!("{p}/{name}_{k}.py"),
                    k => format!("{p}/__pycache__/{name}_{k}.cpython-312.pyc"),
                }
            },
        );
    }

    #[rustfmt::skip] // (tables of what there is)
    fn project(&mut self, (place, made, idle, gb, history): &Project) {
        let (idle, gb) = (*idle, *gb);
        let to = format!("{LENNY}/Projects/{place}");
        let name = place.rsplit('/').next().expect("a name");
        let built = (idle, idle + 24);
        let written = (idle, idle + 500);
        // the sources, the newest of them of that very day
        let sources = |c: &mut Computer, folder: &str, ends: &'static [&'static str], mb: f64| {
            c.one(&format!("{to}/{folder}/main.{}", ends[0]), 9.0 * KB, idle);
            c.fill(
                &format!("{to}/{folder}"),
                mb * MB,
                60 + (mb * 9.0) as usize,
                written,
                |g, i| {
                    let part = ["", "core/", "pages/", "shared/", "admin/"][i % 5];
                    format!(
                        "{part}{}_{}.{}",
                        g.choice(&SOURCES),
                        i / 5,
                        ends[i % ends.len()]
                    )
                },
            );
        };
        // its repository
        let git = format!("{to}/.git");
        self.some(
            &git,
            &[
                ("HEAD", 21.0),
                ("config", 302.0),
                ("index", 164.0 * KB),
                ("logs/HEAD", 48.0 * KB),
            ],
            idle,
        );
        self.fill(
            &format!("{git}/objects"),
            history * MB,
            220,
            written,
            |g, i| match i {
                0..4 => format!("pack/pack-{}.pack", hex(g, 40)),
                4..8 => format!("pack/pack-{}.idx", hex(g, 40)),
                _ => format!("{}/{}", hex(g, 2), hex(g, 38)),
            },
        );
        self.one(&format!("{to}/README.md"), 5.2 * KB, idle + 31);

        match made {
            Web(framework, pnpm) => {
                sources(self, "src", &["ts", "tsx", "css"], 2.4);
                self.fill(
                    &format!("{to}/public"),
                    18.0 * MB,
                    40,
                    written,
                    |g, i| format!("images/{}-{i}.webp", g.choice(&FIRST)),
                );
                let lock = if *pnpm {
                    "pnpm-lock.yaml"
                } else {
                    "package-lock.json"
                };
                self.some(&to, &[("package.json", 2.2 * KB), (lock, 512.0 * KB)], idle);
                self.node_modules(&format!("{to}/node_modules"), gb * 0.78, built, *pnpm);
                self.fill(
                    &format!("{to}/{framework}"),
                    gb * 0.19 * GB,
                    900,
                    built,
                    |g, i| {
                        let part = ["cache/client", "cache/server", "static/chunks"][i % 3];
                        format!("{part}/{}.{}", hex(g, 16), ["pack", "js", "map"][i % 3])
                    },
                );
                self.fill(&format!("{to}/dist"), gb * 0.03 * GB, 70, built, |g, _| {
                    format!("assets/index-{}.js", hex(g, 8))
                });
            }
            Rust => {
                sources(self, "src", &["rs"], 1.6);
                self.some(&to, &[("Cargo.toml", 1.4 * KB), ("Cargo.lock", 88.0 * KB)], idle);
                self.target(&format!("{to}/target"), name, gb, built);
            }
            Python(list) => {
                sources(self, "src", &["py"], 0.9);
                if list.is_empty() {
                    // (what was installed is written down nowhere)
                    self.even(&to, (90.0 * KB, 14.0 * MB), 34, written, |g, i| {
                        format!("{}-{i:02}.ipynb", g.choice(&SOURCES))
                    });
                } else {
                    self.one(&format!("{to}/{list}"), 46.0 * KB, idle);
                }
                self.venv(&format!("{to}/.venv"), gb * 0.94, built);
                self.fill(
                    &format!("{to}/.mypy_cache"),
                    gb * 0.06 * GB,
                    400,
                    built,
                    |g, i| format!("3.12/{}/{}_{i}.data.json", g.choice(&FIRST), g.choice(&SOURCES)),
                );
            }
            Training(data, checkpoints) => {
                sources(self, "src", &["py", "yaml"], 1.1);
                self.one(&format!("{to}/pyproject.toml"), 2.8 * KB, idle);
                self.venv(&format!("{to}/.venv"), gb, (idle + 3, idle + 60));
                let shards = (data / 1.3) as usize;
                self.even(
                    &format!("{to}/data"),
                    (1.0 * GB, 1.7 * GB),
                    shards,
                    (idle + 20, idle + 50),
                    |_, i| format!("train-{i:05}-of-{shards:05}.parquet"),
                );
                let steps = if *checkpoints > 20.0 { 6 } else { 3 };
                for i in 1..=steps {
                    self.one(
                        &format!("{to}/checkpoints/step-{:05}/model.safetensors", i * 2000),
                        checkpoints / steps as f64 * GB,
                        idle + (steps - i) * 6,
                    );
                }
                self.fill(&format!("{to}/runs"), 210.0 * MB, 40, built, |g, i| {
                    format!("run-{:02}/events.out.tfevents.{}", i / 4, hex(g, 10))
                });
            }
            Maven => {
                sources(self, "src/main/java/dev/lenny", &["java"], 2.0);
                self.one(&format!("{to}/pom.xml"), 11.0 * KB, idle);
                self.fill(&format!("{to}/target"), gb * GB, 900, built, |g, i| match i {
                    0..3 => format!("{name}-{}.jar", ["2.4.1", "2.4.1-sources", "2.4.0"][i]),
                    _ => format!(
                        "{}/dev/lenny/{}_{i}.class",
                        ["classes", "test-classes"][i % 2],
                        g.choice(&SOURCES)
                    ),
                });
            }
            Gradle | Android => {
                let android = matches!(made, Android);
                let at = if android {
                    format!("{to}/app")
                } else {
                    to.clone()
                };
                sources(
                    self,
                    if android { "app/src/main/kotlin" } else { "src/main/kotlin" },
                    &["kt"],
                    1.7,
                );
                self.some(
                    &to,
                    &[("settings.gradle.kts", 640.0), ("gradle.properties", 410.0)],
                    idle,
                );
                self.one(&format!("{at}/build.gradle.kts"), 3.9 * KB, idle);
                self.fill(&format!("{to}/.gradle"), gb * 0.05 * GB, 60, built, |g, i| {
                    format!("8.10/{}/{}.bin", ["fileHashes", "executionHistory"][i % 2], hex(g, 8))
                });
                self.fill(&format!("{at}/build"), gb * 0.95 * GB, 1500, built, |g, i| match i {
                    0..3 if android => format!("outputs/apk/{0}/app-{0}.apk", ["debug", "release", "beta"][i]),
                    _ => format!(
                        "{}/{}/{}_{i}.{}",
                        ["intermediates", "classes", "tmp", "reports"][i % 4],
                        g.choice(&FIRST),
                        g.choice(&SOURCES),
                        ["dex", "class", "bin", "html"][i % 4]
                    ),
                });
            }
            DotNet => {
                sources(self, "src", &["cs"], 1.9);
                self.one(&format!("{to}/{name}.sln"), 3.1 * KB, idle);
                self.one(&format!("{to}/{name}.csproj"), 2.4 * KB, idle);
                for (folder, share) in [("bin", 0.55), ("obj", 0.25)] {
                    self.fill(&format!("{to}/{folder}"), gb * share * GB, 420, built, |g, i| {
                        format!(
                            "{}/net9.0/{}_{i}.{}",
                            ["Debug", "Release"][i % 2],
                            g.choice(&SOURCES),
                            ["dll", "pdb", "cache", "json"][i % 4]
                        )
                    });
                }
                self.fill(&format!("{to}/.vs"), gb * 0.2 * GB, 30, built, |g, i| {
                    format!("{name}/v17/{}/{i}.vsidx", g.choice(&["FileContentIndex", "DesignTimeBuild"]))
                });
            }
            Unity(assets) => {
                sources(self, "Assets/Scripts", &["cs", "cs.meta"], 1.2);
                self.fill(&format!("{to}/Assets"), assets * GB, 900, written, |g, i| {
                    let (part, end) = [("Textures", "psd"), ("Models", "fbx"), ("Audio", "wav"), ("Textures", "png")][i % 4];
                    format!("{part}/{}-{}-{i}.{end}", g.choice(&FIRST), g.choice(&["rock", "door", "boat", "tree", "wall"]))
                });
                self.one(&format!("{to}/ProjectSettings/ProjectSettings.asset"), 22.0 * KB, idle + 9);
                self.one(&format!("{to}/Packages/manifest.json"), 2.0 * KB, idle + 9);
                let library = format!("{to}/Library");
                self.some(&library, &[("ArtifactDB", gb * 0.03 * GB), ("SourceAssetDB", gb * 0.01 * GB)], idle);
                self.fill(&library, gb * 0.96 * GB, (gb * 1800.0) as usize, built, |g, i| match i % 20 {
                    0..13 => {
                        let h = hex(g, 32);
                        format!("Artifacts/{}/{h}", &h[..2])
                    }
                    13..16 => format!("PackageCache/com.quillfern.{}@{:012x}/Runtime/{}_{i}.cs", package(i / 90), i / 90 + 5, g.choice(&SOURCES)),
                    16..18 => format!("ShaderCache/{}/{}.bin", hex(g, 1), hex(g, 24)),
                    18 => format!("Bee/artifacts/{}.o", hex(g, 12)),
                    _ => format!("ScriptAssemblies/{}-{i}.pdb", package(i / 20)),
                });
            }
            Unreal(assets) => {
                sources(self, "Source", &["cpp", "h"], 3.0);
                self.one(&format!("{to}/{name}.uproject"), 1.1 * KB, idle);
                self.fill(&format!("{to}/Content"), assets * GB, 500, written, |g, i| {
                    format!("{}/{}_{i}.uasset", g.choice(&["Maps", "Meshes", "Materials"]), g.choice(&FIRST))
                });
                self.fill(&format!("{to}/DerivedDataCache"), gb * 0.62 * GB, 800, built, |g, _| {
                    format!("{}/{}/{}.udd", hex(g, 1), hex(g, 1), hex(g, 24))
                });
                self.fill(&format!("{to}/Intermediate"), gb * 0.38 * GB, 700, built, |g, i| {
                    format!("Build/Win64/{}/{}_{i}.obj", g.choice(&["Editor", "Shipping"]), g.choice(&SOURCES))
                });
            }
            CMake => {
                sources(self, "src", &["cpp", "h"], 1.4);
                self.one(&format!("{to}/CMakeLists.txt"), 6.3 * KB, idle);
                let build = format!("{to}/build");
                self.one(&format!("{build}/CMakeCache.txt"), 41.0 * KB, idle + 20);
                self.fill(&build, gb * GB, 500, built, |g, i| {
                    format!("{}/{}_{i}.{}", ["CMakeFiles/app.dir", "Debug"][i % 2], g.choice(&SOURCES), ["obj", "lib"][i % 2])
                });
            }
            Go => {
                sources(self, "internal", &["go"], 0.8);
                self.some(&to, &[("go.mod", 1.7 * KB), ("go.sum", 52.0 * KB)], idle);
                self.one(&format!("{to}/vendor/modules.txt"), 18.0 * KB, idle + 30);
                self.fill(&format!("{to}/vendor"), gb * GB, 700, built, |g, i| {
                    format!("example.com/{}/{}_{i}.go", package(i / 25), g.choice(&SOURCES))
                });
            }
            Flutter => {
                sources(self, "lib", &["dart"], 1.0);
                self.some(&to, &[("pubspec.yaml", 2.6 * KB), ("pubspec.lock", 31.0 * KB)], idle);
                self.fill(&format!("{to}/build"), gb * 0.93 * GB, 700, built, |g, i| {
                    format!("{}/{}_{i}.{}", ["flutter_assets", "app/intermediates", "app/outputs"][i % 3], g.choice(&FIRST), ["bin", "dex", "apk"][i % 3])
                });
                self.fill(&format!("{to}/.dart_tool"), gb * 0.07 * GB, 60, built, |g, _| {
                    format!("flutter_build/{}/app.dill", hex(g, 32))
                });
            }
            Php => {
                sources(self, "app", &["php"], 1.5);
                self.some(&to, &[("composer.json", 2.0 * KB), ("composer.lock", 240.0 * KB)], idle);
                self.one(&format!("{to}/vendor/autoload.php"), 748.0, idle + 12);
                self.fill(&format!("{to}/vendor"), gb * GB, 2400, built, |g, i| {
                    format!("quillfern/{}/src/{}_{i}.php", package(i / 40), g.choice(&SOURCES))
                });
            }
            Own(folder) => {
                sources(self, "src", &["js", "css"], 1.0);
                self.one(&format!("{to}/package.json"), 1.3 * KB, idle);
                self.even(&format!("{to}/{folder}"), (0.4 * MB, 9.0 * MB), (gb * 220.0) as usize, written, |g, i| {
                    format!("{}/{}-{i}.png", g.choice(&["icons", "print", "frames"]), g.choice(&FIRST))
                });
            }
            Nothing => {
                sources(self, "files", &["md", "txt"], 3.0);
            }
        }
    }

    // -------------------------------------------------------------- what they keep

    #[rustfmt::skip] // (tables of what there is)
    fn caches(&mut self) {
        let home = |p: &str| format!("{LENNY}/{p}");
        let recent = (0, 420);
        let packed = |ends: &'static [&'static str]| {
            move |g: &mut Gen, i: usize| {
                let p = package(i % 900);
                format!("{p}-{}.{}.{}/{}.{}", i % 7, g.randint(0, 40), g.randint(0, 9), g.choice(&SOURCES), ends[i % ends.len()])
            }
        };
        self.fill(&home(".cargo/registry/src/index.crates.io-1949cf8c6b5b557f"), 4.6 * GB, 26_000, recent, packed(&["rs", "toml", "md"]));
        self.fill(&home(".cargo/registry/cache/index.crates.io-1949cf8c6b5b557f"), 1.3 * GB, 900, recent, |g, i| {
            format!("{}-{}.{}.0.crate", package(i), i % 5, g.randint(0, 30))
        });
        self.fill(&home(".gradle/caches/modules-2/files-2.1"), 5.8 * GB, 7000, (30, 500), packed(&["jar", "pom", "aar"]));
        self.fill(&home("AppData/Local/npm-cache/_cacache"), 6.4 * GB, 42_000, recent, |g, i| {
            let h = hex(g, 30);
            format!("{}/{}/{}/{h}", ["content-v2/sha512", "index-v5"][i % 2], &h[..2], &h[2..4])
        });
        self.fill(&home("AppData/Local/pnpm/store/v10/files"), 7.9 * GB, 48_000, recent, |g, _| {
            format!("{}/{}", hex(g, 2), hex(g, 40))
        });
        self.fill(&home("AppData/Local/uv/cache/archive-v0"), 9.2 * GB, 30_000, recent, packed(&["py", "pyi", "lib"]));
        self.fill(&home(".rustup/toolchains"), 5.1 * GB, 5200, (20, 300), |g, i| {
            format!("{}-x86_64-pc-windows-msvc/lib/{}-{}.rlib", ["stable", "nightly", "1.88.0"][i % 3], package(i), hex(g, 16))
        });
        self.fill(&home(".m2/repository"), 3.7 * GB, 8000, (10, 900), packed(&["jar", "pom"]));
        self.fill(&home(".nuget/packages"), 4.4 * GB, 9000, (30, 900), packed(&["dll", "xml", "nupkg"]));
        self.fill(&home("go/pkg/mod/example.com"), 2.9 * GB, 15_000, (18, 900), packed(&["go", "mod"]));
        self.fill(&home("AppData/Local/go-build"), 1.8 * GB, 3600, (18, 200), |g, _| {
            format!("{}/{}-a", hex(g, 2), hex(g, 60))
        });
        self.fill(&home("AppData/Local/pip/cache/http-v2"), 5.3 * GB, 2600, (60, 900), |g, _| {
            format!("{}/{}/{}.body", hex(g, 1), hex(g, 1), hex(g, 56))
        });
        self.fill(&home("AppData/Local/Yarn/Cache/v6"), 1.9 * GB, 14_000, (500, 1700), packed(&["js", "json"]));
        self.fill(&home("miniconda3/pkgs"), 7.2 * GB, 21_000, (240, 1100), packed(&["py", "lib", "h"]));
        for (env, gb, days) in [("vision", 9.8, 301), ("audio", 6.1, 640), ("old-py38", 3.3, 1240)] {
            self.fill(&home(&format!("miniconda3/envs/{env}")), gb * GB, 9000, (days, days + 90), packed(&["py", "lib", "dll"]));
        }
        self.fill(&home(".android/avd/Phone_API_35.avd"), 11.4 * GB, 24, (268, 300), |g, i| {
            format!("{}-{i}.img", g.choice(&["userdata", "system", "cache", "snapshot"]))
        });
        self.fill(&home(".vscode/extensions"), 2.7 * GB, 9000, (1, 700), packed(&["js", "json", "node"]));
        self.fill(&home("AppData/Roaming/Code/CachedData"), 1.4 * GB, 1200, (1, 90), |g, _| {
            format!("{}/chunk-{}.code", hex(g, 2), hex(g, 12))
        });
        self.fill(&home("AppData/Local/Google/Chrome/User Data/Default/Cache/Cache_Data"), 1.6 * GB, 5200, (0, 40), |_, i| format!("f_{i:06x}"));
        self.fill(&home("AppData/Local/Temp"), 8.7 * GB, 2300, (0, 700), |g, i| match i % 5 {
            0 => format!("{}.tmp", hex(g, 6)),
            1 => format!("setup-{}/payload-{i}.cab", hex(g, 4)),
            _ => format!("{}-{}/{i}.log", g.choice(&FIRST), hex(g, 6)),
        });
        self.even(&home("AppData/Local/CrashDumps"), (120.0 * MB, 900.0 * MB), 9, (30, 700), |g, _| {
            format!("{}.exe.{}.dmp", g.choice(&["Skerry", "cinder-engine", "Quarry.Desktop"]), g.randint(2000, 31000))
        });
        // disks of virtual machines
        self.one(&home("AppData/Local/Docker/wsl/disk/docker_data.vhdx"), 118.6 * GB, 0);
        self.one(&home("AppData/Local/Docker/wsl/main/ext4.vhdx"), 0.14 * GB, 0);
        self.one(&home("AppData/Local/wsl/{4d1f7a30-52c8-4b7e-9d06-6a1e0c9b8f25}/ext4.vhdx"), 41.3 * GB, 2);
        // models
        for (name, gb, days) in [
            ("models--quillfern--brook-7b", 14.5, 9),
            ("models--quillfern--brook-7b-instruct", 14.5, 40),
            ("models--quillfern--finch-vision-3b", 6.2, 190),
            ("models--lanternworks--marrow-tts", 3.1, 420),
            ("models--lanternworks--inkwell-ocr-large", 4.8, 700),
            ("datasets--lanternworks--bird-calls", 17.4, 330),
        ] {
            let to = home(&format!(".cache/huggingface/hub/{name}"));
            self.even(&format!("{to}/blobs"), (gb / 4.0 * GB, gb / 3.9 * GB), 4, (days, days + 2), |g, _| hex(g, 64));
            self.one(&format!("{to}/refs/main"), 40.0, days);
        }
        for (gb, days) in [(4.7, 12), (8.9, 35), (19.8, 88), (4.1, 410), (7.4, 520)] {
            let to = home(&format!(".ollama/models/blobs/sha256-{}", hex(&mut seeded(&format!("blob {gb}")), 64)));
            self.one(&to, gb * GB, days);
        }
        for (name, gb, days) in [("brook-13b-q4_k_m", 7.9, 230), ("finch-24b-q4_k_m", 14.3, 150), ("marrow-code-7b-q5", 5.2, 610)] {
            self.one(&home(&format!(".lmstudio/models/quillfern/{name}/{name}.gguf")), gb * GB, days);
        }
    }

    // -------------------------------------------------------------- everything else

    #[rustfmt::skip] // (tables of what there is)
    fn games(&mut self) {
        for (title, gb, days) in [
            ("Starfall Odyssey", 104.0, 11),
            ("Iron Frontier 2", 71.0, 402),
            ("Abyssal Tide", 58.0, 640),
            ("Skyward Tactics", 34.0, 96),
            ("Neon Drift", 27.0, 880),
            ("Hollow Keep", 9.5, 1300),
        ] {
            let to = format!("Games/SteamLibrary/steamapps/common/{title}");
            let short = title.replace(' ', "");
            let days = (days, days + 5);
            self.even(&format!("{to}/Content/Paks"), (gb * 0.1 * GB, gb * 0.12 * GB), 7, days, |_, i| format!("pakchunk{i}-Windows.pak"));
            self.fill(&format!("{to}/Content"), gb * 0.21 * GB, 260, days, |g, i| match i % 3 {
                0 => format!("Movies/{}_{i}.bk2", g.choice(&FIRST)),
                1 => format!("Audio/{}_{i}.wem", g.choice(&FIRST)),
                _ => format!("Shaders/{}.ushaderbytecode", hex(g, 12)),
            });
            self.some(&format!("{to}/Binaries/Win64"), &[(&format!("{short}-Win64-Shipping.exe"), 142.0 * MB), ("tbb12.dll", 390.0 * KB)], days.0);
        }
        self.fill("Games/SteamLibrary/steamapps/shadercache", 6.8 * GB, 900, (3, 600), |g, i| {
            format!("{}/fozpipelines/{}.foz", 1_200_000 + i % 6 * 7310, hex(g, 10))
        });
        self.fill("Games/SteamLibrary/steamapps/workshop/content", 13.2 * GB, 420, (20, 900), |g, i| {
            format!("{}/{}/{}.vpk", 1_200_000 + i % 3 * 7310, 2_800_000 + i / 3 * 97, g.choice(&FIRST))
        });
    }

    #[rustfmt::skip] // (tables of what there is)
    fn media(&mut self) {
        let videos = format!("{LENNY}/Videos");
        for (name, year, month, clips) in [
            ("2024 Winter Coast", 2024, 2, 24),
            ("2025 Harbor Festival", 2025, 7, 31),
            ("2026 Autumn Ridge", 2026, 10, 19),
        ] {
            let to = format!("{videos}/{name}");
            let first = self.since(year, month) - 2;
            let shot = (first - 20, first);
            self.even(&format!("{to}/Footage"), (0.9 * GB, 3.4 * GB), clips, shot, |_, i| format!("C{:04}.MP4", i + 1));
            self.even(&format!("{to}/Proxies"), (40.0 * MB, 220.0 * MB), clips, shot, |_, i| format!("C{:04}_Proxy.mov", i + 1));
            self.even(&format!("{to}/Media Cache"), (4.0 * MB, 190.0 * MB), 70, shot, |g, _| format!("{}.cfa", hex(g, 12)));
            self.one(&format!("{to}/Exports/{name} final 4k.mp4"), 8.6 * GB, first - 26);
        }
        self.even(&format!("{videos}/Screen Recordings"), (60.0 * MB, 1.9 * GB), 34, (2, 700), |g, i| {
            format!("Recording {:03} {}.mp4", 34 - i, g.choice(&["demo", "bug", "talk", "review"]))
        });
        for (name, gb) in [("The Long Harbor", 11.8), ("Glass Orchard", 7.2), ("Silent Canyon", 9.4), ("Lunar Parade", 5.9)] {
            self.one(&format!("{videos}/Movies/{name}.mkv"), gb * GB, 900 + (gb * 40.0) as i64);
        }
        for year in 2019..=2026 {
            for month in 1..=12 {
                let first = self.since(year, month);
                let month_of = format!("{LENNY}/Pictures/Camera/{year}/{year}-{month:02}");
                let place = PLACES[(year * 5 + i64::from(month) * 3) as usize % 8];
                let shots = 14 + (year * 31 + i64::from(month) * 17) as usize % 44;
                self.even(&format!("{month_of} {place}"), (21.0 * MB, 44.0 * MB), shots, (first - 27, first), |_, i| format!("DSC{:05}.ARW", 1000 + i * 3 + shots * 7));
            }
        }
        self.even(&format!("{LENNY}/Pictures/Phone"), (1.8 * MB, 9.0 * MB), 3400, (0, 1900), |_, i| format!("IMG_{:04}.HEIC", i + 1));
        self.one(&format!("{LENNY}/Pictures/Lightroom/Catalog.lrcat"), 2.3 * GB, 8);
        self.even(&format!("{LENNY}/Pictures/Lightroom/Catalog Previews.lrdata"), (0.3 * MB, 5.0 * MB), 4200, (8, 900), |g, _| {
            format!("{}/{}.lrprev", hex(g, 1).to_uppercase(), hex(g, 16))
        });
        self.even(&format!("{LENNY}/Music"), (19.0 * MB, 62.0 * MB), 460, (200, 2400), |g, i| {
            let artist = package(i / 40).replace('-', " ");
            format!("{artist}/{} Album/{:02} {}.flac", PLACES[i / 10 % 8], i % 10 + 1, g.choice(&PLACES))
        });
    }

    #[rustfmt::skip] // (tables of what there is)
    fn papers(&mut self) {
        let downloads = format!("{LENNY}/Downloads");
        for (name, gb, days) in [
            ("harbor-linux-24.04-desktop-amd64.iso", 5.9, 512),
            ("harbor-linux-26.04-desktop-amd64.iso", 6.3, 41),
            ("SystemRecovery_x64.iso", 5.4, 1100),
            ("finch-24b-q4_k_m.gguf", 14.3, 151),
            ("bird-calls-v2.tar.zst", 7.7, 333),
            ("phone-backup-2024.zip", 9.1, 803),
        ] {
            self.one(&format!("{downloads}/{name}"), gb * GB, days);
        }
        for (app, versions, mb) in [
            ("QuarryStudio", 5, 910.0),
            ("LanternEditor", 7, 118.0),
            ("ContainerDesk", 4, 590.0),
            ("graphics-driver", 6, 780.0),
            ("OwlChat", 5, 96.0),
            ("KilnIDE", 3, 1040.0),
        ] {
            for v in 0..versions {
                let name = format!("{downloads}/{app}-Setup-{}.{v}.exe", 2 + v / 3);
                self.one(&name, (mb + 11.0 * f64::from(v)) * MB, 1300 - i64::from(v) * 190);
            }
        }
        self.even(&downloads, (80.0 * KB, 24.0 * MB), 260, (0, 1500), |g, i| {
            format!("{}-{i}.{}", g.choice(&["invoice", "ticket", "paper", "manual", "slides", "export"]), g.choice(&["pdf", "zip", "csv", "docx", "png"]))
        });
        self.even(&format!("{LENNY}/Documents"), (30.0 * KB, 26.0 * MB), 940, (0, 2600), |g, i| {
            let (part, end) = [("Work", "docx"), ("Taxes", "pdf"), ("Scans", "pdf"), ("Work", "xlsx"), ("Talks", "pptx"), ("Books", "epub")][i % 6];
            format!("{part}/{}-{i:03}.{end}", g.choice(&["report", "plan", "budget", "letter", "minutes", "draft"]))
        });
        // most of the cloud folder is only online
        let mut g = seeded("cloud");
        for i in 0..620 {
            let (part, end, most) = [("Shared Photos", "jpg", 14.0), ("Client Files", "psd", 420.0), ("Archive", "zip", 900.0), ("Notes", "docx", 4.0)][i % 4];
            let path = format!("{LENNY}/OneDrive/{part}/{}-{i:03}.{end}", g.choice(&FIRST));
            let (size, days) = (g.size(0.3 * MB, most * MB), g.randint(1, 1800));
            let when = self.at(days, &mut g);
            self.put(&path, if days > 200 { Node::Online(size, when) } else { Node::File(size, when) });
        }
        self.one("VMs/Harbor Linux/Harbor Linux.vhdx", 38.2 * GB, 66);
        self.one("VMs/Old Build Machine/disk-0.vmdk", 27.5 * GB, 930);
        self.one("Backups/laptop-2023.7z", 33.8 * GB, 1150);
        self.even("Backups/projects-nightly", (0.7 * GB, 1.1 * GB), 14, (0, 13), |_, i| format!("projects-{:02}.tar.zst", i + 1));
        for app in ["Quarry Studio", "Lantern Editor", "Container Desk", "Kiln IDE", "Reed Audio"] {
            self.fill(&format!("Program Files/{app}"), 3.9 * GB, 900, (60, 700), |g, i| {
                format!("{}/{}_{i}.{}", g.choice(&["bin", "lib", "resources"]), g.choice(&FIRST), ["dll", "pak", "dat"][i % 3])
            });
        }
        self.even("$RECYCLE.BIN/S-1-5-21-1000", (2.0 * MB, 1.6 * GB), 37, (1, 160), |g, _| format!("$R{}.{}", hex(g, 6).to_uppercase(), g.choice(&["zip", "mp4", "iso", "psd"])));
    }
}

/// The generator for what is named so: the same numbers for the same name.
fn seeded(name: &str) -> Gen {
    let fnv = |h: u64, b: u8| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
    Gen::new(name.bytes().fold(0xcbf2_9ce4_8422_2325, fnv))
}

fn computer(today: i64, thin: usize, scale: f64) -> Computer {
    let mut c = Computer {
        tree: BTreeMap::new(),
        today,
        thin,
        scale,
    };
    PROJECTS.iter().for_each(|p| c.project(p));
    c.caches();
    c
}

/// The whole drive on the last day, or a month before it.
fn drive(now: bool) -> Tree {
    let mut c = computer(days_from_civil(NOW.0, NOW.1, NOW.2), 1, 1.0);
    c.games();
    c.media();
    c.papers();
    if !now {
        // what was written since wasn't there; what only grew was, and some things were deleted
        prune(&mut c.tree, MONTH_AGO.secs(0) as u32);
        let days = c.today - days_from_civil(MONTH_AGO.0, MONTH_AGO.1, MONTH_AGO.2);
        for (path, gb) in [
            ("AppData/Local/Docker/wsl/disk/docker_data.vhdx", 83.2),
            (
                "AppData/Local/wsl/{4d1f7a30-52c8-4b7e-9d06-6a1e0c9b8f25}/ext4.vhdx",
                36.9,
            ),
            ("Projects/web/tide-shop/.next/cache/client/old.pack", 0.4),
            (
                "Projects/rust/ferrite/target/debug/deps/libferrite.rlib",
                4.4,
            ),
            ("Pictures/Lightroom/Catalog.lrcat", 2.2),
            ("Downloads/marrow-code-34b-q4.gguf", 19.4),
        ] {
            c.one(&format!("{LENNY}/{path}"), gb * GB, days + 1);
        }
        c.even(
            "Games/SteamLibrary/steamapps/common/Copper Skies/Content/Paks",
            (4.0 * GB, 5.0 * GB),
            6,
            (210, 214),
            |_, i| format!("pakchunk{i}-Windows.pak"),
        );
    }
    c.tree
}

/// Takes out what is newer, and the folders with nothing left in them.
fn prune(t: &mut Tree, newest: u32) {
    t.retain(|_, item| match item {
        Node::File(_, when) | Node::Online(_, when) => *when <= newest,
        Node::Dir(sub) => {
            prune(sub, newest);
            !sub.is_empty()
        }
    });
}

// ------------------------------------------------------------------ real files

/// What could be run: files full of nothing with such names make virus scanners look twice.
const RUNS: [&str; 6] = [".exe", ".dll", ".node", ".jar", ".apk", ".dex"];

/// Takes out what isn't made as a file.
fn thin_out(t: &mut Tree) {
    t.retain(|name, item| match item {
        Node::Dir(_) if NOT_ON_DISK.contains(&name.as_str()) => false,
        Node::Dir(sub) => {
            thin_out(sub);
            true
        }
        Node::File(..) => !RUNS.iter().any(|end| name.ends_with(end)),
        Node::Online(..) => false,
    });
}

/// How many files there are, and their bytes.
fn count(t: &Tree) -> (usize, i64) {
    t.values().fold((0, 0), |(n, bytes), item| match item {
        Node::File(size, _) => (n + 1, bytes + size),
        Node::Online(..) => (n, bytes),
        Node::Dir(sub) => {
            let more = count(sub);
            (n + more.0, bytes + more.1)
        }
    })
}

/// What `--tree` makes, by folder of Lenny's.
fn for_disk(today: i64) -> Vec<(&'static str, Tree)> {
    let c = computer(today, THIN, SCALE);
    let take = |part: &'static str| {
        let mut from = &c.tree;
        for name in LENNY.split('/').chain(part.split('/')) {
            let Some(Node::Dir(sub)) = from.get(name) else {
                panic!("no folder {name} of {part}")
            };
            from = sub;
        }
        let mut t = from.clone();
        thin_out(&mut t);
        (part, t)
    };
    ON_DISK.into_iter().map(take).collect()
}

/// Makes a folder's files in `at`, with their sizes and dates and nothing in them.
fn make(at: &Path, t: &Tree) -> std::io::Result<()> {
    std::fs::create_dir_all(at)?;
    for (name, item) in t {
        let to = at.join(name);
        match item {
            Node::Dir(sub) => make(&to, sub)?,
            Node::File(size, when) => {
                let file = std::fs::File::create_new(&to)?;
                file.set_len(*size as u64)?;
                file.set_modified(UNIX_EPOCH + Duration::from_secs(u64::from(*when)))?;
            }
            Node::Online(..) => {}
        }
    }
    Ok(())
}

fn on_disk(dir: &Path) -> std::io::Result<()> {
    if std::fs::read_dir(dir).is_ok_and(|mut d| d.next().is_some()) {
        let why = format!("{} isn't empty: give a new folder", dir.display());
        return Err(std::io::Error::other(why));
    }
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(std::io::Error::other)?;
    let parts = for_disk((since.as_secs() / 86400) as i64);
    let all = parts.iter().map(|(_, t)| count(t));
    let (files, bytes) = all.fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1));
    let what = format!(
        "{} files, {:.0} GB",
        mock::thousands(files as i64),
        bytes as f64 / GB
    );
    if bytes > MOST_ON_DISK {
        return Err(std::io::Error::other(format!("{what}: too much")));
    }
    println!("{}  {what}", dir.display());
    for (part, t) in &parts {
        make(&dir.join(part), t)?;
    }
    Ok(())
}

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let done = match args.as_slice() {
        [what, dir] if what == "--home" => [(MONTH_AGO, false), (NOW, true)]
            .into_iter()
            .try_for_each(|(when, now)| {
                mock::write(&PathBuf::from(dir), &DRIVE, when, 11.4, &drive(now)).map(|_| ())
            }),
        [what, dir] if what == "--tree" => on_disk(Path::new(dir)),
        _ => {
            eprintln!(
                "usage: cargo run --release -p sk-store --example mock_dev_pc -- --home DIR | --tree DIR\n\n\
                 --home  writes two snapshots of a made-up developer's drive S:\\ into DIR/data/snapshots\n\
                 --tree  makes the projects on it as real, empty files in DIR (a new folder; some 60 GB on NTFS)"
            );
            std::process::exit(2)
        }
    };
    if let Err(e) = done {
        eprintln!("mock_dev_pc: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_every_time_and_it_fits() {
        let sizes = |now| {
            let store = mock::build_store(DRIVE.root, &drive(now));
            (store.len(), store.read().tot_alloc(0))
        };
        let (before, after) = (sizes(false), sizes(true));
        assert_eq!(after, sizes(true));
        assert!(before.1 < after.1 && after.1 < DRIVE.total);
    }

    /// On somebody's real drive.
    #[test]
    fn what_is_made_as_files_stays_small() {
        let all = for_disk(20_000);
        let bytes: i64 = all.iter().map(|(_, t)| count(t).1).sum();
        assert!(
            (40 << 30..MOST_ON_DISK).contains(&bytes),
            "{} GB",
            bytes >> 30
        );
    }
}
