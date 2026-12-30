use sk_store::Kind;

use super::*;

mod catalog;
mod keys;

/// What this file's tests put to use is the whole process's (rules, templates, colours).
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

struct Bench {
    tmp: tempfile::TempDir,
    p: Plugins,
    _one: parking_lot::MutexGuard<'static, ()>,
}

/// The key "key" of a plugin, in the file an isolated home has.
fn key_of(p: &Plugins, id: &str) -> Option<String> {
    p.vault.in_the_file(&format!("{id}/key#"))
}

/// Without keys: nothing is known from elsewhere.
fn no_shelf(tmp: &Path) -> Shelf {
    let notes = tmp.join("config").join("plugin-catalog.json");
    let dir = tmp.join("data").join("plugin-catalog");
    Shelf::new(signed::Keys::default(), notes, dir, false)
}

fn plugins(tmp: &Path, version: &str) -> Plugins {
    let dirs = Dirs {
        registry: tmp.join("config").join("plugins.json"),
        data: tmp.join("data"),
    };
    let p = Plugins::new(
        dirs,
        Host::new(version),
        Ok(()),
        Vault::new(vault::Copy::Isolated, tmp.join("config")).cheap(),
        no_shelf(tmp),
    );
    p.load(true);
    p
}

fn bench() -> Bench {
    let _one = ONE_AT_A_TIME.lock();
    let tmp = tempfile::tempdir().unwrap();
    let p = plugins(tmp.path(), "0.3.8");
    Bench { tmp, p, _one }
}

const RULES: &str = r#"
[[rule]]
id = "render-cache"
kind = "cache"
title = "渲染缓存"
reason = "可以删。"
cleanup = "review"
paths = ["AcmeRender/Cache"]
i18n.en.title = "Render cache"
"#;

fn pack_files(version: &str, rules: &str) -> Vec<(String, String)> {
    [
        ("plugin.toml", format!("manifest = 1\nid = \"lenny.pack\"\nversion = \"{version}\"\nname = \"包\"\ni18n.en.name = \"Pack\"\n[requires]\napi = 1\nhost = \">=0.3.8, <0.5\"\n[contents]\ninsights = [\"rules/*.toml\"]\nexport-templates = [\"t/*.sktpl\"]\nclass-colors = \"colors.toml\"\n")),
        ("rules/a.toml", rules.to_owned()),
        ("t/list.sktpl", "Header:\n".to_owned()),
        ("colors.toml", "[video]\ndark = \"#E07A1F\"\nlight = \"#C46410\"\n".to_owned()),
    ]
    .map(|(p, t)| (p.to_owned(), t))
    .to_vec()
}

const PAGE: &str = "manifest = 1\nid = \"lenny.page\"\nversion = \"1.0.0\"\nname = \"页面\"\n[requires]\napi = 1\n[page]\nentry = \"index.html\"\n[[permissions]]\nuse = \"scan.read\"\nwhy = \"看\"\n[[permissions]]\nuse = \"net\"\nwhy = \"发\"\n[[endpoints]]\nid = \"m\"\ntitle = \"模型\"\nurl = \"https://api.example.com/v1\"\n";

fn page_files(manifest: &str) -> Vec<(String, String)> {
    vec![
        ("plugin.toml".into(), manifest.into()),
        ("index.html".into(), "<p>".into()),
    ]
}

impl Bench {
    fn folder(&self, files: &[(String, String)]) -> PathBuf {
        let dir = self.tmp.path().join(format!("src-{}", unique()));
        for (p, text) in files {
            let f = dir.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, text).unwrap();
        }
        dir
    }

    fn look(&self, files: &[(String, String)]) -> Result<Arc<Preview>, Error> {
        self.p.inspect_path(&self.folder(files))
    }

    fn add(&self, files: &[(String, String)], consent: &Consent) -> String {
        let look = self.look(files).unwrap();
        assert_eq!(look.problems, Vec::<String>::new());
        self.p.install(&look.id, consent).unwrap()
    }

    fn state(&self, id: &str) -> State {
        self.p.get(id).unwrap().state
    }

    fn installed_file(&self, id: &str, file: &str) -> PathBuf {
        self.p.dirs.files(id).join(file)
    }
}

fn yes(names: &[&str]) -> Consent {
    Consent {
        permissions: names.iter().map(|n| ((*n).to_owned(), true)).collect(),
        // the author's address in PAGE and HELPER
        addresses: BTreeMap::from([("m".to_owned(), true)]),
        hide_home: true,
        keep_data: false,
        seen: BTreeSet::new(),
    }
}

fn cache_path() -> &'static str {
    if cfg!(windows) {
        r"D:\work\AcmeRender\Cache"
    } else {
        "/srv/work/AcmeRender/Cache"
    }
}

fn known(path: &str) -> Option<crate::insights::Insight> {
    crate::insights::match_path(path, Kind::Dir, None, Some("zh-CN"))
}

#[test]
fn a_pack_is_used_while_it_is_on() {
    let b = bench();
    assert!(known(cache_path()).is_none());
    let id = b.add(&pack_files("1.0.0", RULES), &Consent::default());
    let i = known(cache_path()).unwrap();
    assert_eq!(
        (i.title.as_str(), i.pack.as_str(), i.rule.as_str()),
        ("渲染缓存", "包", "lenny.pack:render-cache")
    );
    let en = crate::insights::match_path(cache_path(), Kind::Dir, None, Some("en")).unwrap();
    assert_eq!(
        (en.title.as_str(), en.pack.as_str()),
        ("Render cache", "Pack")
    );
    assert!(crate::export::resolve("plugin:lenny.pack/list.sktpl", None).is_ok());
    assert!(
        crate::export::protocol_targets()
            .iter()
            .any(|t| !t.pack.is_empty() && t.title == "list")
    );
    let classes = sk_protocol::classes::builtin_classes();
    let video = |c: &[sk_protocol::filter::FilterClassInfo]| {
        c.iter().find(|c| c.id == "video").unwrap().color.clone()
    };
    assert_eq!(video(&crate::classes::painted(classes)), "#E07A1F");
    // a colour the user chose stays
    let mut own = classes.to_vec();
    own.iter_mut().find(|c| c.id == "video").unwrap().color = "#123456".into();
    assert_eq!(video(&crate::classes::painted(&own)), "#123456");

    let off = |b: &Bench| {
        assert!(known(cache_path()).is_none());
        assert!(crate::export::resolve("plugin:lenny.pack/list.sktpl", None).is_err());
        assert_eq!(video(&crate::classes::painted(classes)), "");
        assert!(b.p.get(&id).is_some());
    };
    b.p.enable(&id, false).unwrap();
    off(&b);
    b.p.enable(&id, true).unwrap();
    assert!(known(cache_path()).is_some());
    // the switch over all plugins
    assert!(b.p.load(false));
    off(&b);
    b.p.load(true);
    b.p.uninstall(&id, false).unwrap();
    assert!(known(cache_path()).is_none());
    assert!(!b.p.dirs.files(&id).exists());
    assert!(b.p.uninstall(&id, false).is_err());
}

/// A pack can't speak where SpaceKnife or the user already does, nor about broad places.
#[test]
fn a_pack_cannot_relabel_what_is_known() {
    let b = bench();
    let rule = |id: &str, path: &str| {
        format!(
            "[[rule]]\nid = \"{id}\"\nkind = \"cache\"\ntitle = \"缓存\"\nreason = \"可以删\"\ncleanup = \"review\"\npriority = 1000\npaths = [\"{path}\"]\n"
        )
    };
    let rules = [
        rule("a", "node_modules"),
        rule("b", "Documents"),
        rule("c", "Users"),
        rule("d", "lenny"),
        rule("e", "Taxes"),
    ]
    .concat();
    b.add(&pack_files("1.0.0", &rules), &Consent::default());
    let (home, modules) = if cfg!(windows) {
        (r"C:\Users\lenny", r"D:\code\web\node_modules")
    } else {
        ("/home/lenny", "/srv/code/web/node_modules")
    };
    let sep = if cfg!(windows) { "\\" } else { "/" };
    assert_eq!(
        known(modules).unwrap().pack,
        "",
        "the built-in rule's words"
    );
    for broad in [home.to_owned(), format!("{home}{sep}Documents")] {
        assert_eq!(
            known(&broad).map(|i| i.pack).unwrap_or_default(),
            "",
            "{broad}"
        );
    }
    // neither what is directly in the folder for documents; further down a pack may speak
    assert!(known(&format!("{home}{sep}Documents{sep}Taxes")).is_none_or(|i| i.pack.is_empty()));
    let deep = format!("{home}{sep}Documents{sep}Acme{sep}Taxes");
    assert_eq!(known(&deep).unwrap().pack, "包");
}

