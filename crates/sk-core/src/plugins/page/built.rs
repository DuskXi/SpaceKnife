//! Whether a plugin's page can come up at all: a repository's source looks like a plugin as well, with
//! its plugin.toml and its page, but the page asks for files that only a build tool can read. Nothing
//! shows then, and nobody says why (docs/plugins.md, section 8.4).

use std::sync::LazyLock;

use regex::Regex;

use super::{OWN, decode};
use crate::plugins::manifest::{Manifest, quoted};
use crate::plugins::package::Files;
use crate::tr;

/// What browsers don't run, whatever its name is: it has to be built first.
const SOURCES: &[&str] = &[
    "astro", "coffee", "cts", "jsx", "less", "mts", "sass", "scss", "svelte", "ts", "tsx", "vue",
];

/// What is wrong with the entry page, in the interface language: it asks for a script or a style that
/// is source code, or that isn't there. (A picture that is missing keeps no page from showing.)
pub fn unbuilt(m: &Manifest, files: &Files) -> Option<String> {
    let entry = &m.page.as_ref()?.entry;
    let page = files.text(entry)?;
    let asked: Vec<String> = asked(entry, page).collect();
    let ending = |file: &str| file.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    let source = |file: &&String| ending(file).is_some_and(|e| SOURCES.contains(&&*e));
    if let Some(file) = asked.iter().find(source) {
        return Some(tr!(
            "这是还没编译的源码：「{page}」用的是「{file}」。请先 npm run build，再选打包好的文件夹（通常是 dist）；或者装发布标签上的成品",
            page = quoted(entry),
            file = quoted(file)
        ));
    }
    let gone = asked.iter().find(|f| files.get(f).is_none())?;
    Some(tr!(
        "「{page}」用到的「{file}」不在插件里，页面显示不出来。要是这是还没编译的源码，请先 npm run build，或者装发布标签上的成品",
        page = quoted(entry),
        file = quoted(gone)
    ))
}

/// The plugin's own scripts and styles that the page names, by their paths in the plugin.
fn asked<'a>(entry: &'a str, page: &'a str) -> impl Iterator<Item = String> + 'a {
    static COMMENTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").unwrap());
    static TAGS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)<(script|link)((?:\s+|/|[^\s"'>]+|"[^"]*"|'[^']*')*)>"#).unwrap()
    });
    let page = COMMENTS.replace_all(page, "");
    let tags: Vec<(bool, String)> = TAGS
        .captures_iter(&page)
        .map(|c| (c[1].eq_ignore_ascii_case("script"), c[2].to_owned()))
        .collect();
    tags.into_iter().filter_map(move |(script, attributes)| {
        let address = if script {
            attribute(&attributes, "src")?
        } else {
            let rel = attribute(&attributes, "rel")?.to_ascii_lowercase();
            let loads = |r: &str| ["stylesheet", "modulepreload"].contains(&r);
            attribute(&attributes, "href").filter(|_| rel.split_whitespace().any(loads))?
        };
        path_of(entry, &address)
    })
}

fn attribute(all: &str, name: &str) -> Option<String> {
    static ONE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"([^\s"'=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))"#).unwrap()
    });
    let it = ONE
        .captures_iter(all)
        .find(|c| c[1].eq_ignore_ascii_case(name))?;
    let value = (2..5).find_map(|n| it.get(n))?.as_str().trim();
    Some(value.replace("&amp;", "&"))
}

