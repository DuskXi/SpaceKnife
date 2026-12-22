//! The Everything-compatible filter language (docs/filter-syntax-everything.md): canonical forms,
//! equivalent spellings, every diagnostic with its place, unfinished conditions, completion, and
//! the five properties on random input.

use sk_protocol::filter::*;
use sk_protocol::filter_expr::{Expr, NumField, Text, TextKind};
use sk_protocol::filter_syntax::{CompiledVocab, default_vocab};

fn parse(text: &str) -> FilterParse {
    CompiledVocab::builtin().parse_everything(text, None)
}

fn typed(text: &str) -> FilterParse {
    let end = text.encode_utf16().count() as u32;
    CompiledVocab::builtin().parse_everything(text, Some(end))
}

fn canon(text: &str) -> String {
    let p = parse(text);
    match p.query {
        Some(q) => q.canonical,
        None => panic!("{text:?}: {:?}", p.diagnostics),
    }
}

fn expr(text: &str) -> Expr {
    parse(text).query.unwrap_or_else(|| panic!("{text}")).expr
}

#[test]
fn canonical_forms() {
    for (text, want) in [
        ("", ""),
        ("   ", ""),
        ("*", ""),
        ("file:", ""),
        ("Foo", "foo"),
        ("foo  bar", "bar foo"),
        ("a b|c", "a b|c"),
        ("<a b>|c", "<a b>|c"),
        ("c | <b   a>", "<a b>|c"),
        ("!foo", "!foo"),
        ("!!foo", "foo"),
        ("! foo", "!foo"),
        ("!<a b>", "!a|!b"),
        ("!<a|b>", "!a !b"),
        ("*.JPG", "*.jpg"),
        ("\"foo bar\"", "\"foo bar\""),
        ("foo\" \"bar", "\"foo bar\""),
        ("*foo*", "foo"),
        (
            "startwith:FOO | <size:>1MB ext:.PNG>",
            "<ext:png size:>1mb>|foo*",
        ),
        ("wfn:readme", "wfn:readme"),
        ("case:Foo", "case:Foo"),
        ("ww:Foo", "ww:foo"),
        // files and folders
        ("file:foo", "file:foo"),
        ("file: foo", "file:foo"),
        ("file:foo bar", "file: bar foo"),
        ("<file:foo> bar", "<file:foo> bar"),
        ("file:foo|bar", "bar|file:foo"),
        ("folder:foo", "folder:foo"),
        ("folder:foo size:>1gb", "folder: foo size:>1gb"),
        ("<folder:foo> size:>1gb", "<folder:foo> size:>1gb"),
        ("folder:<a|b>", "folder:a|folder:b"),
        ("!folder:foo", "!folder:foo"),
        ("!folder: foo", "file:foo"),
        ("!<folder: a b>", "!<folder: a b>"),
        ("folder:!foo", "folder: !foo"),
        ("folder:", ""),
        ("nofolders:foo", "file:foo"),
        ("attrib:hd", "folder:attrib:h"),
        ("!attrib:d x", "file:x"),
        ("empty:", "empty:"),
        ("childcount:0", "empty:"),
        ("empty: foo", "empty: foo"),
        ("!empty:", "!empty:"),
        ("child:*.sln size:>1gb", "child:*.sln size:>1gb"),
        ("<child:*.sln> size:>1gb", "<child:*.sln> size:>1gb"),
        ("child:<a|b>", "child:a|child:b"),
        // paths
        ("photos\\beach", "photos\\beach"),
        ("photos/beach", "photos\\beach"),
        ("path:photos", "path:photos"),
        ("path:a\\b", "a\\b"),
        ("d:", "d:"),
        ("C:\\Users\\lenny\\", "c:\\users\\lenny\\"),
        ("\"C:\\Program Files\\\"", "\"c:\\program files\\\""),
        ("photos\\*.jpg", "photos\\*.jpg"),
        ("**\\photos\\*.jpg", "photos\\*.jpg"),
        ("path:*photos*", "path:*photos*"),
        ("parent:C:\\Users\\Lenny\\", "parent:c:\\users\\lenny"),
        ("infolder:D:", "parent:d:\\"),
        ("ancestor:/home/lenny", "ancestor:\\home\\lenny"),
        ("ancestor:/", "ancestor:\\"),
        ("folder:wfn:path:c:\\temp\\", "ancestor:c:\\temp"),
        // extensions, classes, tags, attributes
        ("ext:jpg;.png;*.GIF", "ext:gif;jpg;png"),
        ("ext:jpg|ext:png", "ext:jpg;png"),
        ("file:*.jpg", "ext:jpg"),
        ("file:.jpg", "file:.jpg"),
        ("ext:j*", "file:.j"),
        ("!ext:jpg !ext:png", "!ext:jpg;png"),
        ("ext:tar.gz", "ext:tar.gz"),
        ("ext:", "!ext:?*"),
        ("folder:*.app", "folder:*.app"),
        ("exe:", "exe:"),
        ("ext:msp;msi;exe;cmd;bat;scr", "exe:"),
        ("image:", "pic:"),
        ("!audio:", "!audio:"),
        ("audio:live", "audio: live"),
        ("class:Video;音频", "class:audio;video"),
        ("class:\"System files\"", "class:exec"),
        ("tag:blue;red", "tag:red;blue"),
        ("tag:all", "tag:red;yellow;green;blue"),
        ("attrib:RH", "attrib:hr"),
        ("attrib:h attrib:r", "attrib:hr"),
        ("!attrib:rh", "!attrib:h|!attrib:r"),
        ("attrib:l", "attrib:l"),
        // numbers
        ("size:>1gb", "size:>1gb"),
        ("size:<10gb size:>1gb", "size:>1gb size:<10gb"),
        ("size:1kb", "size:>=1kb size:<2kb"),
        ("size:=1kb", "size:=1kb"),
        ("size:1024", "size:=1kb"),
        ("size:1025", "size:=1025b"),
        ("size:!1kb", "size:<1kb|size:>=2kb"),
        ("size:1mb..2mb", "size:>=1mb size:<=2mb"),
        ("size:1mb-2mb", "size:>=1mb size:<=2mb"),
        ("size:..2mb", "size:<=2mb"),
        ("size:2mb..", "size:>=2mb"),
        ("size:1.5gb", "size:>=1536mb size:<1717986919b"),
        ("size:empty", "size:<=0b"),
        ("size:tiny", "size:>0b size:<=10kb"),
        ("size:>large", "size:>16mb"),
        ("size:gigantic", "size:>128mb"),
        (
            "size:1kb;3kb",
            "<size:>=1kb size:<2kb>|<size:>=3kb size:<4kb>",
        ),
        ("!size:>1mb", "size:<=1mb"),
        ("size:>=0", ""),
        ("sizeondisk:>1mb", "size-on-disk:>1mb"),
        ("len:>20", "len:>20"),
        ("len:5", "len:=5"),
        ("parents:3", "depth:=3"),
        ("childfilecount:>10", "childfilecount:>10"),
        // dates
        ("dm:2024", "dm:2024"),
        ("dm:=2024", "dm:2024"),
        ("dm:2024-01..2024-12", "dm:2024"),
        ("dm:>=2024 dm:<2025", "dm:2024"),
        ("dm:>2024", "dm:>=2025"),
        ("dm:<=2024-05", "dm:<2024-06"),
        ("dm:2023..2024-05", "dm:>=2023 dm:<2024-06"),
        ("dm:2023-2024", "dm:>=2023 dm:<2025"),
        ("dm:..2023", "dm:<2024"),
        ("date-modified:TODAY", "dm:today"),
        ("dm:thisweek", "dm:thisweek"),
        ("dm:pastweek", "dm:lastweek"),
        ("dm:last14days", "dm:last2weeks"),
        ("dm:<last1year", "dm:<last1year"),
        ("dm:>nextweek", "dm:>nextweek"),
        ("dm:next2days", "dm:next2days"),
        ("dm:unknown", "dm:unknown"),
        ("!dm:unknown", "!dm:unknown"),
        ("dc:monday;friday", "dc:friday|dc:monday"),
        ("!dm:today", "!dm:<tomorrow|!dm:>=today"),
        ("dm:2024-05-01T10:30", "dm:2024-05-01T10:30"),
        // characters that stand for themselves
        ("x&y", "\"x&y\""),
        ("x&amp:y", "\"x&y\""),
        ("xamp:y", "\"x&y\""),
        ("a#38:b", "\"a&b\""),
        ("a&#x26:b", "\"a&b\""),
        ("foo&sp:bar", "\"foo bar\""),
        ("&excl:bang", "\"!bang\""),
        ("foo!bar", "\"foo!bar\""),
        ("a&ast:b", "a&ast:b"),
        ("nowildcards:a*b", "a&ast:b"),
        ("a&quot:b c", "a&quot:b c"),
        ("\"a \"&quot:b", "\"a \"&quot:\"b\""),
        ("a&#92:b", "a&#92:b"),
        ("12:30", "\"12:30\""),
        ("\"a;b\"", "\"a;b\""),
        // regular expressions
        ("regex:^Foo|bar$", "regex:\"^Foo|bar$\""),
        ("regex:\"a b\"", "regex:\"a b\""),
        ("<regex:\"^a|b\">|c", "c|regex:\"^a|b\""),
        ("<regex:^foo|a> c", "c regex:\"^foo|a\""),
        ("<b <regex:a.*>>", "b regex:\"a.*\""),
        ("path:regex:x", "path:regex:\"x\""),
        ("regex:a\\\\b", "regex:\"a\\\\b\""),
        ("case:child:regex:^A", "child:case:regex:\"^A\""),
        // nothing at all
        ("foo !*", "!*"),
        ("foo|*", ""),
    ] {
        assert_eq!(canon(text), want, "{text:?}");
        assert_eq!(canon(want), want, "again: {want:?}");
        assert_eq!(expr(want), expr(text), "{text:?} -> {want:?}");
    }
}

