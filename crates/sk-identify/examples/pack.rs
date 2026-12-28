//! Makes the samples of `tests/details.rs` from real files: of each only the bytes its answer
//! depends on, everything else becomes zero.
//! `cargo run --release -p sk-identify --example pack -- <list of files> <folder for real.bin and real.txt>`

use std::fmt::Write as _;
use std::path::Path;

use sk_identify::details::Details;
use sk_identify::model::LABELS;
use sk_identify::source::{PAGE, Source};
use sk_identify::{Guess, SAMPLE, Sample, look};

fn answer(bytes: &[u8], ext: &str, pages: &mut Vec<u64>) -> (Guess, Details) {
    let sample = Sample::of(bytes);
    let mut fetch = |at: u64, n: usize| {
        pages.push(at);
        bytes[at as usize..].iter().take(n).copied().collect()
    };
    look(&mut Source::new(&sample, &mut fetch), ext, |_| {
        [0.0; LABELS]
    })
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (mut out, mut told) = (Vec::new(), String::new());
    for path in std::fs::read_to_string(&args[1]).expect("the list").lines() {
        let name = path.rsplit(['/', '\\']).next().expect("a name");
        let ext = name.rsplit_once('.').map_or("", |(_, e)| e);
        let mut bytes = std::fs::read(path).expect("the file");
        let mut pages = Vec::new();
        let right = answer(&bytes, ext, &mut pages);
        // what was not looked at
        let size = bytes.len();
        let head = size.min(SAMPLE);
        let mut parts: Vec<(usize, usize)> = pages
            .iter()
            .map(|at| (*at as usize, size.min(*at as usize + PAGE)))
            .chain([(0, head), (size - head, size)])
            .collect();
        parts.sort_unstable();
        let whole = std::mem::replace(&mut bytes, vec![0; size]);
        for (from, to) in &parts {
            bytes[*from..*to].copy_from_slice(&whole[*from..*to]);
        }
        // and what makes no difference, in ever smaller pieces
        for piece in [2048, 512, 128, 32, 8] {
            for (from, to) in &parts {
                for at in (*from..*to).step_by(piece) {
                    let range = at..(*to).min(at + piece);
                    if bytes[range.clone()].iter().all(|b| *b == 0) {
                        continue;
                    }
                    let kept = bytes[range.clone()].to_vec();
                    bytes[range.clone()].fill(0);
                    if answer(&bytes, ext, &mut Vec::new()) != right {
                        bytes[range].copy_from_slice(&kept);
                    }
                }
            }
        }
        // name, size, then the pieces that are left: place, length, bytes
        let mut pieces: Vec<(usize, usize)> = Vec::new();
        for (from, to) in &parts {
            for at in (*from..*to).filter(|i| bytes[*i] != 0) {
                match pieces.last_mut() {
                    Some((_, end)) if at < *end => {} // where two parts overlap
                    Some((_, end)) if at - *end < 8 => *end = at + 1,
                    _ => pieces.push((at, at + 1)),
                }
            }
        }
        out.push(name.len() as u8);
        out.extend(name.bytes());
        out.extend((size as u64).to_le_bytes());
        out.extend((pieces.len() as u16).to_le_bytes());
        for (from, to) in &pieces {
            out.extend((*from as u64).to_le_bytes());
            out.extend(((to - from) as u16).to_le_bytes());
            out.extend(&bytes[*from..*to]);
        }
        let (g, d) = answer(&bytes, ext, &mut Vec::new());
        assert_eq!((&g, &d), (&right.0, &right.1), "{name}");
        writeln!(told, "{name}: {}", g.kind.map_or("?", |k| k.id)).expect("a string");
        for f in &d.facts {
            writeln!(told, "  {} = {:?}", f.key, f.value).expect("a string");
        }
        for t in &d.texts {
            writeln!(told, "  {} \"{}\"", t.key, t.value).expect("a string");
        }
    }
    let to = Path::new(&args[2]);
    std::fs::write(to.join("real.bin"), &out).expect("written");
    std::fs::write(to.join("real.txt"), &told).expect("written");
    println!("{} bytes", out.len());
}
