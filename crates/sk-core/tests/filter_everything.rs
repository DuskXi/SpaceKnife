//! The Everything-compatible filter language: the engine against an independent item-by-item
//! reference on random trees, and what voidtools' Everything 1.4.1 answered to the same searches
//! (`data/everything_filter_oracle.json`, recorded with tools/everything_oracle.py).

mod filter_support;
mod view_support;

use std::collections::{BTreeMap, BTreeSet, HashMap};

use filter_support::*;
use serde_json::Value;
use sk_core::filter::{FilterContext, FilterResult, evaluate_query};
use sk_protocol::filter::{FilterErrorCode, FilterParse, Severity};
use sk_protocol::filter_expr::{Expr, NumField, Query};
use sk_protocol::filter_syntax::CompiledVocab;
use sk_store::{Entry, EntryBatch, Flags, Kind, NodeId, Nodes, Store};
use view_support::PyRandom;

fn parse(text: &str) -> FilterParse {
    CompiledVocab::builtin().parse_everything(text, None)
}

fn query(text: &str) -> Query {
    let above = ROOT.rsplit_once(['\\', '/']).unwrap().0;
    let p = parse(&text.replace("@\\..", above).replace('@', ROOT));
    p.query
        .unwrap_or_else(|| panic!("{text:?}: {:?}", p.diagnostics))
}

fn run(nodes: &Nodes, tags: &[u8], q: &Query) -> FilterResult {
    let mut ctx = FilterContext::at(NOW);
    ctx.tags = Some(tags.to_vec().into());
    evaluate_query(nodes, q, &ctx)
}

fn check(nodes: &Nodes, tags: &[u8], table: &Table, text: &str) {
    let q = query(text);
    let res = run(nodes, tags, &q);
    let want: Vec<bool> = (0..nodes.len())
        .map(|i| i > 0 && !table.items[i].dir && table.holds(&q.expr, i, Reading::Files))
        .collect();
    let diff: Vec<String> = (0..nodes.len())
        .filter(|&i| res.matched[i] != want[i])
        .take(4)
        .map(|i| {
            format!(
                "{} {}",
                if want[i] { "missing" } else { "extra" },
                table.items[i].path
            )
        })
        .collect();
    assert!(diff.is_empty(), "{text}\n{:?}\n{diff:#?}", q.expr);
    // a matching folder counts once, in every folder above it, and is one with matches in it or
    // an empty one
    let hits: Vec<usize> = (1..nodes.len()).filter(|&i| res.folder_hit[i]).collect();
    assert_eq!(res.folder_total(0), hits.len() as i64, "{text}");
    // a folder is the match as a whole when no item in it is left out
    let mut partly = vec![false; nodes.len()];
    for (it, _) in table
        .items
        .iter()
        .zip(&want)
        .filter(|(it, w)| !it.dir && !**w)
    {
        let mut up = it.parent;
        while let Some(p) = up {
            partly[p] = true;
            up = table.items[p].parent;
        }
    }
    for (i, partly) in partly.into_iter().enumerate() {
        let whole = res.folder_hit[i] && !partly;
        assert_eq!(
            res.whole_folder(i as NodeId),
            whole,
            "{text}: {}",
            table.items[i].path
        );
    }
    for &i in &hits {
        assert!(table.items[i].dir);
        assert!(
            res.count[i] > 0 || nodes.tot_files(i as NodeId) == 0,
            "{text}: {}",
            table.items[i].path
        );
    }
}

