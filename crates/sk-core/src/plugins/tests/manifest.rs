use super::*;

fn files(paths: &[(&str, &str)]) -> Files {
    let mut c = package::Collector::default();
    for (p, text) in paths {
        assert!(c.wants(p).unwrap());
        c.add(p, text.as_bytes().to_vec()).unwrap();
    }
    c.done()
}

fn page() -> Files {
    files(&[
        ("web/index.html", "<p>"),
        ("icon.svg", "<svg/>"),
        ("rules/a.toml", ""),
        ("rules/b.toml", ""),
        ("rules/deep/c.toml", ""),
    ])
}

const HEAD: &str = "manifest = 1\nid = \"lenny.test\"\nversion = \"1.2.0\"\nname = \"测试\"\n";

fn with(rest: &str) -> Result<Manifest, Refused> {
    Manifest::parse(&format!("{HEAD}{rest}"), &page())
}

const PAGE: &str = "[requires]\napi = 1\n[page]\nentry = \"web/index.html\"\n";

fn host(version: &str) -> Host {
    Host::new(version)
}

/// The example of docs/plugins.md, section 4, as it stands there.
#[test]
fn the_example_in_the_design_reads() {
    let doc = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../docs/plugins.md"
    ))
    .unwrap();
    let start = doc.find("```toml\nmanifest = 1").unwrap() + 8;
    let text = &doc[start..start + doc[start..].find("```").unwrap()];
    let files = files(&[
        ("web/index.html", ""),
        ("icon.svg", ""),
        ("rules/a.toml", ""),
        ("templates/a.sktpl", ""),
        ("colors.toml", ""),
    ]);
    let m = Manifest::parse(text, &files).unwrap();
    assert_eq!(m.id, "example.ai-chat");
    assert_eq!(m.name.get("en-US"), "AI assistant");
    assert_eq!(m.name.get("zh-CN"), "AI 助手");
    assert_eq!(m.permissions.len(), 3);
    assert_eq!(m.contents.insights, ["rules/a.toml"]);
    assert!(m.has_code());
    assert_eq!(m.secrets[0].endpoint, "model");
    assert_eq!(
        m.page.as_ref().unwrap().opens,
        [Opens::Left, Opens::Tab, Opens::Right]
    );
    assert_eq!(m.page.as_ref().unwrap().width, 420);
    assert_eq!(m.places()[1].0, Place::ScanDone);
}

#[test]
fn where_it_is_offered() {
    let command = |id: &str, when: &str, places: &str| {
        format!(
            "[[commands]]\nid = \"{id}\"\ntitle = \"看看\"\nwhen = \"{when}\"\nplaces = [{places}]\n"
        )
    };
    let m = with(PAGE).unwrap();
    assert_eq!(m.page.as_ref().unwrap().opens, [Opens::Right, Opens::Left]);
    let old = with(&(PAGE.to_owned() + "opens = [\"tab\", \"panel\"]\n")).unwrap();
    let old = old.page.unwrap().opens;
    assert_eq!(old, [Opens::Tab, Opens::Right, Opens::Left]);
    assert_eq!(m.places().len(), 1); // the title bar, without asking

    let all = PAGE.to_owned()
        + "opens = [\"tab\"]\n"
        + &command("a", "always", "\"start\", \"scan-done\"")
        + &command("b", "selection", "\"details\"");
    let m = with(&all).unwrap();
    assert_eq!(m.page.as_ref().unwrap().opens, [Opens::Tab]);
    let places = m.places();
    let said: Vec<_> = places
        .iter()
        .map(|(p, c)| (p.as_str(), c.map_or("", |c| c.id.as_str())))
        .collect();
    let want = [
        ("title", ""),
        ("start", "a"),
        ("scan-done", "a"),
        ("details", "b"),
    ];
    assert_eq!(said, want);

    for (bad, why) in [
        (command("a", "always", "\"title\""), "title"),
        (command("a", "always", "\"toolbar\""), "toolbar"),
        (command("a", "scan", "\"start\""), "对不上"),
        (command("a", "scan", "\"details\""), "对不上"),
        (command("a", "selection", "\"scan-done\""), "对不上"),
        (command("a", "always", "\"start\", \"start\""), "只能有一个"),
        (
            command("a", "always", "\"start\"") + &command("b", "always", "\"start\""),
            "只能有一个",
        ),
        ("opens = [\"window\"]\n".to_owned(), "window"),
        ("opens = [\"tab\", \"tab\"]\n".to_owned(), "两次"),
        ("opens = [\"panel\", \"right\"]\n".to_owned(), "两次"),
        ("width = 5000\n".to_owned(), "280"),
        ("height = -1\n".to_owned(), "120"),
    ] {
        let said = with(&(PAGE.to_owned() + &bad)).unwrap_err().problems;
        assert!(said.len() == 1 && said[0].contains(why), "{bad}: {said:?}");
    }
}