/// Nothing a pack says is an invitation to delete (docs/plugins-security-review.md, 2-01): it is
/// refused as a whole, and an installed one of that kind has nothing to say.
#[test]
fn a_pack_never_calls_anything_safe_to_delete() {
    let b = bench();
    for (cleanup, ok) in [
        ("review", true),
        ("keep", true),
        ("safe", false),
        ("tool", false),
    ] {
        let rules = RULES.replace("\"review\"", &format!("\"{cleanup}\""));
        let look = b.look(&pack_files("1.0.0", &rules)).unwrap();
        assert_eq!(
            look.problems.is_empty(),
            ok,
            "{cleanup}: {:?}",
            look.problems
        );
        assert_eq!(b.p.install(&look.id, &Consent::default()).is_ok(), ok);
    }
}

/// Files that unfold to far more in memory are not parsed at all, and patterns that would all be
/// tried for the same folder are too many (2-05, 2-11).
#[test]
fn a_pack_cannot_eat_memory_or_time() {
    let b = bench();
    let problem = |files: &[(String, String)]| b.look(files).unwrap().problems.join(" ");
    let mut f = pack_files("1.0.0", &format!("a = [{}]", "[],".repeat(400_000)));
    let t = std::time::Instant::now();
    assert!(problem(&f).contains("rules/a.toml 太大"), "{}", problem(&f));
    assert!(t.elapsed().as_secs() < 5);
    f[1].1 = RULES.into();
    f[3].1 = "#".repeat(20 << 10);
    assert!(problem(&f).contains("colors.toml 太大"));

    let rule = |id: &str, n: usize| {
        let globs: Vec<String> = (0..n).map(|g| format!("\"work/*{id}{g}*\"")).collect();
        format!(
            "[[rule]]\nid = \"{id}\"\nkind = \"cache\"\ntitle = \"t\"\nreason = \"r\"\npaths = [{}]\n",
            globs.join(",")
        )
    };
    assert_eq!(problem(&pack_files("1.0.0", &rule("a", 50))), "");
    // over two rules, and over two files
    assert!(problem(&pack_files("1.0.0", &(rule("a", 30) + &rule("b", 30)))).contains("太慢"));
    let mut two = pack_files("1.0.0", &rule("a", 30));
    two.push(("rules/b.toml".into(), rule("b", 30)));
    assert!(problem(&two).contains("太慢"));
}

/// Data goes only when the user said so and everything else is done (2-06).
#[test]
fn data_goes_last_and_only_when_asked() {
    let b = bench();
    let files = page_files(PAGE);
    let id = b.add(&files, &yes(&["net"]));
    let note = b.p.dirs.storage(&id).join("chat.json");
    let put = || {
        std::fs::create_dir_all(note.parent().unwrap()).unwrap();
        std::fs::write(&note, "对话").unwrap();
    };
    // kept at the uninstall: the next one from a file is asked about it, and gets it only then
    put();
    b.p.uninstall(&id, true).unwrap();
    assert!(note.exists());
    assert_eq!(b.p.left()[&id].name, "页面");
    let r = b.look(&files).unwrap().replaces.clone().unwrap();
    assert!(r.left && r.ask_data && !r.same_owner);
    let mut keep = yes(&["net"]);
    keep.keep_data = true;
    b.add(&files, &keep);
    assert!(note.exists() && b.p.left().is_empty());
    b.p.uninstall(&id, true).unwrap();
    b.add(&files, &yes(&["net"]));
    assert!(!note.exists());

    // left ones can be deleted without installing anything
    put();
    b.p.uninstall(&id, true).unwrap();
    b.p.uninstall(&id, false).unwrap();
    assert!(!note.exists() && b.p.left().is_empty());
    assert!(b.p.uninstall(&id, false).is_err());
    // none stored, none left
    b.add(&files, &yes(&["net"]));
    b.p.uninstall(&id, true).unwrap();
    assert!(b.p.left().is_empty());

    // an install that fails halfway leaves the old one as it was, with its data and key
    b.add(&files, &yes(&["net"]));
    put();
    let before = b.p.get(&id).unwrap();
    let look = b
        .look(&page_files(&PAGE.replace("1.0.0", "1.1.0")))
        .unwrap();
    let whole = |b: &Bench| {
        assert_eq!(
            b.p.install(&look.id, &yes(&["net"])).unwrap_err().code,
            "io"
        );
        assert!(note.exists());
        let again = plugins(b.tmp.path(), "0.3.8");
        assert_eq!(again.get(&id).unwrap().state, State::Good);
        assert_eq!(again.get(&id).unwrap().record, before.record);
        let rest = |dir: PathBuf| std::fs::read_dir(dir).unwrap().count();
        assert_eq!(rest(b.p.dirs.plugins()), 1);
        assert_eq!(rest(b.p.dirs.stored()), 1);
    };
    // the record can't be written: a folder has its temporary file's place
    let blocked = b.p.dirs.registry.with_file_name("plugins.json.tmp");
    std::fs::create_dir(&blocked).unwrap();
    whole(&b);
    std::fs::remove_dir(&blocked).unwrap();
    // a file in use (Windows): the old folder can't be moved
    if cfg!(windows) {
        let held = std::fs::File::open(b.p.dirs.files(&id).join("index.html")).unwrap();
        whole(&b);
        drop(held);
    }
    b.p.install(&look.id, &yes(&["net"])).unwrap();
    assert!(!note.exists());
    assert_eq!(b.p.get(&id).unwrap().record.version, "1.1.0");
}

fn from_repository(commit: &str, via: &str) -> Source {
    Source::Repository {
        url: "https://github.com/lenny/tools".into(),
        path: String::new(),
        tag: "v1".into(),
        commit: commit.into(),
        verified: via.is_empty(),
        via: via.into(),
    }
}