/// Texts and values that say something about the random trees.
const ANY: &[&str] = &[
    "temp",
    "a",
    "\"program files\"",
    "*.txt",
    "?",
    "??c*",
    "ä",
    "视频",
    "case:Temp",
    "case:*b*",
    "ww:program",
    "ww:x",
    "regex:\"^a.*txt$\"",
    "regex:\"^(temp|x)$\"",
    "case:regex:\"^T\"",
    "wfn:temp",
    "startwith:no",
    "endwith:log",
    "size:>4kb",
    "size:<=10",
    "size:1mb..3mb",
    "size:tiny",
    "size-on-disk:4kb",
    "dm:<last20days",
    "dm:last5days",
    "dc:unknown",
    "da:>=2026",
    "attrib:h",
    "attrib:rs",
    "attrib:n",
    "attrib:l",
    "tag:red",
    "tag:blue;green",
    "temp\\",
    "\\a\\",
    "path:temp",
    "temp\\*",
    "a\\**\\x*",
    "path:regex:\"temp\"",
    "len:>8",
    "depth:<=5",
    "ww:a\\x",
    "path:ww:program",
    // `@`: the scan root
    "ancestor:\"@\"",
    "ancestor:\"@\\temp\"",
    "ancestor:\"@\\a\\b\"",
    "ancestor:\"@\\..\"",
    "ancestor:\\elsewhere",
    "parent:\"@\"",
    "parent:\"@\\temp\"",
    "parent:\"@\\..\"",
];
const FILES: &[&str] = &[
    "ext:txt",
    "ext:tar.gz;zip",
    "ext:",
    "case:ext:TXT",
    "class:video",
    "class:doc;other",
    "video:",
    "zip:",
];
const FOLDERS: &[&str] = &[
    "empty:",
    "child:temp",
    "child:*.zip",
    "childcount:>6",
    "childfilecount:0..3",
    "childfoldercount:2",
];

/// `kind`: 0 anywhere, 1 in a list about files, 2 in one about folders.
fn random_expression(rng: &mut PyRandom, depth: usize, kind: usize) -> String {
    let leaf = |rng: &mut PyRandom| -> String {
        let l = rng.randrange(10);
        match kind {
            2 if l < 2 => rng.choice(FOLDERS).to_string(),
            2 => rng.choice(ANY).to_string(),
            _ if l < 3 => rng.choice(FILES).to_string(),
            _ => rng.choice(ANY).to_string(),
        }
    };
    if depth == 0 {
        return leaf(rng);
    }
    let group = |rng: &mut PyRandom| format!("<{}>", random_expression(rng, depth - 1, kind));
    match rng.randrange(9) {
        0 | 1 => leaf(rng),
        2 => format!("!{}", group(rng)),
        3 | 4 => format!("{}|{}", group(rng), group(rng)),
        5 => format!("{} {}", group(rng), group(rng)),
        6 if kind == 0 => format!("<file: {}>", random_expression(rng, depth - 1, 1)),
        7 if kind < 2 => format!("<folder: {}>", random_expression(rng, depth - 1, 2)),
        8 if kind < 2 => format!("!<{}>", rng.choice(FOLDERS)),
        _ => format!("{} {}", leaf(rng), group(rng)),
    }
}

#[test]
fn engine_matches_the_reference() {
    let tables: Vec<_> = [1, 2, 3]
        .map(|seed| {
            let (store, tags) = random_store(seed);
            let nodes = store.read();
            let table = Table::of(&nodes, tags, NOW);
            (nodes, tags, table)
        })
        .into_iter()
        .collect();
    for (nodes, tags, table) in &tables {
        for text in ANY.iter().chain(FILES).chain(FOLDERS) {
            check(nodes, tags, table, text);
            check(nodes, tags, table, &format!("!{text}"));
        }
        for text in ANY.iter().chain(FOLDERS) {
            check(nodes, tags, table, &format!("folder:{text}"));
        }
        for text in ANY {
            check(nodes, tags, table, &format!("file:{text}"));
        }
    }
    let mut rng = PyRandom::new(31);
    for _ in 0..600 {
        let depth = 1 + rng.randrange(3) as usize;
        let text = random_expression(&mut rng, depth, 0);
        let (nodes, tags, table) = &tables[rng.randrange(3) as usize];
        check(nodes, tags, table, &text);
    }
}

/// `!q` selects exactly the files `q` does not, and the numbers of the two add up.
#[test]
fn not_is_the_complement() {
    let (store, tags) = random_store(2);
    let nodes = store.read();
    let all = run(&nodes, tags, &query("*"));
    let mut rng = PyRandom::new(8);
    for _ in 0..150 {
        let text = random_expression(&mut rng, 2, 0);
        let (a, b) = (
            run(&nodes, tags, &query(&text)),
            run(&nodes, tags, &query(&format!("!<{text}>"))),
        );
        for i in 0..nodes.len() {
            assert_eq!(a.count[i] + b.count[i], all.count[i], "{text}");
            assert_eq!(a.alloc[i] + b.alloc[i], all.alloc[i], "{text}");
        }
        assert!((0..nodes.len()).all(|i| !(a.matched[i] && b.matched[i])));
    }
}