#[test]
fn trees() {
    let own = |p: &str| Expr::Text(Text::own_glob(p));
    let lent = |p: &str| {
        Expr::Text(Text {
            own: false,
            ..Text::own_glob(p)
        })
    };
    assert_eq!(expr("foo"), lent("*foo*"));
    assert_eq!(expr("file:foo"), own("*foo*"));
    assert_eq!(expr("folder:foo"), Expr::InFolder(Box::new(own("*foo*"))));
    assert_eq!(
        expr("child:a*"),
        Expr::InFolder(Box::new(Expr::Child(Text::own_glob("a*"))))
    );
    assert_eq!(
        expr("folder: size:>1kb <file|x>"),
        Expr::InFolder(Box::new(Expr::And(vec![
            Expr::Or(vec![own("*file*"), own("*x*")]),
            Expr::Num {
                field: NumField::Size,
                lo: Some(1025),
                hi: None
            },
        ])))
    );
    let path = |p: &str| {
        Expr::Text(Text {
            kind: TextKind::Glob,
            pattern: p.into(),
            path: true,
            case: false,
            own: false,
        })
    };
    assert_eq!(expr("a\\b"), path("**a/b**"));
    assert_eq!(expr("\\a\\*.x"), path("**/a/*.x"));
    assert_eq!(expr("a\\*.x"), path("**/a/*.x"));
    assert_eq!(expr("a\\**\\b*"), path("**/a/**/b*"));
    assert_eq!(expr("wfn:C:\\a?"), path("c:/a?"));
}