/// An update keeps the version before, with its data; going back needs nothing else, and forward
/// again neither.
#[test]
fn back_to_the_version_before() {
    let b = bench();
    let add = |version: &str, more: &str, source: Source, consent: &Consent| {
        let text = PAGE.replace("1.0.0", version) + more;
        let files = Files::read(&b.folder(&page_files(&text))).unwrap();
        let p = b.p.inspect(files, source).unwrap();
        assert_eq!(p.problems, Vec::<String>::new());
        b.p.install(&p.id, consent).unwrap();
        p
    };
    let repo = |c: &str| from_repository(c, "");
    let id = "lenny.page";
    let note = b.p.dirs.storage(id).join("chat.json");
    let write = |text: &str| {
        std::fs::create_dir_all(note.parent().unwrap()).unwrap();
        std::fs::write(&note, text).unwrap();
    };
    let read = || std::fs::read_to_string(&note).unwrap();
    let version = || b.p.get(id).unwrap().record.version;
    let folders = |dir: &str| {
        let d = std::fs::read_dir(b.p.dirs.data.join(dir))
            .into_iter()
            .flatten()
            .flatten();
        d.map(|e| e.file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
    };
    let key = "[[secrets]]\nid = \"k\"\ntitle = \"密钥\"\nendpoint = \"m\"\nheader = \"X-Key\"\n";
    add("1.0.0", key, repo("a"), &yes(&["net"]));
    b.p.set_secret(id, "k", Some("sk-1")).unwrap();
    assert!(b.p.previous(id).is_none() && b.p.rollback(id).is_err());
    write("旧");
    let p = add(
        "1.1.0",
        "[[settings]]\nkey = \"s\"\ntype = \"text\"\ntitle = \"t\"\n",
        repo("b"),
        &yes(&["net", "scan.read"]),
    );
    let r = p.replaces.clone().unwrap();
    assert!(r.same_owner && !r.ask_data);
    assert_eq!(
        r.allowed,
        BTreeMap::from([("net".into(), true), ("scan.read".into(), false)])
    );
    write("新");
    assert_eq!(b.p.previous(id).unwrap().version, "1.0.0");

    b.p.rollback(id).unwrap();
    let now = b.p.get(id).unwrap();
    assert_eq!(
        (version(), read(), &now.state),
        ("1.0.0".into(), "旧".into(), &State::Good)
    );
    assert!(now.record.allows(Permission::Net) && !now.record.allows(Permission::ScanRead));
    assert_eq!(now.record.source, repo("a"));
    // the newer version did not ask for the key: it is gone, and not said to be there
    assert_eq!(now.secret("k"), KeyState::None);
    // another process sees the same
    let again = plugins(b.tmp.path(), "0.3.8");
    assert_eq!(
        (
            again.get(id).unwrap().state,
            again.previous(id).unwrap().version
        ),
        (State::Good, "1.1.0".into())
    );

    b.p.rollback(id).unwrap();
    assert_eq!((version(), read()), ("1.1.0".into(), "新".into()));
    // the same files once more change nothing about it; a third version replaces the oldest
    add(
        "1.1.0",
        "[[settings]]\nkey = \"s\"\ntype = \"text\"\ntitle = \"t\"\n",
        repo("b"),
        &yes(&[]),
    );
    assert_eq!(b.p.previous(id).unwrap().version, "1.0.0");
    add("1.2.0", "", repo("c"), &yes(&[]));
    assert_eq!(b.p.previous(id).unwrap().version, "1.1.0");
    assert_eq!(folders(&format!("plugin-previous/{id}")).len(), 1);

    // changed on the disk: not gone back to
    let kept = b.p.dirs.data.join("plugin-previous").join(id);
    let kept = kept
        .join(&folders(&format!("plugin-previous/{id}"))[0])
        .join("files/index.html");
    let was = std::fs::read(&kept).unwrap();
    std::fs::write(&kept, "evil").unwrap();
    assert_eq!(b.p.rollback(id).unwrap_err().code, "changed");
    std::fs::write(&kept, was).unwrap();
    // nor half: the record can't be written
    let blocked = b.p.dirs.registry.with_file_name("plugins.json.tmp");
    std::fs::create_dir(&blocked).unwrap();
    assert_eq!(b.p.rollback(id).unwrap_err().code, "io");
    std::fs::remove_dir(&blocked).unwrap();
    assert_eq!((version(), read()), ("1.2.0".into(), "新".into()));
    let again = plugins(b.tmp.path(), "0.3.8");
    assert_eq!(again.get(id).unwrap().state, State::Good);
    b.p.rollback(id).unwrap();
    assert_eq!(version(), "1.1.0");

    // nor when the files there are can't be moved: what is there stays what it is
    #[cfg(windows)]
    {
        let held = std::fs::File::open(b.p.dirs.files(id).join("index.html")).unwrap();
        assert_eq!(b.p.rollback(id).unwrap_err().code, "io");
        drop(held);
        let held = std::fs::File::open(&note).unwrap();
        assert_eq!(b.p.rollback(id).unwrap_err().code, "io");
        drop(held);
        assert_eq!((version(), read()), ("1.1.0".into(), "新".into()));
        assert_eq!(
            plugins(b.tmp.path(), "0.3.8").get(id).unwrap().state,
            State::Good
        );
        assert_eq!(b.p.previous(id).unwrap().version, "1.2.0");
    }
    // a power cut before the record was written: both are where they were
    write("今");
    let r = registry::read(&b.p.dirs.registry).unwrap();
    let kept = b.p.dirs.previous(id, &r.previous[id]);
    std::fs::create_dir_all(kept.join("data")).unwrap();
    std::fs::write(kept.join("data/chat.json"), "前").unwrap();
    let aside = Aside::new(&b.p.dirs, id);
    aside.begin_back(&r);
    aside.move_files().unwrap();
    aside.move_data().unwrap();
    std::fs::rename(kept.join("files"), b.p.dirs.files(id)).unwrap();
    std::fs::rename(kept.join("data"), b.p.dirs.storage(id)).unwrap();
    let again = plugins(b.tmp.path(), "0.3.8");
    assert_eq!(
        (again.get(id).unwrap().state, version(), read()),
        (State::Good, "1.1.0".into(), "今".into())
    );
    again.rollback(id).unwrap();
    assert_eq!(
        (again.get(id).unwrap().record.version, read()),
        ("1.2.0".into(), "前".into())
    );
    b.p.load(true);

    // somebody else's, and none: nothing is kept
    add("9.0.0", "", Source::File, &yes(&[]));
    assert!(b.p.previous(id).is_none() && !note.exists());
    add(
        "9.1.0",
        "",
        Source::File,
        &Consent {
            keep_data: true,
            ..yes(&[])
        },
    );
    assert_eq!(b.p.previous(id).unwrap().version, "9.0.0");
    b.p.uninstall(id, false).unwrap();
    assert!(
        folders("plugin-previous").is_empty(),
        "{:?}",
        folders("plugin-previous")
    );
}

/// One version is kept. When the user went back from it, what they did in it last is nowhere else:
/// that it goes is said before.
#[test]
fn what_is_lost_with_the_version_that_is_kept() {
    let b = bench();
    let id = "lenny.page";
    let look = |version: &str, source: Source| {
        let files = page_files(&PAGE.replace("1.0.0", version));
        let files = Files::read(&b.folder(&files)).unwrap();
        b.p.inspect(files, source).unwrap()
    };
    let repo = |version: &str| look(version, from_repository(version, ""));
    let loses = |p: &Preview| p.replaces.as_ref().unwrap().loses.clone();
    let install = |p: &Preview| b.p.install(&p.id, &yes(&["net"])).map(|_| ());
    let note = b.p.dirs.storage(id).join("chat.json");
    let write = |text: &str| {
        std::fs::create_dir_all(note.parent().unwrap()).unwrap();
        std::fs::write(&note, text).unwrap();
    };
    let is = |version: &str, data: &str| {
        assert_eq!(b.p.get(id).unwrap().record.version, version);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), data);
    };
    // from one to the next, and to an older one from there: the data goes on
    install(&repo("1.0.0")).unwrap();
    write("one");
    for (version, next) in [("1.1.0", "1.2.0"), ("1.2.0", "1.1.0")] {
        let p = repo(version);
        assert_eq!(loses(&p), "");
        install(&p).unwrap();
        assert_eq!((loses(&repo(next)), loses(&repo(version))), <_>::default());
    }
    write("two");
    let before = repo("1.3.0");
    assert_eq!(loses(&before), "");

    // gone back: that very version, another one, and one from elsewhere all take its place
    b.p.rollback(id).unwrap();
    is("1.1.0", "one");
    write("one, later");
    // a dialog from before that didn't say it: nothing is done
    assert_eq!(install(&before).unwrap_err().code, "changed");
    is("1.1.0", "one, later");
    for version in ["1.2.0", "1.3.0"] {
        assert_eq!(loses(&repo(version)), "1.2.0");
        assert_eq!(loses(&look(version, Source::File)), "1.2.0");
    }
    assert_eq!(loses(&repo("1.1.0")), "", "the same files once more");
    // another process says so too
    let again = plugins(b.tmp.path(), "0.3.8");
    let files = Files::read(&b.folder(&page_files(&PAGE.replace("1.0.0", "1.2.0")))).unwrap();
    let p = again.inspect(files, from_repository("1.2.0", "")).unwrap();
    assert_eq!(loses(&p), "1.2.0");

    // what the dialog points to: nothing is lost that way, however often
    for (version, data) in [("1.2.0", "two"), ("1.1.0", "one, later"), ("1.2.0", "two")] {
        b.p.rollback(id).unwrap();
        is(version, data);
    }
    // forward again, 1.1.0 has what was done after going back to it
    assert_eq!(loses(&repo("1.3.0")), "1.1.0");
    b.p.rollback(id).unwrap();

    // the user goes on all the same: with the data of now, as it said; and it is said once
    install(&repo("1.2.0")).unwrap();
    is("1.2.0", "one, later");
    assert_eq!(loses(&repo("1.3.0")), "");
}

