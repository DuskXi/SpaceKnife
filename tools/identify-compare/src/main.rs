//! Runs Google's magika crate and SpaceKnife's sk-identify over the same files and lists every
//! difference (docs/identify.md, section 5). For a new model, and after changes to sk-identify.
//!
//! ```text
//! cargo run --release --manifest-path tools/identify-compare/Cargo.toml -- <folder> [--limit N] [--tsv FILE]
//! cargo run --release --manifest-path tools/identify-compare/Cargo.toml -- --make-tests
//! ```
//!
//! Two comparisons. The model alone: both read the same file themselves, so the way the input is
//! cut from it is compared as well; the best label and whether it passes the official threshold
//! must be the same (exit code 1 otherwise). Then the conclusions, without the extension: these
//! differ by design, since the two have different signatures, and are listed for reading.
//!
//! `--make-tests` writes what sk-identify's tests hold of the official crate:
//! `crates/sk-identify/tests/data/{labels.txt,official.bin}`.
//!
//! The files are only read.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use magika::{Backend, FileType, Options, PredictionMode, Runtime, Session};
use sk_identify::model::{LABELS, Model};
use sk_identify::{Basis, SAMPLE, Sample, features, identify};

type Error = Box<dyn std::error::Error>;

/// A session of the official crate on the processor: with its signatures, or its model alone.
fn official(signatures: bool) -> Result<Session, Error> {
    let mut options = Options::default();
    options.use_resolvers = signatures;
    options.debug_mode = true;
    options.follow_symlink = false;
    Ok(Runtime::builder()
        .with_backend(Backend::Cpu)
        .with_options(options)
        .build()?
        .session()?)
}

fn scores(t: &FileType) -> Option<Vec<f32>> {
    Some(t.debug_info()?.model()?.output.clone())
}

/// The two ends, read as `sk_core::identify` reads them.
fn ends(path: &Path) -> std::io::Result<(Vec<u8>, Vec<u8>, u64)> {
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    let n = size.min(SAMPLE as u64) as usize;
    let (mut head, mut tail) = (vec![0; n], vec![0; n]);
    f.read_exact(&mut head)?;
    f.seek(SeekFrom::Start(size - n as u64))?;
    f.read_exact(&mut tail)?;
    Ok((head, tail, size))
}

fn files(dir: &Path, out: &mut Vec<PathBuf>, limit: usize) {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= limit {
            return;
        }
        match e.file_type() {
            Ok(t) if t.is_dir() => files(&e.path(), out, limit),
            Ok(t) if t.is_file() => out.push(e.path()),
            _ => {} // links and the like: not followed
        }
    }
}

fn best(v: &[f32]) -> usize {
    (0..v.len())
        .max_by(|a, b| v[*a].total_cmp(&v[*b]))
        .unwrap_or(0)
}

/// Names of ours for what the official crate has under one name, or another one.
fn same(ours: &str, theirs: &str) -> bool {
    const NAMES: &[(&str, &[&str])] = &[
        ("pebin", &["dll", "driver", "efi", "dos"]),
        ("elf", &["elfobject", "coredump", "appimage"]),
        ("ar", &["staticlib"]),
        ("hfs", &["filesystem"]),
        ("dosmbr", &["disk", "filesystem"]),
        ("heif", &["avif"]),
        ("randombytes", &["?"]),
        ("unknown", &["?", "blank"]),
        ("empty", &["?"]),
        ("zst", &["zstd"]),
        ("lz", &["lzip"]),
        ("asf", &["wmv"]),
        ("wma", &["wmv"]),
        ("mp4", &["m4a", "raw"]),
        ("winregistry_hive", &["registry"]),
        ("hve", &["registry"]),
    ];
    ours == theirs || NAMES.iter().any(|(t, o)| *t == theirs && o.contains(&ours))
}