fn errors(p: &FilterParse) -> Vec<(FilterErrorCode, &str)> {
    p.diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Error)
        .map(|d| (d.code, d.text.as_str()))
        .collect()
}

#[test]
fn diagnostics() {
    use FilterErrorCode::*;
    for (text, code, at, expected) in [
        ("foo|", Incomplete, "|", vec![]),
        ("|foo", Incomplete, "|", vec![]),
        ("a||b", Incomplete, "|", vec![]),
        ("a !", Incomplete, "!", vec![]),
        ("size:", Incomplete, "", vec![]),
        ("size:>", Incomplete, ">", vec![]),
        ("dm:", Incomplete, "", vec![]),
        ("case:", Incomplete, "case:", vec![]),
        ("child:", Incomplete, "child:", vec![]),
        ("regex:", Incomplete, "regex:", vec![]),
        ("\"\"", Incomplete, "\"\"", vec![]),
        ("a \"b c", UnterminatedQuote, "\"b c", vec![]),
        ("foo:bar", UnknownFunction, "foo:", vec![]),
        ("sizes:1kb", UnknownFunction, "sizes:", vec!["size:"]),
        (
            ":class:video",
            UnknownFunction,
            ":class:video",
            vec!["class:"],
        ),
        ("dupe:", UnsupportedFunction, "dupe:", vec![]),
        ("content:\"a b\"", UnsupportedFunction, "content:", vec![]),
        ("type:text", UnsupportedFunction, "type:", vec!["class:"]),
        ("<a b", UnclosedGroup, "<", vec![]),
        ("a>", UnmatchedClose, ">", vec![]),
        (">1gb", UnmatchedClose, ">", vec!["size:>1gb"]),
        ("regex:a(b", BadRegex, "(", vec![]),
        ("regex:(?=a)", BadRegex, "(?=", vec![]),
        ("regex:(a)\\1", BadRegex, "\\1", vec![]),
        ("dm:2024-13", BadDate, "2024-13", vec![]),
        ("dm:soon", BadDate, "soon", vec![]),
        ("dm:<2days", BadDate, "2days", vec!["last2days"]),
        (
            "dm:03/04/2024",
            AmbiguousDate,
            "03/04/2024",
            vec!["2024-03-04", "2024-04-03"],
        ),
        ("parent:many", NeedFullPath, "many", vec![]),
        ("ancestor:c:foo", NeedFullPath, "c:foo", vec![]),
        ("file: folder:a", BadCombination, "folder:", vec![]),
        ("folder:ext:jpg", BadCombination, "jpg", vec![]),
        ("empty: audio:", BadCombination, "audio:", vec![]),
        ("regex:wfn:a", BadCombination, "a", vec![]),
        ("size:dm:today", BadCombination, "dm:", vec![]),
        ("child:a\\b", BadCombination, "a\\b", vec![]),
        ("size:2mb..1mb", EmptyRange, "2mb..1mb", vec![]),
        ("size:<0", EmptyRange, "0", vec![]),
        ("size:>gigantic", EmptyRange, "gigantic", vec![]),
        ("dm:2024..2023", EmptyRange, "2024..2023", vec![]),
        ("dm:>last2weeks", EmptyRange, "last2weeks", vec![]),
        ("size:abc", BadNumber, "abc", vec![]),
        ("size:-1", BadNumber, "-1", vec![]),
        ("size:1.5", BadNumber, "1.5", vec![]),
        ("len:5kb", BadNumber, "5kb", vec![]),
        (
            "size:1x",
            UnknownUnit,
            "1x",
            vec!["b", "kb", "mb", "gb", "tb", "pb"],
        ),
        ("size:99999999pb", OutOfRange, "99999999pb", vec![]),
        (
            "tag:purple",
            UnknownTag,
            "purple",
            vec!["red", "yellow", "green", "blue", "all"],
        ),
        ("ext:a\\b", BadChar, "\\", vec![]),
    ] {
        let p = parse(text);
        assert_eq!(errors(&p), [(code, at)], "{text:?}");
        let d = p.diagnostics.iter().find(|d| d.code == code).unwrap();
        assert_eq!(d.expected, expected, "{text:?}");
        assert!(p.query.is_none() && p.chips.is_empty(), "{text:?}");
    }
    let unknown = parse("class:nosuch attrib:hz");
    assert_eq!(
        errors(&unknown),
        [(UnknownClass, "nosuch"), (UnknownAttr, "z")]
    );
    assert!(unknown.diagnostics[0].expected.contains(&"视频".to_owned()));
    // too much
    let deep = "<".repeat(80) + "a" + &">".repeat(80);
    assert_eq!(errors(&parse(&deep))[0].0, TooComplex);
    let many = (0..200).map(|i| format!("w{i}")).collect::<Vec<_>>();
    assert_eq!(errors(&parse(&many.join(" ")))[0].0, TooComplex);
}