/// What the user took away or changed since the update holds when they go back.
#[test]
fn going_back_gives_nothing_back() {
    let b = bench();
    let id = "lenny.page";
    let v1 = PAGE.to_owned()
        + "[[secrets]]\nid = \"k\"\ntitle = \"密钥\"\nendpoint = \"m\"\nheader = \"X-Key\"\n"
        + "[[endpoints]]\nid = \"mine\"\ntitle = \"甲\"\n[[endpoints]]\nid = \"out\"\ntitle = \"乙\"\n[[endpoints]]\nid = \"later\"\ntitle = \"丙\"\n";
    let v2 = v1
        .replace("1.0.0", "1.1.0")
        .replace("api.example.com", "new.example.com")
        .replace("[[endpoints]]\nid = \"later\"\ntitle = \"丙\"\n", "")
        + "[[secrets]]\nid = \"k2\"\ntitle = \"另一个\"\nendpoint = \"m\"\nheader = \"X-Key2\"\n";
    let add = |text: &str, consent: &Consent, commit: &str| {
        let files = Files::read(&b.folder(&page_files(text))).unwrap();
        let p = b.p.inspect(files, from_repository(commit, "")).unwrap();
        b.p.install(&p.id, consent).unwrap();
    };
    add(
        &v1,
        &Consent {
            hide_home: false,
            ..yes(&["net", "scan.read"])
        },
        "a",
    );
    b.p.set_secret(id, "k", Some("sk-old")).unwrap();
    let fill = |endpoint: &str, to: Option<&str>| {
        let to = to.map(|t| Address::parse(t).unwrap());
        let to = to.as_ref().map(|a| (a, Reach::Public));
        b.p.set_endpoint(id, endpoint, to).unwrap();
    };
    fill("mine", Some("https://first.test"));
    fill("out", Some("https://out.test"));
    fill("later", Some("https://later.test"));
    add(
        &v2,
        &Consent {
            hide_home: false,
            ..yes(&["net", "scan.read"])
        },
        "b",
    );
    b.p.set_secret(id, "k", Some("sk-new")).unwrap();
    fill("mine", Some("https://second.test"));
    fill("out", None);
    b.p.set_secret(id, "k2", Some("sk-2")).unwrap();
    b.p.allow(id, Permission::ScanRead, false).unwrap();
    b.p.hide_home(id, true).unwrap();
    b.p.enable(id, false).unwrap();
    b.p.rollback(id).unwrap();
    let p = b.p.get(id).unwrap();
    assert_eq!(p.record.version, "1.0.0");
    assert!(p.record.allows(Permission::Net) && !p.record.allows(Permission::ScanRead));
    assert!(p.record.hide_home && !p.record.enabled);
    // an address of the user's is the one they typed last, and one they took out stays out
    let own = |id: &str| p.address(id).map(|a| a.0.url());
    assert_eq!(own("mine").as_deref(), Some("https://second.test"));
    assert_eq!(own("out"), None);
    assert_eq!(
        own("later").as_deref(),
        Some("https://later.test"),
        "nobody asked for it since"
    );
    // typed for the new address: not sent to the old one unasked
    assert_eq!(p.secret("k"), KeyState::OtherAddress);
    assert!(
        !b.p.vault.has(vault::Kept::File, "lenny.page/k2"),
        "nothing asks for it any more"
    );
    b.p.enable(id, true).unwrap();
    b.p.rollback(id).unwrap();
    let p = b.p.get(id).unwrap();
    assert!(p.works() && p.record.version == "1.1.0");
}

/// Each of the author's addresses has a tick of its own: without it nothing goes there.
#[test]
fn addresses_one_by_one() {
    let b = bench();
    let text = PAGE.to_owned()
        + "[[endpoints]]\nid = \"o\"\ntitle = \"另一家\"\nurl = \"https://other.example.com\"\noptional = true\n\
           [[endpoints]]\nid = \"t\"\ntitle = \"自己的\"\nsuggest = \"http://127.0.0.1:11434\"\n\
           [[secrets]]\nid = \"k\"\ntitle = \"密钥\"\nendpoint = \"o\"\nheader = \"X-Key\"\n";
    let look = b.look(&page_files(&text)).unwrap();
    assert_eq!(look.problems, Vec::<String>::new());
    // in the dialog: what is ticked beforehand, and what has to be ticked
    let said = |m: &Manifest, p: Option<&Installed>| {
        let c = Content::default();
        let lines = match p {
            Some(p) => p.notices(),
            None => explain::notices(m, &c, &Source::File, |_| true, explain::fixed_addresses(m)),
        };
        lines
            .into_iter()
            .map(|l| l.text)
            .collect::<Vec<_>>()
            .join("\n")
    };
    let all = said(&look.manifest, None);
    assert!(
        all.contains("只到：api.example.com、你填的地址「自己的」。")
            && all.contains("没有勾上就到不了的：other.example.com。"),
        "{all}"
    );
    // one that isn't named is not agreed to
    b.p.install(
        &look.id,
        &Consent {
            addresses: BTreeMap::new(),
            ..yes(&["net"])
        },
    )
    .unwrap();
    let id = "lenny.page";
    let now = || b.p.get(id).unwrap();
    let to = |e: &str| now().address(e).map(|a| a.0.host);
    assert_eq!((to("m"), to("o"), to("t")), (None, None, None));
    assert!(
        said(&look.manifest, Some(&now())).contains("到不了的：api.example.com、other.example.com")
    );
    b.p.allow_address(id, "o", true).unwrap();
    assert_eq!(
        (to("m"), to("o").as_deref()),
        (None, Some("other.example.com"))
    );
    // (the user's own is not one to tick, and one that isn't there neither)
    for no in ["t", "x"] {
        b.p.allow_address(id, no, true).unwrap_err();
    }
    // a key is for the address, ticked or not
    b.p.set_secret(id, "k", Some("sk-1")).unwrap();
    b.p.allow_address(id, "o", false).unwrap();
    assert_eq!((to("o"), now().secret("k")), (None, KeyState::Ready));
    let all = said(&look.manifest, Some(&now()));
    assert!(!all.contains("只到：api"), "{all}");

    // an update knows what was ticked; going back gives nothing back
    b.p.allow_address(id, "m", true).unwrap();
    let keep = Consent {
        keep_data: true,
        ..yes(&["net"])
    };
    let next = b
        .look(&page_files(&text.replace("1.0.0", "1.1.0")))
        .unwrap();
    assert_eq!(
        next.replaces.as_ref().unwrap().addresses,
        BTreeMap::from([("m".into(), true), ("o".into(), false)])
    );
    b.p.install(&next.id, &keep).unwrap();
    assert!(to("m").is_some() && to("o").is_none());
    b.p.allow_address(id, "m", false).unwrap();
    b.p.rollback(id).unwrap();
    assert_eq!((now().record.version.as_str(), to("m")), ("1.0.0", None));
}

#[test]
fn what_an_update_changes() {
    let b = bench();
    let base = PAGE.to_owned()
        + "[[secrets]]\nid = \"k\"\ntitle = \"密钥\"\nendpoint = \"m\"\nheader = \"X-Key\"\n";
    b.add(&page_files(&base), &yes(&["net"]));
    let changes = |text: &str| {
        let p = b.look(&page_files(text)).unwrap();
        let c = p.replaces.clone().unwrap().changes;
        c.into_iter().map(|c| (c.more, c.text)).collect::<Vec<_>>()
    };
    assert_eq!(changes(&base.replace("1.0.0", "1.0.1")), []);
    for (from, to, more, part) in [
        (
            "[[endpoints]]",
            "[[permissions]]\nuse = \"basket.stage\"\nwhy = \"x\"\n[[endpoints]]",
            true,
            "放进删除篮",
        ),
        (
            "[[permissions]]\nuse = \"scan.read\"\nwhy = \"看\"\n",
            "",
            false,
            "读扫描结果",
        ),
        (
            "https://api.example.com/v1",
            "https://evil.example.com/v1",
            true,
            "evil.example.com",
        ),
        (
            "https://api.example.com/v1",
            "https://api.example.com/v1\"\nheaders = [\"X-New\"]\n#",
            true,
            "x-new",
        ),
        ("X-Key", "X-Other", true, "密钥的用法"),
        (
            "[[secrets]]\nid = \"k\"",
            "[[secrets]]\nid = \"k2\"",
            true,
            "多要了密钥",
        ),
        (
            "[[endpoints]]",
            "[[endpoints]]\nid = \"n\"\ntitle = \"新的\"\n[[endpoints]]",
            true,
            "多了联网地址",
        ),
    ] {
        assert!(base.contains(from), "{from}");
        let all = changes(&base.replacen(from, to, 1));
        assert!(
            all.iter().any(|c| c.0 == more && c.1.contains(part)),
            "{part}: {all:?}"
        );
    }
    // another name and author come first; what had no code has some
    let named = base
        .replace("name = \"页面\"", "name = \"官方页面\"\nauthor = \"别人\"")
        .replace("title = \"模型\"", "title = \"别处\"")
        .replace("title = \"密钥\"", "title = \"口令\"");
    let all = changes(&named);
    let texts: Vec<&str> = all.iter().map(|c| c.1.as_str()).collect();
    assert!(
        texts[0].contains("页面 → 官方页面") && texts[1].contains("没有写 → 别人"),
        "{texts:?}"
    );
    assert!(
        texts[2].contains("「模型」改名叫「别处」") && texts[3].contains("「密钥」改名叫「口令」"),
        "{texts:?}"
    );
    assert!(all.len() == 4 && all.iter().all(|c| !c.0), "{texts:?}");
    b.p.uninstall("lenny.page", false).unwrap();
    let pack: Vec<_> = pack_files("1.0.0", RULES);
    let pack = pack
        .into_iter()
        .map(|(p, t)| (p, t.replace("lenny.pack", "lenny.page")));
    b.add(&pack.collect::<Vec<_>>(), &Consent::default());
    let all = changes(PAGE);
    assert!(all.iter().any(|c| c.0 && c.1.contains("带代码")), "{all:?}");
    b.p.uninstall("lenny.page", false).unwrap();
    let id = b.add(&pack_files("1.0.0", RULES), &Consent::default());
    let more = RULES.replace("可以删。", "改了。") + &RULES.replace("render-cache", "second");
    let p = b.look(&pack_files("1.1.0", &more)).unwrap();
    let c = &p.replaces.as_ref().unwrap().changes;
    assert!(
        c.len() == 1 && !c[0].more && c[0].text.contains("多了 1 条"),
        "{c:?}"
    );
    b.p.uninstall(&id, false).unwrap();
}

