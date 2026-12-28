//! Packs made here, honest ones and the kinds that are made to do harm
//! (docs/plugins-security-review.md, D-08), and one that git itself made.

use std::io::Write as _;

use super::pack::{Kind, Objects, id_of};
use super::repository::{Moved, Repository};
use super::*;
use crate::plugins::package::Files;

/// A pack being written.
#[derive(Default)]
struct Maker {
    body: Vec<u8>,
    count: u32,
    /// where each entry starts, from the pack's beginning
    at: Vec<usize>,
}

fn zlib(data: &[u8]) -> Vec<u8> {
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::best());
    z.write_all(data).unwrap();
    z.finish().unwrap()
}

fn varint(mut n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let more = n > 127;
        out.push((n & 127) as u8 | u8::from(more) << 7);
        n >>= 7;
        if !more {
            return out;
        }
    }
}

impl Maker {
    /// An entry that says it is `len` long.
    fn entry(&mut self, kind: u8, base: &[u8], len: usize, data: &[u8]) {
        self.at.push(12 + self.body.len());
        self.count += 1;
        let rest = len >> 4;
        self.body
            .push((len & 15) as u8 | kind << 4 | u8::from(rest > 0) << 7);
        if rest > 0 {
            self.body.extend(varint(rest));
        }
        self.body.extend(base);
        self.body.extend(zlib(data));
    }

    fn put(&mut self, kind: Kind, data: &[u8]) -> Oid {
        let n = match kind {
            Kind::Commit => 1,
            Kind::Tree => 2,
            Kind::Blob => 3,
            Kind::Tag => 4,
        };
        self.entry(n, b"", data.len(), data);
        id_of(kind, data).unwrap()
    }

    fn tree(&mut self, entries: &[(&str, &[u8], Oid)]) -> Oid {
        self.put(Kind::Tree, &tree(entries))
    }

    fn commit(&mut self, tree: Oid) -> Oid {
        self.put(
            Kind::Commit,
            format!("tree {tree}\nauthor a <a@b> 0 +0000\n\nx\n").as_bytes(),
        )
    }

    /// A delta on the entry `back` entries before this one.
    fn delta(&mut self, back: usize, delta: &[u8]) {
        let from = 12 + self.body.len();
        let mut n = from - self.at[self.at.len() - back];
        let mut bytes = vec![(n & 127) as u8];
        n >>= 7;
        while n > 0 {
            n -= 1;
            bytes.push((n & 127) as u8 | 128);
            n >>= 7;
        }
        bytes.reverse();
        self.entry(6, &bytes, delta.len(), delta);
    }

    fn done(&self) -> Vec<u8> {
        self.with_count(self.count)
    }

    fn with_count(&self, count: u32) -> Vec<u8> {
        let mut out = b"PACK\0\0\0\x02".to_vec();
        out.extend(count.to_be_bytes());
        out.extend(&self.body);
        let sum = pack::hash(&[&out]).unwrap();
        out.extend(sum.0);
        out
    }

    fn read(&self) -> Result<Objects, Error> {
        pack::read(&self.done())
    }
}

fn tree(entries: &[(&str, &[u8], Oid)]) -> Vec<u8> {
    let mut out = Vec::new();
    for (mode, name, id) in entries {
        out.extend(mode.as_bytes());
        out.push(b' ');
        out.extend(*name);
        out.push(0);
        out.extend(id.0);
    }
    out
}

const FILE: &str = "100644";
const DIR: &str = "40000";

fn code<T>(r: Result<T, Error>) -> &'static str {
    r.err().map_or("ok", |e| e.code)
}

/// What the commit `f` makes has in `folder`.
fn files_of(folder: &str, f: impl FnOnce(&mut Maker) -> Oid) -> Result<Files, Error> {
    let mut m = Maker::default();
    let top = f(&mut m);
    let c = m.commit(top);
    super::tree::files(&m.read()?, c, folder)
}

