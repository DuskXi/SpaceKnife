//! What the crate says of the files in a list, one path per line, as tab-separated text:
//! `cargo run --release -p sk-identify --example look -- <list> [<scores of the official crate>]`
//! With `LOOK_BARE` set, as if no file had an extension; with `LOOK_DETAILS`, the details too, and
//! how many pages were read for them.
//! With the second file (one byte and 214 numbers per path, 0 for none) it compares the scores.

use std::cell::OnceCell;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::time::{Duration, Instant};

use sk_identify::source::Source;
use sk_identify::{SAMPLE, Sample, features, identify, look, model::LABELS, model::Model};

fn sample(path: &str) -> std::io::Result<(Vec<u8>, Vec<u8>, u64)> {
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    let n = size.min(SAMPLE as u64) as usize;
    let (mut head, mut tail) = (vec![0; n], vec![0; n]);
    f.read_exact(&mut head)?;
    f.seek(SeekFrom::Start(size - n as u64))?;
    f.read_exact(&mut tail)?;
    Ok((head, tail, size))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let list = std::fs::read_to_string(&args[1]).expect("the list");
    let golden = args.get(2).map(|p| std::fs::read(p).expect("the scores"));
    let mut golden = golden.as_deref();
    let bare = std::env::var_os("LOOK_BARE").is_some();
    let model = OnceCell::new();
    let (mut spent, mut runs) = (Duration::ZERO, 0u32);
    let (mut worst, mut compared, mut other_label, mut missing) = (0f32, 0, 0, 0);
    for path in list.lines() {
        let theirs: Option<Vec<f32>> = golden.as_mut().and_then(|g| {
            let (&has, rest) = g.split_first()?;
            let (scores, rest) = rest.split_at(if has == 1 { 4 * LABELS } else { 0 });
            *g = rest;
            (has == 1).then(|| {
                scores
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|b| f32::from_le_bytes(*b))
                    .collect()
            })
        });
        let Ok((head, tail, size)) = sample(path) else {
            println!("{path}\t-");
            continue;
        };
        let s = Sample {
            head: &head,
            tail: &tail,
            size,
        };
        if golden.is_some() {
            match (theirs, features(&s)) {
                (Some(theirs), Some(x)) => {
                    let ours = model.get_or_init(Model::load).scores(&x);
                    let best = |v: &[f32]| (0..LABELS).max_by(|a, b| v[*a].total_cmp(&v[*b]));
                    compared += 1;
                    other_label += u32::from(best(&ours) != best(&theirs));
                    for (a, b) in ours.iter().zip(&theirs) {
                        worst = worst.max((a - b).abs());
                    }
                }
                (None, None) => {}
                _ => missing += 1,
            }
            continue;
        }
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
        let ext = match name.rfind('.') {
            Some(i) if i > 0 && !bare => name[i + 1..].to_lowercase(),
            _ => String::new(),
        };
        let g = identify(&s, &ext, |x| {
            let model = model.get_or_init(Model::load);
            let at = Instant::now();
            let scores = model.scores(x);
            spent += at.elapsed();
            runs += 1;
            scores
        });
        if std::env::var_os("LOOK_DETAILS").is_some() {
            let mut file = File::open(path).expect("just opened");
            let mut fetch = |at: u64, n: usize| {
                let mut b = Vec::new();
                if file.seek(SeekFrom::Start(at)).is_ok() {
                    let _ = (&mut file).take(n as u64).read_to_end(&mut b);
                }
                b
            };
            let mut source = Source::new(&s, &mut fetch);
            let (g, d) = look(&mut source, &ext, |x| {
                model.get_or_init(Model::load).scores(x)
            });
            let pages = source.read_pages();
            println!("{path}\t{}\t{pages}", g.kind.map_or("?", |k| k.id));
            for f in &d.facts {
                println!("\t{}\t{:?}", f.key, f.value);
            }
            for t in &d.texts {
                println!("\t{}\tText({:?})", t.key, t.value);
            }
            continue;
        }
        println!(
            "{path}\t{ext}\t{}\t{}\t{:?}\t{:.3}\t{:?}",
            g.kind.map_or("?", |k| k.id),
            g.kind.map_or("?", |k| k.class),
            g.basis,
            g.confidence,
            g.extension
        );
    }
    if golden.is_some() {
        println!(
            "compared {compared}, largest difference {worst:.2e}, other best label {other_label}, only one side {missing}"
        );
    } else {
        eprintln!(
            "model runs {runs}, {:.2} ms each",
            spent.as_secs_f64() * 1e3 / f64::from(runs.max(1))
        );
    }
}