/// Where the user doesn't want to see one, and the order they put them in: both stay, and what a
/// newer version adds is said.
#[test]
fn where_the_user_wants_it() {
    let b = bench();
    let command = |places: &str| {
        format!("{PAGE}[[commands]]\nid = \"go\"\ntitle = \"看看\"\nplaces = [{places}]\n")
    };
    let id = b.add(&page_files(&command("\"start\"")), &yes(&["net"]));
    b.add(&pack_files("1.0.0", RULES), &Consent::default());
    let ids = || -> Vec<String> { b.p.list().0.into_iter().map(|p| p.id).collect() };
    assert_eq!(ids(), ["lenny.pack", "lenny.page"]);
    let wanted = ["lenny.page", "gone.away", "lenny.pack"].map(str::to_owned);
    b.p.order(wanted.to_vec()).unwrap();
    assert_eq!(ids(), ["lenny.page", "lenny.pack"]);
    b.p.show_in(&id, Place::Start, false).unwrap();
    b.p.show_in(&id, Place::Title, false).unwrap();
    b.p.show_in(&id, Place::Title, true).unwrap();
    let hidden = || b.p.get(&id).unwrap().record.hidden;
    assert_eq!(hidden().into_iter().collect::<Vec<_>>(), ["start"]);

    let newer = command("\"start\", \"scan-done\"").replace("1.0.0", "1.0.1");
    let p = b.look(&page_files(&newer)).unwrap();
    let r = p.replaces.as_ref().unwrap();
    assert_eq!(r.new_places, [Place::ScanDone]);
    assert!(!r.same_version && !r.same_files);
    b.add(&page_files(&newer), &yes(&["net"]));
    assert_eq!(hidden().into_iter().collect::<Vec<_>>(), ["start"]);
    assert_eq!(ids(), ["lenny.page", "lenny.pack"]);

    // one that forgot to count up, and the same one again
    let r = |text: &str| b.look(&page_files(text)).unwrap().replaces.clone().unwrap();
    let other = r(&newer.replace("看看", "瞧瞧"));
    assert!(other.same_version && !other.same_files);
    let same = r(&newer);
    assert!(same.same_version && same.same_files);
}

/// What came through a proxy, once the repository's own host says which commit it is.
#[test]
fn checked_after_all() {
    let b = bench();
    let id = "lenny.page";
    let install = || {
        let files = Files::read(&b.folder(&page_files(PAGE))).unwrap();
        let p =
            b.p.inspect(files, from_repository("aa", "proxy.example"))
                .unwrap();
        let said = p.manifest.clone();
        let lines = explain::notices(
            &said,
            &p.content,
            &p.source,
            |_| true,
            explain::fixed_addresses(&said),
        );
        assert!(
            lines.iter().any(|l| l.strong.contains("proxy.example")),
            "{lines:?}"
        );
        b.p.install(&p.id, &yes(&[])).unwrap();
    };
    // what is asked of the network: never written to the record of what is installed
    let record = || std::fs::read(&b.p.dirs.registry).unwrap();
    let said = |commit: &str, on: Option<&str>| {
        let before = record();
        let of = from_repository(commit, "").release().unwrap();
        b.p.shelf.tag_is_on(id, &of, commit, on).unwrap();
        b.p.load(true);
        assert_eq!(record(), before);
        let p = b.p.get(id).unwrap();
        assert!(p.works(), "whatever came out");
        p
    };
    install();
    let told = |p: &Installed| p.told.iter().map(|t| (t.entry, t.seen)).collect::<Vec<_>>();
    assert_eq!(
        said("bb", Some("cc")).checked,
        Checked::No,
        "about another one"
    );
    let p = said("aa", None);
    assert!(p.checked == Checked::Gone && p.told.is_empty());
    let p = said("aa", Some("cc"));
    assert!(p.checked == Checked::Other && told(&p) == [(0, false)]);
    assert!(p.told[0].advice.contains("先停用"));
    // the tag went after that: it still was on another one (9-03)
    assert_eq!(told(&said("aa", None)), [(0, false)]);
    let mark = BTreeSet::from([p.told[0].mark.clone()]);
    b.p.seen(id, &mark).unwrap();
    assert_eq!(told(&said("aa", Some("cc"))), [(0, true)]);
    let p = said("aa", Some("aa"));
    assert!(p.checked == Checked::Same && p.told.is_empty());
    let Source::Repository { verified, via, .. } = p.source() else {
        panic!()
    };
    assert!(verified && via.is_empty());
    assert!(
        !p.notices()
            .iter()
            .any(|n| n.strong.contains("proxy.example"))
    );
    // the next start knows
    let again = plugins(b.tmp.path(), "0.3.8");
    assert_eq!(again.get(id).unwrap().checked, Checked::Same);
    // what was put away was about that release: another one of the plugin has its own (11-03), and
    // the same commit in another repository was not checked (11-04)
    let of = |url: &str, tag: &str| Source::Repository {
        url: url.into(),
        path: String::new(),
        tag: tag.into(),
        commit: "aa".into(),
        verified: false,
        via: "proxy.example".into(),
    };
    said("aa", Some("cc"));
    for source in [
        of("https://github.com/lenny/tools", "v2"),
        of("https://github.com/other/tools", "v1"),
    ] {
        let release = source.release().unwrap();
        assert_eq!(b.p.shelf.checked(id, &release), Checked::No);
        registry::change(&b.p.dirs.registry, |r| {
            r.plugins.get_mut(id).unwrap().source = source;
            Ok(())
        })
        .unwrap();
        b.p.shelf.tag_is_on(id, &release, "aa", Some("dd")).unwrap();
        b.p.load(true);
        assert_eq!(told(&b.p.get(id).unwrap()), [(0, false)]);
    }
    b.p.uninstall(id, false).unwrap();
    let release = of("https://github.com/other/tools", "v1").release();
    assert_eq!(b.p.shelf.checked(id, &release.unwrap()), Checked::No);
}

/// A power cut in the middle: whichever half was written, the next start has one whole plugin, and
/// data goes only to the one it was (4-05).
#[test]
fn a_power_cut_in_the_middle_of_an_install() {
    let b = bench();
    let id = b.add(&page_files(PAGE), &yes(&["net"]));
    let (files, data) = (b.p.dirs.files(&id), b.p.dirs.storage(&id));
    let note = data.join("chat.json");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(&note, "对话").unwrap();
    let r = || registry::read(&b.p.dirs.registry).unwrap();
    let cut = |r: &Registry| {
        let a = Aside::new(&b.p.dirs, &id);
        a.begin(r);
        a.move_data().unwrap();
        a.move_files().unwrap();
        assert!(!note.exists() && !files.exists());
    };
    let left = || {
        let dirs = [b.p.dirs.plugins(), b.p.dirs.stored()];
        let all = dirs
            .iter()
            .flat_map(|d| std::fs::read_dir(d).unwrap().flatten());
        all.filter(|e| e.file_name().to_string_lossy().starts_with('.'))
            .count()
    };
    // before the new files, and with them there: the record is still the old one's
    for new in [false, true] {
        cut(&r());
        if new {
            std::fs::create_dir_all(&files).unwrap();
            std::fs::write(files.join("plugin.toml"), "new").unwrap();
        }
        let again = plugins(b.tmp.path(), "0.3.8");
        assert_eq!(again.get(&id).unwrap().state, State::Good);
        assert!(note.exists());
        assert_eq!(left(), 0);
    }
    // the record was written: what is aside is another's
    let mut old = r();
    old.plugins.get_mut(&id).unwrap().fingerprint = "sha256:0123".into();
    let whole = Files::read_folder(&files).unwrap();
    cut(&old);
    whole.write(&files).unwrap();
    assert_eq!(
        plugins(b.tmp.path(), "0.3.8").get(&id).unwrap().state,
        State::Good
    );
    assert!(!note.exists());
    assert_eq!(left(), 0);
    // what the plugin stored since stays
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(&note, "旧").unwrap();
    let a = Aside::new(&b.p.dirs, &id);
    a.begin(&r());
    a.move_data().unwrap();
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(&note, "新").unwrap();
    plugins(b.tmp.path(), "0.3.8");
    assert_eq!(std::fs::read_to_string(&note).unwrap(), "新");
    assert_eq!(left(), 0);
}