#[test]
fn warnings() {
    let p = parse("*.mp4;*.mkv");
    assert_eq!(p.diagnostics.len(), 1);
    let d = &p.diagnostics[0];
    assert_eq!(
        (d.code, d.severity, d.start, d.end),
        (FilterErrorCode::OtherSyntax, Severity::Warning, 5, 6)
    );
    assert!(p.query.is_some());
    assert!(parse("\"a;b\"").diagnostics.is_empty());
    let mut v = default_vocab();
    v.unsupported_attrs = vec![AttrName::Sparse];
    v.unsupported_ages = vec![AgeField::Create];
    let v = CompiledVocab::new(v);
    for (text, what) in [("attrib:hp", "sparse"), ("dc:today", "create")] {
        let p = v.parse_everything(text, None);
        assert_eq!(p.diagnostics.len(), 1, "{text}");
        assert_eq!(p.diagnostics[0].severity, Severity::Warning);
        assert_eq!(p.diagnostics[0].expected, [what]);
        assert!(p.query.is_some());
    }
}

#[test]
fn unfinished_conditions_under_the_caret() {
    for (text, rest) in [
        ("foo size:", "foo"),
        ("foo size:>", "foo"),
        ("foo size:>1g", "foo"),
        ("foo size:1mb-", "foo"),
        ("foo size:la", "foo"),
        ("foo dm:20", "foo"),
        ("foo dm:2024-", "foo"),
        ("foo dm:last2w", "foo"),
        ("foo \"bar b", "foo"),
        ("foo|", "foo"),
        ("foo !", "foo"),
        ("foo class:Vi", "foo"),
        ("foo tag:r;gr", "foo"),
        ("foo attrib:", "foo"),
        ("foo regex:a(b", "foo"),
        ("foo child:", "foo"),
        ("foo parent:c", "foo"),
        ("foo <bar baz", "<bar baz> foo"),
        // a group with nothing finished in it says nothing yet
        ("foo !<", "foo"),
        ("foo !<<", "foo"),
        ("foo|<", "foo"),
        ("foo !<size:>", "foo"),
        ("foo folder:<", "foo"),
        ("foo !<bar size:", "foo !bar"),
        ("<foo|size:>", "foo"),
    ] {
        let p = typed(text);
        assert!(errors(&p).is_empty(), "{text:?}: {:?}", p.diagnostics);
        assert_eq!(p.query.unwrap().canonical, canon(rest), "{text:?}");
        assert!(!errors(&parse(text)).is_empty(), "{text:?} without a caret");
    }
    let p = typed("size:>1gb dm:lastw");
    let pending = p.pending.unwrap();
    assert_eq!(
        (pending.category, pending.start, pending.end),
        (Some(Category::Age), 10, 18)
    );
    // between the two brackets
    let p = CompiledVocab::builtin().parse_everything("foo !<>", Some(6));
    let pending = p.pending.unwrap();
    assert_eq!((pending.start, pending.end), (4, 7));
    assert_eq!(p.query.unwrap().canonical, "foo");
    // elsewhere the caret does not excuse anything
    let p = CompiledVocab::builtin().parse_everything("size: foo", Some(9));
    assert_eq!(errors(&p).len(), 1);
}

