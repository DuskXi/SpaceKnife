use super::super::zip;
use super::*;

fn files(list: &[(&str, &[u8])]) -> Files {
    let mut c = Collector::default();
    for (p, content) in list {
        assert!(c.wants(p).unwrap());
        c.add(p, content.to_vec()).unwrap();
    }
    c.done()
}

fn paths(list: &[&str]) -> Result<Files, PackageError> {
    let mut c = Collector::default();
    for p in list {
        if c.wants(p)? {
            c.add(p, b"x".to_vec())?;
        }
    }
    Ok(c.done())
}

fn code(r: Result<Files, PackageError>) -> &'static str {
    r.err().map_or("ok", |e| e.code)
}

#[test]
fn names() {
    for ok in [
        "plugin.toml",
        "web/a-b_c.min.js",
        "web/icon (1).svg",
        "a/b/c.txt",
        "x@2x.png",
    ] {
        assert_eq!(code(paths(&[ok])), "ok", "{ok}");
    }
    for bad in [
        "",
        "/a",
        "a/",
        "a//b",
        "../a",
        "a/../b",
        "./a",
        "a/.",
        "C:/a",
        "C:a",
        "a\\b",
        "a:stream",
        "a\0b",
        "a\nb",
        "nul",
        "web/CON.js",
        "com1.txt",
        "lpt9",
        "aux.a.b",
        "conin$",
        "a.",
        "a ",
        " a",
        "a /b",
        "é.js",
        "ａ.js",
        "a\u{202e}b",
        "a*b",
        "a?b",
        "a|b",
        "a\"b",
        "a<b",
    ] {
        assert_eq!(code(paths(&[bad])), "path", "{bad:?}");
    }
    assert_eq!(
        code(paths(
            &[&"a/".repeat(12), "x"]
                .concat()
                .split(' ')
                .collect::<Vec<_>>()
        )),
        "path"
    );
    assert_eq!(code(paths(&[&"a".repeat(181)])), "path");
}

#[test]
fn names_the_same_without_case_are_refused() {
    assert_eq!(code(paths(&["web/a.js", "web/A.js"])), "case");
    assert_eq!(code(paths(&["web/a.js", "Web/b.js"])), "case");
    assert_eq!(code(paths(&["a", "a/b"])), "case");
    assert_eq!(code(paths(&["a/b", "A"])), "case");
    assert_eq!(code(paths(&["a/b", "a"])), "case");
    assert_eq!(code(paths(&["a", "a"])), "case");
    assert_eq!(code(paths(&["web/a.js", "web/b.js", "web/c/a.js"])), "ok");
}

#[test]
fn litter_and_git_are_left_out() {
    let f = paths(&[
        "a",
        ".git/config",
        ".github/workflows/x.yml",
        ".gitignore",
        "web/.DS_Store",
        "Thumbs.db",
        "x/desktop.ini",
    ]);
    assert_eq!(f.unwrap().paths().collect::<Vec<_>>(), ["a"]);
}

#[test]
fn limits() {
    let mut c = Collector::default();
    for i in 0..MAX_FILES {
        assert!(c.wants(&format!("f{i}")).unwrap());
        c.add(&format!("f{i}"), Vec::new()).unwrap();
    }
    assert_eq!(c.wants("one-more").unwrap_err().code, "too-many");
    let mut c = Collector::default();
    c.wants("a").unwrap();
    c.add("a", vec![0; MAX_BYTES as usize]).unwrap();
    c.wants("b").unwrap();
    assert_eq!(c.add("b", vec![0]).unwrap_err().code, "too-big");
}

#[test]
fn the_fingerprint_is_of_paths_and_contents() {
    let a = files(&[("a", b"1"), ("b/c", b"2")]);
    assert_eq!(
        a.fingerprint(),
        files(&[("b/c", b"2"), ("a", b"1")]).fingerprint()
    );
    for other in [
        files(&[("a", b"1"), ("b/c", b"3")]),
        files(&[("a", b"1"), ("b/d", b"2")]),
        files(&[("a", b"1")]),
        files(&[("a", b"1"), ("b/c", b"2"), ("d", b"")]),
        files(&[("a", b"2"), ("b/c", b"1")]),
    ] {
        assert_ne!(a.fingerprint(), other.fingerprint());
    }
    let d = differences(&a.digests(), &files(&[("a", b"9"), ("d", b"")]).digests());
    assert_eq!(
        d,
        [('~', "a".into()), ('-', "b/c".into()), ('+', "d".into())]
    );
}

