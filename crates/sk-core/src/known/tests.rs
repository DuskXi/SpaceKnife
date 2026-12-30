use std::collections::{BTreeMap, BTreeSet};

use sk_protocol::known::PlaceSure;
use sk_protocol::settings::Language;
use sk_store::testing::{Spec, build_with, d, f, find, listing_of};
use sk_store::{Store, mutate};

use super::find::Places;
use super::rules::{self, Closed, Library, Pattern, Rule, Seg, Sign, Signs, Top};
use super::*;
use std::sync::Arc;

const C: &str = "C:\\";

/// Folders and files by their paths (`a/b/` is a folder).
fn tree(paths: &BTreeSet<String>) -> Spec {
    #[derive(Default)]
    struct Dir(BTreeMap<String, Option<Dir>>);
    fn spec(d: Dir) -> Spec {
        let kids = d.0.into_iter().map(|(n, k)| (n, k.map_or(f(5), spec)));
        Spec::Dir(kids.collect())
    }
    let mut root = Dir::default();
    for p in paths {
        let (dir, file) = match p.strip_suffix('/') {
            Some(p) => (p, None),
            None => p
                .rsplit_once('/')
                .map_or(("", Some(&**p)), |(d, f)| (d, Some(f))),
        };
        let mut at = &mut root;
        for part in dir.split('/').filter(|x| !x.is_empty()) {
            let next = at.0.entry(part.to_owned()).or_insert(None);
            at = next.get_or_insert_default();
        }
        if let Some(file) = file {
            at.0.entry(file.to_owned()).or_insert(None);
        }
    }
    spec(root)
}

fn scan(root: &str, paths: &[&str]) -> Store {
    let all = paths.iter().map(|p| (*p).to_owned()).collect();
    build_with(&tree(&all), root, 1, &[])
}

fn places() -> Places {
    Places::with(rules::builtin())
}

/// `[from-to] id` of what is known of a path, `?` where only the name says so.
fn told(store: &Store, path: &str) -> Vec<String> {
    let nodes = store.read();
    let found = places().now(&nodes);
    let marks = found.marks(&nodes, find(&nodes, path));
    let one = |s: &PathSpan| {
        let sure = s.place.sure == PlaceSure::Known;
        format!(
            "[{}-{}] {}{}",
            s.from,
            s.to,
            s.place.id,
            if sure { "" } else { "?" }
        )
    };
    marks.spans.iter().map(one).collect()
}

// --------------------------------------------------------------------------- every rule

/// A name that a pattern's folder may have.
fn name_for(s: &Seg) -> String {
    let t = String::from_utf8(s.text.to_vec()).unwrap();
    t.replace('*', "some").replace('?', "1")
}

/// (the scan's root, the folders above the pattern's own)
fn ground(p: &Pattern) -> (&'static str, String) {
    match p.top {
        Top::Anywhere => (C, "some/".into()),
        Top::Drive => (C, String::new()),
        Top::Unix => ("/", String::new()),
        Top::Home => (C, "Users/lenny/".into()),
    }
}

fn path_of(p: &Pattern) -> (&'static str, String) {
    let (root, above) = ground(p);
    let own: Vec<String> = p.segs.iter().map(name_for).collect();
    (root, format!("{above}{}", own.join("/")))
}

fn sign_path(at: &str, s: &Sign) -> String {
    let mut dir: Vec<&str> = at.split('/').collect();
    dir.truncate(dir.len() - s.up as usize);
    let own: Vec<String> = s.segs.iter().map(name_for).collect();
    dir.extend(own.iter().map(String::as_str));
    format!("{}{}", dir.join("/"), if s.dir { "/" } else { "" })
}

fn add_signs(at: &str, s: &Signs, to: &mut BTreeSet<String>) {
    match s {
        Signs::All(l) => to.extend(l.iter().filter(|s| !s.not).map(|s| sign_path(at, s))),
        Signs::Same(ends) => to.extend(
            ends.iter()
                .map(|(e, dir)| format!("{at}/one{e}{}", if *dir { "/" } else { "" })),
        ),
        Signs::Place => {}
    }
}

