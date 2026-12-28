//! What the crate says of files made here: each format with its own extension, without one and
//! with a wrong one; contents that are nothing; and bytes meant to break it.

use std::sync::LazyLock;

use sk_identify::model::{INPUT, LABELS, Model};
use sk_identify::{Basis, Guess, Match, Sample, identify, kinds};

static MODEL: LazyLock<Model> = LazyLock::new(Model::load);

fn look(bytes: &[u8], ext: &str) -> Guess {
    identify(&Sample::of(bytes), ext, |x| MODEL.scores(x))
}

/// A generator of numbers, the same ones every time.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }

    fn bytes(&mut self, n: usize) -> Vec<u8> {
        (0..n).map(|_| (self.next() >> 32) as u8).collect()
    }
}

fn noise(n: usize) -> Vec<u8> {
    Rng(7).bytes(n)
}

fn with(start: &[u8]) -> Vec<u8> {
    [start, &noise(20_000)].concat()
}

/// A ZIP file with these entries, stored: what its first entry says, then names only.
fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let (mut out, mut directory) = (Vec::new(), Vec::new());
    for (name, data) in entries {
        let at = out.len() as u32;
        let mut common = vec![0u8; 26];
        common[0] = 20;
        common[14..18].copy_from_slice(&(data.len() as u32).to_le_bytes());
        common[18..22].copy_from_slice(&(data.len() as u32).to_le_bytes());
        common[22..24].copy_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend(b"PK\x03\x04");
        out.extend(&common);
        out.extend(name.as_bytes());
        out.extend(*data);
        directory.extend(b"PK\x01\x02\x14\0");
        directory.extend(&common);
        directory.extend([0; 10]);
        directory.extend(at.to_le_bytes());
        directory.extend(name.as_bytes());
    }
    let (at, n) = (out.len() as u32, entries.len() as u16);
    out.extend(&directory);
    out.extend(b"PK\x05\x06\0\0\0\0");
    out.extend(n.to_le_bytes());
    out.extend(n.to_le_bytes());
    out.extend((directory.len() as u32).to_le_bytes());
    out.extend(at.to_le_bytes());
    out.extend([0, 0]);
    out
}

fn pe(characteristics: u16, subsystem: u16) -> Vec<u8> {
    let mut b = vec![0u8; 1024];
    b[..2].copy_from_slice(b"MZ");
    b[0x3c] = 0x80;
    b[0x80..0x84].copy_from_slice(b"PE\0\0");
    b[0x84..0x86].copy_from_slice(&[0x64, 0x86]);
    b[0x96..0x98].copy_from_slice(&characteristics.to_le_bytes());
    b[0x80 + 92..0x80 + 94].copy_from_slice(&subsystem.to_le_bytes());
    b.extend(noise(9000));
    b
}

fn put(size: usize, parts: &[(usize, &[u8])]) -> Vec<u8> {
    let mut b = vec![0u8; size];
    for (at, what) in parts {
        b[*at..at + what.len()].copy_from_slice(what);
    }
    b
}