#[test]
fn completion() {
    let offered = |text: &str| {
        typed(text)
            .completion
            .map(|c| (c.context, c.typed, c.candidates))
    };
    let (context, word, list) = offered("foo si").unwrap();
    assert_eq!((context, word.as_str()), (CompletionContext::Keyword, "si"));
    assert_eq!(list, ["size:", "size-on-disk:"]);
    assert!(offered("s").is_none());
    assert!(offered("foo").is_none(), "nothing starts with foo");
    let (context, _, list) = offered("").unwrap();
    assert_eq!(context, CompletionContext::Prefix);
    assert!(list.contains(&"size:>".to_owned()));
    let (context, word, list) = offered("size:>5").unwrap();
    assert_eq!((context, word.as_str()), (CompletionContext::Unit, ""));
    assert_eq!(list, ["kb", "mb", "gb", "tb"]);
    assert_eq!(offered("size:>5m").unwrap().2, ["mb"]);
    assert_eq!(offered("size:l").unwrap().2, ["large"]);
    assert_eq!(offered("dm:last").unwrap().0, CompletionContext::Date);
    assert_eq!(offered("dm:>=yes").unwrap().2, ["yesterday"]);
    assert_eq!(offered("tag:red;g").unwrap().2, ["green"]);
    let (context, word, list) = offered("class:压").unwrap();
    assert_eq!((context, word.as_str()), (CompletionContext::Class, "压"));
    assert_eq!(list, ["压缩包/镜像"]);
    assert!(!offered("attrib:h").unwrap().2.contains(&"h".to_owned()));
    // places are UTF-16
    let p = typed("😀 tag:r");
    let c = p.completion.unwrap();
    assert_eq!((c.start, c.end), (7, 8));
}

#[test]
fn chips() {
    let shown = |text: &str| -> Vec<String> {
        parse(text)
            .chips
            .iter()
            .map(|c| {
                let joiner = if c.joiner == ChipJoiner::Or { "|" } else { "&" };
                let values: Vec<&str> = c.values.iter().map(|v| v.text.as_str()).collect();
                format!(
                    "{}{}{}:{}",
                    if c.negated { "!" } else { "" },
                    c.category.as_str(),
                    c.field
                        .as_ref()
                        .map(|f| format!("({f})"))
                        .unwrap_or_default(),
                    values.join(joiner)
                )
            })
            .collect()
    };
    for (text, want) in [
        ("", vec![]),
        ("foo", vec!["name:foo"]),
        ("ext:mp4;mkv", vec!["name:*.mkv|*.mp4"]),
        (
            "video: size:>1gb",
            vec!["name:video:", "size(logical):> 1 GB"],
        ),
        ("!ext:tmp !foo", vec!["!name:*.tmp|foo"]),
        ("size:1mb..10mb", vec!["size(logical):>= 1 MB&<= 10 MB"]),
        (
            "dm:2024 dc:>today",
            vec!["age(create):>=tomorrow", "age(modify):2024"],
        ),
        ("attrib:hr", vec!["attr:hidden&readonly"]),
        ("folder:temp", vec!["folder:temp"]),
        ("folder: temp size:>1gb", vec!["folder:size:>1gb&temp"]),
        ("file:foo", vec!["name(file):foo"]),
        ("a\\b parent:c:\\", vec!["path:a\\b", "path(parent):c:\\"]),
        ("foo|size:>1gb", vec!["group:foo|size:>1gb"]),
        ("class:video tag:red", vec!["class:video", "tag:red"]),
        ("len:>20", vec!["number(len):> 20"]),
    ] {
        assert_eq!(shown(text), want, "{text:?}");
    }
}

#[test]
fn tokens_cover_what_they_colour() {
    let p = parse("!folder:<a|\"b c\"> size:>1gb x\\y");
    let kinds: Vec<(&str, String)> = p
        .tokens
        .iter()
        .map(|t| {
            let s: String = "!folder:<a|\"b c\"> size:>1gb x\\y"
                .chars()
                .skip(t.start as usize)
                .take((t.end - t.start) as usize)
                .collect();
            (t.kind.as_str(), s)
        })
        .collect();
    let want = [
        ("negate", "!"),
        ("keyword", "folder:"),
        ("separator", "<"),
        ("mask", "a"),
        ("separator", "|"),
        ("mask", "\"b c\""),
        ("separator", ">"),
        ("keyword", "size:"),
        ("compare", ">1gb"),
        ("folder", "x\\y"),
    ];
    assert_eq!(kinds, want.map(|(k, s)| (k, s.to_owned())));
}

// --------------------------------------------------------------------------- properties

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        // xorshift64*
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        ((self.next() >> 33) as usize) % n
    }
    fn pick<'a, T: ?Sized>(&mut self, l: &[&'a T]) -> &'a T {
        l[self.below(l.len())]
    }
}