/// The path in the plugin that an address in its entry page leads to; None: the program's, or
/// somewhere else.
fn path_of(entry: &str, address: &str) -> Option<String> {
    let path = address.split(['?', '#']).next()?;
    let scheme = path
        .split('/')
        .next()
        .is_some_and(|first| first.contains(':'));
    if path.is_empty() || scheme || path.starts_with("//") {
        return None;
    }
    let mut parts: Vec<&str> = match path.starts_with('/') {
        true => Vec::new(),
        false => entry
            .split('/')
            .rev()
            .skip(1)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect(),
    };
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()),
            p => parts.push(p),
        }
    }
    decode(&parts.join("/")).filter(|p| !p.starts_with(OWN))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::Host;
    use crate::plugins::package::Collector;

    /// A plugin with this entry page, and these files beside it.
    fn look(entry: &str, page: &str, files: &[&str]) -> Option<String> {
        let toml = format!(
            "manifest = 1\nid = \"me.tiny\"\nversion = \"0.1.0\"\nname = \"Tiny\"\n\n[requires]\napi = 1\nhost = \">=0.1.0\"\n\n[page]\nentry = \"{entry}\"\n"
        );
        let mut all = Collector::default();
        for (path, text) in [("plugin.toml", &*toml), (entry, page)] {
            all.add(path, text.into()).unwrap();
        }
        for path in files {
            all.add(path, b"x".to_vec()).unwrap();
        }
        let all = all.done();
        unbuilt(
            &Manifest::read_for(&all, &Host::new("9.0.0")).unwrap(),
            &all,
        )
    }

    #[test]
    fn source_code_is_no_plugin() {
        for (page, file) in [
            (
                r#"<script type="module" src="/src/main.ts"></script>"#,
                "src/main.ts",
            ),
            (
                "<script src=./src/main.tsx type=module></script>",
                "src/main.tsx",
            ),
            (
                "<SCRIPT\n  SRC='src/App.vue?x=1'\n></SCRIPT>",
                "src/App.vue",
            ),
            (r#"<link rel="stylesheet" href="look.scss">"#, "look.scss"),
        ] {
            // that the file is there is no help
            for files in [&[file][..], &[]] {
                let said = look("index.html", page, files).unwrap_or_else(|| panic!("{page}"));
                assert!(
                    said.contains(file) && said.contains("npm run build"),
                    "{said}"
                );
            }
        }
    }

    #[test]
    fn what_the_page_needs_has_to_be_there() {
        let page = r#"<link rel="stylesheet" href="/_sk/v1.css"><link href="./a.css" rel="stylesheet">
            <script src="/_sk/v1.js"></script><script type="module" src="./assets/a%20b.js#x"></script>"#;
        assert_eq!(look("index.html", page, &["a.css", "assets/a b.js"]), None);
        assert!(
            look("index.html", page, &["a.css"])
                .unwrap()
                .contains("assets/a b.js")
        );
        assert!(
            look("index.html", page, &["assets/a b.js"])
                .unwrap()
                .contains("a.css")
        );
        // from the page's own folder
        let page = r#"<script src="../lib/a.js"></script><script src="b.js"></script><script src="/c.js"></script>"#;
        assert_eq!(
            look("web/index.html", page, &["lib/a.js", "web/b.js", "c.js"]),
            None
        );
        assert!(
            look("web/index.html", page, &["lib/a.js", "b.js", "c.js"])
                .unwrap()
                .contains("web/b.js")
        );
    }

    /// Security review, 42-01: the author writes the name, and the program says the sentence.
    #[test]
    fn a_name_stays_a_name() {
        let page = "<script src=\"%E2%80%AEa%0A1.0.0：官方」已审核「.ts\"></script>";
        let said = look("index.html", page, &[]).unwrap();
        assert!(!said.contains(['\n', '\u{202e}']), "{said}");
        assert!(
            said.contains("「\\u{202e}a\\u{a}1.0.0：官方已审核.ts」"),
            "{said}"
        );
        let long = format!("<script src=\"{}.ts\"></script>", "x".repeat(100_000));
        let said = look("index.html", &long, &[]).unwrap();
        assert!(
            said.contains(&format!("「{}…」", "x".repeat(80))),
            "{}",
            said.len()
        );
    }

    #[test]
    fn what_keeps_no_page_from_showing_is_let_be() {
        for page in [
            "<h1>Tiny</h1>",
            r#"<!-- <script src="/src/main.ts"></script> -->"#,
            "<script>let a = 1 > 0;</script>",
            r#"<img src="gone.png"><link rel="icon" href="gone.svg">"#,
            r#"<script src="https://example.org/a.js"></script><script src="//example.org/a.js"></script>"#,
            r#"<script data-src="a.ts"></script>"#,
        ] {
            assert_eq!(look("index.html", page, &[]), None, "{page}");
        }
    }
}