/// What a scan needs for `rule` to be known, for each way it can be: (root, paths, the folder).
fn ways(lib: &Library, rule: &Rule) -> Vec<(&'static str, BTreeSet<String>, String)> {
    let mut out = Vec::new();
    if let Some(w) = rule.within {
        for (root, base, at) in ways(lib, &lib.rules[w as usize]) {
            for p in &rule.patterns {
                let own: Vec<String> = p.segs.iter().map(name_for).collect();
                let own = format!("{at}/{}", own.join("/"));
                let mut all = base.clone();
                all.insert(format!("{own}/"));
                out.push((root, all, own));
            }
        }
        return out;
    }
    let places = rule.patterns.iter().map(|p| (path_of(p), &rule.signs));
    let any = ((C, "some/thing".to_owned()), &rule.holds);
    for ((root, at), signs) in places.chain([any]) {
        for s in signs {
            let mut all = BTreeSet::from([format!("{at}/")]);
            add_signs(&at, s, &mut all);
            out.push((root, all, at.clone()));
        }
    }
    out
}

#[test]
fn every_rule_knows_its_place() {
    let lib = rules::builtin();
    for (r, rule) in lib.rules.iter().enumerate() {
        let ways = ways(&lib, rule);
        assert!(!ways.is_empty(), "{}", rule.id);
        for (root, paths, at) in ways {
            let store = build_with(&tree(&paths), root, 1, &[]);
            let nodes = store.read();
            let found = Places::with(lib.clone()).now(&nodes);
            let id = find(&nodes, &at);
            let hit = found.ending(id).find(|h| h.rule == r as u16);
            let room = found.room(nodes.parent(id) as u32) == Some(r as u16);
            assert!(
                room || hit.is_some_and(|h| h.sure),
                "{}: not known in {at} with {paths:?}",
                rule.id
            );
            // and it says why
            let marks = found.marks(&nodes, id);
            for s in &marks.spans {
                assert!(!s.place.why.is_empty() && !s.place.why[0].is_empty());
            }
        }
    }
}

#[test]
fn a_name_alone_is_not_enough() {
    let lib = rules::builtin();
    for (r, rule) in lib.rules.iter().enumerate() {
        let itself = rule.signs.contains(&Signs::Place);
        if rule.within.is_some() || itself {
            continue;
        }
        for p in &rule.patterns {
            let (root, at) = path_of(p);
            let paths = BTreeSet::from([format!("{at}/readme.txt")]);
            let store = build_with(&tree(&paths), root, 1, &[]);
            let nodes = store.read();
            let found = Places::with(lib.clone()).now(&nodes);
            let hit = found.ending(find(&nodes, &at)).find(|h| h.rule == r as u16);
            assert!(!hit.is_some_and(|h| h.sure), "{} by {at}", rule.id);
            assert_eq!(hit.is_some(), !rule.quiet, "{} by {at}", rule.id);
        }
    }
}

#[test]
fn the_rules_are_in_order() {
    let lib = rules::builtin();
    assert_eq!(lib.rules.len(), 161);
    let table = crate::classes::ClassTable::builtin();
    for r in &lib.rules {
        for class in [&r.takes, &r.rest].into_iter().flatten() {
            assert!(table.index_of(class).is_some(), "{}: {class}", r.id);
        }
        // what is code by where it lies is closed to projects, or lies in one
        if r.project {
            assert!(r.leaf.is_none() && r.closed == Closed::No, "{}", r.id);
        }
        let text = format!("{} {:?}", r.name(), r.many(3));
        for word in ["删", "清理", "安全", "delete", "safe", "clean"] {
            assert!(!text.contains(word), "{}: {text}", r.id);
        }
    }
    let _g = crate::i18n::TEST_LOCK.lock();
    crate::i18n::set_language(Language::En);
    for r in &lib.rules {
        assert!(r.name().is_ascii(), "{}: {}", r.id, r.name());
    }
    crate::i18n::set_language(Language::ZhCn);
}

// --------------------------------------------------------------------------- whole paths

const STEAM: &[&str] = &[
    "Program Files (x86)/Steam/steam.exe",
    "Program Files (x86)/Steam/steamapps/appmanifest_1.acf",
    "Program Files (x86)/Steam/steamapps/common/Foo/Content/a.pak",
    "Program Files (x86)/Steam/steamapps/common/Bar/bar.exe",
];

