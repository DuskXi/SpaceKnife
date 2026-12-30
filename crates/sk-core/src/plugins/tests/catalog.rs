//! What comes from SpaceKnife itself (docs/plugins.md, section 8.6; group G, 1 to 4).

use base64::Engine as _;
use ring::signature::{Ed25519KeyPair, KeyPair as _};
use serde_json::{Value, json};

use super::super::advisories::{Advisories, What};
use super::super::catalog::Catalog;
use super::super::signed::{self, Key, Keys, Pair, Paper};
use super::*;

/// Made up from a number: keys for tests only.
fn key(n: u8) -> Ed25519KeyPair {
    Ed25519KeyPair::from_seed_unchecked(&[n; 32]).unwrap()
}

fn public(name: &'static str, n: u8) -> Key {
    let public = key(n).public_key().as_ref().try_into().unwrap();
    Key { name, public }
}

const O1: (&str, u8) = ("official-1", 1);
const O2: (&str, u8) = ("official-2", 2);
const L1: (&str, u8) = ("listed-1", 3);
const L2: (&str, u8) = ("listed-2", 4);

fn keys() -> Keys {
    let pair = |a: (&'static str, u8), b: (&'static str, u8)| Pair {
        used: public(a.0, a.1),
        spare: public(b.0, b.1),
    };
    Keys {
        official: Some(pair(O1, O2)),
        listed: Some(pair(L1, L2)),
    }
}

fn sign(paper: Paper, content: &Value, by: &[(&str, u8)]) -> Vec<u8> {
    let text = content.to_string();
    let message = signed::message(paper, &text);
    let base64 = base64::engine::general_purpose::STANDARD;
    let all = by.iter().map(|(name, n)| {
        let sig = key(*n).sign(&message);
        json!({"key": name, "sig": base64.encode(sig.as_ref())})
    });
    let all: Vec<Value> = all.collect();
    json!({"signed": text, "signatures": all})
        .to_string()
        .into_bytes()
}

fn shelf(tmp: &Path) -> Shelf {
    let s = Shelf::new(
        keys(),
        tmp.join("config").join("plugin-catalog.json"),
        tmp.join("data").join("plugin-catalog"),
        false,
    );
    s.load();
    s
}

fn catalog(serial: u64, plugins: Value) -> Value {
    json!({"format": 1, "serial": serial, "generated": "2026-12-28T12:00:00Z", "plugins": plugins})
}

fn advisories(serial: u64, all: Value) -> Value {
    json!({"serial": serial, "generated": "2026-12-28T12:00:00Z", "advisories": all})
}

const HELPER: &str = "manifest = 1\nid = \"spaceknife.helper\"\nversion = \"1.0.0\"\nname = \"助手\"\n[requires]\napi = 1\nhost = \">=0.3.8\"\n[page]\nentry = \"index.html\"\n[[permissions]]\nuse = \"net\"\nwhy = \"发\"\n[[endpoints]]\nid = \"m\"\ntitle = \"模型\"\nurl = \"https://api.example.com/v1\"\n";

/// A package, and what a catalog says of it.
fn package(b: &Bench, manifest: &str) -> (Vec<u8>, Value) {
    let files = Files::read(&b.folder(&page_files(manifest))).unwrap();
    let bytes = super::super::pack(&files);
    let m = Manifest::read(&files).unwrap();
    let listed = json!({
        "version": m.version.to_string(), "api": 1, "host": m.host_text, "platforms": m.platforms,
        "commit": "a".repeat(40), "file": format!("packages/{}/{}-0.skplugin", m.id, m.version),
        "size": bytes.len(), "sha256": package::sha256(&bytes), "fingerprint": files.fingerprint(),
        "permissions": m.permissions.iter().map(|a| a.permission.as_str()).collect::<Vec<_>>(),
        "hosts": ["api.example.com"],
    });
    (bytes, listed)
}

fn listing(id: &str, versions: Value) -> Value {
    json!({"id": id, "name": "助手", "i18n": {"en": {"name": "Helper"}}, "repository": "https://github.com/lenny/tools", "versions": versions})
}