fn check_well_formed(text: &str, p: &FilterParse) {
    let n = text.encode_utf16().count() as u32;
    let mut last = 0;
    for t in &p.tokens {
        assert!(
            t.start < t.end && t.end <= n && t.start >= last,
            "{text:?} {t:?}"
        );
        last = t.end;
    }
    for d in &p.diagnostics {
        assert!(d.start <= d.end && d.end <= n, "{text:?} {d:?}");
        assert!(
            d.cond_start <= d.cond_end && d.cond_end <= n,
            "{text:?} {d:?}"
        );
    }
    if let Some(x) = &p.pending {
        assert!(x.start <= x.end && x.end <= n, "{text:?}");
    }
    if let Some(c) = &p.completion {
        assert!(c.start <= c.end && c.end <= n, "{text:?}");
    }
    assert_eq!(p.query.is_some(), errors(p).is_empty(), "{text:?}");
}

/// The canonical text reads back as the same tree and is its own canonical text.
fn check_canonical(text: &str, p: &FilterParse) {
    let Some(q) = &p.query else { return };
    let again = parse(&q.canonical);
    let Some(r) = &again.query else {
        panic!("{text:?} -> {:?}: {:?}", q.canonical, again.diagnostics);
    };
    assert_eq!(r.canonical, q.canonical, "{text:?}");
    assert_eq!(r.expr, q.expr, "{text:?} -> {:?}", q.canonical);
}

/// Nesting has a limit whatever it is made of, and what is within it stays quick.
#[test]
fn deep_nesting() {
    let deep =
        |open: &str, close: &str, n: usize| format!("{}a{}", open.repeat(n), close.repeat(n));
    for text in [
        deep("<", ">", 65),
        deep("zip:", "", 2_000),
        deep("ww:!", "", 2_000),
        deep("folder:", "", 2_000),
        deep("empty:!<", ">", 1_000),
        deep("case:<", ">", 1_000),
    ] {
        let p = parse(&text);
        let codes: Vec<_> = p.diagnostics.iter().map(|d| d.code).collect();
        assert_eq!(codes, [FilterErrorCode::TooComplex], "{}", &text[..40]);
    }
    let started = std::time::Instant::now();
    for (open, close) in [
        ("<", ">"),
        ("!<b ", ">"),
        ("b|<c ", ">"),
        ("<b|", ">"),
        ("b <c|", ">"),
        ("file:!<b ", ">"),
        ("folder:!<b|", ">"),
    ] {
        // every prefix with a group after it is a level more
        let text = deep(open, close, 30);
        let p = parse(&text);
        assert!(p.query.is_some(), "{text}: {:?}", p.diagnostics);
        check_canonical(&text, &p);
    }
    assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
}

/// Conditions that need every name or path read are counted wherever they come from.
#[test]
fn how_many_texts() {
    let codes = |text: &str| -> Vec<FilterErrorCode> {
        let mut v: Vec<_> = parse(text).diagnostics.iter().map(|d| d.code).collect();
        v.dedup();
        v
    };
    for (one, sep) in [("a", " "), ("parent:c:\\a", "|"), ("ancestor:\\a", "|")] {
        assert_eq!(codes(&vec![one; 128].join(sep)), []);
        let more = codes(&vec![one; 129].join(sep));
        assert_eq!(more, [FilterErrorCode::TooComplex], "{one}");
    }
    let list = vec!["a"; 200].join(";");
    assert_eq!(codes(&format!("ext:{list}")), []);
    let more = codes(&format!("case:ext:{list}"));
    assert_eq!(more, [FilterErrorCode::TooComplex]);
}

/// Spellings found by review that did not read back, or read back as something else.
#[test]
fn spellings_that_read_back() {
    for (text, want) in [
        ("folder:wfn:photos\\2024", "folder:wfn:path:photos\\2024"),
        ("folder:wfn:C:\\a", "ancestor:c:\\a"),
        ("folder:wfn:C:\\a&ast:b", "ancestor:c:\\a&ast:b"),
        ("parent:\\a&quest:", "parent:\\a&quest:"),
        ("dm:>9999", "dm:>9999"),
        ("dm:<=9999", "dm:<=9999"),
        ("size:4096pb", "size:>=4096pb"),
        ("size:>4096pb", "size:>4096pb"),
        ("wfn:**\\**\\foo*", "wfn:path:**\\**\\foo*"),
        ("wfn:path:**\\**foo*", "wfn:path:**\\**foo*"),
        ("wfn:**\\foo*", "path:foo*"),
        ("path:a&#47:b*", "path:a&#47:b*"),
        ("wfn:x\\a&#47:", "wfn:path:x\\a&#47:"),
        ("ancestor:\\a:\\", "ancestor:\"\\a:\""),
    ] {
        let p = parse(text);
        assert!(p.query.is_some(), "{text:?}: {:?}", p.diagnostics);
        check_canonical(text, &p);
        assert_eq!(p.query.unwrap().canonical, want, "{text:?}");
    }
    for text in ["dm:00000101", "dm:000005", "dm:0000"] {
        let p = parse(text);
        assert_eq!(errors(&p)[0].0, FilterErrorCode::BadDate, "{text}");
    }
    // a letter whose lower case is two
    typed("dm:İİİİ");
}