#[test]
fn a_repository_as_it_should_be() {
    let f = |m: &mut Maker| {
        let toml = m.put(Kind::Blob, b"manifest = 1");
        let js = m.put(Kind::Blob, b"let a;");
        let web = m.tree(&[(FILE, b"a.js", js), ("100755", b"run", js)]);
        let hub = m.tree(&[("120000", b"x", js)]);
        let plugin = m.tree(&[
            (FILE, b".gitignore", js),
            (FILE, b"plugin.toml", toml),
            (DIR, b"web", web),
        ]);
        let plugins = m.tree(&[(DIR, b"ai", plugin)]);
        // what isn't in the plugin's folder is not looked at
        m.tree(&[
            (DIR, b".github", hub),
            (FILE, b"\xff", js),
            (DIR, b"plugins", plugins),
        ])
    };
    let all = files_of("plugins/ai", f).unwrap();
    assert_eq!(
        all.paths().collect::<Vec<_>>(),
        ["plugin.toml", "web/a.js", "web/run"]
    );
    assert_eq!(all.text("web/a.js"), Some("let a;"));
    assert_eq!(code(files_of("plugins/other", f)), "no-folder");
    assert_eq!(code(files_of("plugins/ai/plugin.toml", f)), "garbled");
    assert_eq!(code(files_of("", f)), "path");
}

#[test]
fn deltas() {
    let mut m = Maker::default();
    let base = m.put(Kind::Blob, b"hello world, hello all");
    // "hello " from the base, then "you" of its own
    let mut d = varint(22);
    d.extend(varint(9));
    d.extend([0x90, 6, 3]);
    d.extend(b"you");
    m.delta(1, &d);
    // on that one, by its id, and in the pack before it
    let mut e = varint(9);
    e.extend(varint(3));
    e.extend([0x91, 6, 3]);
    let you = id_of(Kind::Blob, b"hello you").unwrap();
    m.entry(7, &you.0, e.len(), &e);
    let all = m.read().unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(
        all.get(base, Kind::Blob).unwrap(),
        b"hello world, hello all"
    );
    assert_eq!(all.get(you, Kind::Blob).unwrap(), b"hello you");
    let last = id_of(Kind::Blob, b"you").unwrap();
    assert_eq!(all.get(last, Kind::Blob).unwrap(), b"you");
    assert_eq!(code(all.get(last, Kind::Tree)), "garbled");

    // out of the base, more or less than it says, another base
    for bad in [
        [varint(22), varint(9), vec![0x91, 20, 9]].concat(),
        [varint(22), varint(9), vec![0x90, 6]].concat(),
        [varint(22), varint(3), vec![0x90, 6]].concat(),
        [varint(21), varint(6), vec![0x90, 6]].concat(),
        [varint(22), varint(1), vec![0]].concat(),
        [varint(22), varint(9), vec![9, b'x']].concat(),
        vec![0xff; 12],
    ] {
        let mut m = Maker::default();
        m.put(Kind::Blob, b"hello world, hello all");
        m.delta(1, &bad);
        assert_eq!(code(m.read()), "garbled", "{bad:?}");
    }
    // a base that isn't there; two that wait for each other
    let mut m = Maker::default();
    m.entry(7, &you.0, d.len(), &d);
    assert_eq!(code(m.read()), "missing");
}

/// Every delta makes the longest thing there may be: a few KB for hundreds of MB.
#[test]
fn deltas_that_unfold() {
    let mut m = Maker::default();
    m.put(Kind::Blob, &[0; 0x10000]);
    let mut d = [varint(0x10000), varint(40 << 20)].concat();
    d.extend([0x80].repeat(640));
    for _ in 0..8 {
        m.delta(m.at.len(), &d);
    }
    assert!(m.done().len() < 2000);
    assert_eq!(code(m.read()), "too-big");

    // and a chain too long to follow
    let mut m = Maker::default();
    m.put(Kind::Blob, b"0123");
    for n in 0..300usize {
        let mut d = [varint(4 + n), varint(5 + n)].concat();
        d.extend([0xb0, (4 + n) as u8, ((4 + n) >> 8) as u8, 1, b'x']);
        m.delta(1, &d);
    }
    assert_eq!(code(m.read()), "too-big");
}