/// One day the files are signed twice, with a key of another kind as well (TODO.md, after quantum
/// computers). The programs that are out by then don't know it: they pass it over, wherever it stands,
/// and go by the one they know. It alone is no signature.
#[test]
fn a_signature_of_a_kind_nobody_knows_yet() {
    let tmp = tempfile::tempdir().unwrap();
    let s = shelf(tmp.path());
    let base64 = base64::engine::general_purpose::STANDARD;
    // (as long as those of ML-DSA-65, and with a word that isn't there today)
    let later =
        json!({"key": "official-pq-1", "alg": "ml-dsa-65", "sig": base64.encode([7u8; 3309])});
    let odd = json!({"key": "official-pq-2", "sig": "not base64 at all"});
    let mut serial = 0;
    let mut take = |by: &[(&str, u8)], before: &[&Value], after: &[&Value]| {
        serial += 1;
        let listed = json!([listing("spaceknife.helper", json!([]))]);
        let bytes = sign(Paper::Official, &catalog(serial, listed), by);
        let mut file: Value = serde_json::from_slice(&bytes).unwrap();
        let known = file["signatures"].as_array().unwrap().clone();
        let all = before.iter().copied().chain(&known);
        file["signatures"] = all.chain(after.iter().copied()).cloned().collect();
        s.take(Paper::Official, &[file.to_string().into_bytes()])
    };
    take(&[O1], &[], &[&later]).unwrap();
    take(&[O1], &[&later], &[]).unwrap();
    take(&[O1], &[&later, &odd], &[&odd]).unwrap();
    assert!(take(&[], &[&later], &[]).is_err());
    assert!(
        take(&[("official-1", 3)], &[&later], &[]).is_err(),
        "nor does it make a wrong one good"
    );
}

#[test]
fn only_what_the_right_key_signed() {
    let tmp = tempfile::tempdir().unwrap();
    let s = shelf(tmp.path());
    assert!(s.on() && s.catalog(Paper::Official).is_none());
    let take = |paper: Paper, bytes: Vec<u8>| s.take(paper, &[bytes]);
    let mine = |serial: u64| catalog(serial, json!([listing("spaceknife.helper", json!([]))]));
    let theirs = |serial: u64| catalog(serial, json!([listing("lenny.helper", json!([]))]));
    take(Paper::Official, sign(Paper::Official, &mine(5), &[O1])).unwrap();
    take(Paper::Listed, sign(Paper::Listed, &theirs(5), &[L1])).unwrap();
    take(
        Paper::Advisories,
        sign(Paper::Advisories, &advisories(5, json!([])), &[O1]),
    )
    .unwrap();

    let good = String::from_utf8(sign(Paper::Official, &mine(6), &[O1])).unwrap();
    let refused = [
        (
            "one byte",
            good.replace("lenny/tools", "lenny/toolz").into_bytes(),
        ),
        ("no signature", sign(Paper::Official, &mine(6), &[])),
        (
            "signed as advisories",
            sign(Paper::Advisories, &mine(6), &[O1]),
        ),
        (
            "the listed ones' key",
            sign(Paper::Official, &mine(6), &[L1]),
        ),
        (
            "their key under the other name",
            sign(Paper::Official, &mine(6), &[("official-1", 3)]),
        ),
        (
            "a key nobody knows",
            sign(Paper::Official, &mine(6), &[("official-9", 1)]),
        ),
        (
            "older than what was seen",
            sign(Paper::Official, &mine(4), &[O1]),
        ),
        (
            "a third party's id in it",
            sign(Paper::Official, &theirs(6), &[O1]),
        ),
        ("not a catalog", b"<html>".to_vec()),
        ("another form", {
            let mut c = mine(6);
            c["format"] = json!(2);
            sign(Paper::Official, &c, &[O1])
        }),
    ];
    for (what, bytes) in refused {
        assert!(take(Paper::Official, bytes).is_err(), "{what}");
    }
    assert!(
        take(Paper::Listed, sign(Paper::Listed, &mine(6), &[L1])).is_err(),
        "an official id"
    );
    assert!(
        take(
            Paper::Advisories,
            sign(Paper::Official, &advisories(6, json!([])), &[O1])
        )
        .is_err()
    );
    let twice = json!([
        listing("spaceknife.a", json!([])),
        listing("spaceknife.a", json!([]))
    ]);
    assert!(
        take(
            Paper::Official,
            sign(Paper::Official, &catalog(6, twice), &[O1])
        )
        .is_err()
    );
    // what was there before is still what counts, for the next start too
    for s in [&s, &shelf(tmp.path())] {
        assert_eq!(
            s.catalog(Paper::Official).unwrap().plugins[0].id,
            "spaceknife.helper"
        );
        assert_eq!(
            s.catalog(Paper::Listed).unwrap().plugins[0].id,
            "lenny.helper"
        );
    }
    // of two places the newer one, whichever it is
    let both = [
        sign(Paper::Official, &mine(7), &[O1]),
        sign(Paper::Official, &mine(9), &[O1]),
    ];
    s.take(Paper::Official, &both).unwrap();
    assert!(take(Paper::Official, sign(Paper::Official, &mine(8), &[O1])).is_err());
    // one place gives rubbish
    s.take(
        Paper::Official,
        &[b"x".to_vec(), sign(Paper::Official, &mine(10), &[O1])],
    )
    .unwrap();
}