// --------------------------------------------------------------------------- a small tree

fn small() -> Store {
    let store = Store::new();
    {
        let mut app = store.appender();
        let root = app
            .add_root_dir(if cfg!(windows) { "D:\\Work" } else { "/work" })
            .unwrap();
        let mut dirs: HashMap<&str, NodeId> = HashMap::from([("", root)]);
        for (folder, names) in [
            (
                "",
                vec!["app/", "node_modules/", "empty/", "node_modules.txt"],
            ),
            ("app", vec!["main.rs", "node_modules/", "a.tmp"]),
            ("node_modules", vec!["x.js", "deep/"]),
            ("app/node_modules", vec!["y.js", "z.tmp"]),
            ("node_modules/deep", vec!["w.js"]),
            ("empty", vec![]),
        ] {
            let mut b = EntryBatch::new();
            for n in &names {
                let dir = n.ends_with('/');
                let kind = if dir { Kind::Dir } else { Kind::File };
                b.push(Entry {
                    size: if dir { 0 } else { 100 },
                    alloc: if dir { 0 } else { 4096 },
                    ext: if dir {
                        0
                    } else {
                        app.ext_id(&sk_store::testing::ext_of(n))
                    },
                    ..Entry::new(n.trim_end_matches('/').as_bytes(), kind)
                });
            }
            let first = app.ingest_listing(dirs[folder], &b).unwrap();
            for (k, n) in names.iter().enumerate() {
                if let Some(d) = n.strip_suffix('/') {
                    let key = if folder.is_empty() {
                        d.to_owned()
                    } else {
                        format!("{folder}/{d}")
                    };
                    dirs.insert(Box::leak(key.into_boxed_str()), first + k as NodeId);
                }
            }
        }
    }
    store
}

#[test]
fn folders_that_match() {
    let store = small();
    let nodes = store.read();
    let shown = |text: &str| {
        let r = run(&nodes, &[], &query(text));
        let names = |pick: &dyn Fn(usize) -> bool| -> Vec<String> {
            let mut v: Vec<String> = (1..nodes.len())
                .filter(|&i| pick(i))
                .map(|i| {
                    let p = nodes.path_lossy(i as NodeId).replace('\\', "/");
                    p.trim_start_matches("D:").to_lowercase()["/work".len()..].to_owned()
                })
                .collect();
            v.sort();
            v
        };
        (
            names(&|i| r.matched[i]).join(" "),
            names(&|i| r.folder_hit[i]).join(" "),
            names(&|i| r.whole_folder(i as NodeId)).join(" "),
        )
    };
    let hits = "/app/node_modules /node_modules";
    for (text, files, folders, whole) in [
        (
            "node_modules",
            "/app/node_modules/y.js /app/node_modules/z.tmp /node_modules.txt /node_modules/deep/w.js /node_modules/x.js",
            hits,
            hits,
        ),
        ("!node_modules", "/app/a.tmp /app/main.rs", "", ""),
        (
            "folder:node_modules",
            "/app/node_modules/y.js /app/node_modules/z.tmp /node_modules/deep/w.js /node_modules/x.js",
            hits,
            hits,
        ),
        ("file:node_modules", "/node_modules.txt", "", ""),
        (
            "node_modules !*.tmp",
            "/app/node_modules/y.js /node_modules.txt /node_modules/deep/w.js /node_modules/x.js",
            hits,
            "/node_modules",
        ),
        ("folder:node_modules size:>250", "", "", ""),
        (
            "folder:node_modules size:200..300",
            "/app/node_modules/y.js /app/node_modules/z.tmp /node_modules/deep/w.js /node_modules/x.js",
            hits,
            hits,
        ),
        ("empty:", "", "/empty", "/empty"),
        ("empty:|main", "/app/main.rs", "/empty", "/empty"),
        // an empty folder is no match when files must meet something else
        ("<empty:> main", "", "", ""),
        (
            "child:main.rs",
            "/app/a.tmp /app/main.rs /app/node_modules/y.js /app/node_modules/z.tmp",
            "/app",
            "/app",
        ),
        (
            "*.js deep",
            "/node_modules/deep/w.js",
            "/node_modules/deep",
            "/node_modules/deep",
        ),
        ("work !js !txt !tmp", "/app/main.rs", "", ""),
    ] {
        let (f, d, w) = shown(text);
        // the scan root matches `work` by its own name
        let d = d.trim_start().to_owned();
        assert_eq!(
            (f.as_str(), d.as_str(), w.as_str()),
            (files, folders, whole),
            "{text}"
        );
    }
    let r = run(&nodes, &[], &query("node_modules"));
    assert_eq!((r.totals(0), r.folder_total(0)), ((5, 5 * 4096, 500), 2));
    let root = nodes.roots().start;
    assert!(run(&nodes, &[], &query("work")).folder_hit[root as usize]);
    // the drive and folders above the root are part of the path
    let above = if cfg!(windows) { "d:\\" } else { "/" };
    assert_eq!(run(&nodes, &[], &query(above)).count[0], 7);
}