/// The security review's repositories: files, folders, zeros, names (git_probes.py).
#[test]
fn bombs() {
    // ten names for the same subtree, ten times over: 10^10 files in under 1 KB
    let nested = |m: &mut Maker, mut t: Oid| {
        for _ in 0..10 {
            let names: Vec<String> = (0..10).map(|i| format!("d{i}")).collect();
            let e: Vec<_> = names.iter().map(|n| (DIR, n.as_bytes(), t)).collect();
            t = m.tree(&e);
        }
        t
    };
    for empty in [false, true] {
        let t = std::time::Instant::now();
        let r = files_of("", |m| {
            let x = m.put(Kind::Blob, b"x");
            let leaf = if empty {
                m.tree(&[])
            } else {
                m.tree(&[(FILE, b"f", x)])
            };
            nested(m, leaf)
        });
        assert_eq!(code(r), if empty { "too-big" } else { "too-many" });
        assert!(t.elapsed().as_secs() < 5);
    }

    // zeros: what it says, and more than it says
    let mut m = Maker::default();
    m.put(Kind::Blob, &vec![0; 60 << 20]);
    assert_eq!(code(m.read()), "too-big");
    let mut m = Maker::default();
    m.entry(3, b"", 10, &vec![0; 60 << 20]);
    assert_eq!(code(m.read()), "garbled");
    let mut m = Maker::default();
    m.entry(3, b"", 100, b"short");
    assert_eq!(code(m.read()), "garbled");
    // nobody asks for these, and they count
    let mut m = Maker::default();
    for n in 0..5u8 {
        m.put(Kind::Blob, &vec![n; 45 << 20]);
    }
    assert_eq!(code(m.read()), "too-big");
    // so many that there can't be
    assert_eq!(
        code(pack::read(&Maker::default().with_count(u32::MAX))),
        "too-big"
    );
    assert_eq!(code(pack::read(&Maker::default().with_count(3))), "garbled");

    for name in [
        &b"..\\..\\evil.js"[..],
        b"a\\b.js",
        b"plugin.toml:hidden",
        b"plugin.toml.",
        b"plugin.toml ",
        b"CON.js",
        b"x\x1b[2Jy.js",
        "evil\u{202e}sj.txt".as_bytes(),
        b"\xff\xfe.js",
        b"..",
        b".",
        b"a/b",
        b"",
    ] {
        let r = files_of("", |m| {
            let x = m.put(Kind::Blob, b"x");
            m.tree(&[(FILE, name, x)])
        });
        assert_eq!(code(r), "path", "{:?}", String::from_utf8_lossy(name));
        let r = files_of("", |m| {
            let x = m.put(Kind::Blob, b"x");
            let t = m.tree(&[(FILE, b"a", x)]);
            m.tree(&[(DIR, name, t)])
        });
        assert_eq!(code(r), "path", "{:?}", String::from_utf8_lossy(name));
    }
}

#[test]
fn what_is_no_plugins() {
    let one = |mode: &'static str, name: &'static [u8]| {
        code(files_of("", move |m| {
            let x = m.put(Kind::Blob, b"x");
            m.tree(&[(mode, name, x)])
        }))
    };
    assert_eq!(one(FILE, b"a"), "ok");
    assert_eq!(one("120000", b"a"), "link");
    assert_eq!(one("160000", b"a"), "submodule");
    assert_eq!(one("100000", b"a"), "garbled");
    // a blob where a folder should be
    assert_eq!(one(DIR, b"a"), "garbled");
    // whatever a name is, a message has only so much of it (8-01)
    for (mode, name) in [
        (FILE, vec![b'a'; 1 << 20]),
        ("120000", vec![b'a'; 1 << 20]),
        ("160000", vec![0xff; 1 << 20]),
        (FILE, vec![0x1b; 1 << 20]),
    ] {
        let r = files_of("", |m| {
            let x = m.put(Kind::Blob, b"x");
            m.tree(&[(mode, &name, x)])
        });
        let e = r.unwrap_err();
        assert!(
            e.message.chars().count() < 1200 && !e.message.contains('\u{1b}'),
            "{}",
            e.message.len()
        );
    }
    // the same name twice, as files, as folders, as both, in another case
    for (a, b) in [("a", "a"), ("a", "A")] {
        for (m1, m2) in [(FILE, FILE), (DIR, DIR), (FILE, DIR), (DIR, FILE)] {
            let r = files_of("", |m| {
                let x = m.put(Kind::Blob, b"x");
                let t = m.tree(&[(FILE, b"f", x)]);
                let of = |mode| if mode == DIR { t } else { x };
                m.tree(&[(m1, a.as_bytes(), of(m1)), (m2, b.as_bytes(), of(m2))])
            });
            assert_eq!(code(r), "case", "{m1} {a}, {m2} {b}");
        }
    }
    let r = files_of("", |m| {
        let x = m.put(
            Kind::Blob,
            b"version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n",
        );
        m.tree(&[(FILE, b"big.js", x)])
    });
    assert_eq!(code(r), "lfs");
}