#[test]
fn unknown_fields_and_names_are_errors() {
    assert!(with(PAGE).is_ok());
    for rest in [
        format!("licence = \"MIT\"\n{PAGE}"),
        format!("{PAGE}title = \"x\"\n"),
        PAGE.replace("api = 1", "api = 1\nplatform = [\"linux\"]"),
        PAGE.replace("api = 1", "api = 1\nplatforms = [\"bsd\"]"),
        PAGE.replace("api = 1", "api = 0"),
        PAGE.replace("api = 1", ""),
        format!("{PAGE}[[permissions]]\nuse = \"scan.delete\"\nwhy = \"x\"\n"),
        format!("{PAGE}[[permissions]]\nuse = \"scan.read\"\n"),
        format!("{PAGE}[[permissions]]\nuse = \"scan.read\"\nwhy = \" \"\n"),
        format!(
            "{PAGE}[[permissions]]\nuse = \"scan.read\"\nwhy = \"x\"\n[[permissions]]\nuse = \"scan.read\"\nwhy = \"x\"\n"
        ),
        format!("{PAGE}[[commands]]\nid = \"a\"\ntitle = \"A\"\nwhen = \"never\"\n"),
        format!("{PAGE}[[commands]]\nid = \"a\"\ntitle = \"A\"\nshortcut = \"Ctrl+Q\"\n"),
        format!("{PAGE}[wasm]\nentry = \"a.wasm\"\n"),
        PAGE.replace("web/index.html", "web/other.html"),
        PAGE.replace("web/index.html", "../index.html"),
        PAGE.replace("web/index.html", "icon.svg"),
        format!("i18n.english_long.name = \"x\"\n{PAGE}"),
        format!("i18n.en.title = \"x\"\n{PAGE}"),
        format!("i18n.en.name = \"x\"\ni18n.EN.name = \"y\"\n{PAGE}"),
        format!("homepage = \"javascript:alert(1)\"\n{PAGE}"),
        format!("homepage = \"http://example.com\"\n{PAGE}"),
    ] {
        assert!(with(&rest).is_err(), "{rest}");
    }
}

#[test]
fn ids() {
    for ok in ["lenny.a", "a.b.c", "my-org.tool-2", "0x.y"] {
        assert!(id_ok(ok), "{ok}");
    }
    let long = format!("a.{}", "b".repeat(59));
    for bad in [
        "",
        "nodot",
        ".a",
        "a.",
        "a..b",
        "A.b",
        "a_b.c",
        "a.b/c",
        "a.b\\c",
        "../a.b",
        "-a.b",
        "a.-b",
        "a-.b",
        "con.a",
        "nul.x",
        "com1.tool",
        "a.b ",
        "a\u{430}.b",
        "a.b\n",
        long.as_str(),
    ] {
        assert!(!id_ok(bad), "{bad:?}");
    }
}

/// Text that isn't what it looks like: controls, and marks that turn the text around them.
#[test]
fn invisible_characters_are_refused() {
    for bad in [
        "a\u{202e}b",
        "a\u{200b}b",
        "a\tb",
        "a\u{2066}b",
        "a\u{feff}b",
        "a\u{e0041}b",
    ] {
        let text = format!("{HEAD}{PAGE}").replace("测试", &bad.replace('\t', "\\t"));
        assert!(Manifest::parse(&text, &page()).is_err(), "{bad:?}");
    }
    let long = format!("{HEAD}{PAGE}").replace("测试", &"长".repeat(41));
    assert!(Manifest::parse(&long, &page()).is_err());
}