#[test]
fn a_path_through_a_game_library() {
    let store = scan(C, STEAM);
    let lib = "Program Files (x86)/Steam/steamapps/common";
    assert_eq!(
        told(&store, &format!("{lib}/Foo/Content/a.pak")),
        [
            "[1-1] program-files",
            "[2-4] steam-library",
            "[5-5] steam-game"
        ]
    );
    // no deeper than it goes
    assert_eq!(
        told(&store, "Program Files (x86)/Steam"),
        ["[1-1] program-files", "[2-2] steam"]
    );
    assert_eq!(
        told(&store, "Program Files (x86)/Steam/steamapps"),
        ["[1-1] program-files", "[2-3] steam-apps"]
    );
    let nodes = store.read();
    let marks = places().now(&nodes).marks(&nodes, find(&nodes, lib));
    let s = &marks.spans[1];
    assert_eq!(
        (&*s.place.name, &*s.place.note),
        ("Steam 游戏库", "2 个游戏")
    );
    assert_eq!(s.place.why, ["旁边有名字以 appmanifest_ 开头的 .acf 文件"]);
    assert_eq!(s.within, Some(0));
    let steam = find(&nodes, "Program Files (x86)/Steam");
    assert_eq!(s.place.first, Some(steam));
    assert_eq!(s.place.last, Some(find(&nodes, lib)));
}

/// What speaks for a place is said in words: nobody has to know how rules are written.
#[test]
fn reasons_are_words() {
    let lib = rules::builtin();
    for r in &lib.rules {
        for i in 0..r.signs.len() + r.holds.len() {
            for w in super::why(&lib.rules, r, true, i) {
                let own = w.contains(['*', '?', '{', '}', '%', '!']) || w.contains("..");
                assert!(!own, "{}: {w}", r.id);
                assert!(!w.contains("  ") && !w.contains("有 名"), "{}: {w}", r.id);
            }
        }
    }
    let of = |id: &str| -> Vec<String> {
        let r = &lib.rules[lib.find(id).unwrap() as usize];
        let all = (0..r.signs.len() + r.holds.len()).map(|i| super::why(&lib.rules, r, true, i));
        all.map(|w| w.join("；")).collect()
    };
    assert_eq!(
        of("qq"),
        [
            "里面有 nt_qq 文件夹",
            "里面有 Image 文件夹",
            "里面有 nt_qq 文件夹"
        ]
    );
    assert!(
        of("training-run").contains(&"里面有名字以 run- 开头的文件夹，在 wandb 文件夹里".into())
    );
    assert!(of("unity-game").contains(&"里面有名字一样的 .exe 文件和 _Data 文件夹".into()));
    assert!(of("dotnet-project").contains(&"里面有 .csproj 文件".into()));
}

#[test]
fn a_folder_that_is_only_called_that() {
    let store = scan(C, &["stuff/steamapps/common/a.txt", "stuff/Docker/a.txt"]);
    assert_eq!(
        told(&store, "stuff/steamapps/common"),
        ["[2-3] steam-library?"]
    );
    // elsewhere it isn't even called that
    assert!(told(&store, "stuff/Docker").is_empty());
}

#[test]
fn a_scan_that_starts_inside() {
    let store = scan(
        "D:\\SteamLibrary\\steamapps",
        &["appmanifest_1.acf", "common/Foo/a.pak"],
    );
    assert_eq!(
        told(&store, "common/Foo"),
        ["[1-3] steam-library", "[4-4] steam-game"]
    );
    let home = scan(
        "C:\\Users\\lenny",
        &["AppData/Local/Docker/wsl/a", "NTUSER.DAT"],
    );
    assert_eq!(
        told(&home, "AppData/Local/Docker/wsl"),
        ["[2-2] home", "[3-4] appdata", "[5-5] docker-desktop"]
    );
}

#[test]
fn unix_folders_are_not_looked_for_on_a_drive() {
    let store = scan("D:\\", &["bin/a", "var/lib/x", "Library/book.pdf", "opt/a"]);
    for p in ["bin", "var/lib", "Library", "opt"] {
        assert!(told(&store, p).is_empty(), "{p}");
    }
    let store = scan("/", &["bin/a", "opt/tool/a", "home/lenny/.bashrc"]);
    assert_eq!(told(&store, "bin"), ["[1-1] linux-system"]);
    assert_eq!(told(&store, "opt/tool"), ["[1-1] program-files"]);
    assert_eq!(told(&store, "home/lenny"), ["[2-2] home"]);
}