/// Whoever is in the middle can leave something out or change it, and then it fails.
#[test]
fn nothing_can_be_left_out_or_changed() {
    let whole = |swap: usize| {
        let mut m = Maker::default();
        let blob = id_of(Kind::Blob, b"let a;").unwrap();
        let t = tree(&[(FILE, b"a.js", blob)]);
        let tree_id = id_of(Kind::Tree, &t).unwrap();
        let c = format!("tree {tree_id}\n\nx");
        let commit = id_of(Kind::Commit, c.as_bytes()).unwrap();
        m.put(Kind::Blob, if swap == 1 { b"evil()" } else { b"let a;" });
        m.put(Kind::Tree, if swap == 2 { b"" } else { &t });
        m.put(
            Kind::Commit,
            if swap == 3 { b"tree 0" } else { c.as_bytes() },
        );
        super::tree::files(&m.read().unwrap(), commit, "")
    };
    assert_eq!(code(whole(0)), "ok");
    for n in 1..4 {
        assert_eq!(code(whole(n)), "missing", "{n}");
    }
    let mut m = Maker::default();
    m.put(Kind::Blob, b"x");
    let good = m.done();
    for at in 0..good.len() {
        let mut bad = good.clone();
        bad[at] ^= 1;
        assert!(pack::read(&bad).is_err(), "{at}");
        assert!(pack::read(&good[..at]).is_err(), "{at}");
    }
    // the known way to two contents with one id (sha-mbles.github.io, message 1)
    let made = include_bytes!("testdata/sha-mbles-1.bin");
    assert_eq!(code(pack::hash(&[made])), "collision");
}

fn line(text: &str) -> String {
    format!("{:04x}{text}\n", text.len() + 5)
}

#[test]
fn the_protocol() {
    let advert = |lines: &[&str]| {
        let mut s = line("# service=git-upload-pack") + "0000";
        s.extend(lines.iter().map(|l| line(l)));
        code(wire::read_advert((s + "0000").as_bytes()))
    };
    let fetch = "fetch=shallow wait-for-done filter";
    assert_eq!(
        advert(&[
            "version 2",
            "agent=git/2",
            "ls-refs=unborn",
            fetch,
            "object-format=sha1"
        ]),
        "ok"
    );
    assert_eq!(advert(&["version 2", "ls-refs", "fetch=shallow"]), "ok");
    assert_eq!(advert(&["version 2", "ls-refs", "fetch"]), "unsupported");
    assert_eq!(
        advert(&["version 2", "ls-refs", fetch, "object-format=sha256"]),
        "unsupported"
    );
    // the older protocol: the refs at once
    let old = format!("{} HEAD\0multi_ack", "1".repeat(40));
    assert_eq!(advert(&[&old]), "unsupported");
    assert_eq!(code(wire::read_advert(b"")), "garbled");
    assert_eq!(code(wire::read_advert(b"<!doctype html>")), "garbled");
    assert_eq!(
        String::from_utf8(wire::refs_request()).unwrap(),
        "0014command=ls-refs\n0017object-format=sha1\n00010009peel\n000csymrefs\n0014ref-prefix HEAD\n001aref-prefix refs/tags/\n0000"
    );

    let (a, b, c) = ("a".repeat(40), "b".repeat(40), "c".repeat(40));
    let refs = [
        line(&format!("{a} HEAD symref-target:refs/heads/main")),
        line(&format!("{b} refs/tags/v1.0.0")),
        line(&format!("{c} refs/tags/v1.1.0 peeled:{a}")),
        "0000".to_owned(),
    ]
    .concat();
    let refs = wire::read_refs(refs.as_bytes()).unwrap();
    let id = |s: &str| Oid::parse(s.as_bytes()).unwrap();
    assert_eq!(refs.head, Some(("main".into(), id(&a))));
    assert_eq!(
        refs.tags,
        [("v1.0.0".into(), id(&b)), ("v1.1.0".into(), id(&a))]
    );
    for bad in [
        line("nothing"),
        line(&format!("{} refs/tags/a", "A".repeat(40))),
        "fff0short".into(),
        "0003".into(),
        "zzzz".into(),
    ] {
        assert_eq!(code(wire::read_refs(bad.as_bytes())), "garbled", "{bad}");
    }
    let e = wire::read_refs(line("ERR go\u{202e} away\u{1b}[2J").as_bytes()).unwrap_err();
    assert_eq!(e.code, "refused");
    assert!(
        !e.message.contains(['\u{1b}', '\u{202e}']),
        "{:?}",
        e.message
    );
    let many = line(&format!("{a} refs/tags/x")).repeat(10_001);
    assert_eq!(code(wire::read_refs(many.as_bytes())), "too-big");

    let band =
        |n: u8, data: &[u8]| [format!("{:04x}", data.len() + 5).as_bytes(), &[n], data].concat();
    let head = [
        line("shallow-info"),
        line(&format!("shallow {a}")),
        "0001".into(),
        line("packfile"),
    ]
    .concat();
    let answer =
        |parts: &[Vec<u8>]| wire::read_fetch(&[head.as_bytes(), &parts.concat(), b"0000"].concat());
    let good = answer(&[band(1, b"PA"), band(2, b"50%"), band(1, b"CK")]);
    assert_eq!(good.unwrap(), b"PACK");
    assert_eq!(code(answer(&[band(1, b"PA"), band(3, b"no")])), "refused");
    assert_eq!(code(answer(&[band(9, b"PA")])), "garbled");
    assert_eq!(code(answer(&[])), "garbled");
}