/// (type, its extension, contents)
fn formats() -> Vec<(&'static str, &'static str, Vec<u8>)> {
    let big = noise(20_000);
    let ftyp = |brand: &[u8]| [b"\0\0\0\x18ftyp", brand, b"\0\0\0\0mp41isom", &big].concat();
    let ooxml = |part| {
        zip(&[
            ("[Content_Types].xml", b"<x/>"),
            ("_rels/.rels", b"<x/>"),
            (part, b"<x/>"),
        ])
    };
    let mut partition = vec![0u8; 16];
    partition[0] = 0x80;
    partition[4] = 0x83;
    partition[9] = 8;
    partition[13] = 8;
    let frames = [&[0xff, 0xfb, 0x90, 0][..], &[0; 413]].concat().repeat(20);
    let packets: Vec<u8> = (0..60)
        .flat_map(|_| [&[0x47][..], &noise(187)].concat())
        .collect();
    vec![
        (
            "zip",
            "zip",
            zip(&[("a.txt", b"hello"), ("b/c.txt", b"hello")]),
        ),
        ("docx", "docx", ooxml("word/document.xml")),
        ("xlsx", "xlsx", ooxml("xl/workbook.xml")),
        ("pptx", "pptx", ooxml("ppt/presentation.xml")),
        ("nupkg", "nupkg", ooxml("sample.nuspec")),
        ("appx", "msix", ooxml("AppxManifest.xml")),
        (
            "jar",
            "jar",
            zip(&[("META-INF/MANIFEST.MF", b"x"), ("a/B.class", b"x")]),
        ),
        (
            "apk",
            "apk",
            zip(&[("AndroidManifest.xml", b"x"), ("classes.dex", b"x")]),
        ),
        (
            "epub",
            "epub",
            zip(&[("mimetype", b"application/epub+zip"), ("a.xhtml", b"x")]),
        ),
        (
            "ods",
            "ods",
            zip(&[(
                "mimetype",
                b"application/vnd.oasis.opendocument.spreadsheet",
            )]),
        ),
        (
            "pytorch",
            "pt",
            zip(&[("model/data.pkl", b"x"), ("model/data/0", b"x")]),
        ),
        ("npz", "npz", zip(&[("a.npy", b"x"), ("b.npy", b"x")])),
        (
            "wheel",
            "whl",
            zip(&[("p/__init__.py", b"x"), ("p-1.dist-info/WHEEL", b"x")]),
        ),
        ("sevenzip", "7z", with(b"7z\xbc\xaf\x27\x1c\0\x04")),
        ("rar", "rar", with(b"Rar!\x1a\x07\x01\0")),
        ("gzip", "gz", with(b"\x1f\x8b\x08\0\0\0\0\0\0\x03")),
        ("bzip", "bz2", with(b"BZh91AY&SY")),
        ("xz", "xz", with(b"\xfd7zXZ\0\0\x04")),
        ("zstd", "zst", with(&[0x28, 0xb5, 0x2f, 0xfd])),
        (
            "tar",
            "tar",
            put(2048, &[(0, b"a.txt"), (257, b"ustar\x0000")]),
        ),
        ("sqlite", "sqlite", with(b"SQLite format 3\0\x10\0\x01\x01")),
        ("png", "png", with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")),
        ("jpeg", "jpg", with(&[0xff, 0xd8, 0xff, 0xe0, 0, 16])),
        ("webp", "webp", with(b"RIFF\0\0\x01\0WEBPVP8 ")),
        ("wav", "wav", with(b"RIFF\0\0\x01\0WAVEfmt ")),
        ("avi", "avi", with(b"RIFF\0\0\x01\0AVI LIST")),
        ("flac", "flac", with(b"fLaC\0\0\0\x22")),
        ("mp3", "mp3", frames),
        ("mp4", "mp4", ftyp(b"isom")),
        ("m4a", "m4a", ftyp(b"M4A ")),
        ("qt", "mov", ftyp(b"qt  ")),
        ("heif", "heic", ftyp(b"heic")),
        ("raw", "cr3", ftyp(b"crx ")),
        (
            "mkv",
            "mkv",
            with(b"\x1a\x45\xdf\xa3\xa3\x42\x82\x88matroska"),
        ),
        (
            "webm",
            "webm",
            with(b"\x1a\x45\xdf\xa3\x9f\x42\x82\x84webm"),
        ),
        ("mpegts", "ts", packets),
        ("pdf", "pdf", with(b"%PDF-1.7\n")),
        ("gguf", "gguf", with(b"GGUF\x03\0\0\0")),
        (
            "safetensors",
            "safetensors",
            with(b"\x40\0\0\0\0\0\0\0{\"a\":{\"dtype\":\"F16\"}"),
        ),
        ("parquet", "parquet", with(b"PAR1")),
        ("h5", "h5", with(b"\x89HDF\r\n\x1a\n")),
        ("vhdx", "vhdx", put(90_000, &[(0, b"vhdxfile")])),
        (
            "vhd",
            "vhd",
            put(90_512, &[(90_000, b"conectix\0\0\0\x02")]),
        ),
        ("vmdk", "vmdk", put(90_000, &[(0, b"KDMV\x01")])),
        (
            "vdi",
            "vdi",
            put(
                90_000,
                &[(0, b"<<< Oracle VM"), (64, &[0x7f, 0x10, 0xda, 0xbe])],
            ),
        ),
        ("qcow2", "qcow2", put(90_000, &[(0, b"QFI\xfb\0\0\0\x03")])),
        (
            "disk",
            "img",
            put(90_000, &[(446, &partition), (510, &[0x55, 0xaa])]),
        ),
        (
            "filesystem",
            "img",
            put(90_000, &[(1048, &[2]), (1080, &[0x53, 0xef])]),
        ),
        ("pebin", "exe", pe(0x22, 3)),
        ("dll", "dll", pe(0x2022, 2)),
        ("driver", "sys", pe(0x22, 1)),
        (
            "elf",
            "so",
            with(b"\x7fELF\x02\x01\x01\0\0\0\0\0\0\0\0\0\x03\0\x3e\0"),
        ),
        (
            "elfobject",
            "o",
            with(b"\x7fELF\x02\x01\x01\0\0\0\0\0\0\0\0\0\x01\0\x3e\0"),
        ),
        (
            "macho",
            "dylib",
            with(&[0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]),
        ),
        (
            "javabytecode",
            "class",
            with(&[0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 65]),
        ),
        ("ttf", "ttf", with(&[0, 1, 0, 0, 0, 16, 1, 0, 0, 4, 0, 0])),
        ("unity", "bundle", with(b"UnityFS\0\0\0\0\x07")),
        ("gitpack", "pack", with(b"PACK\0\0\0\x02")),
    ]
}

#[test]
fn formats_are_told_whatever_their_name() {
    for (kind, ext, bytes) in formats() {
        for (given, expected) in [(ext, Match::Agrees), ("", Match::NoExtension)] {
            let g = look(&bytes, given);
            assert_eq!(
                g.kind.map(|k| k.id),
                Some(kind),
                "{kind} as .{given}: {g:?}"
            );
            assert_eq!(g.extension, expected, "{kind} as .{given}");
        }
        // under a name every file of which carries another mark
        let wrong = if ext == "jpg" { "png" } else { "jpg" };
        let g = look(&bytes, wrong);
        assert_eq!(g.kind.map(|k| k.id), Some(kind), "{kind} as .{wrong}");
        assert_eq!(g.extension, Match::Differs, "{kind} as .{wrong}");
    }
}

#[test]
fn an_extension_picks_among_what_the_mark_leaves_open() {
    let tiff = with(b"II*\0\x08\0\0\0");
    assert_eq!(look(&tiff, "tif").kind.unwrap().id, "tiff");
    assert_eq!(look(&tiff, "nef").kind.unwrap().id, "raw");
    // a password makes a compound file of a .docx
    let ole = with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    let g = look(&ole, "docx");
    assert_eq!((g.kind.unwrap().class, g.extension), ("doc", Match::Agrees));
}

#[test]
fn noise_is_nothing() {
    let mut rng = Rng(11);
    for n in 0..60 {
        let size = [9, 40, 100, 700, 5000, 60_000][n % 6];
        let g = look(&rng.bytes(size), "");
        assert_eq!(g.kind, None, "{size} bytes, round {n}: {g:?}");
    }
    // a name the contents do not bear out, and one that says nothing either way
    let bytes = rng.bytes(30_000);
    let g = look(&bytes, "jpg");
    assert_eq!((g.kind, g.extension), (None, Match::Differs));
    let g = look(&bytes, "dat");
    assert_eq!((g.kind, g.extension), (None, Match::Unchecked));
    // where the format has no mark, the name is all there is, and little
    let g = look(&bytes, "tga");
    assert_eq!(
        (g.kind.unwrap().id, g.basis),
        ("tga", Some(Basis::Extension))
    );
    assert!(g.confidence < 0.5);
    assert_eq!(g.extension, Match::Unchecked);
    // of two formats that share it, the one these bytes can be
    let g = look(&bytes, "ts");
    assert_eq!(
        (g.kind.unwrap().id, g.extension),
        ("mpegts", Match::Unchecked)
    );
}

#[test]
fn empty_and_blank() {
    let g = look(&[], "");
    assert_eq!((g.kind, g.confidence), (None, 0.0));
    let g = look(&[0; 50_000], "mp4");
    assert_eq!((g.kind.unwrap().id, g.extension), ("blank", Match::Differs));
    assert_eq!(look(&[0; 50_000], "bin").extension, Match::Unchecked);
}

#[test]
fn text() {
    let page = b"<!DOCTYPE html>\n<html><body>Not found</body></html>\n";
    let g = look(page, "zip");
    assert_eq!((g.kind.unwrap().id, g.extension), ("html", Match::Differs));
    let words = "没有扩展名的说明文字，两行。\n第二行。\n".repeat(30);
    let g = look(words.as_bytes(), "");
    assert_eq!(g.kind.unwrap().id, "txt");
    assert_eq!(look(words.as_bytes(), "exe").extension, Match::Differs);
    // a language the model is unsure of goes by its name
    let g = look(b"x = 1\ny = 2\n", "jl");
    assert_eq!((g.kind.unwrap().id, g.extension), ("julia", Match::Agrees));
}

/// Words that begin like a mark, and marks without what belongs to them.
#[test]
fn nearly_a_mark() {
    let words = |start: &str| format!("{start} and then some more words of a note\n").repeat(40);
    for start in [
        "AC1015 is a release",
        "CWS stands for",
        "FWS",
        "SIT! said",
        "OggS",
        "MP+",
        "BMW",
        "PACK the",
        "ORC",
        "GRIB",
    ] {
        let g = look(words(start).as_bytes(), "");
        assert!(g.kind.is_none_or(|k| k.text), "{start}: {g:?}");
    }
    for bytes in [
        &b"\xff\x0a"[..],
        b"\x1f\x9d",
        b"BM",
        b"MZ",
        b"\0\0\x01\0",
        b"PK\x03\x04",
    ] {
        let g = look(&with(bytes), "");
        let odd = g.kind.is_some_and(|k| k.id != "zip");
        assert!(!odd, "{bytes:?}: {g:?}");
    }
    // a library for Android is no app, a manifest alone makes no Java program
    let aar = zip(&[
        ("AndroidManifest.xml", b"x"),
        ("classes.jar", b"x"),
        ("R.txt", b"x"),
    ]);
    assert_eq!(look(&aar, "").kind.unwrap().id, "zip");
    let plain = zip(&[("META-INF/MANIFEST.MF", b"x"), ("notes.txt", b"x")]);
    assert_eq!(look(&plain, "").kind.unwrap().id, "zip");
    assert_eq!(look(&plain, "xpi").kind.unwrap().id, "xpi");
    assert_eq!(look(&zip(&[]), "").kind.unwrap().id, "zip", "an empty one");
    // the short mark of a JPEG XL picture counts with its extension
    let g = look(&with(b"\xff\x0a"), "jxl");
    assert_eq!(
        (g.kind.unwrap().id, g.basis),
        ("jxl", Some(Basis::Signature))
    );
}

/// Any program may write XML or JSON under an extension of its own, or one others use.
#[test]
fn xml_and_json_contradict_little() {
    let xml = "<?xml version=\"1.0\"?>\n<project><item a=\"1\"/></project>\n".repeat(5);
    let json = "{\n  \"a\": [1, 2, 3],\n  \"b\": {\"c\": null}\n}\n";
    for (bytes, id) in [(xml.as_bytes(), "xml"), (json.as_bytes(), "json")] {
        let g = look(bytes, "");
        assert_eq!((g.kind.unwrap().id, g.basis), (id, Some(Basis::Signature)));
        for ext in ["blend1", "ics", "tcl", "cmake"] {
            assert_eq!(
                look(bytes, ext).extension,
                Match::Unchecked,
                "{id} as .{ext}"
            );
        }
        assert_eq!(look(bytes, "zip").extension, Match::Differs);
    }
    let lines = "{\"a\": 1, \"b\": \"x\"}\n".repeat(20);
    assert_eq!(look(lines.as_bytes(), "").kind.unwrap().id, "jsonl");
    let reads = "@read1 lane 3\nACGTACGTACGTNNAC\n+\nIIIIIIIIIIIIIIII\n".repeat(20);
    assert_eq!(look(reads.as_bytes(), "").kind.unwrap().id, "fastq");
}

#[test]
fn the_labels_are_the_models() {
    let labels = include_str!("data/labels.txt");
    // two of its labels stand for "no type"
    let theirs: Vec<&str> = labels.split_whitespace().collect();
    assert_eq!(theirs.len(), LABELS);
    for (i, theirs) in theirs.iter().enumerate() {
        let ours = kinds::KINDS[i].id;
        let same = ours == *theirs
            || matches!(
                (ours, *theirs),
                ("randombytes", "unknown") | ("randomtxt", "txt")
            );
        assert!(same, "{i}: {ours} is not {theirs}");
    }
    let mut ids: Vec<&str> = kinds::KINDS.iter().map(|k| k.id).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), kinds::KINDS.len(), "an id is used twice");
}