#[test]
fn projects() {
    let store = scan(
        C,
        &[
            "code/app/Cargo.toml",
            "code/app/target/CACHEDIR.TAG",
            "code/app/target/debug/thing/Cargo.toml",
            "code/app/crates/one/Cargo.toml",
            "code/app/web/package.json",
            "code/app/web/node_modules/.bin/x",
            "code/app/web/node_modules/lib/package.json",
            "code/app/web/node_modules/lib/dist/a.js",
            "code/app/.git/HEAD",
            "code/app/.git/objects/00/x",
            "code/app/.git/refs/x",
            "Program Files/Editor/resources/app/package.json",
            "Program Files/Editor/editor.exe",
            "package.json",
            "Users/lenny/NTUSER.DAT",
            "Users/lenny/package.json",
            "Users/lenny/Downloads/package.json",
        ],
    );
    let is = |p: &str, want: &[&str]| assert_eq!(told(&store, p), want, "{p}");
    is("code/app", &["[2-2] cargo-project"]);
    is("code/app/.git", &["[2-2] cargo-project", "[3-3] git-repo"]);
    is(
        "code/app/target/debug/thing",
        &["[2-2] cargo-project", "[3-3] cargo-target"],
    );
    // one of the same sort in a project says nothing new, one of another does
    is("code/app/crates/one", &["[2-2] cargo-project"]);
    is(
        "code/app/web/node_modules/lib/dist",
        &[
            "[2-2] cargo-project",
            "[3-3] node-project",
            "[4-4] node-modules",
        ],
    );
    is(
        "Program Files/Editor/resources/app",
        &["[1-1] program-files", "[2-2] installed-program"],
    );
    is("Users/lenny", &["[2-2] home"]);
    is("Users/lenny/Downloads", &["[2-2] home"]);
}

/// Found wrong in real scans.
#[test]
fn what_only_seems_to_be_something() {
    let store = scan(
        C,
        &[
            // a home that was copied somewhere, with a stray package.json
            "backup/lenny/AppData/Local/Programs/Editor/ext/one/package.json",
            "backup/lenny/AppData/Local/Programs/Editor/ext/one/dist/a.js",
            "backup/lenny/AppData/Roaming/x",
            "backup/lenny/Downloads/package.json",
            "backup/lenny/package.json",
            "backup/lenny/node_modules/a/package.json",
            "backup/lenny/work/site/package.json",
            "backup/lenny/work/site/src/a.js",
            "backup/lenny/work/site/dist/a.js",
            // a project built among its sources
            "code/lib/CMakeLists.txt",
            "code/lib/CMakeCache.txt",
            "code/lib/a.cpp",
            "code/lib/out/CMakeCache.txt",
            // a package with a module of that name, and runs
            "code/llm/wandb/logger.py",
            "code/llm/main.py",
            "code/run/wandb/run-1/files/a",
            // files somebody sent
            "Users/lenny/Documents/xwechat_files/wxid_a/x",
            "Users/lenny/Documents/xwechat_files/wxid_a/files/CMakeLists.txt",
            // Unity's own player
            "Program Files/Unity/Hub/Editor/6/Editor/Data/player/UnityPlayer.dll",
            "Program Files/Unity/Hub/Editor/6/Editor/Data/player/Data/a",
        ],
    );
    let is = |p: &str, want: &[&str]| assert_eq!(told(&store, p), want, "{p}");
    is("backup/lenny", &["[2-2] home"]);
    is("backup/lenny/Downloads", &["[2-2] home"]);
    let ext = "backup/lenny/AppData/Local/Programs/Editor/ext/one/dist";
    is(ext, &["[2-2] home", "[3-4] appdata"]);
    is(
        "backup/lenny/work/site/dist",
        &["[2-2] home", "[4-4] node-project", "[5-5] js-build"],
    );
    is("code/lib", &["[2-2] cmake-project"]);
    is(
        "code/lib/out",
        &["[2-2] cmake-project", "[3-3] cmake-build"],
    );
    is(
        "Users/lenny/Documents/xwechat_files/wxid_a/files",
        &["[4-4] wechat"],
    );
    is("code/llm", &[]);
    is("code/run", &["[2-2] training-run"]);
    is(
        "Program Files/Unity/Hub/Editor/6/Editor/Data/player",
        &["[1-1] program-files", "[2-4] unity-editors"],
    );
}