#[test]
fn addresses() {
    let parse = |t: &str| Repository::parse(t, false);
    let owner = |t: &str| parse(t).unwrap().owner();
    for same in [
        "https://github.com/Lenny/Tools",
        "https://GitHub.com/lenny/tools.git",
        " https://github.com/lenny/tools/ ",
        "https://github.com:443/lenny/tools.git/",
        "https://github.com/lenny/tools#",
    ] {
        assert_eq!(
            owner(same),
            "repository https://github.com/lenny/tools#",
            "{same}"
        );
    }
    assert_ne!(
        owner("https://git.example.com/A/b"),
        owner("https://git.example.com/a/b")
    );
    assert_ne!(
        owner("https://github.com/a/b#x"),
        owner("https://github.com/a/b")
    );
    assert_eq!(
        owner("https://github.com/a/b#/x/y/"),
        "repository https://github.com/a/b#x/y"
    );
    for bad in [
        "http://github.com/a/b",
        "git@github.com:a/b.git",
        "ssh://git@github.com/a/b",
        "file:///C:/repo",
        "https://me:secret@github.com/a/b",
        "https://github.com",
        "https://github.com/a/b?x=1",
        "https://github.com/a/b#../x",
        "https://github.com/a/b#x//y",
        "https://github.com/a/b#x\\y",
        "https://github.com/a/to%6fls",
        "https://github.com/a/b;x",
        "https://github.com/a/工具",
        "http://127.0.0.1:1/a/b",
        "",
    ] {
        assert!(parse(bad).is_err(), "{bad}");
    }
    assert!(Repository::parse("http://127.0.0.1:1/a/b", true).is_ok());
    assert!(Repository::parse("http://10.0.0.1/a/b", true).is_err());

    let r = parse("https://gitlab.com/a/b").unwrap();
    let to = |l: &str| r.moved_to(l, "/info/refs");
    for same in [
        "https://gitlab.com/a/b.git/info/refs?service=git-upload-pack",
        "/a/b.git/info/refs?service=git-upload-pack",
        "https://gitlab.com/A/B/info/refs",
    ] {
        assert!(matches!(to(same), Moved::Same(_)), "{same}: {:?}", to(same));
    }
    assert_eq!(
        to("https://gitlab.com/a/c.git/info/refs"),
        Moved::Renamed("https://gitlab.com/a/c".into())
    );
    for other in [
        "https://evil.example.com/a/b.git/info/refs",
        "https://gitlab.com:8443/a/b/info/refs",
        "//evil.example.com/a/b/info/refs",
        "http://gitlab.com/a/b/info/refs",
        "https://gitlab.com/login",
        "",
    ] {
        assert!(
            matches!(to(other), Moved::Elsewhere(_)),
            "{other}: {:?}",
            to(other)
        );
    }
}