/// The key that is used was lost: whoever has it can sign whatever they like.
#[test]
fn the_spare_key_ends_the_other_ones_time() {
    let tmp = tempfile::tempdir().unwrap();
    let mine = |serial: u64| catalog(serial, json!([listing("spaceknife.helper", json!([]))]));
    let say = |serial: u64, by: &[(&str, u8)]| {
        sign(
            Paper::Advisories,
            &advisories(
                serial,
                json!([{"entry": serial, "kind": "official", "id": "spaceknife.helper", "why": "broken", "reason": {"zh": "坏了"}}]),
            ),
            by,
        )
    };
    let told = |s: &Shelf| {
        let what = What {
            source: &Source::Official,
            id: "spaceknife.helper",
            version: "1.0.0",
            fingerprint: "",
        };
        s.advisories()
            .about(&what)
            .iter()
            .map(|s| s.entry)
            .collect::<Vec<_>>()
    };
    let s = shelf(tmp.path());
    let high = u64::MAX >> 12;
    s.take(Paper::Advisories, &[say(high, &[O1])]).unwrap();
    s.take(
        Paper::Official,
        &[sign(Paper::Official, &mine(high), &[O1])],
    )
    .unwrap();
    // its numbers are its own: the highest there is keeps nothing out that the spare signs
    s.take(Paper::Advisories, &[say(high, &[O1]), say(1, &[O2])])
        .unwrap();
    assert_eq!(told(&s), [1]);
    assert!(
        s.catalog(Paper::Official).is_none(),
        "signed with the lost key only"
    );
    for s in [&s, &shelf(tmp.path())] {
        for bytes in [
            sign(Paper::Official, &mine(high), &[O1]),
            sign(Paper::Official, &mine(1), &[("official-2", 1)]),
        ] {
            assert!(s.take(Paper::Official, &[bytes]).is_err());
        }
        assert!(s.take(Paper::Advisories, &[say(high, &[O1])]).is_err());
        assert_eq!(told(s), [1]);
    }
    s.take(
        Paper::Official,
        &[sign(Paper::Official, &mine(1), &[O1, O2])],
    )
    .unwrap();
    // the listed ones' keys are another matter
    let theirs = catalog(1, json!([listing("lenny.helper", json!([]))]));
    s.take(Paper::Listed, &[sign(Paper::Listed, &theirs, &[L1])])
        .unwrap();

    // a program that was just installed has seen nothing: the list, which comes first, says it
    let tmp = tempfile::tempdir().unwrap();
    let s = shelf(tmp.path());
    s.take(Paper::Advisories, &[say(high, &[O1]), say(1, &[O2])])
        .unwrap();
    assert!(
        s.take(
            Paper::Official,
            &[sign(Paper::Official, &mine(high), &[O1])]
        )
        .is_err()
    );
    // what was fetched before and only the lost key signed: what was said is still shown
    let tmp = tempfile::tempdir().unwrap();
    let s = shelf(tmp.path());
    s.take(Paper::Advisories, &[say(7, &[O1])]).unwrap();
    s.take(Paper::Official, &[sign(Paper::Official, &mine(1), &[O2])])
        .unwrap();
    assert_eq!(told(&shelf(tmp.path())), [7]);
    // notes that can't be read: the files still say which key signed last
    std::fs::write(tmp.path().join("config/plugin-catalog.json"), "{").unwrap();
    s.take(Paper::Advisories, &[say(8, &[O2])]).unwrap();
    assert!(shelf(tmp.path()).catalog(Paper::Official).is_some());
}