#[test]
fn known_by_what_they_hold() {
    let data = "Users/lenny/AppData/Local/Google/Chrome/User Data";
    let store = scan(
        C,
        &[
            "srv/docker/registry/v2/blobs/sha256/aa/data",
            "srv/docker/registry/v2/repositories/app/link",
            "Users/lenny/other-browser/Local State",
            "Users/lenny/other-browser/Default/Preferences",
            // (a program built on it has no profiles)
            "Users/lenny/program/Local State",
            &format!("{data}/Local State"),
            &format!("{data}/Default/Preferences"),
        ],
    );
    let is = |p: &str, want: &[&str]| assert_eq!(told(&store, p), want, "{p}");
    is("srv/docker/registry/v2", &["[2-4] docker-registry"]);
    let other = "Users/lenny/other-browser";
    is(other, &["[2-2] home", "[3-3] browser-data"]);
    is("Users/lenny/program", &["[2-2] home"]);
    // once, by its name
    is(data, &["[2-2] home", "[3-4] appdata", "[5-7] chrome"]);
}

/// The first look at a scan can be called off; the next one finds everything.
#[test]
fn a_look_that_is_called_off() {
    use crate::aside::{self, Stop};
    let store = scan(C, STEAM);
    let nodes = store.read();
    let places = places();
    let stop = Stop::within(std::time::Duration::from_secs(60));
    stop.stop();
    assert!(aside::run(&stop, || places.now(&nodes)).0.is_err());
    let all = |p: &Places| p.now(&nodes).sure().count();
    assert!(all(&places) > 0);
    assert_eq!(all(&places), all(&self::places()));
}

#[test]
fn a_picture() {
    let store = scan(C, STEAM);
    let nodes = store.read();
    let found = places().now(&nodes);
    let steam = "Program Files (x86)/Steam";
    let rows = [
        "Program Files (x86)",
        steam,
        &format!("{steam}/steamapps"),
        &format!("{steam}/steamapps/common"),
        &format!("{steam}/steamapps/common/Foo"),
        &format!("{steam}/steamapps/common/Foo/Content"),
        &format!("{steam}/steam.exe"),
    ]
    .map(|p| Some(find(&nodes, p)));
    let (cells, known) = found.picture(&nodes, rows.into_iter().chain([None]));
    assert_eq!(
        cells,
        [
            (1, 3),
            (2, 1),
            (2, 0),
            (2, 2),
            (3, 3),
            (0, 0),
            (0, 0),
            (0, 0)
        ]
    );
    let ids: Vec<&str> = known.iter().map(|k| &*k.id).collect();
    assert_eq!(ids, ["program-files", "steam-library", "steam-game"]);
}

/// The picture and the path call a folder the same.
#[test]
fn a_picture_says_what_a_path_says() {
    let mut paths = STEAM.to_vec();
    paths.extend([
        "Program Files (x86)/Steam/steamapps/common/Bar/UnityPlayer.dll",
        "Program Files (x86)/Steam/steamapps/workshop/appworkshop_1.acf",
        "Games/Baz/UnityPlayer.dll",
        "Games/Baz/Baz_Data/level0",
        "code/web/package.json",
        "code/web/node_modules/.bin/x",
        "code/web/.git/HEAD",
        "code/tool/setup.py",
        "code/tool/Cargo.toml",
        "code/tool/crates/one/Cargo.toml",
        "code/tool/site/package.json",
        "code/tool/part/package.json",
        "code/tool/site/src/x",
    ]);
    let store = scan(C, &paths);
    let nodes = store.read();
    let found = places().now(&nodes);
    let folders: Vec<u32> = (2..nodes.len() as u32)
        .filter(|&i| nodes.is_dir(i))
        .collect();
    let (cells, known) = found.picture(&nodes, folders.iter().map(|&i| Some(i)));
    for (&i, (at, part)) in folders.iter().zip(cells) {
        let marks = found.marks(&nodes, i);
        let end = marks
            .spans
            .last()
            .filter(|s| s.to as usize + 1 == marks.parts.len());
        let path = nodes.path_lossy(i);
        // where it is the last folder of a place
        let shown = (part & LAST != 0).then(|| &*known[at as usize - 1].name);
        if at == 0 || shown.is_some() {
            assert_eq!(end.map(|s| &*s.place.name), shown, "{path}");
        }
    }
    let of = |p: &str| {
        let (c, k) = found.picture(&nodes, [Some(find(&nodes, p))].into_iter());
        k[c[0].0 as usize - 1].id.clone()
    };
    assert_eq!(
        of("Program Files (x86)/Steam/steamapps/common/Bar"),
        "steam-game"
    );
    assert_eq!(of("Games/Baz"), "unity-game");
    assert_eq!(of("code/tool"), "cargo-project");
    // one of its parts is no other project
    let (c, _) = found.picture(
        &nodes,
        [Some(find(&nodes, "code/tool/crates/one"))].into_iter(),
    );
    assert_eq!(c, [(0, 0)]);
    // nor is one that nothing more is known of; one of another sort is
    let (c, _) = found.picture(&nodes, [Some(find(&nodes, "code/tool/part"))].into_iter());
    assert_eq!(c, [(0, 0)]);
    assert_eq!(of("code/tool/site"), "node-project");
}

