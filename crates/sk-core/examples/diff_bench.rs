//! 造两棵大树，量快照对比的时间和内存峰值（docs/manage.md §3）。
//!
//! 用法：`cargo run --release -p sk-core --example diff_bench -- <场景> [百万项] [off]`
//!
//! 场景：
//! - `quiet`    没有移动：1% 的文件变了大小，1% 消失，1% 新出现
//! - `typical`  同上，另外一个大文件夹改名、20 个文件夹搬到别处、两千个文件换了文件夹
//! - `all`      所有顶层文件夹都改了名（有文件编号）
//! - `all-noid` 同上，但两边都没有文件编号（老快照）
//! - `copied`   同上，但每个文件和文件夹都是新的编号（复制以后删掉原件）
//! - `replaced` 名字、编号、时间全都不同：什么也认不出来的最坏情形
//!
//! 每次运行只量一个场景，内存峰值才是这个场景自己的；`off` 不找移动，用来对照。

use std::time::Instant;

use sk_core::diff::{ChangeTree, CompareOptions, MoveScope, compare_with};
use sk_store::{Entry, EntryBatch, Flags, Kind, Store, StoreOptions, Times};

const MIDS: u64 = 100;
const LEAVES: u64 = 50;
const FILES: u64 = 9;

#[derive(Clone, Copy, PartialEq)]
enum Scene {
    Quiet,
    Typical,
    All,
    AllNoId,
    Copied,
    Replaced,
}

fn mix(mut z: u64) -> u64 {
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// 一个文件夹：名字和它在原来那棵树里的号码（内容由号码决定）。
struct Folder {
    name: String,
    id: u64,
}

struct Gen {
    scene: Scene,
    tops: u64,
    target: bool,
}

impl Gen {
    fn moved(&self) -> bool {
        self.target && matches!(self.scene, Scene::All | Scene::AllNoId | Scene::Copied)
    }

    fn ino(&self, id: u64) -> u64 {
        match self.scene {
            Scene::AllNoId => 0,
            Scene::Copied | Scene::Replaced if self.target => id + (1 << 40),
            _ => id,
        }
    }

    fn ctime(&self, id: u64) -> u32 {
        let was = 1_600_000_000 + (mix(id) % 80_000_000) as u32;
        let copied = self.target && matches!(self.scene, Scene::Copied | Scene::Replaced);
        if copied { was + 90_000_000 } else { was }
    }

    fn tops(&self) -> Vec<Folder> {
        (0..self.tops)
            .map(|t| {
                let renamed = self.moved()
                    || (self.target && self.scene == Scene::Typical && t == 3)
                    || (self.target && self.scene == Scene::Replaced);
                let name = if renamed {
                    format!("new-{t:05}")
                } else {
                    format!("top-{t:05}")
                };
                Folder { name, id: 1000 + t }
            })
            .collect()
    }

    fn mids(&self, top: u64) -> Vec<Folder> {
        let t = top - 1000;
        let first = 10_000_000;
        let mut out: Vec<Folder> = (0..MIDS)
            .map(|m| Folder {
                name: format!("folder-{m:03}"),
                id: first + t * MIDS + m,
            })
            .collect();
        if self.target && self.scene == Scene::Typical {
            // 5 号到 24 号顶层文件夹各把自己的 7 号搬给 50 号
            if (5..25).contains(&t) {
                out.remove(7);
            }
            if t == 50 {
                out.extend((5..25).map(|from| Folder {
                    name: format!("from-{from}"),
                    id: first + from * MIDS + 7,
                }));
            }
        }
        out
    }

    fn files(&self, leaf: u64, batch: &mut EntryBatch, ext: u16) {
        let mut name = String::new();
        for k in 0..FILES {
            let id = 1_000_000_000 + leaf * FILES + k;
            let h = mix(id);
            let mut size = ((h >> 20) % 200_000) as i64 + 1;
            if h.is_multiple_of(997) {
                size *= 1000;
            }
            let mut mtime = 1_600_000_000 + (h % 90_000_000) as u32;
            name.clear();
            use std::fmt::Write;
            let _ = write!(name, "file-{:06x}-{k}.dat", h >> 40);
            let mut own = id;
            if self.target {
                match h % 100 {
                    1 => continue,
                    2 => {
                        size += 5000;
                        mtime += 90_000_001;
                    }
                    3 => {
                        // 同名的消失，另一个新出现
                        name.push_str(".new");
                        own += 1 << 39;
                        mtime += 90_000_001;
                    }
                    _ => {}
                }
                if self.scene == Scene::Replaced {
                    name.push_str(".x");
                    mtime += 90_000_001;
                }
                if self.scene == Scene::Typical && h % 5000 == 7 {
                    name.insert_str(0, "renamed-");
                }
            }
            batch.push(Entry {
                mtime,
                ctime: self.ctime(own),
                ino: self.ino(own),
                ext,
                ..Entry::file(name.as_bytes(), size, (size + 4095) / 4096 * 4096)
            });
        }
    }

    fn build(&self) -> Store {
        let store = Store::new();
        {
            let mut app = store.appender();
            let ext = app.ext_id("dat");
            let root = app
                .add_root(b"/data", Kind::Dir, Flags::PENDING, Times::default())
                .unwrap();
            let list = |app: &mut sk_store::Appender<'_>, node: u32, kids: &[Folder]| {
                let mut batch = EntryBatch::new();
                for f in kids {
                    batch.push(Entry {
                        ino: self.ino(f.id),
                        ctime: self.ctime(f.id),
                        ..Entry::dir(f.name.as_bytes())
                    });
                }
                app.ingest_listing(node, &batch).unwrap()
            };
            let tops = self.tops();
            let first = list(&mut app, root, &tops);
            let mut mids: Vec<(u32, u64)> = Vec::new();
            for (i, t) in tops.iter().enumerate() {
                let kids = self.mids(t.id);
                let at = list(&mut app, first + i as u32, &kids);
                mids.extend(kids.iter().enumerate().map(|(k, f)| (at + k as u32, f.id)));
            }
            let mut leaves: Vec<(u32, u64)> = Vec::new();
            for (node, id) in mids {
                let kids: Vec<Folder> = (0..LEAVES)
                    .map(|l| Folder {
                        name: format!("leaf-{l:02}"),
                        id: 100_000_000 + (id - 10_000_000) * LEAVES + l,
                    })
                    .collect();
                let at = list(&mut app, node, &kids);
                leaves.extend(kids.iter().enumerate().map(|(k, f)| (at + k as u32, f.id)));
            }
            let mut batch = EntryBatch::new();
            for (node, id) in leaves {
                batch.clear();
                self.files(id - 100_000_000, &mut batch, ext);
                app.ingest_listing(node, &batch).unwrap();
            }
        }
        store
    }
}