/// Paths and patterns of every shape under every modifier.
#[test]
fn random_patterns_have_one_spelling() {
    const MODS: &[&str] = &[
        "",
        "",
        "wfn:",
        "path:",
        "case:",
        "startwith:",
        "endwith:",
        "ww:",
        "folder:",
        "file:",
        "nowildcards:",
        "ancestor:",
        "parent:",
        "ext:",
        "child:",
    ];
    const BITS: &[&str] = &[
        "*", "**", "?", "\\", "/", "a", "B", ".", "c:", "&ast:", "&quest:", "&#92:", "&#47:",
        "&#58:", "\"", "\" \"", "İ", "foo",
    ];
    let mut rng = Rng(0xfeed);
    let mut read = 0;
    for _ in 0..40_000 {
        let mods: String = (0..rng.below(3)).map(|_| rng.pick(MODS)).collect();
        let n = 1 + rng.below(7);
        let body: String = (0..n).map(|_| rng.pick(BITS)).collect();
        let text = mods + &body;
        let p = parse(&text);
        read += usize::from(p.query.is_some());
        check_well_formed(&text, &p);
        check_canonical(&text, &p);
        check_well_formed(&text, &typed(&text));
    }
    assert!(read > 10_000, "{read}");
}

#[test]
fn random_strings_always_parse() {
    const BITS: &[&str] = &[
        "a",
        "b",
        "foo",
        " ",
        " ",
        "|",
        "!",
        "<",
        ">",
        "\"",
        "*",
        "?",
        "**",
        "\\",
        "/",
        ":",
        ";",
        "..",
        "-",
        ".",
        "size:",
        "dm:",
        "file:",
        "folder:",
        "child:",
        "empty:",
        "ext:",
        "regex:",
        "path:",
        "case:",
        "ww:",
        "wfn:",
        "attrib:",
        "class:",
        "tag:",
        "parent:",
        "ancestor:",
        "audio:",
        "dupe:",
        "startwith:",
        "endwith:",
        "nowildcards:",
        "len:",
        ">=",
        "<=",
        "=",
        "1",
        "20",
        "2024",
        "gb",
        "today",
        "last2weeks",
        "h",
        "red",
        "视频",
        "&lt:",
        "&",
        "#33:",
        "amp:",
        "c:",
        "(",
        ")",
        "[",
        "+",
        "\u{3000}",
        "😀",
        "É",
        "\u{301}",
        "'",
    ];
    let mut rng = Rng(0x5eed);
    for _ in 0..8_000 {
        let n = 1 + rng.below(12);
        let text: String = (0..n).map(|_| rng.pick(BITS)).collect();
        let p = parse(&text);
        check_well_formed(&text, &p);
        check_canonical(&text, &p);
        assert_eq!(p, parse(&text), "a function of its input");
        let units = text.encode_utf16().count();
        let q = CompiledVocab::builtin().parse_everything(&text, Some(rng.below(units + 2) as u32));
        check_well_formed(&text, &q);
        check_canonical(&text, &q);
    }
}

/// A random expression without mistakes. `kind`: 0 anywhere, 1 in a list about files, 2 about
/// folders.
fn random_expression(rng: &mut Rng, depth: usize, kind: usize) -> String {
    const ANY: &[&str] = &[
        "foo",
        "\"b c\"",
        "*.txt",
        "a*",
        "f?o",
        "case:Foo",
        "ww:foo",
        "regex:\"^a|b$\"",
        "wfn:x",
        "size:>1kb",
        "size:<1mb",
        "size:2mb..3mb",
        "size:tiny",
        "dm:2024",
        "dm:today",
        "dm:<last2weeks",
        "dc:2023..2024",
        "da:unknown",
        "attrib:h",
        "attrib:rs",
        "tag:red",
        "tag:blue;green",
        "x\\y",
        "path:foo",
        "c:\\a\\*",
        "parent:c:\\a",
        "ancestor:c:\\b",
        "len:>3",
        "depth:2..4",
        "size-on-disk:>4kb",
        "dm:monday",
        "attrib:l",
        "attrib:n",
        "startwith:x",
        "endwith:y",
        "path:regex:\"z\"",
        "\"&\"",
        "a&ast:b",
        "&quot:x",
        "foo&sp:bar",
    ];
    const FILES: &[&str] = &[
        "ext:jpg",
        "ext:jpg;tar.gz",
        "class:video",
        "class:video;doc",
        "pic:",
        "case:ext:JPG",
        "ext:",
    ];
    const FOLDERS: &[&str] = &[
        "empty:",
        "child:x",
        "child:*.sln",
        "childcount:>3",
        "childfilecount:0..2",
        "childfoldercount:1",
    ];
    let leaf = |rng: &mut Rng| -> String {
        let l = rng.below(10);
        match kind {
            2 if l == 0 => rng.pick(FOLDERS).to_owned(),
            2 => rng.pick(ANY).to_owned(),
            _ if l < 3 => rng.pick(FILES).to_owned(),
            _ => rng.pick(ANY).to_owned(),
        }
    };
    if depth == 0 {
        return leaf(rng);
    }
    let group = |rng: &mut Rng| format!("<{}>", random_expression(rng, depth - 1, kind));
    match rng.below(9) {
        0..=2 => leaf(rng),
        3 => format!("!{}", group(rng)),
        4 => format!("{}|{}", group(rng), group(rng)),
        5 => format!("{} {}", group(rng), group(rng)),
        6 if kind == 0 => format!("<file: {}>", random_expression(rng, depth - 1, 1)),
        7 if kind < 2 => format!("<folder: {}>", random_expression(rng, depth - 1, 2)),
        8 if kind < 2 => format!("!<{}>", rng.pick(FOLDERS)),
        _ => format!("{} {}|{}", leaf(rng), leaf(rng), group(rng)),
    }
}