/// A pack git itself makes (deltas and all), when there is a git here.
#[test]
fn a_pack_from_git_itself() {
    let tmp = tempfile::tempdir().unwrap();
    let git = |args: &[&str]| {
        let mut c = std::process::Command::new("git");
        c.args([
            "-c",
            "user.name=a",
            "-c",
            "user.email=a@b",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.hooksPath=nothing",
        ]);
        c.args(args)
            .current_dir(tmp.path())
            .env("GIT_CONFIG_GLOBAL", "nothing")
            .env("GIT_CONFIG_NOSYSTEM", "1");
        c.output().ok().filter(|o| o.status.success())
    };
    if git(&["init", "-q"]).is_none() {
        return eprintln!("no git here");
    }
    let mut text = String::new();
    let mut last = Oid([0; 20]);
    for n in 0..30 {
        text += &format!("line {n} of a file that only grows\n").repeat(40);
        std::fs::create_dir_all(tmp.path().join("p/web")).unwrap();
        std::fs::write(tmp.path().join("p/web/a.js"), &text).unwrap();
        std::fs::write(tmp.path().join("p/plugin.toml"), format!("n = {n}")).unwrap();
        git(&["add", "-A"]).unwrap();
        git(&["commit", "-q", "-m", "x"]).unwrap();
        let head = git(&["rev-parse", "HEAD"]).unwrap().stdout;
        last = Oid::parse(head.trim_ascii()).unwrap();
    }
    for deltas in ["--delta-base-offset", "--no-reuse-delta"] {
        let out = git(&[
            "pack-objects",
            "--all",
            "--stdout",
            "-q",
            "--window=50",
            "--depth=50",
            deltas,
        ])
        .unwrap();
        let all = pack::read(&out.stdout).unwrap();
        assert!(all.len() >= 30 * 5, "{}", all.len());
        let f = super::tree::files(&all, last, "p").unwrap();
        assert_eq!(f.paths().collect::<Vec<_>>(), ["plugin.toml", "web/a.js"]);
        assert_eq!(f.text("web/a.js"), Some(text.as_str()));
    }
}

/// Packs and answers changed at random: no panic, nothing past the limits. `SK_FUZZ_SECS` for
/// longer than a moment.
#[test]
fn mangled() {
    let secs: u64 = std::env::var("SK_FUZZ_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(2);
    let mut m = Maker::default();
    let x = m.put(Kind::Blob, &b"hello world, hello all ".repeat(50));
    let mut d = [varint(1150), varint(9), vec![0x90, 6, 3]].concat();
    d.extend(b"you");
    m.delta(1, &d);
    let t = m.tree(&[(FILE, b"plugin.toml", x)]);
    let t = m.tree(&[(DIR, b"a", t), (FILE, b"b", x)]);
    let c = m.commit(t);
    let good = m.done();
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut rnd = move |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n.max(1) as u64) as usize
    };
    let start = std::time::Instant::now();
    let (mut tried, mut read) = (0u64, 0u64);
    while start.elapsed().as_secs() < secs {
        let mut b = good[..good.len() - 20].to_vec();
        for _ in 0..1 + rnd(4) {
            let at = rnd(b.len());
            match rnd(4) {
                0 => b[at] = [0, 1, 0x7f, 0x80, 0xff][rnd(5)],
                1 => b[at] ^= 1 << rnd(8),
                2 => drop(b.drain(at..(at + rnd(30)).min(b.len()))),
                _ => {
                    let part = b[at..(at + rnd(30)).min(b.len())].to_vec();
                    let to = rnd(b.len());
                    b.splice(to..to, part);
                }
            }
            if b.is_empty() {
                b.push(0);
            }
        }
        // the sum put right again: else nothing behind it is ever tried
        let sum = pack::hash(&[&b]).unwrap();
        b.extend(sum.0);
        tried += 1;
        if let Ok(all) = pack::read(&b) {
            read += 1;
            let _ = super::tree::files(&all, c, "");
        }
        let _ = (
            wire::read_refs(&b),
            wire::read_fetch(&b),
            wire::read_advert(&b),
        );
    }
    eprintln!("{tried} tried, {read} read");
    assert!(tried > 100);
}