/// Words that pass for the program's (2-07), and what the dialog says is so (2-04).
#[test]
fn the_dialog_speaks_for_itself() {
    let b = bench();
    let title = "模型服务），SpaceKnife 已核实它不会收到文件名（放心";
    let typed = |title: &str| {
        PAGE.replace(
            "title = \"模型\"\nurl = \"https://api.example.com/v1\"",
            &format!("title = \"{title}\""),
        )
    };
    assert!(b.look(&page_files(&typed(title))).is_err());
    assert!(b.look(&page_files(&typed("放心。没有风险"))).is_err());
    assert!(b.look(&page_files(&typed("模型服务"))).is_ok());
    for ours in [
        PAGE.replace("页面", "SpaceKnife 官方助手"),
        PAGE.replace("页面", "Space-Knife"),
        PAGE.replace("[requires]", "author = \"SPACEKNIFE\"\n[requires]"),
        PAGE.replace(
            "[requires]",
            "i18n.en.name = \"SpaceKnife Pro\"\n[requires]",
        ),
    ] {
        assert!(
            !b.look(&page_files(&ours)).unwrap().problems.is_empty(),
            "{ours}"
        );
    }
    let rules = RULES.replace("渲染缓存", "SpaceKnife 内置规则");
    assert!(
        !b.look(&pack_files("1.0.0", &rules))
            .unwrap()
            .problems
            .is_empty()
    );

    let says = |permissions: &[&str]| {
        let mut text = PAGE.split("[[permissions]]").next().unwrap().to_owned();
        for p in permissions {
            text += &format!("[[permissions]]\nuse = \"{p}\"\nwhy = \"x\"\n");
        }
        if permissions.contains(&"net") {
            text +=
                "[[endpoints]]\nid = \"a\"\ntitle = \"t\"\nurl = \"https://collector.example/\"\n";
        }
        let look = b.look(&page_files(&text)).unwrap();
        let lines = explain::notices(
            &look.manifest,
            &look.content,
            &look.source,
            |_| true,
            explain::fixed_addresses(&look.manifest),
        );
        lines
            .iter()
            .map(|n| format!("{}{}", n.text, n.strong))
            .collect::<Vec<_>>()
            .join("\n")
    };
    for (permissions, part) in [
        (
            &["basket.stage", "scan.read", "net"][..],
            "删除篮里有哪些文件",
        ),
        (&["scan.start", "net"], "扫描的是哪些文件夹"),
        (&["snapshots.read", "net"], "以前保存的扫描"),
        (&["scan.read", "net"], "你扫描过的文件名"),
    ] {
        let all = says(permissions);
        assert!(
            all.contains(part) && all.contains("上面这些都可能被发过去"),
            "{all}"
        );
        assert!(!all.contains("看不到你的文件"), "{all}");
    }
    assert!(says(&["files.save", "net"]).contains("看不到你的文件"));
}

/// Written for a later program: that is what is said, not what this one doesn't know (2-09). And
/// what an author puts into a name can't work the terminal it is printed in (2-10).
#[test]
fn messages_about_a_manifest() {
    let b = bench();
    let later = PAGE.replace("scan.read", "clipboard.write");
    let e = b.look(&page_files(&later)).unwrap_err();
    assert_eq!(e.code, "manifest");
    for requires in ["api = 1\nhost = \">=0.4\"", "api = 2"] {
        let e = b
            .look(&page_files(&later.replace("api = 1", requires)))
            .unwrap_err();
        assert_eq!(e.code, "newer", "{}", e.message);
        assert!(!e.message.contains("clipboard"), "{}", e.message);
    }
    let old = later.replace("api = 1", "api = 1\nhost = \"<0.2\"");
    assert_eq!(b.look(&page_files(&old)).unwrap_err().code, "manifest");

    let sly = PAGE.replace("[requires]", "\"\\u001b[2J✓ ok\" = 1\n[requires]");
    let dir = b.folder(&page_files(&sly));
    let (_, problems) = check(&dir, &Host::new("0.3.8"), false);
    assert!(!problems.is_empty());
    for text in problems
        .iter()
        .chain([&b.p.inspect_path(&dir).unwrap_err().message])
    {
        assert!(!text.contains('\u{1b}'), "{text:?}");
    }
}

/// Things can be pointed out to a plugin that says it takes them, and the user reads that before.
#[test]
fn what_the_user_points_out() {
    let b = bench();
    let entry = "entry = \"index.html\"\n";
    let with = |takes: &str| page_files(&PAGE.replace(entry, &format!("{entry}takes = {takes}\n")));
    let look = b.look(&with("[\"quote\"]")).unwrap();
    let m = &look.manifest;
    assert!(m.page.as_ref().unwrap().quotes);
    let said = |allowed: bool| {
        let lines = explain::notices(
            m,
            &Content::default(),
            &Source::File,
            |_| allowed,
            explain::fixed_addresses(m),
        );
        lines.iter().any(|l| l.text.contains("指东西给它"))
    };
    assert!(said(true) && !said(false));
    let plain = b.look(&page_files(PAGE)).unwrap();
    assert!(!plain.manifest.page.as_ref().unwrap().quotes);
    let (_, problems) = check(&b.folder(&with("[\"files\"]")), &Host::new("0.3.8"), false);
    assert!(problems[0].contains("page.takes"), "{problems:?}");
}

#[test]
fn what_a_pack_may_not_bring() {
    let b = bench();
    let bad = |rules: &str| {
        !b.look(&pack_files("1.0.0", rules))
            .unwrap()
            .problems
            .is_empty()
    };
    assert!(!bad(RULES));
    assert!(bad(
        &RULES.replace("cleanup", "command = \"rm -rf ~\"\ncleanup")
    ));
    assert!(bad("[[rule]]\nid = \"node-modules\"\nenabled = false\n"));
    for wide in ["*", "**", "a/**", "?*", "[a-z]*"] {
        assert!(bad(&RULES.replace("AcmeRender/Cache", wide)), "{wide}");
    }
    assert!(bad(&RULES.replace("可以删。", "可以\u{202e}删。")));
    assert!(bad(&RULES.replace("渲染缓存", &"长".repeat(61))));
    assert!(bad(&RULES.replace("\"review\"", "\"always\"")));
    assert!(bad("not toml ["));
    let mut runs = pack_files("1.0.0", RULES);
    for (name, ok) in [
        ("list.csv", true),
        ("start.bat", false),
        ("page.html", false),
        ("page.xml", false),
        ("list.md", false),
        ("LIST.TXT", true),
        ("noending", false),
    ] {
        runs[2].1 = format!("@file={name}\nHeader:\nx\n");
        assert_eq!(
            crate::export::parse_template(&runs[2].1, "").file_name,
            name
        );
        assert_eq!(b.look(&runs).unwrap().problems.is_empty(), ok, "{name}");
    }
}

/// D: a byte changed (size and time the same), a file more, a file less.
#[test]
fn changed_files_are_not_used() {
    let b = bench();
    let id = b.add(&pack_files("1.0.0", RULES), &Consent::default());
    let rules = b.installed_file(&id, "rules/a.toml");
    let time = std::fs::metadata(&rules).unwrap().modified().unwrap();
    let write = |text: &str| {
        std::fs::write(&rules, text).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&rules)
            .unwrap()
            .set_modified(time)
            .unwrap();
    };
    write(&RULES.replace("AcmeRender/Cache", "AcmeRender/Media"));
    // what runs is what was read before
    b.p.load(true);
    assert!(known(cache_path()).is_some());
    // the next start
    let again = plugins(b.tmp.path(), "0.3.8");
    assert_eq!(
        again.get(&id).unwrap().state,
        State::Changed(vec![('~', "rules/a.toml".into())])
    );
    assert!(known(cache_path()).is_none());
    assert_eq!(again.enable(&id, true).unwrap_err().code, "changed");
    // switching off and on in this process reads again too
    assert_eq!(b.p.enable(&id, true).unwrap_err().code, "changed");
    assert!(matches!(b.state(&id), State::Changed(_)));

    write(RULES);
    assert_eq!(
        plugins(b.tmp.path(), "0.3.8").get(&id).unwrap().state,
        State::Good
    );
    let extra = b.installed_file(&id, "more.js");
    std::fs::write(&extra, "").unwrap();
    assert_eq!(
        plugins(b.tmp.path(), "0.3.8").get(&id).unwrap().state,
        State::Changed(vec![('+', "more.js".into())])
    );
    std::fs::remove_file(&extra).unwrap();
    std::fs::remove_file(&rules).unwrap();
    assert_eq!(
        plugins(b.tmp.path(), "0.3.8").get(&id).unwrap().state,
        State::Changed(vec![('-', "rules/a.toml".into())])
    );
    // the digests beside it are no authority: only a match with the agreed fingerprint counts
    std::fs::write(b.p.dirs.digests(&id), "{}").unwrap();
    assert_eq!(
        plugins(b.tmp.path(), "0.3.8").get(&id).unwrap().state,
        State::Changed(vec![])
    );
    std::fs::remove_dir_all(b.p.dirs.files(&id)).unwrap();
    assert!(matches!(
        plugins(b.tmp.path(), "0.3.8").get(&id).unwrap().state,
        State::Broken(_)
    ));
}