#[test]
fn folders_are_read_and_links_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("p");
    let f = files(&[("plugin.toml", b"x"), ("web/index.html", b"<p>")]);
    f.write(&dir).unwrap();
    std::fs::write(dir.join("Thumbs.db"), "litter").unwrap();
    assert_eq!(Files::read(&dir).unwrap(), f);
    assert!(f.write(&dir).is_err(), "never into a folder that is there");

    let outside = tmp.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("secret.txt"), "s").unwrap();
    #[cfg(windows)]
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(dir.join("link"))
        .arg(&outside)
        .output()
        .is_ok_and(|o| o.status.success());
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&outside, dir.join("link")).is_ok();
    assert!(made);
    assert_eq!(code(Files::read(&dir)), "link");
}

// ------------------------------------------------------------------------------------- archives

/// An entry of a zip made by hand, wrong where a test says so.
#[derive(Clone)]
struct E {
    name: Vec<u8>,
    local_name: Option<Vec<u8>>,
    data: Vec<u8>,
    method: u16,
    local_method: Option<u16>,
    size: Option<u32>,
    crc: Option<u32>,
    flags: u16,
    made_by: u16,
    attributes: u32,
    /// where the directory says it is, instead of where it is
    at: Option<u32>,
}

fn entry(name: &str, data: &[u8]) -> E {
    E {
        name: name.as_bytes().to_vec(),
        local_name: None,
        data: data.to_vec(),
        method: 0,
        local_method: None,
        size: None,
        crc: None,
        flags: 0,
        made_by: 0,
        attributes: 0,
        at: None,
    }
}

fn deflate(data: &[u8]) -> Vec<u8> {
    use std::io::Write as _;
    let mut z = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(9));
    z.write_all(data).unwrap();
    z.finish().unwrap()
}

fn make(entries: &[E]) -> Vec<u8> {
    let (mut out, mut dir) = (Vec::new(), Vec::new());
    for e in entries {
        let at = e.at.unwrap_or(out.len() as u32);
        let mut crc = flate2::Crc::new();
        crc.update(&e.data);
        let head = |name: &[u8], method: u16| {
            let mut h = Vec::new();
            for v in [20u16, e.flags, method, 0, 0x21] {
                h.extend(v.to_le_bytes());
            }
            h.extend(e.crc.unwrap_or(crc.sum()).to_le_bytes());
            h.extend((e.data.len() as u32).to_le_bytes());
            h.extend(e.size.unwrap_or(e.data.len() as u32).to_le_bytes());
            h.extend((name.len() as u16).to_le_bytes());
            h.extend(0u16.to_le_bytes());
            h
        };
        let local = e.local_name.as_ref().unwrap_or(&e.name);
        out.extend(0x0403_4b50u32.to_le_bytes());
        out.extend(head(local, e.local_method.unwrap_or(e.method)));
        out.extend(local);
        out.extend(&e.data);
        dir.extend(0x0201_4b50u32.to_le_bytes());
        dir.extend(e.made_by.to_le_bytes());
        dir.extend(head(&e.name, e.method));
        dir.extend([0u8; 6]);
        dir.extend(e.attributes.to_le_bytes());
        dir.extend(at.to_le_bytes());
        dir.extend(&e.name);
    }
    let at = out.len() as u32;
    out.extend(&dir);
    out.extend(0x0605_4b50u32.to_le_bytes());
    out.extend([0u8; 4]);
    out.extend((entries.len() as u16).to_le_bytes());
    out.extend((entries.len() as u16).to_le_bytes());
    out.extend((dir.len() as u32).to_le_bytes());
    out.extend(at.to_le_bytes());
    out.extend(0u16.to_le_bytes());
    out
}

fn packed(name: &str, content: &[u8]) -> E {
    let mut crc = flate2::Crc::new();
    crc.update(content);
    E {
        method: 8,
        size: Some(content.len() as u32),
        crc: Some(crc.sum()),
        ..entry(name, &deflate(content))
    }
}

#[test]
fn archives_read_back() {
    let f = files(&[
        ("plugin.toml", b"manifest = 1"),
        ("web/index.html", &b"<p>".repeat(1000)),
        ("empty", b""),
    ]);
    let z = zip::write(&f);
    assert_eq!(Files::read_archive(&z).unwrap(), f);
    assert_eq!(z, zip::write(&f), "the same bytes every time");
    // by hand, with a folder of its own, as when a folder is zipped
    let z = make(&[
        entry("my/", b""),
        packed("my/plugin.toml", b"manifest = 1"),
        entry("my/web/a.js", b"1"),
    ]);
    assert_eq!(
        Files::read_archive(&z).unwrap().paths().collect::<Vec<_>>(),
        ["plugin.toml", "web/a.js"]
    );
}