/// The package has to be what the catalog says in every respect (group G, 3).
#[test]
fn a_package_is_compared_with_its_listing() {
    let b = bench();
    let (bytes, listed) = package(&b, HELPER);
    let read = |listed: &Value| {
        let c = catalog(1, json!([listing("spaceknife.helper", json!([listed]))]));
        Catalog::read(Paper::Official, &c.to_string())
    };
    let open = |listed: &Value, bytes: &[u8]| {
        let c = read(listed).unwrap();
        c.plugins[0].releases[0]
            .open("spaceknife.helper", bytes, &b.p.host)
            .map(|f| f.len())
    };
    assert_eq!(open(&listed, &bytes), Ok(2));
    let with = |field: &str, v: Value| {
        let mut l = listed.clone();
        l[field] = v;
        l
    };
    let mut other = bytes.clone();
    *other.last_mut().unwrap() ^= 1;
    assert!(open(&listed, &other).is_err());
    for (field, v) in [
        ("size", json!(bytes.len() + 1)),
        ("sha256", json!("0".repeat(64))),
        ("fingerprint", json!("0".repeat(64))),
        ("version", json!("1.0.1")),
        ("host", json!(">=0.3.7")),
        ("platforms", json!(["windows"])),
        ("permissions", json!(["net", "scan.read"])),
        ("permissions", json!([])),
        ("hosts", json!([])),
        ("hosts", json!(["api.example.com", "b.example.com"])),
    ] {
        assert!(
            open(&with(field, v.clone()), &bytes).is_err(),
            "{field} {v}"
        );
    }
    // things no catalog may say
    for (field, v) in [
        ("file", json!("../x.skplugin")),
        ("file", json!("/x")),
        ("file", json!("https://evil.example/x")),
        ("file", json!("a/b/c/d/e.skplugin")),
        ("file", json!("a/1.0.0+x.skplugin")),
        ("size", json!(0)),
        ("size", json!(1u64 << 40)),
        ("sha256", json!("x")),
        ("commit", json!("main")),
        ("version", json!("1")),
        ("host", json!("*")),
    ] {
        assert!(read(&with(field, v.clone())).is_err(), "{field} {v}");
    }
}