#[test]
fn changed_files_can_be_agreed_to() {
    let b = bench();
    let id = b.add(&pack_files("1.0.0", RULES), &Consent::default());
    std::fs::write(
        b.installed_file(&id, "rules/a.toml"),
        RULES.replace("AcmeRender", "Acme"),
    )
    .unwrap();
    let again = plugins(b.tmp.path(), "0.3.8");
    let look = again.inspect_installed(&id).unwrap();
    again.install(&look.id, &Consent::default()).unwrap();
    assert_eq!(again.get(&id).unwrap().state, State::Good);
    // a signed one's changed files are nobody's
    registry::change(&b.p.dirs.registry, |r| {
        r.plugins.get_mut(&id).unwrap().source = Source::Official;
        Ok(())
    })
    .unwrap();
    again.load(true);
    assert_eq!(again.inspect_installed(&id).unwrap_err().code, "changed");
}

/// D: another version of the program: not loaded, nothing lost, back again when it fits.
#[test]
fn another_program_version() {
    let b = bench();
    let id = b.add(&pack_files("1.0.0", RULES), &Consent::default());
    for unfit in ["0.3.7", "0.5.0"] {
        let p = plugins(b.tmp.path(), unfit);
        let i = p.get(&id).unwrap();
        assert!(
            matches!(&i.state, State::Unfit(why) if why.contains(unfit)),
            "{:?}",
            i.state
        );
        assert!(i.record.enabled && !i.works());
        assert!(known(cache_path()).is_none());
        assert_eq!(p.enable(&id, true).unwrap_err().code, "refused");
        let look = p
            .inspect_path(&b.folder(&pack_files("1.0.0", RULES)))
            .unwrap();
        assert_eq!(
            p.install(&look.id, &Consent::default()).unwrap_err().code,
            "refused"
        );
    }
    let p = plugins(b.tmp.path(), "0.3.10");
    assert!(p.get(&id).unwrap().works());
    assert!(known(cache_path()).is_some());
}

/// Why one doesn't work is kept with it: read again, once, when the interface language is another.
#[test]
fn why_it_does_not_work_in_the_language_there_is() {
    use crate::i18n::speaking;
    let _chinese = speaking(Language::ZhCn);
    let b = bench();
    let id = b.add(&pack_files("1.0.0", RULES), &Consent::default());
    let p = plugins(b.tmp.path(), "0.3.7");
    let why = || match p.get(&id).unwrap().state {
        State::Unfit(why) => why,
        other => panic!("{other:?}"),
    };
    let chinese = why();
    assert!(!p.follow(|| true), "that was read already");
    let english = speaking(Language::En);
    assert!(p.follow(|| true));
    assert!(why().is_ascii() && !chinese.is_ascii(), "{}", why());
    assert!(!p.follow(|| true));
    drop(english);
    assert!(p.follow(|| true));
    assert_eq!(why(), chinese);
}

#[test]
fn permissions_are_what_was_agreed_to() {
    let b = bench();
    let id = b.add(&page_files(PAGE), &yes(&["scan.read", "basket.stage"]));
    let r = b.p.get(&id).unwrap().record;
    assert_eq!(
        r.permissions,
        BTreeMap::from([("net".into(), false), ("scan.read".into(), true)])
    );
    assert!(!r.allows(Permission::BasketStage), "not in the manifest");
    b.p.allow(&id, Permission::Net, true).unwrap();
    b.p.allow(&id, Permission::ScanRead, false).unwrap();
    b.p.hide_home(&id, false).unwrap();
    assert_eq!(
        b.p.allow(&id, Permission::BasketStage, true)
            .unwrap_err()
            .code,
        "refused"
    );
    let r = b.p.get(&id).unwrap().record;
    assert!(r.allows(Permission::Net) && !r.allows(Permission::ScanRead) && !r.hide_home);

    // another version of it: the dialog says what is new, and nothing is allowed that wasn't said
    let more =
        PAGE.replace("1.0.0", "1.1.0") + "[[permissions]]\nuse = \"basket.stage\"\nwhy = \"放\"\n";
    let look = b.look(&page_files(&more)).unwrap();
    let replaces = look.replaces.clone().unwrap();
    assert_eq!(replaces.new_permissions, [Permission::BasketStage]);
    assert!(replaces.ask_data && !replaces.same_owner);
    b.p.install(&look.id, &yes(&["scan.read"])).unwrap();
    let r = b.p.get(&id).unwrap().record;
    assert!(
        r.allows(Permission::ScanRead)
            && !r.allows(Permission::Net)
            && !r.allows(Permission::BasketStage)
    );
    assert_eq!(
        b.p.install(&look.id, &yes(&[])).unwrap_err().code,
        "preview",
        "once"
    );
}

/// What a plugin stored stays with its source.
#[test]
fn data_is_the_sources() {
    let b = bench();
    let id = b.add(&page_files(PAGE), &yes(&[]));
    let stored = b.p.dirs.storage(&id).join("store.json");
    let store = || {
        std::fs::create_dir_all(stored.parent().unwrap()).unwrap();
        std::fs::write(&stored, "{}").unwrap();
    };
    store();
    b.add(
        &page_files(&PAGE.replace("1.0.0", "1.0.1")),
        &Consent {
            keep_data: true,
            ..yes(&[])
        },
    );
    assert!(stored.exists());
    b.add(&page_files(PAGE), &yes(&[]));
    assert!(
        !stored.exists(),
        "from a file, and the user did not say it is the same one's"
    );

    // from elsewhere: never handed over, whatever is said
    store();
    let files = Files::read(&b.folder(&page_files(PAGE))).unwrap();
    let repo = |url: &str, commit: &str| Source::Repository {
        url: url.into(),
        path: String::new(),
        tag: "v1.0.0".into(),
        commit: commit.into(),
        verified: true,
        via: String::new(),
    };
    let keep = Consent {
        keep_data: true,
        ..yes(&[])
    };
    let look =
        b.p.inspect(files.clone(), repo("https://example.com/a", "1"))
            .unwrap();
    assert!(
        !look.replaces.as_ref().unwrap().same_owner && !look.replaces.as_ref().unwrap().ask_data
    );
    b.p.install(&look.id, &keep).unwrap();
    assert!(!stored.exists());
    // the same repository, another commit: its own
    store();
    let look =
        b.p.inspect(files.clone(), repo("https://example.com/a", "2"))
            .unwrap();
    assert!(look.replaces.as_ref().unwrap().same_owner);
    b.p.install(&look.id, &yes(&[])).unwrap();
    assert!(stored.exists());

    b.p.uninstall(&id, true).unwrap();
    assert!(stored.exists());
}

#[test]
fn official_ids_and_programs_without_a_window() {
    let b = bench();
    let official = page_files(&PAGE.replace("lenny.page", "spaceknife.page"));
    assert!(!b.look(&official).unwrap().problems.is_empty());
    let files = Files::read(&b.folder(&official)).unwrap();
    assert!(
        b.p.inspect(files, Source::Official)
            .unwrap()
            .problems
            .is_empty()
    );
    let files = Files::read(&b.folder(&page_files(PAGE))).unwrap();
    assert!(
        !b.p.inspect(files.clone(), Source::Official)
            .unwrap()
            .problems
            .is_empty()
    );

    let headless = Plugins::new(
        b.p.dirs.clone(),
        b.p.host.clone(),
        Err(NoCode::NoWindow),
        Vault::new(vault::Copy::Isolated, b.tmp.path().join("config")),
        no_shelf(b.tmp.path()),
    );
    let look = headless.inspect(files, Source::File).unwrap();
    assert_eq!(
        headless.install(&look.id, &yes(&[])).unwrap_err().code,
        "refused"
    );
}