/// SKF 1 folder masks with an extension (`\*.app`) find folders too.
#[test]
fn folder_names_with_an_extension() {
    let store = Store::new();
    {
        let mut app = store.appender();
        let root = app.add_root_dir(ROOT).unwrap();
        let mut b = EntryBatch::new();
        b.push(Entry::new(b"Mail.app", Kind::Dir));
        b.push(Entry::new(b"x.app", Kind::File));
        let first = app.ingest_listing(root, &b).unwrap();
        let mut b = EntryBatch::new();
        b.push(Entry::new(b"Info.plist", Kind::File));
        app.ingest_listing(first, &b).unwrap();
    }
    let nodes = store.read();
    let skf = CompiledVocab::builtin().parse("\\*.app", None);
    for q in [skf.query.unwrap(), query("folder:*.app")] {
        let r = run(&nodes, &[], &q);
        assert_eq!(r.count[0], 1, "{q:?}");
    }
}

// --------------------------------------------------------------------------- Everything itself

const ORACLE: &str = include_str!("data/everything_filter_oracle.json");

/// Searches SpaceKnife turns down with this error, where Everything quietly answers something.
const REJECTED: &[(&str, FilterErrorCode)] = {
    use FilterErrorCode::*;
    &[
        ("foo|", Incomplete),
        ("foo |", Incomplete),
        ("|foo", Incomplete),
        ("| foo", Incomplete),
        ("foo||alpha", Incomplete),
        ("<foo", UnclosedGroup),
        ("foo>", UnmatchedClose),
        ("foo:bar", UnknownFunction),
        ("xyz:foo", UnknownFunction),
        ("size:", Incomplete),
        ("dm:", Incomplete),
        ("attrib:", Incomplete),
        ("size:1k", UnknownUnit),
        ("size:1m", UnknownUnit),
        ("size:abc", BadNumber),
        ("size:-1", BadNumber),
        ("size:>1kb..2kb", BadNumber),
        ("size:unknown", BadNumber),
        ("attrib:z", UnknownAttr),
        ("attrib:h;s", UnknownAttr),
        ("parent:many", NeedFullPath),
        ("regex: foo", Incomplete),
        ("case: Alpha", Incomplete),
        ("regex:a(b", BadRegex),
        ("regex:(?=foo)foo", BadRegex),
        ("file:folder:foo", BadCombination),
        ("nodiacritics:cafe", UnsupportedFunction),
        ("dupe:", UnsupportedFunction),
        ("count:3", UnsupportedFunction),
        ("type:text", UnsupportedFunction),
        ("root:", UnsupportedFunction),
        ("dm:03/04/2024", AmbiguousDate),
        ("dm:2024-13", BadDate),
        ("dm:abc", BadDate),
        ("dm:2days", BadDate),
        ("dm:<2days", BadDate),
        ("dm:1week", BadDate),
        ("dm:>2days", BadDate),
        ("dm:>last2days", EmptyRange),
    ]
};