#[test]
fn a_path_that_is_in_no_scan() {
    let marks = marks_of_text(r"D:\SteamLibrary\steamapps\common\Foo");
    let ids: Vec<_> = marks
        .spans
        .iter()
        .map(|s| (&*s.place.id, s.from, s.to))
        .collect();
    assert_eq!(ids, [("steam-library", 1, 3)]);
    assert_eq!(marks.spans[0].place.sure, PlaceSure::NameOnly);
    assert!(marks_of_text(r"C:\build\bin").spans.is_empty());
}

// --------------------------------------------------------------------------- scans and changes

/// Everything found, in words.
fn all(store: &Store, places: &Places) -> BTreeSet<String> {
    let nodes = store.read();
    let found = places.now(&nodes);
    let mut out = BTreeSet::new();
    let live = |i: u32| !nodes.flags(i).intersects(sk_store::Flags::GONE);
    for i in (1..nodes.len() as u32).filter(|&i| live(i) && nodes.is_dir(i)) {
        let path = nodes.path_lossy(i);
        for h in found.ending(i) {
            let id = &found.lib.rules[h.rule as usize].id;
            out.insert(format!("{path} {id} {} {}", h.len, h.sure));
        }
        if found.room(i).is_some() {
            out.insert(format!("{path} room"));
        }
        if let Some(end) = found.chain(i) {
            out.insert(format!("{path} → {}", nodes.path_lossy(end)));
        }
    }
    out
}

#[test]
fn found_while_it_scans() {
    let whole: Vec<&str> = STEAM
        .iter()
        .copied()
        .chain([
            "Users/lenny/AppData/Local/Docker/wsl/disk/x",
            "Users/lenny/NTUSER.DAT",
            "code/app/package.json",
            "code/app/node_modules/.bin/x",
            "code/app/node_modules/lib/package.json",
            "code/app/node_modules/lib/deep/package.json",
            "work/Engine/Binaries/x",
            "work/Game/Content/Paks/a.pak",
            "vm/Virtual Machines/a.vmcx",
        ])
        .collect();
    let full = scan(C, &whole);
    let want = all(&full, &places());
    assert!(want.iter().any(|w| w.contains("unreal-game")));
    // the same tree, folder by folder
    let set: BTreeSet<String> = whole.iter().map(|p| (*p).to_owned()).collect();
    let spec = tree(&set);
    let store = build_with(&d([] as [(&str, Spec); 0]), C, 1, &["."]);
    let kept = places();
    let mut todo = vec![(String::new(), spec)];
    let mut first = true;
    while let Some((path, spec)) = todo.pop() {
        let kids = spec.children().to_vec();
        let folder = match first {
            true => store.read().roots().start,
            false => find(&store.read(), &path),
        };
        first = false;
        let mut w = store.write();
        let batch = listing_of(&kids, 1, &mut |e| w.ext_id(e));
        mutate::relist(&mut w, folder, &batch).unwrap();
        drop(w);
        kept.now(&store.read()); // looked at in between
        for (name, k) in kids {
            if matches!(k, Spec::Dir(_)) {
                let sep = if path.is_empty() { "" } else { "/" };
                todo.push((format!("{path}{sep}{name}"), k));
            }
        }
    }
    assert_eq!(all(&store, &kept), want);
    assert_eq!(all(&store, &places()), want);
}