#[test]
fn hostile_archives_are_refused() {
    let good = entry("a", b"hello");
    let one = |e: E| code(Files::read_archive(&make(&[e])));
    assert_eq!(one(good.clone()), "ok");
    // names
    for bad in [
        "../a",
        "/etc/passwd",
        "C:\\a",
        "a\\..\\b",
        "web/nul",
        "a\0.js",
    ] {
        assert_eq!(one(entry(bad, b"x")), "path", "{bad:?}");
    }
    assert_eq!(
        code(Files::read_archive(&make(&[
            good.clone(),
            entry("A", b"x")
        ]))),
        "case"
    );
    assert_eq!(
        code(Files::read_archive(&make(&[good.clone(), good.clone()]))),
        "case"
    );
    assert_eq!(
        one(E {
            name: vec![0xff, 0xfe],
            ..good.clone()
        }),
        "zip"
    );
    // a link (made on a Unix), a device
    let unix = 3 << 8 | 20;
    assert_eq!(
        one(E {
            made_by: unix,
            attributes: 0o120_777 << 16,
            ..good.clone()
        }),
        "link"
    );
    assert_eq!(
        one(E {
            made_by: unix,
            attributes: 0o020_666 << 16,
            ..good.clone()
        }),
        "link"
    );
    assert_eq!(
        one(E {
            made_by: unix,
            attributes: 0o100_644 << 16,
            ..good.clone()
        }),
        "ok"
    );
    // the directory and the entry's own header disagree
    assert_eq!(
        one(E {
            local_name: Some(b"b".to_vec()),
            ..good.clone()
        }),
        "zip"
    );
    assert_eq!(
        one(E {
            local_method: Some(8),
            ..good.clone()
        }),
        "zip"
    );
    // encrypted, another method, zip64
    assert_eq!(
        one(E {
            flags: 1,
            ..good.clone()
        }),
        "zip"
    );
    assert_eq!(
        one(E {
            method: 14,
            ..good.clone()
        }),
        "zip"
    );
    assert_eq!(
        one(E {
            size: Some(u32::MAX),
            ..good.clone()
        }),
        "zip"
    );
    // sizes and sums that don't hold
    assert_eq!(
        one(E {
            size: Some(4),
            ..good.clone()
        }),
        "zip"
    );
    assert_eq!(
        one(E {
            crc: Some(1),
            ..good.clone()
        }),
        "zip"
    );
    // says 10 bytes, inflates to 100 MB
    let bomb = packed("bomb", &vec![0; 100 << 20]);
    assert_eq!(one(bomb.clone()), "too-big");
    assert_eq!(
        one(E {
            size: Some(10),
            ..bomb.clone()
        }),
        "zip"
    );
    // many entries of one body
    let body = packed("e0", &vec![0; 1 << 20]);
    let many: Vec<E> = (0..40)
        .map(|i| E {
            name: format!("e{i}").into_bytes(),
            at: Some(0),
            ..body.clone()
        })
        .collect();
    assert_eq!(code(Files::read_archive(&make(&many))), "zip");
    // more entries than files are allowed
    let crowd: Vec<E> = (0..MAX_FILES + 1)
        .map(|i| entry(&format!("f{i}"), b""))
        .collect();
    assert_eq!(code(Files::read_archive(&make(&crowd))), "too-many");
}

#[test]
fn broken_archives_are_refused_and_never_panic() {
    let whole = make(&[
        packed("plugin.toml", b"manifest = 1"),
        entry("web/a.js", b"let a = 1"),
        entry("b/", b""),
    ]);
    assert!(Files::read_archive(&whole).is_ok());
    for n in 0..whole.len() {
        assert!(Files::read_archive(&whole[..n]).is_err(), "cut at {n}");
    }
    let mut extra = whole.clone();
    extra.extend(b"after the end");
    assert!(Files::read_archive(&extra).is_err());
    let mut before = b"MZ before it".to_vec();
    before.extend(&whole);
    assert!(Files::read_archive(&before).is_err());
    // every byte changed in several ways: refused, or read as something within the limits
    let mut seed = 0x9e37_79b9u32;
    for i in 0..whole.len() {
        for change in [0x00, 0xff, 0x01, 0x80] {
            let mut b = whole.clone();
            b[i] ^= change;
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let j = seed as usize % b.len();
            b[j] = (seed >> 24) as u8;
            if let Ok(f) = Files::read_archive(&b) {
                assert!(f.bytes() <= MAX_BYTES && f.len() <= MAX_FILES);
            }
        }
    }
}