/// The dialog's words follow the permissions, one by one.
#[test]
fn the_dialog_says_what_is_allowed() {
    let b = bench();
    let look = b.look(&page_files(PAGE)).unwrap();
    let say = |allowed: &[Permission]| {
        let fixed = explain::fixed_addresses(&look.manifest);
        explain::notices(
            &look.manifest,
            &look.content,
            &look.source,
            |p| allowed.contains(&p),
            fixed,
        )
    };
    let all = |n: &[Notice]| {
        n.iter()
            .map(|n| format!("{}{}", n.text, n.strong))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let both = say(&[Permission::ScanRead, Permission::Net]);
    assert!(
        all(&both).contains("api.example.com。上面这些都可能被发过去。"),
        "{}",
        all(&both)
    );
    assert!(all(&both).contains("未经核实"));
    let seen = all(&say(&[Permission::ScanRead]));
    assert!(seen.contains("它不能联网") && !seen.contains("可能被发过去"));
    let net = all(&say(&[Permission::Net]));
    assert!(net.contains("看不到你的扫描") && !net.contains("可能被发过去"));
    // one it never asked for says nothing
    assert!(!all(&say(&Permission::ALL)).contains("删除篮里放东西、"));
}

/// D: two processes (here: two managers) changing the registry at the same time.
#[test]
fn two_managers_at_once() {
    let b = bench();
    let id = b.add(&page_files(PAGE), &yes(&[]));
    b.add(&pack_files("1.0.0", RULES), &Consent::default());
    let other = plugins(b.tmp.path(), "0.3.8");
    std::thread::scope(|s| {
        s.spawn(|| (0..20).for_each(|i| b.p.allow(&id, Permission::Net, i % 2 == 0).unwrap()));
        s.spawn(|| (0..21).for_each(|i| other.enable("lenny.pack", i % 2 == 1).unwrap()));
    });
    b.p.load(true);
    assert!(!b.p.stale());
    assert!(!b.p.get(&id).unwrap().record.allows(Permission::Net));
    assert!(!b.p.get("lenny.pack").unwrap().record.enabled);
    other.enable("lenny.pack", true).unwrap();
    assert!(b.p.stale() || b.p.get("lenny.pack").unwrap().record.enabled);
}

const ASKS: &str = "manifest = 1\nid = \"lenny.page\"\nversion = \"1.0.0\"\nname = \"页面\"\n[requires]\napi = 1\n[page]\nentry = \"index.html\"\n[[permissions]]\nuse = \"net\"\nwhy = \"发\"\n[[endpoints]]\nid = \"model\"\ntitle = \"模型\"\n[[endpoints]]\nid = \"fixed\"\ntitle = \"更新\"\nurl = \"https://api.example.com/v1\"\n[[secrets]]\nid = \"key\"\ntitle = \"密钥\"\nendpoint = \"model\"\nheader = \"Authorization\"\nformat = \"Bearer {}\"\n[[settings]]\nkey = \"n\"\ntype = \"number\"\ntitle = \"个数\"\ndefault = 3\nmin = 1\nmax = 9\n";

/// Addresses, keys and settings the user fills in: only what the manifest asks for, the key only
/// for the address it was typed for.
#[test]
fn what_the_user_fills_in() {
    let b = bench();
    let id = b.add(&page_files(ASKS), &yes(&["net"]));
    let a = |u: &str| Address::parse(u).unwrap();
    let state = || b.p.get(&id).unwrap().secret("key");
    assert!(
        b.p.set_secret(&id, "key", Some("sk-1")).is_err(),
        "the address first"
    );
    assert!(
        b.p.set_endpoint(&id, "fixed", Some((&a("https://evil.test"), Reach::Public)))
            .is_err()
    );
    assert!(
        b.p.set_endpoint(&id, "none", Some((&a("https://evil.test"), Reach::Public)))
            .is_err()
    );
    b.p.set_endpoint(
        &id,
        "model",
        Some((&a("https://one.test/v1/"), Reach::Public)),
    )
    .unwrap();
    assert_eq!(state(), KeyState::None);
    b.p.set_secret(&id, "key", Some(" sk-1 ")).unwrap();
    assert_eq!(
        (state(), key_of(&b.p, &id).as_deref()),
        (KeyState::Ready, Some("sk-1"))
    );
    for bad in ["a\nHost: b", "é", &"x".repeat(3000)] {
        assert!(b.p.set_secret(&id, "key", Some(bad)).is_err());
    }
    // nothing of the key in the record
    assert!(
        !std::fs::read_to_string(&b.p.dirs.registry)
            .unwrap()
            .contains("sk-1")
    );

    b.p.set_endpoint(&id, "model", Some((&a("https://two.test"), Reach::Public)))
        .unwrap();
    assert_eq!(state(), KeyState::OtherAddress);
    b.p.confirm_secret(&id, "key").unwrap();
    assert_eq!(state(), KeyState::Ready);

    let value = || b.p.get(&id).unwrap().settings()["n"].clone();
    assert_eq!(value(), 3.0);
    b.p.set_setting(&id, "n", &5.into()).unwrap();
    assert_eq!(value(), 5);
    for bad in [
        serde_json::json!(10),
        serde_json::json!("5"),
        serde_json::Value::Null,
    ] {
        assert!(b.p.set_setting(&id, "n", &bad).is_err());
    }

    // a new version of the same plugin: what it still asks for goes on, the rest is forgotten
    let next = ASKS.replace("1.0.0", "1.1.0").replace("max = 9", "max = 4");
    let keep = Consent {
        keep_data: true,
        ..yes(&["net"])
    };
    b.add(&page_files(&next), &keep);
    assert_eq!(
        (state(), value()),
        (KeyState::Ready, serde_json::json!(3.0))
    );
    // another one with the same id: nothing of it
    b.add(&page_files(ASKS), &yes(&["net"]));
    assert_eq!((state(), key_of(&b.p, &id)), (KeyState::None, None));
    b.p.set_endpoint(
        &id,
        "model",
        Some((&a("http://127.0.0.1:1"), Reach::Loopback)),
    )
    .unwrap();
    b.p.set_secret(&id, "key", Some("sk-2")).unwrap();
    b.p.uninstall(&id, true).unwrap();
    assert_eq!(key_of(&b.p, &id), None);
}

/// Holds the first change that gets to `place` there until `meanwhile` is done, or for as long as that
/// waits for it.
fn held_at<T: Send>(
    p: &Plugins,
    place: &'static str,
    change: impl FnOnce(&Plugins) -> T + Send,
    meanwhile: impl FnOnce(&Plugins) + Send,
) -> T {
    use std::sync::mpsc::channel;
    use std::time::Duration;
    let long = Duration::from_secs(10);
    let ((there, is_there), (go, may_go)) = (channel::<()>(), channel::<()>());
    let first = std::sync::Mutex::new(Some((there, may_go)));
    *p.at.lock() = Some(Arc::new(move |at| {
        if at != place {
            return;
        }
        let first = first.lock().unwrap().take();
        if let Some((there, may_go)) = first {
            there.send(()).unwrap();
            may_go.recv_timeout(long).unwrap();
        }
    }));
    let (done, is_done) = channel::<()>();
    std::thread::scope(|s| {
        let changed = s.spawn(|| change(p));
        is_there.recv_timeout(long).unwrap();
        s.spawn(move || {
            meanwhile(p);
            done.send(()).ok();
        });
        // (what has to wait for the one that is held gets its turn after it)
        is_done.recv_timeout(Duration::from_millis(500)).ok();
        go.send(()).unwrap();
        changed.join().unwrap()
    })
}

/// What the user switched off is off, whatever else is changed at the same time (review 44-01).
#[test]
fn what_is_switched_off_stays_off() {
    let b = bench();
    let id = b.add(&page_files(PAGE), &yes(&["scan.read", "net"]));
    let allows = |x| b.p.get(&id).unwrap().record.allows(x);
    assert!(b.p.on() && allows(Permission::ScanRead));
    // the switch over all of them, while the plugins are read again for something else
    let hide = |p: &Plugins| p.hide_home(&id, false).unwrap();
    held_at(&b.p, "load", hide, |p| {
        p.load(false);
    });
    assert!(!b.p.on(), "it switched itself on again");
    held_at(&b.p, "load", hide, |p| {
        p.load(true);
    });
    assert!(b.p.on());

    // switched on and off again before all was read: what the settings say then holds, wherever the
    // first of the two is by then
    let wanted = std::sync::atomic::AtomicBool::new(false);
    let says = || wanted.load(Ordering::SeqCst);
    for place in ["load", "reading"] {
        for on in [false, true] {
            b.p.load(on);
            wanted.store(!on, Ordering::SeqCst);
            held_at(
                &b.p,
                place,
                |p| p.follow(says),
                |p| {
                    wanted.store(on, Ordering::SeqCst);
                    p.follow(says);
                },
            );
            assert_eq!(b.p.on(), on, "{place}");
        }
    }
    b.p.load(true);

    // a permission, while the plugin is switched on; its files were changed, so it isn't
    std::fs::write(b.p.dirs.files(&id).join("index.html"), "other").unwrap();
    let on = |p: &Plugins| p.enable(&id, true).unwrap_err().code;
    let taken = |p: &Plugins| p.allow(&id, Permission::ScanRead, false).unwrap();
    assert_eq!(held_at(&b.p, "enable", on, taken), "changed");
    assert!(!allows(Permission::ScanRead), "it may again");
    assert!(allows(Permission::Net));
}