#[test]
fn random_expressions_have_one_spelling() {
    let mut rng = Rng(77);
    for _ in 0..4_000 {
        let depth = rng.below(4);
        let text = random_expression(&mut rng, depth, 0);
        let p = parse(&text);
        assert!(p.query.is_some(), "{text:?}: {:?}", p.diagnostics);
        check_canonical(&text, &p);
        let want = p.query.unwrap();
        // the order of conditions, repeating them, more brackets, a double negation: no difference
        let other = random_expression(&mut rng, 1, 0);
        let same = [
            (format!("<{text}> <{other}>"), format!("<{other}> <{text}>")),
            (format!("<{text}>|<{other}>"), format!("<{other}>|<{text}>")),
            (text.clone(), format!("<{text}> <<{text}>>")),
            (text.clone(), format!("!<!<{text}>>")),
            (
                format!("!<<{text}>|<{other}>>"),
                format!("!<{text}> !<{other}>"),
            ),
        ];
        for (a, b) in same {
            assert_eq!(canon(&a), canon(&b), "{a:?} {b:?}");
        }
        assert_eq!(canon(&format!("<{text}>")), want.canonical, "{text:?}");
    }
}

#[test]
fn any_name_can_be_written_literally() {
    let mut rng = Rng(5);
    const CHARS: &[&str] = &[
        "a", "Z", " ", "*", "?", "\"", "\\", "|", "<", ">", "!", "&", "#", ":", ";", "'", "(", "é",
        "中", "😀", ".", "/",
    ];
    for _ in 0..3_000 {
        let n = 1 + rng.below(8);
        let name: String = (0..n).map(|_| rng.pick(CHARS)).collect();
        // every character as an entity: no way to misread it
        let spelled: String = name.chars().map(|c| format!("&#{}:", c as u32)).collect();
        let p = parse(&format!("wfn:{spelled}"));
        let q = p.query.unwrap_or_else(|| panic!("{name:?}"));
        let Expr::Text(t) = &q.expr else {
            panic!("{name:?}")
        };
        let mut literal = String::new();
        let mut chars = t.pattern.chars();
        while let Some(c) = chars.next() {
            assert!(c != '*' && c != '?');
            literal.push(if c == '\\' { chars.next().unwrap() } else { c });
        }
        assert_eq!(literal, name.to_lowercase(), "{name:?}");
        let again = parse(&q.canonical).query.unwrap();
        assert_eq!(again, q, "{name:?} -> {:?}", q.canonical);
    }
}

/// Every example in the first column of the help page's tables reads without an error.
#[test]
fn the_examples_of_the_help_page_parse() {
    for page in [
        include_str!("../../../site/src/content/docs/docs/filtering-everything.md"),
        include_str!("../../../site/src/content/docs/zh/docs/filtering-everything.md"),
        include_str!("../../../docs/filter-syntax-everything.md"),
    ] {
        let mut seen = 0;
        for line in page.lines().filter(|l| l.starts_with("| `")) {
            // the cell ends at the first `|` that is not escaped
            let row = line[2..].replace("\\|", "\u{1}");
            let cell = row.split('|').next().unwrap();
            for code in cell.split('`').skip(1).step_by(2) {
                let text = code.replace('\u{1}', "|");
                let name = text.trim_end_matches(':');
                if text.contains('…') || (name.len() < text.len() && !name.contains(' ')) {
                    continue; // a name alone, or the ends of a list
                }
                if !text.contains(|c: char| c.is_alphabetic()) {
                    continue; // an operator
                }
                let p = parse(&text);
                let wrong = errors(&p);
                assert!(wrong.is_empty(), "{text:?}: {wrong:?}\n{line}");
                seen += 1;
            }
        }
        assert!(seen > 40, "{seen}");
    }
}

#[test]
fn json_round_trip_leaves_the_tree_behind() {
    let p = parse("foo|size:>1gb");
    let v = serde_json::to_value(&p).unwrap();
    assert!(v.get("query").is_none());
    assert_eq!(v["syntax"], "everything");
    let again: FilterParse = serde_json::from_value(v).unwrap();
    assert_eq!(again.chips, p.chips);
    assert!(again.query.is_none());
}