/// Searches that mean something else here (docs/filter-syntax-everything.md, section 9).
const DIFFERENT: &[(&str, &str)] = &[
    ("! foo", "a space after `!` changes nothing"),
    ("photos/beach", "`/` separates folders too"),
    ("photos\\*.jpg", "a path pattern starts at any folder"),
    ("*photos\\*.jpg", "`*` stays within one folder"),
    ("**photos\\*.jpg", "`*` stays within one folder"),
    (
        "path:*photos*",
        "`*` stays within one folder; what is in it matches with it",
    ),
    ("*\\photos\\*", "`*` stays within one folder"),
    ("ext:.jpg", "1.5: a leading dot is ignored"),
    ("ext:*.jpg", "1.5: a leading dot is ignored"),
    ("ext:jp?", "1.5: wildcards"),
    ("cafe", "accents count"),
    ("café", "accents count"),
    ("CAFÉ", "accents count"),
    ("foo&sp:bar", "1.5: names for characters"),
    (
        "case:nocase:ALPHA",
        "the modifier nearest to the text decides",
    ),
    (
        "regex:^(foo|alpha)",
        "1.5: a regular expression keeps its `|`",
    ),
    ("startwith:fo*", "wildcards"),
    ("attr:h", "1.5: the name"),
    ("size:1kb", "1.5: from 1 KB up to 2 KB"),
    ("size:1KB", "1.5: from 1 KB up to 2 KB"),
    ("size:=1kb", "exactly"),
    ("size:>=1kb", "exactly"),
    ("size:<1kb", "exactly"),
    ("size:!1kb", "1.5: not from 1 KB up to 2 KB"),
    ("size:!=1kb", "exactly"),
    ("size:1.5kb", "fractions count"),
    ("size:1mb", "1.5: from 1 MB up to 2 MB"),
    ("size:1kb..2kb", "exactly"),
    ("size:1kb-2kb", "exactly"),
    ("size:1kb..", "exactly"),
    ("size:1kb;2kb", "1.5: a list"),
    ("size:1kib", "a unit"),
    ("dm:last1day", "singular units"),
    ("dm:last1week", "singular units"),
    ("dm:last1month", "singular units"),
    ("dm:last1year", "singular units"),
    ("dm:next1week", "singular units"),
    ("dm:wednesday", "the latest one, not the one ahead"),
    ("dm:fri", "the latest one, not the one ahead"),
    ("dm:05/2024", "a month and a year are clear"),
    ("dm:5/2024", "a month and a year are clear"),
    ("dm:2024;2023", "1.5: a list"),
    ("dm:!2024", "1.5"),
    ("date-modified:2024", "1.5: hyphens"),
];

/// Searches that only say "files" or "folders": here that is about the conditions beside them.
const MARKS: &[&str] = &["file:", "!file:", "folder:", "!folder:", "attrib:d"];

struct Oracle {
    table: Table,
    /// item index by its path below the fixture's folder; folders end in `/`
    index: BTreeMap<String, usize>,
    root: String,
    answers: Vec<(String, BTreeSet<String>)>,
}

fn oracle() -> Oracle {
    use chrono::{Local, NaiveDateTime, TimeZone};
    let data: Value = serde_json::from_str(ORACLE).unwrap();
    let time = |s: &str| {
        let t = NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap();
        Local
            .from_local_datetime(&t)
            .earliest()
            .unwrap()
            .timestamp()
    };
    // the searches came some seconds after the fixture was made
    let now = time(data["now"].as_str().unwrap()) + 3;
    let root = data["root"].as_str().unwrap().to_owned();
    let base = root.replace('\\', "/");
    let mut items = vec![Item {
        name: base.rsplit('/').next().unwrap().to_owned(),
        path: base.clone(),
        dir: true,
        times: [now; 3],
        ..Item::default()
    }];
    let mut index: BTreeMap<String, usize> = BTreeMap::from([(String::new(), 0)]);
    let mut add = |path: &str, spec: Option<&Value>, items: &mut Vec<Item>| {
        let mut at = String::new();
        let parts: Vec<&str> = path.split_inclusive('/').collect();
        for (k, part) in parts.iter().enumerate() {
            let up = index[&at];
            at.push_str(part);
            let last = k + 1 == parts.len();
            let spec = spec.filter(|_| last);
            let i = *index.entry(at.clone()).or_insert_with(|| {
                items.push(Item::default());
                items.len() - 1
            });
            if items[i].name.is_empty() || spec.is_some() {
                let attrs = spec.map_or("", |s| s["attrs"].as_str().unwrap());
                let flags = [
                    ('a', Flags::ARCHIVE),
                    ('r', Flags::READONLY),
                    ('h', Flags::HIDDEN),
                    ('s', Flags::SYSTEM),
                    ('t', Flags::TEMPORARY),
                    ('o', Flags::OFFLINE),
                    ('i', Flags::NOT_INDEXED),
                ];
                let mut flags = flags
                    .into_iter()
                    .filter(|(c, _)| attrs.contains(*c))
                    .fold(Flags::NONE, |a, (_, f)| a | f);
                let size = spec.map_or(0, |s| s["size"].as_i64().unwrap());
                if size > 1 << 20 {
                    flags |= Flags::SPARSE;
                }
                // folders nobody dated were made when the fixture was
                let t = spec.map_or(now - 3, |s| time(s["at"].as_str().unwrap()));
                items[i] = Item {
                    name: part.trim_end_matches('/').to_owned(),
                    path: format!("{base}/{}", at.trim_end_matches('/')),
                    parent: Some(up),
                    dir: part.ends_with('/'),
                    size,
                    alloc: size,
                    times: [t; 3],
                    flags,
                    ..Item::default()
                };
            }
        }
    };
    for (path, spec) in data["items"].as_object().unwrap() {
        add(path, Some(spec), &mut items);
    }
    let answers = data["answers"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(q, l)| {
            let l = l.as_array().unwrap().iter().map(|v| v.as_str().unwrap());
            // "^…": the fixture's own folder
            let l = l.filter(|v| !v.starts_with('^')).map(str::to_owned);
            (q.clone(), l.collect())
        })
        .collect();
    Oracle {
        table: Table::new(items, now),
        index,
        root,
        answers,
    }
}