/// The scores the official crate (magika 2.0.0-rc.1) gives `data/in`, in the order of the names.
#[test]
fn scores_are_the_official_ones() {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/in");
    let mut files: Vec<_> = std::fs::read_dir(folder)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    files.sort();
    let mut official = &include_bytes!("data/official.bin")[..];
    for f in files {
        assert_eq!(official[0], 1);
        let (theirs, rest) = official[1..].split_at(4 * LABELS);
        official = rest;
        let theirs: Vec<f32> = theirs
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let bytes = std::fs::read(&f).unwrap();
        let ours = MODEL.scores(&sk_identify::features(&Sample::of(&bytes)).unwrap());
        for (i, (a, b)) in ours.iter().zip(&theirs).enumerate() {
            assert!(
                (a - b).abs() < 0.05,
                "{}: label {i}: {a} for {b}",
                f.display()
            );
        }
    }
    assert!(official.is_empty());
}

/// Any bytes get an answer: no panic, a known type, a confidence between 0 and 1.
fn harass(rng: &mut Rng, rounds: usize) {
    let seeds: Vec<Vec<u8>> = formats().into_iter().map(|(_, _, b)| b).collect();
    let extensions = [
        "", "jpg", "docx", "bin", "zip", "ts", "exe", "xyz", "m4a", "ai", "\u{0}", "a b",
    ];
    // mostly without the model, which is slow and takes any input alike
    let mut flat = [1.0 / LABELS as f32; LABELS];
    for n in 0..rounds {
        let mut bytes = match rng.below(4) {
            0 => {
                let n = rng.below(9000);
                rng.bytes(n)
            }
            _ => seeds[rng.below(seeds.len())].clone(),
        };
        // spoil some bytes, most often near the start, where the lengths and offsets are
        for _ in 0..rng.below(12) {
            if !bytes.is_empty() {
                let reach = if rng.below(3) == 0 {
                    bytes.len()
                } else {
                    bytes.len().min(80)
                };
                let at = rng.below(reach);
                bytes[at] = [0, 0xff, 0x7f, 0x80, rng.next() as u8][rng.below(5)];
            }
        }
        if rng.below(3) == 0 {
            bytes.truncate(rng.below(bytes.len() + 1));
        }
        let mut sample = Sample::of(&bytes);
        // a size that does not fit the bytes: the file changed while it was read
        if rng.below(8) == 0 {
            sample.size = rng.next() >> rng.below(64);
        }
        flat[rng.below(LABELS)] = rng.below(1000) as f32 / 1000.0;
        let ext = extensions[rng.below(extensions.len())];
        let real = n % 400 == 0;
        let g = identify(
            &sample,
            ext,
            |x: &[u16; INPUT]| if real { MODEL.scores(x) } else { flat },
        );
        assert!((0.0..=1.0).contains(&g.confidence), "{g:?}");
        assert_eq!(
            g.kind.is_some(),
            g.basis.is_some(),
            "a type that is not in the table: {g:?}"
        );
    }
}

#[test]
fn broken_files() {
    harass(&mut Rng(3), 20_000);
}

/// `cargo test --release -p sk-identify -- --ignored`: a minute of it on every processor.
#[test]
#[ignore = "takes a minute"]
fn broken_files_for_a_minute() {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(60);
    let rounds = std::sync::atomic::AtomicU64::new(0);
    std::thread::scope(|s| {
        for t in 0..std::thread::available_parallelism().map_or(4, |n| n.get().min(8)) as u64 {
            let rounds = &rounds;
            s.spawn(move || {
                let mut rng = Rng(1000 + t);
                while std::time::Instant::now() < end {
                    harass(&mut rng, 2000);
                    rounds.fetch_add(2000, std::sync::atomic::Ordering::Relaxed);
                }
            });
        }
    });
    println!("{} files", rounds.into_inner());
}
