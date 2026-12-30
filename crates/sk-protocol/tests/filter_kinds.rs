//! Classes inside the classes in a filter: `:class:code/rust` (docs/filter-syntax.md, 3.7).

use sk_protocol::filter::{FilterKindInfo, FilterSyntax};
use sk_protocol::filter_syntax::{CompiledVocab, default_vocab};

fn vocab() -> CompiledVocab {
    let kind = |id: &str, name: &str, alias: &str, up: Option<&str>| FilterKindInfo {
        id: id.into(),
        name: name.into(),
        class_id: id.split('/').next().unwrap().into(),
        level: if up.is_some() { 3 } else { 2 },
        up: up.map(Into::into),
        aliases: vec![alias.into()],
    };
    let mut v = default_vocab();
    v.kinds = vec![
        kind("code/source", "源代码", "Source code", None),
        kind("code/vcs", "版本库", "Version control", None),
        kind("data/model", "模型", "Models", None),
        kind("code/rust", "Rust", "Rust", Some("code/source")),
        kind(
            "code/c-header",
            "C/C++ 头文件（分不出）",
            "C/C++ headers (either)",
            Some("code/source"),
        ),
        kind("code/vcs", "版本库", "Version control", Some("code/vcs")),
        kind("data/weights", "权重", "Weights", Some("data/model")),
    ];
    CompiledVocab::new(v)
}

#[test]
fn every_way_to_write_one() {
    let v = vocab();
    for (text, want) in [
        (":class:代码/Rust", ":class:code/rust"),
        (":class:code/rust", ":class:code/rust"),
        (":CLASS:CODE/RUST", ":class:code/rust"),
        (":class:code/source/rust", ":class:code/rust"),
        (":class:代码/开发/源代码/rust", ":class:code/rust"),
        (":class:代码/开发/源代码", ":class:code/source"),
        (":class:代码 / Rust", ":class:code/rust"),
        // names that have a slash themselves
        (":class:代码/开发", ":class:code"),
        (":class:数据/模型", ":class:data"),
        (":class:data/模型", ":class:data/model"),
        (":class:数据/模型/模型", ":class:data/model"),
        (":class:代码/C/C++ 头文件（分不出）", ":class:code/c-header"),
        (":class:code/C/C++ headers (either)", ":class:code/c-header"),
        ("|:class:code/vcs", "|:class:code/vcs"),
        // what is in another of them is said already
        (":class:code/rust;:class:code", ":class:code"),
        (":class:code/rust;:class:code/source", ":class:code/source"),
        ("|:class:code/rust;|:class:code", "|:class:code"),
        (
            ":class:code/rust;|:class:code",
            ":class:code/rust;|:class:code",
        ),
        // each after its class
        (
            ":class:data/weights;:class:data;:class:code/rust",
            ":class:code/rust;:class:data",
        ),
        (
            ":class:data;:class:code/vcs;:class:code/rust",
            ":class:code/vcs;:class:code/rust;:class:data",
        ),
    ] {
        let got = v.canonical(text);
        assert_eq!(got.as_deref(), Some(want), "{text}");
        assert_eq!(v.canonical(want).as_deref(), Some(want), "{want} again");
    }
    for wrong in [
        ":class:data/rust",
        ":class:code/model/rust",
        ":class:code/",
        ":class:/rust",
        ":class:code/rust/x",
        ":class:rust",
    ] {
        assert_eq!(v.canonical(wrong), None, "{wrong}");
    }
}

#[test]
fn names_to_choose_from() {
    let v = vocab();
    let near = |t: &str| v.class_names_near(t);
    assert_eq!(near("ru"), ["代码/开发/Rust"]);
    assert_eq!(near("代码/开发/r"), ["代码/开发/Rust"]);
    assert_eq!(near("code/s"), ["代码/开发/源代码"]);
    assert_eq!(near("代"), ["代码/开发"]);
    assert_eq!(near("data/")[..2], ["数据/模型/模型", "数据/模型/权重"]);
    // what is offered can be written
    for typed in ["c", "r", "源", "w", "v", "data/", "code/"] {
        for name in near(typed) {
            assert!(v.class_id(&name).is_some(), "{name}");
        }
    }
    assert_eq!(v.class_name("code/rust"), Some("代码/开发/Rust"));
    assert_eq!(v.class_name("code"), Some("代码/开发"));
}

#[test]
fn the_other_syntax_keeps_them() {
    let v = vocab();
    let q = v.parse(":class:代码/Rust;>1mb", None);
    assert!(q.normal.is_some());
    let text = "class:code/rust";
    let other = v.parse_everything(text, None);
    assert_eq!(other.syntax, FilterSyntax::Everything);
    let query = other.query.expect("no errors");
    assert_eq!(query.canonical, text, "{:?}", other.diagnostics);
}