#[test]
fn same_answers_as_everything() {
    let o = oracle();
    assert!(o.answers.len() > 200);
    let mut wrong: Vec<String> = Vec::new();
    for (text, want) in &o.answers {
        if MARKS.contains(&text.as_str()) {
            continue;
        }
        let p = parse(&text.replace("{root}", &o.root));
        let rejected = REJECTED.iter().find(|(q, _)| q == text);
        let different = DIFFERENT.iter().any(|(q, _)| q == text);
        let Some(q) = &p.query else {
            let codes: Vec<_> = p
                .diagnostics
                .iter()
                .filter(|d| d.severity == Severity::Error)
                .map(|d| d.code)
                .collect();
            if rejected.is_none_or(|(_, code)| !codes.contains(code)) {
                wrong.push(format!("{text:?}: turned down with {codes:?}"));
            }
            continue;
        };
        if rejected.is_some() {
            wrong.push(format!("{text:?}: not turned down"));
            continue;
        }
        // Everything has no folder sizes unless asked to index them
        let sizes = q.expr.any(&|e| {
            matches!(
                e,
                Expr::Num {
                    field: NumField::Size | NumField::Disk,
                    ..
                }
            )
        });
        // what every folder has, or none (an extension, no attribute): files only as well
        let every = matches!(text.as_str(), "ext:" | "attrib:n");
        let files_only = |p: &&String| !(sizes || every) || !p.ends_with('/');
        let got: BTreeSet<&String> = o
            .index
            .iter()
            .filter(|(p, i)| !p.is_empty() && o.table.holds(&q.expr, **i, Reading::Items))
            .map(|(p, _)| p)
            .filter(files_only)
            .collect();
        let want: BTreeSet<&String> = want.iter().filter(files_only).collect();
        if (got == want) == different {
            let extra: Vec<_> = got.difference(&want).take(4).collect();
            let missing: Vec<_> = want.difference(&got).take(4).collect();
            wrong.push(format!(
                "{text:?}: {} here, {} there; extra {extra:?}, missing {missing:?}{}",
                got.len(),
                want.len(),
                if different {
                    " (listed as different)"
                } else {
                    ""
                }
            ));
        }
    }
    for (q, _) in REJECTED
        .iter()
        .map(|(q, _)| (q, 0))
        .chain(DIFFERENT.iter().map(|(q, _)| (q, 0)))
    {
        if !o.answers.iter().any(|(t, _)| t == q) {
            wrong.push(format!("{q:?}: listed, but not recorded"));
        }
    }
    assert!(
        wrong.is_empty(),
        "{} of {}:\n{}",
        wrong.len(),
        o.answers.len(),
        wrong.join("\n")
    );
}