/// 进程到现在为止的内存峰值：（物理内存，提交的内存），MB。
#[cfg(windows)]
fn peak() -> (f64, f64) {
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let mut m: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    // SAFETY: m 是这么大的一块可写内存
    unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m, size) };
    (
        m.PeakWorkingSetSize as f64 / 1e6,
        m.PeakPagefileUsage as f64 / 1e6,
    )
}

#[cfg(target_os = "linux")]
fn peak() -> (f64, f64) {
    let text = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let of = |key: &str| {
        text.lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1)?.parse::<f64>().ok())
            .map_or(0.0, |kb| kb * 1024.0 / 1e6)
    };
    (of("VmHWM:"), of("VmPeak:"))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn peak() -> (f64, f64) {
    (0.0, 0.0)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let scene = match args.first().map(String::as_str) {
        Some("quiet") => Scene::Quiet,
        Some("typical") => Scene::Typical,
        Some("all") => Scene::All,
        Some("all-noid") => Scene::AllNoId,
        Some("copied") => Scene::Copied,
        Some("replaced") => Scene::Replaced,
        _ => {
            eprintln!("场景：quiet、typical、all、all-noid、copied、replaced");
            std::process::exit(2);
        }
    };
    let millions: f64 = args.get(1).and_then(|a| a.parse().ok()).unwrap_or(10.0);
    let off = args.iter().any(|a| a == "off");
    let tops = (millions * 1e6 / (MIDS * LEAVES * (FILES + 1)) as f64).ceil() as u64;
    let make = |target| Gen {
        scene,
        tops,
        target,
    };
    let (base, target) = (make(false).build(), make(true).build());
    let (b, t) = (base.read(), target.read());
    let before = peak();
    let t0 = Instant::now();
    let diff = compare_with(
        &b,
        &t,
        CompareOptions {
            fold_case: Some(true),
            moves: if off {
                MoveScope::Off
            } else {
                MoveScope::default()
            },
            ..CompareOptions::default()
        },
    )
    .unwrap();
    let took = t0.elapsed().as_secs_f64();
    let merged = peak();
    let t1 = Instant::now();
    let tree = ChangeTree::of(&diff, StoreOptions::default()).unwrap();
    let pruned = t1.elapsed().as_secs_f64();
    let after = peak();
    let rows = (b.len() + t.len()) as f64 / 2.0;
    println!(
        "{} {} | {:.1} + {:.1} 百万项 | 对比 {took:.2} 秒，变化树 {pruned:.2} 秒 | 峰值（物理/提交）\
         建树后 {:.0}/{:.0} MB，对比后 {:.0}/{:.0} MB，变化树后 {:.0}/{:.0} MB，对比每项 {:.1} B | \
         移动 {} 处，{} 个文件和文件夹 | 变化树 {} 行",
        args[0],
        if off { "不找移动" } else { "找移动" },
        b.len() as f64 / 1e6,
        t.len() as f64 / 1e6,
        before.0,
        before.1,
        merged.0,
        merged.1,
        after.0,
        after.1,
        (merged.1 - before.1) * 1e6 / rows,
        diff.moves.len(),
        diff.pairs.len(),
        tree.len(),
    );
}