#[test]
fn a_newer_format_says_so() {
    let r = Manifest::parse("manifest = 2\nwhatever = true", &page()).unwrap_err();
    assert!(r.newer);
    assert!(
        !Manifest::parse("manifest = \"1\"", &page())
            .unwrap_err()
            .newer
    );
    assert!(!Manifest::parse("id = \"a.b\"", &page()).unwrap_err().newer);
}

#[test]
fn which_program_a_version_needs() {
    let need = |requires: &str| with(&PAGE.replace("api = 1", requires)).unwrap();
    let m = need("api = 1\nhost = \">=0.3.8, <0.5\"");
    assert_eq!(m.unfit(&host("0.3.8")), None);
    assert_eq!(m.unfit(&host("0.4.12")), None);
    // a build before the release of 0.3.8 counts as 0.3.8
    assert_eq!(m.unfit(&host("0.3.8-dev.2+abc")), None);
    assert!(m.unfit(&host("0.3.7")).unwrap().contains("0.3.7"));
    // compared as numbers, not as text (0.3.10 is after 0.3.8)
    assert_eq!(m.unfit(&host("0.3.10")), None);
    assert!(m.unfit(&host("0.5.0")).is_some());
    assert!(need("api = 2").unfit(&host("0.3.8")).is_some());
    let other = if cfg!(windows) { "linux" } else { "windows" };
    assert!(
        need(&format!("api = 1\nplatforms = [\"{other}\"]"))
            .unfit(&host("0.3.8"))
            .is_some()
    );
    for bad in [
        "0.3.8",
        "^0.3",
        "~0.3",
        "*",
        "0.3.*",
        ">=0.3.8-beta",
        "newest",
        ">=0.3.8,",
        ">=1 >=2",
    ] {
        assert!(
            with(&PAGE.replace("api = 1", &format!("api = 1\nhost = \"{bad}\""))).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn versions() {
    for ok in ["1.0.0", "0.1.0-beta.1"] {
        assert!(parse_version(ok).is_some());
    }
    for bad in ["1.0", "v1.0.0", "1.0.0+build", "1.0.0 ", ""] {
        assert!(parse_version(bad).is_none(), "{bad}");
    }
}

const NET: &str = "[[permissions]]\nuse = \"net\"\nwhy = \"x\"\n";

#[test]
fn fixed_addresses() {
    let with_url = |url: &str| {
        with(&format!(
            "{PAGE}{NET}[[endpoints]]\nid = \"a\"\ntitle = \"A\"\nurl = \"{url}\"\n"
        ))
    };
    for ok in [
        "https://api.example.com/",
        "https://api.example.com/v1/chat",
        "https://example.com:8443",
    ] {
        assert!(with_url(ok).is_ok(), "{ok}");
    }
    for bad in [
        "http://api.example.com/",
        "https://localhost/",
        "https://a.localhost/",
        "https://127.0.0.1/",
        "https://2130706433/",
        "https://0x7f.1/",
        "https://[::1]/",
        "https://user@example.com/",
        "https://user:pw@example.com/",
        "https://example.com/?key=1",
        "https://example.com/#a",
        "https://example.com/../x",
        "https://example.com//x",
        "https://example.com/%2e%2e/",
        "https://example.com\\\\@evil.test/",
        "https://EXAMPLE.com/",
        "https://exa mple.com/",
        "https://example.com:0/",
        "https://example.com:99999/",
        "https://printer.local/",
        "https://metadata.google.internal/",
        "ftp://example.com/",
        "https://",
    ] {
        assert!(with_url(bad).is_err(), "{bad}");
    }
}

#[test]
fn network_and_addresses_go_together() {
    assert!(with(&format!("{PAGE}{NET}")).is_err());
    assert!(with(&format!("{PAGE}[[endpoints]]\nid = \"a\"\ntitle = \"A\"\n")).is_err());
}

#[test]
fn keys() {
    let with_key = |rest: &str| {
        with(&format!(
            "{PAGE}{NET}[[endpoints]]\nid = \"m\"\ntitle = \"M\"\n[[secrets]]\nid = \"k\"\ntitle = \"K\"\n{rest}"
        ))
    };
    assert!(
        with_key("endpoint = \"m\"\nheader = \"Authorization\"\nformat = \"Bearer {}\"\n").is_ok()
    );
    assert!(with_key("endpoint = \"m\"\nheader = \"x-api-key\"\n").is_ok());
    for bad in [
        "endpoint = \"other\"\nheader = \"Authorization\"\n",
        "endpoint = \"m\"\nheader = \"Host\"\n",
        "endpoint = \"m\"\nheader = \"cookie\"\n",
        "endpoint = \"m\"\nheader = \"Sec-Fetch-Site\"\n",
        "endpoint = \"m\"\nheader = \"Proxy-Authorization\"\n",
        "endpoint = \"m\"\nheader = \"A: b\"\n",
        "endpoint = \"m\"\nheader = \"X-Key\"\nformat = \"no place\"\n",
        "endpoint = \"m\"\nheader = \"X-Key\"\nformat = \"{} {}\"\n",
        "endpoint = \"m\"\nheader = \"X-Key\"\nformat = \"a\\r\\nHost: b {}\"\n",
    ] {
        assert!(with_key(bad).is_err(), "{bad}");
    }
}

#[test]
fn settings() {
    let one = |rest: &str| {
        with(&format!(
            "{PAGE}[[settings]]\nkey = \"a\"\ntitle = \"A\"\n{rest}"
        ))
    };
    for ok in [
        "type = \"text\"",
        "type = \"number\"\ndefault = 3\nmin = 1\nmax = 5",
        "type = \"switch\"\ndefault = true",
        "type = \"choice\"\ndefault = \"x\"\noptions = [{ value = \"x\", title = \"X\" }, { value = \"y\", title = \"Y\" }]",
    ] {
        assert!(one(ok).is_ok(), "{ok}");
    }
    for bad in [
        "type = \"password\"",
        "type = \"text\"\ndefault = 3",
        "type = \"text\"\nmin = 3",
        "type = \"number\"\ndefault = 9\nmax = 5",
        "type = \"number\"\ndefault = nan",
        "type = \"number\"\nmin = 5\nmax = 1",
        "type = \"switch\"\ndefault = \"yes\"",
        "type = \"choice\"\noptions = [{ value = \"x\", title = \"X\" }]",
        "type = \"choice\"\ndefault = \"z\"\noptions = [{ value = \"x\", title = \"X\" }, { value = \"y\", title = \"Y\" }]",
    ] {
        assert!(one(bad).is_err(), "{bad}");
    }
}

#[test]
fn an_extension_pack_brings_content_and_asks_for_nothing() {
    let pack = "[requires]\napi = 1\n[contents]\ninsights = [\"rules/*.toml\"]\n";
    let m = with(pack).unwrap();
    assert!(!m.has_code());
    // `*` stays in its folder
    assert_eq!(m.contents.insights, ["rules/a.toml", "rules/b.toml"]);
    assert!(
        with(&format!(
            "{pack}[[permissions]]\nuse = \"scan.read\"\nwhy = \"x\"\n"
        ))
        .is_err()
    );
    assert!(with("[requires]\napi = 1\n").is_err());
    for pattern in [
        "*/a.toml",
        "**/a.toml",
        "rules/*.txt",
        "none/*.toml",
        "rules/*a*.toml",
        "../*.toml",
    ] {
        assert!(
            with(&pack.replace("rules/*.toml", pattern)).is_err(),
            "{pattern}"
        );
    }
}

/// What these answer says whether a path is in a scan: only with `scan.read`.
#[test]
fn some_permissions_need_the_scans() {
    let asks = |p: &str| format!("[[permissions]]\nuse = \"{p}\"\nwhy = \"要\"\n");
    let parse = |more: String| Manifest::parse(&format!("{HEAD}{PAGE}{more}"), &page());
    for one in ["view.control", "basket.stage"] {
        let Err(e) = parse(asks(one)) else {
            panic!("taken")
        };
        assert!(
            e.problems.len() == 1
                && e.problems[0].contains(&format!("要 {one} 的，也要声明 scan.read")),
            "{e:?}"
        );
        parse(asks("scan.read") + &asks(one)).unwrap();
    }
}