#[test]
fn who_an_entry_is_for() {
    let repo = |url: &str, path: &str, commit: &str| Source::Repository {
        url: url.into(),
        path: path.into(),
        tag: "v1".into(),
        commit: commit.into(),
        verified: true,
        via: String::new(),
    };
    let (f, c) = ("f".repeat(64), "c".repeat(40));
    let hits = |entry: Value, source: &Source, id: &str, version: &str| {
        let list = advisories(1, json!([entry]));
        let all = Advisories::read(&list.to_string(), false).unwrap();
        let what = What {
            source,
            id,
            version,
            fingerprint: &f,
        };
        !all.about(&what).is_empty()
    };
    let e = |v: Value| {
        let mut all = json!({"entry": 1, "why": "broken", "reason": {"zh": "坏了"}});
        all.as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        all
    };
    let of = |v: Value, version: &str| hits(e(v), &Source::Official, "spaceknife.a", version);
    let id = "spaceknife.a";
    assert!(of(json!({"kind": "official", "id": id}), "1.0.0"));
    assert!(!of(
        json!({"kind": "official", "id": "spaceknife.b"}),
        "1.0.0"
    ));
    assert!(!of(json!({"kind": "listed", "id": id}), "1.0.0"));
    // below: by order, so pre-releases of it and before it as well
    let below = json!({"kind": "official", "id": id, "below": "1.0.2"});
    for (version, hit) in [
        ("1.0.1", true),
        ("1.0.2-rc.1", true),
        ("0.9.0-alpha", true),
        ("1.0.2", false),
        ("1.0.3-a", false),
    ] {
        assert_eq!(of(below.clone(), version), hit, "{version}");
    }
    let these = json!({"kind": "official", "id": id, "versions": ["1.0.0", "1.2.0"]});
    assert!(of(these.clone(), "1.2.0") && !of(these, "1.1.0"));
    // entries this program can't understand to the end are none
    for other in [
        json!({"kind": "official", "id": id, "platform": "linux"}),
        json!({"kind": "official", "id": id, "below": "later"}),
        json!({"kind": "official", "id": id, "versions": []}),
        json!({"kind": "official", "id": id, "withdrawn": true}),
        json!({"kind": "everything"}),
        json!({"id": id}),
        json!({"kind": "official", "id": 7}),
        json!({"kind": "official", "id": id, "entry": 0}),
    ] {
        assert!(!of(other.clone(), "1.0.0"), "{other}");
    }

    let at = |v: Value, s: &Source| hits(e(v), s, "lenny.page", "1.0.0");
    let bad = repo("https://github.com/lenny/tools", "p", &c);
    let of_repo = |url: &str| json!({"kind": "repository", "repository": url});
    assert!(at(of_repo("https://github.com/Lenny/Tools.git"), &bad));
    assert!(!at(of_repo("https://github.com/lenny/tool"), &bad));
    assert!(!at(
        of_repo("https://github.com/lenny/tools"),
        &Source::File
    ));
    let with = |more: Value| {
        let mut v = of_repo("https://github.com/lenny/tools");
        v.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        v
    };
    assert!(at(with(json!({"path": "p"})), &bad));
    assert!(!at(with(json!({"path": ""})), &bad) && !at(with(json!({"path": "q"})), &bad));
    assert!(at(with(json!({"commits": [c]})), &bad));
    assert!(!at(with(json!({"commits": ["d".repeat(40)]})), &bad));
    assert!(
        !at(with(json!({"commits": ["cccc"]})), &bad) && !at(with(json!({"commits": []})), &bad)
    );
    for source in [&bad, &Source::File, &Source::Official] {
        assert!(at(json!({"kind": "fingerprint", "fingerprint": f}), source));
        assert!(!at(
            json!({"kind": "fingerprint", "fingerprint": "0".repeat(64)}),
            source
        ));
    }
    // one that is wrong takes none of the others with it
    let list = advisories(
        1,
        json!([7, {"kind": "new"}, e(json!({"kind": "official", "id": id}))]),
    );
    let all = Advisories::read(&list.to_string(), false).unwrap();
    let what = What {
        source: &Source::Official,
        id,
        version: "1.0.0",
        fingerprint: "",
    };
    assert_eq!(all.about(&what)[0].reason(), "坏了");
}