#[test]
fn changes_after_the_scan() {
    let store = scan(
        C,
        &[
            "Docker/a",
            "work/target/debug/a.rlib",
            "work/Cargo.toml",
            "x/target/lib/package.json",
        ],
    );
    let kept = places();
    let relist = |path: &str, names: &[&str]| {
        let set = names.iter().map(|n| (*n).to_owned()).collect();
        let kids = tree(&set).children().to_vec();
        let folder = find(&store.read(), path);
        let mut w = store.write();
        let batch = listing_of(&kids, 1, &mut |e| w.ext_id(e));
        mutate::relist(&mut w, folder, &batch).unwrap();
    };
    let has = |text: &str| all(&store, &kept).iter().any(|l| l.contains(text));
    let fresh = || assert_eq!(all(&store, &kept), all(&store, &places()));
    assert!(has("target cargo-target 1 true"));
    // what spoke for it goes, and comes back
    relist("work", &["target/", "main.rs"]);
    assert!(!has("cargo-target 1 true") && !has("cargo-project"));
    fresh();
    relist("work", &["target/", "Cargo.toml"]);
    assert!(has("cargo-target 1 true") && has("cargo-project"));
    fresh();
    // a folder that closes others off starts to, and stops
    assert!(has("lib project"));
    relist("x", &["target/", "Cargo.toml"]);
    assert!(!has("lib project"));
    fresh();
    relist("x", &["target/"]);
    assert!(has("lib project"));
    fresh();
}

// --------------------------------------------------------------------------- the user's rules

#[test]
fn the_users_own_rules() {
    let file = |text: &str| vec![("mine.toml".to_owned(), text.to_owned())];
    let mine = r#"
[[place]]
id = "steam"
name = "我的 Steam"
kind = "game"
paths = ["Steam"]
signs = ["steam.exe"]

[[place]]
id = "holidays"
name = "假期照片"
kind = "media"
holds = ["*.holiday"]

[[place]]
id = "docker-desktop"
enabled = false
"#;
    let (lib, wrong) = rules::library(&file(mine));
    assert_eq!(wrong, Vec::<String>::new());
    assert!(lib.find("docker-desktop").is_none());
    assert_eq!(lib.rules.len(), 161);
    let store = scan(C, &["Steam/steam.exe", "pictures/greece.holiday"]);
    let nodes = store.read();
    let found = Places::with(Arc::new(lib)).now(&nodes);
    let name = |p: &str| {
        let m = found.marks(&nodes, find(&nodes, p));
        m.spans[0].place.name.clone()
    };
    assert_eq!(name("Steam"), "我的 Steam");
    assert_eq!(name("pictures"), "假期照片");

    // one bad rule costs that rule
    for (bad, id) in [
        (
            "id = \"a b\"\nname = \"x\"\nkind = \"game\"\npaths = [\"x\"]",
            "a b",
        ),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"nothing\"\npaths = [\"x\"]",
            "a",
        ),
        ("id = \"a\"\nname = \"x\"\nkind = \"game\"", "a"),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"game\"\npaths = [\"*\"]",
            "a",
        ),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"game\"\nholds = [\"*\"]",
            "a",
        ),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"game\"\npaths = [\"{x\"]",
            "a",
        ),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"game\"\npaths = [\"x\"]\nwhat = 1",
            "a",
        ),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"game\"\npaths = [\"x\"]\nwithin = \"no\"",
            "a",
        ),
        (
            "id = \"a\"\nname = \"x\"\nkind = \"game\"\npaths = [\"x\"]\nsigns = [\"/etc/x\"]",
            "a",
        ),
    ] {
        let text = format!(
            "[[place]]\n{bad}\n\n[[place]]\nid = \"good\"\nname = \"x\"\nkind = \"game\"\npaths = [\"y\"]\n"
        );
        let (lib, wrong) = rules::library(&file(&text));
        assert_eq!(wrong.len(), 1, "{bad}: {wrong:?}");
        assert!(wrong[0].contains(id), "{wrong:?}");
        assert!(lib.find("good").is_some(), "{bad}");
    }
    let (_, wrong) = rules::library(&file("place = 3"));
    assert_eq!(wrong.len(), 1);
}