fn compare(folder: &Path, limit: usize, tsv: Option<&Path>) -> Result<bool, Error> {
    let mut list = Vec::new();
    files(folder, &mut list, limit);
    println!("{} 个文件；官方模型 {}", list.len(), magika::MODEL_NAME);
    let (mut plain, mut full) = (official(false)?, official(true)?);
    let model = Model::load();
    let mut rows = String::from("路径\t官方\t我们\t依据\t把握\t官方只用模型\t官方分数\n");
    let (mut scored, mut worst, mut unread) = (0, 0f32, 0);
    let (mut labels, mut thresholds, mut one_sided) = (Vec::new(), Vec::new(), Vec::new());
    let mut looser = Vec::new();
    let mut apart: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    let mut equal = 0;
    for path in &list {
        let name = path
            .strip_prefix(folder)
            .unwrap_or(path)
            .display()
            .to_string();
        let (Ok(alone), Ok(whole), Ok((head, tail, size))) = (
            plain.identify_file(path),
            full.identify_file(path),
            ends(path),
        ) else {
            unread += 1;
            continue;
        };
        let sample = Sample {
            head: &head,
            tail: &tail,
            size,
        };

        // the model
        let theirs = scores(&alone);
        let ours = features(&sample).map(|x| model.scores(&x));
        let mut sure = None;
        match (&theirs, &ours) {
            (Some(t), Some(o)) => {
                scored += 1;
                let far = o
                    .iter()
                    .zip(t)
                    .map(|(a, b)| (a - b).abs())
                    .fold(0.0, f32::max);
                worst = worst.max(far);
                let (a, b) = (best(o), best(t));
                let passes =
                    |v: &[f32], i: usize| PredictionMode::HighConfidence.is_confident(v[i], i);
                let label = |i: usize| magika::MODEL_LABELS[i].info().label;
                sure = Some(passes(t, b));
                if a != b {
                    labels.push(format!(
                        "{name}：官方 {} {:.4}，我们 {} {:.4}",
                        label(b),
                        t[b],
                        label(a),
                        o[a]
                    ));
                } else if passes(o, a) != passes(t, b) {
                    thresholds.push(format!(
                        "{name}：{} 官方 {:.4}，我们 {:.4}",
                        label(b),
                        t[b],
                        o[a]
                    ));
                }
            }
            (None, None) => {}
            _ => one_sided.push(name.clone()),
        }

        // the conclusions
        let g = identify(&sample, "", |x| model.scores(x));
        let ours = g.kind.map_or("?", |k| k.id);
        let official = whole.info().label;
        if same(ours, official) {
            equal += 1;
        } else {
            apart
                .entry((official.to_owned(), ours.to_owned()))
                .or_default()
                .push(name.clone());
        }
        if g.basis == Some(Basis::Model) && sure == Some(false) {
            looser.push(format!(
                "{name}：我们说 {ours}（{:.3}），官方认为把握不够",
                g.confidence
            ));
        }
        writeln!(
            rows,
            "{name}\t{official}\t{ours}\t{:?}\t{:.3}\t{}\t{:.4}",
            g.basis,
            g.confidence,
            alone.info().label,
            theirs.as_ref().map_or(0.0, |t| t[best(t)]),
        )?;
    }
    let list_all = |title: &str, items: &[String]| {
        println!("  {title}：{}", items.len());
        for i in items {
            println!("    {i}");
        }
    };
    println!(
        "\n模型（只比模型，签名都不用）：{scored} 个有分数，{unread} 个读不了，单项分数最大差 {worst:.4}"
    );
    list_all("首选类型不同", &labels);
    list_all("过没过官方阈值不同", &thresholds);
    list_all("只有一边用了模型", &one_sided);
    list_all("我们按模型说了、官方认为把握不够的", &looser);
    println!(
        "\n结论（不看扩展名）：{equal} 个相同，{} 个不同",
        apart.values().map(Vec::len).sum::<usize>()
    );
    let mut apart: Vec<_> = apart.into_iter().collect();
    apart.sort_by_key(|(_, v)| std::cmp::Reverse(v.len()));
    for ((theirs, ours), names) in &apart {
        println!("  官方 {theirs}，我们 {ours}：{}", names.len());
        for n in names {
            println!("    {n}");
        }
    }
    if let Some(p) = tsv {
        std::fs::write(p, rows)?;
    }
    Ok(labels.is_empty() && thresholds.is_empty() && one_sided.is_empty() && looser.is_empty())
}

fn make_tests() -> Result<(), Error> {
    let data = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/sk-identify/tests/data");
    let labels: Vec<&str> = magika::MODEL_LABELS
        .iter()
        .map(|l| l.info().label)
        .collect();
    if labels.len() != LABELS {
        println!(
            "注意：官方模型现在有 {} 种类型，sk-identify 写的是 {LABELS}",
            labels.len()
        );
    }
    std::fs::write(data.join("labels.txt"), labels.join(" ") + "\n")?;
    let mut inputs = Vec::new();
    files(&data.join("in"), &mut inputs, usize::MAX);
    let (mut session, mut out) = (official(false)?, Vec::new());
    for p in &inputs {
        let t = session.identify_file(p)?;
        let s = scores(&t).ok_or_else(|| format!("{}: no scores", p.display()))?;
        out.push(1);
        out.extend(s.iter().flat_map(|v| v.to_le_bytes()));
    }
    std::fs::write(data.join("official.bin"), out)?;
    println!(
        "写好了 {} 种类型的名字，{} 个样本的分数",
        labels.len(),
        inputs.len()
    );
    Ok(())
}

fn main() -> Result<(), Error> {
    let (mut folder, mut limit, mut tsv) = (None, usize::MAX, None);
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--make-tests" => return make_tests(),
            "--limit" => limit = args.next().ok_or("--limit N")?.parse()?,
            "--tsv" => tsv = Some(PathBuf::from(args.next().ok_or("--tsv FILE")?)),
            _ => folder = Some(PathBuf::from(a)),
        }
    }
    let folder =
        folder.ok_or("usage: identify-compare <folder> [--limit N] [--tsv FILE] | --make-tests")?;
    if !compare(&folder, limit, tsv.as_deref())? {
        std::process::exit(1);
    }
    Ok(())
}