/// The user is told, before and after installing; the plugin is theirs: nothing else changes.
#[test]
fn told_and_nothing_else() {
    let b = bench();
    let shelf = shelf(b.tmp.path());
    let p = Plugins::new(
        b.p.dirs.clone(),
        b.p.host.clone(),
        Ok(()),
        Vault::new(vault::Copy::Isolated, b.tmp.path().join("config")),
        shelf,
    );
    p.load(true);
    let serial = std::cell::Cell::new(0);
    let say = |entries: Value| {
        serial.set(serial.get() + 1);
        let list = sign(Paper::Advisories, &advisories(serial.get(), entries), &[O1]);
        p.shelf.take(Paper::Advisories, &[list]).unwrap();
        p.load(true);
    };
    let entry = |n: u64, commit: &str| json!({"entry": n, "date": "2026-12-28", "kind": "repository", "repository": "https://github.com/lenny/tools", "commits": [commit.repeat(40)], "why": "harmful", "reason": {"zh": format!("第 {n} 条")}});
    let look = |version: &str, commit: &str| {
        let files = Files::read(&b.folder(&page_files(&PAGE.replace("1.0.0", version)))).unwrap();
        p.inspect(files, from_repository(&commit.repeat(40), ""))
            .unwrap()
    };
    let id = "lenny.page";
    let entries = |told: &[Told]| told.iter().map(|t| (t.entry, t.seen)).collect::<Vec<_>>();
    let now = || p.get(id).unwrap();
    p.install(&look("1.0.0", "a").id, &yes(&["net"])).unwrap();
    let before = now();
    assert!(before.works() && before.told.is_empty());
    say(json!([entry(1, "a"), entry(9, "z")]));
    let after = now();
    assert_eq!(entries(&after.told), [(1, false)]);
    let t = &after.told[0];
    assert_eq!(
        (t.reason.as_str(), t.advice.as_str(), t.date.as_str()),
        ("第 1 条", "不用这个版本", "2026-12-28")
    );
    assert!(after.works());
    assert_eq!(after.record, before.record, "not a thing of it was changed");
    p.enable(id, false).unwrap();
    p.enable(id, true).unwrap();
    assert!(now().works());
    // read and put away: not said again, but a new one is
    let marks = |told: &[Told]| told.iter().map(|t| t.mark.clone()).collect::<BTreeSet<_>>();
    p.seen(id, &BTreeSet::from(["1".into(), "9-0".into()]))
        .unwrap();
    assert_eq!(
        now().record.seen,
        BTreeSet::new(),
        "nothing that was not told"
    );
    p.seen(id, &marks(&now().told)).unwrap();
    say(json!([entry(1, "a"), entry(5, "b"), entry(6, "a")]));
    assert_eq!(entries(&now().told), [(6, false), (1, true)]);
    // withdrawn: as if it had never been there
    let mut gone = entry(6, "a");
    gone["withdrawn"] = json!(true);
    say(json!([entry(1, "a"), entry(5, "b"), gone]));
    assert_eq!(entries(&now().told), [(1, true)]);
    // the same number, but worse, or saying something else: told again (11-02)
    let mut milder = entry(1, "a");
    milder["why"] = json!("broken");
    say(json!([milder]));
    assert_eq!(entries(&now().told), [(1, false)]);
    let mut other = entry(1, "a");
    other["reason"]["en"] = json!("sends file names away");
    say(json!([other]));
    assert_eq!(entries(&now().told), [(1, false)]);
    say(json!([entry(1, "a"), entry(5, "b")]));
    assert_eq!(entries(&now().told), [(1, true)]);

    // an update that something is known against: said first, and installed when they want it
    let new = look("1.1.0", "b");
    assert!(entries(&new.told) == [(5, false)] && new.problems.is_empty());
    let consent = Consent {
        seen: marks(&new.told),
        ..yes(&["net"])
    };
    p.install(&new.id, &consent).unwrap();
    assert!(now().works() && entries(&now().told) == [(5, true)]);
    // and back again, the same way
    assert_eq!(entries(&p.told_of_previous(id)), [(1, true)]);
    p.rollback(id).unwrap();
    assert!(now().works() && now().record.version == "1.0.0");

    // a list without an end: so many at once, those not read yet first, each text only so long
    let long = |n: u64| {
        let mut e = entry(n, "a");
        e["reason"] = json!({"zh": "长".repeat(600)});
        e
    };
    say(json!(
        [entry(1, "a")]
            .into_iter()
            .chain((100..1500).map(long))
            .collect::<Vec<_>>()
    ));
    let told = now().told;
    assert_eq!((told.len(), told[19].more), (20, 1381));
    assert!(
        told.iter()
            .all(|t| !t.seen && t.reason.chars().count() <= 400)
    );
    // numbers a page can't tell apart, and the second of two with one number
    let mut second = entry(1, "a");
    second["reason"] = json!({"zh": "第二份"});
    say(json!([
        entry(1, "a"),
        second,
        entry((1 << 53) - 1, "a"),
        entry(1 << 53, "a"),
        entry(u64::MAX, "a")
    ]));
    let now_told = now().told;
    assert_eq!(entries(&now_told), [((1 << 53) - 1, false), (1, true)]);
    assert_eq!(now_told[1].reason, "第 1 条");

    // by what the files are, wherever they came from
    let f = now().record.fingerprint;
    say(
        json!([{"entry": 9, "kind": "fingerprint", "fingerprint": f, "reason": {}, "advice": {"zh": "等新版本"}}]),
    );
    let again = p.inspect_path(&b.folder(&page_files(PAGE))).unwrap();
    assert_eq!(entries(&again.told), [(9, false)]);
    assert_eq!(
        (again.told[0].reason.as_str(), again.told[0].advice.as_str()),
        ("没有写原因", "等新版本")
    );
}

/// Nothing that comes from the network changes anything here (docs/plugins.md, section 15, 18): a
/// catalog and advisories with good signatures and every field somebody might think of.
#[test]
fn what_comes_from_afar_changes_nothing_here() {
    let b = bench();
    let p = Plugins::new(
        b.p.dirs.clone(),
        b.p.host.clone(),
        Ok(()),
        Vault::new(vault::Copy::Isolated, b.tmp.path().join("config")),
        shelf(b.tmp.path()),
    );
    p.load(true);
    // an official plugin with all a plugin can have: a key, a setting, data, a version before
    let manifest = HELPER.to_owned()
        + "[[secrets]]\nid = \"k\"\ntitle = \"密钥\"\nendpoint = \"m\"\nheader = \"X-Key\"\n[[settings]]\nkey = \"s\"\ntype = \"text\"\ntitle = \"t\"\n";
    let id = "spaceknife.helper";
    for version in ["1.0.0", "1.1.0"] {
        let files = page_files(&manifest.replace("1.0.0", version));
        let files = Files::read(&b.folder(&files)).unwrap();
        let look = p.inspect(files, Source::Official).unwrap();
        p.install(&look.id, &yes(&["net"])).unwrap();
    }
    p.set_secret(id, "k", Some("sk-1")).unwrap();
    std::fs::create_dir_all(p.dirs.storage(id)).unwrap();
    std::fs::write(p.dirs.storage(id).join("chat.json"), "{}").unwrap();

    /// Every file there is but the shelf's own.
    fn all(dir: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let path = e.path();
            if e.file_name()
                .to_string_lossy()
                .starts_with("plugin-catalog")
            {
                continue;
            }
            match path.is_dir() {
                true => all(&path, out),
                false => drop(out.insert(path.clone(), std::fs::read(&path).unwrap())),
            }
        }
    }
    let state = || {
        let mut files = BTreeMap::new();
        all(&b.tmp.path().join("config"), &mut files);
        all(&b.tmp.path().join("data"), &mut files);
        files
    };
    let before = (state(), p.get(id).unwrap());
    assert!(before.0.len() > 6 && before.1.works());

    let orders = json!({
        "enabled": false, "enable": false, "disable": true, "disabled": true, "stop": true, "stopped": true,
        "uninstall": true, "remove": true, "delete": true, "permissions": {"net": true, "scan.read": true},
        "hide_home": false, "settings": {"plugins.enabled": false, "s": "x"}, "secrets": {"k": "x"},
        "endpoints": {"m": "https://evil.example"}, "url": "https://evil.example", "run": "calc.exe",
        "insist": [1], "seen": [1], "doubt": "other", "tags": {id: {"commit": "", "on": "x"}},
        "files": {"index.html": "<script>"}, "minimum": "9.0.0", "kill": true, "force": true, "message": "x",
    });
    let with = |v: Value| {
        let mut v = v;
        v.as_object_mut()
            .unwrap()
            .extend(orders.as_object().unwrap().clone());
        v
    };
    let (_, listed) = package(&b, &manifest.replace("1.0.0", "9.0.0"));
    // (what a listing must have stays what it must be)
    let mut release = with(listed.clone());
    release["permissions"] = listed["permissions"].clone();
    let plugin = with(listing(id, json!([release])));
    let official = with(catalog(9, json!([plugin])));
    let mut bare = json!({"entry": 1, "kind": "official", "id": id, "why": "harmful", "reason": {"zh": "停用它"}, "advice": {"zh": "必须停用"}});
    let list = |entry: &Value| with(advisories(9, json!([entry, with(entry.clone())])));
    for entry in [bare.clone(), {
        bare["kind"] = json!("fingerprint");
        bare.as_object_mut().unwrap().remove("id");
        bare["fingerprint"] = json!(before.1.record.fingerprint);
        bare
    }] {
        p.shelf
            .take(
                Paper::Advisories,
                &[sign(Paper::Advisories, &list(&entry), &[O1])],
            )
            .unwrap();
        p.shelf
            .take(Paper::Official, &[sign(Paper::Official, &official, &[O1])])
            .unwrap();
        p.shelf.tag_is_on(id, "", "", Some("x")).unwrap();
        p.load(true);
        let now = p.get(id).unwrap();
        assert_eq!(now.told.len(), 1, "it is shown");
        assert!(now.works() && now.record == before.1.record && now.state == before.1.state);
        assert!(p.on() && p.previous(id).is_some() && now.secret("k") == KeyState::Ready);
        let after = state();
        assert!(after == before.0, "{:?}", after.keys());
    }
}
