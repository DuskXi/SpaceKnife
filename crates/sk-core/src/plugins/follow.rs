//! Follows the folder that the author of a plugin builds into, so that a change is seen in the window
//! at once (docs/plugins.md, section 8.9). Only for this run of the program, and only for a plugin that
//! was installed from this computer and that the user agreed to: nobody looks at what comes after, so
//! it may be nothing but other code. Nothing here is written to the disk; what is installed stays.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::manifest::{Host, Manifest};
use super::package::Files;
use crate::tr;

/// The folder the user chose, and where that really was then.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Anchor {
    pub chosen: PathBuf,
    pub real: PathBuf,
}

/// What runs instead of the installed files.
#[derive(Clone, Debug)]
pub struct Copy {
    pub files: Files,
    pub manifest: Arc<Manifest>,
    pub fingerprint: String,
}

/// Why the folder's files are not taken; the text is for the author, in the plugin's output.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum No {
    /// not as they are now (half written, a mistake in them): the copy before goes on
    Yet(String),
    /// it is over: the user has to look at it again
    More(String),
}

impl Anchor {
    /// The folder itself is no link ([`Files::read_folder`] only looks at what is in it), and what is
    /// followed is the place it is at now, not the name.
    pub fn of(chosen: &Path) -> Result<Anchor, String> {
        let shown = || chosen.display().to_string();
        let gone = |e: std::io::Error| {
            tr!(
                "读不了 {path}：{reason}",
                path = shown(),
                reason = e.to_string()
            )
        };
        let kind = std::fs::symlink_metadata(chosen).map_err(gone)?.file_type();
        if !kind.is_dir() {
            return Err(tr!("{path} 不是普通的文件夹", path = shown()));
        }
        let real = std::fs::canonicalize(chosen).map_err(gone)?;
        Ok(Anchor {
            chosen: chosen.to_owned(),
            real,
        })
    }

    /// Whether it is still the same place.
    fn holds(&self) -> bool {
        Anchor::of(&self.chosen).is_ok_and(|now| now == *self)
    }
}

/// What is in the folder now, if it may run in place of `agreed`: the manifest and the files that the
/// user looked at when they installed it.
pub fn read(at: &Anchor, agreed: (&Manifest, &Files), host: &Host) -> Result<Copy, No> {
    let moved = || {
        let path = at.chosen.display().to_string();
        No::More(tr!("{path} 不是原来那个文件夹了", path = path))
    };
    // (being there for a moment only, while a tool builds it anew, is no other place)
    if at.chosen.exists() && !at.holds() {
        return Err(moved());
    }
    let files = Files::read_folder(&at.real).map_err(|e| No::Yet(e.message))?;
    if !at.holds() {
        return Err(moved());
    }
    let manifest = Manifest::read_for(&files, host).map_err(|r| No::Yet(r.problems.join("；")))?;
    let unbuilt = || super::page::unbuilt(&manifest, &files);
    if let Some(why) = manifest.unfit(host).or_else(unbuilt) {
        return Err(No::Yet(why));
    }
    if !same(agreed.0, &manifest) {
        return Err(No::More(tr!(
            "plugin.toml 里除了版本和说明，还有别的和你同意过的不一样"
        )));
    }
    // these show outside of its page
    for path in outside(agreed.0) {
        if files.get(path) != agreed.1.get(path) {
            return Err(No::More(tr!("{path} 和你同意过的不一样", path = path)));
        }
    }
    let fingerprint = files.fingerprint();
    Ok(Copy {
        files,
        manifest: Arc::new(manifest),
        fingerprint,
    })
}

/// Everything the same but the version and the description. What may differ is listed, not what may
/// not: a field that is new some day is among those that may not without anybody thinking of it.
fn same(agreed: &Manifest, now: &Manifest) -> bool {
    let mut now = now.clone();
    now.version = agreed.version.clone();
    now.description = agreed.description.clone();
    now == *agreed
}

/// Its files that are put to use outside of its page: the icon, and what an extension pack brings.
fn outside(m: &Manifest) -> impl Iterator<Item = &str> {
    let c = &m.contents;
    let icon = m.page.iter().map(|p| &p.icon);
    let packs = c.insights.iter().chain(&c.export_templates);
    let all = icon.chain(packs).chain([&c.class_colors]);
    all.map(String::as_str).filter(|p| !p.is_empty())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    const TOML: &str = r##"
manifest = 1
id = "lenny.page"
version = "1.0.0"
name = "Page"
description = "What it is."
author = "Lenny"
license = "MIT"
homepage = "https://example.com/lenny"
[i18n.zh]
name = "页面"
description = "它是什么。"
[requires]
api = 1
host = ">=0.3.0"
platforms = ["windows", "linux", "macos"]
[page]
entry = "index.html"
icon = "icon.svg"
opens = ["right", "tab"]
width = 400
height = 300
waits = true
takes = ["quote"]
[[permissions]]
use = "net"
why = "To ask."
i18n.zh.why = "去问。"
[[endpoints]]
id = "server"
title = "Server"
placeholder = "https://"
suggest = "http://127.0.0.1:1234"
headers = ["x-version"]
i18n.zh.title = "服务器"
[[endpoints]]
id = "fixed"
title = "Fixed"
url = "https://api.example.com/v1"
optional = true
[[secrets]]
id = "key"
title = "Key"
endpoint = "server"
header = "x-key"
format = "Key {}"
i18n.zh.title = "密钥"
[[settings]]
key = "n"
type = "number"
title = "Many"
description = "How many."
default = 3
min = 1
max = 9
i18n.zh.title = "多少"
[[settings]]
key = "c"
type = "choice"
title = "Which"
default = "a"
options = [{ value = "a", title = "A", i18n.zh.title = "甲" }, { value = "b", title = "B" }, { value = "c", title = "C" }]
[[commands]]
id = "go"
title = "Go"
when = "always"
places = ["scan-done"]
i18n.zh.title = "走"
"##;

    /// Each field that there is, and one change of it.
    const CHANGES: &[(&str, &str, &str)] = &[
        ("id", "\"lenny.page\"", "\"lenny.other\""),
        ("name", "name = \"Page\"", "name = \"Pages\""),
        ("author", "\"Lenny\"", "\"Lenni\""),
        ("license", "\"MIT\"", "\"ISC\""),
        ("homepage", "example.com/lenny", "example.com/lenni"),
        ("i18n", "\"页面\"", "\"页\""),
        ("requires.api", "[requires]\napi = 1\n", "[requires]\n"),
        ("requires.host", ">=0.3.0", ">=0.3.1"),
        // (another system than this one: without its own the plugin can't run here at all)
        (
            "requires.platforms",
            if cfg!(target_os = "macos") {
                "\"windows\", "
            } else {
                ", \"macos\""
            },
            "",
        ),
        ("page.entry", "\"index.html\"", "\"other.html\""),
        ("page.icon", "\"icon.svg\"", "\"icon2.svg\""),
        ("page.opens", "\"right\", \"tab\"", "\"tab\", \"right\""),
        ("page.width", "400", "500"),
        ("page.height", "300", "320"),
        ("page.waits", "waits = true\n", ""),
        ("page.takes", "takes = [\"quote\"]\n", ""),
        (
            "permissions.use",
            "use = \"net\"",
            "use = \"net\"\nwhy = \"x\"\n[[permissions]]\nuse = \"scan.read\"",
        ),
        ("permissions.why", "\"To ask.\"", "\"To tell.\""),
        ("permissions.i18n", "\"去问。\"", "\"去说。\""),
        ("endpoints.id", "id = \"fixed\"", "id = \"fixed2\""),
        ("endpoints.title", "\"Server\"", "\"Servers\""),
        ("endpoints.url", "api.example.com", "evil.example.com"),
        ("endpoints.placeholder", "\"https://\"", "\"https://x\""),
        ("endpoints.optional", "optional = true\n", ""),
        ("endpoints.suggest", ":1234", ":1235"),
        ("endpoints.headers", "\"x-version\"", "\"x-other\""),
        ("endpoints.i18n", "\"服务器\"", "\"服务\""),
        ("secrets.id", "id = \"key\"", "id = \"key2\""),
        ("secrets.title", "\"Key\"", "\"Keys\""),
        (
            "secrets.endpoint",
            "endpoint = \"server\"",
            "endpoint = \"fixed\"",
        ),
        ("secrets.header", "\"x-key\"", "\"x-key2\""),
        ("secrets.format", "\"Key {}\"", "\"Kex {}\""),
        ("secrets.i18n", "\"密钥\"", "\"钥\""),
        ("settings.key", "key = \"n\"", "key = \"m\""),
        (
            "settings.type",
            "type = \"number\"\ntitle = \"Many\"\ndescription = \"How many.\"\ndefault = 3\nmin = 1\nmax = 9",
            "type = \"switch\"\ntitle = \"Many\"\ndescription = \"How many.\"\ndefault = true",
        ),
        ("settings.title", "\"Many\"", "\"Much\""),
        ("settings.description", "\"How many.\"", "\"How much.\""),
        ("settings.default", "default = 3", "default = 4"),
        ("settings.min", "min = 1", "min = 2"),
        ("settings.max", "max = 9", "max = 8"),
        ("settings.options", ", { value = \"c\", title = \"C\" }", ""),
        ("settings.i18n", "\"多少\"", "\"几个\""),
        ("options.value", "value = \"b\"", "value = \"d\""),
        ("options.title", "title = \"B\"", "title = \"D\""),
        ("options.i18n", "\"甲\"", "\"乙\""),
        ("commands.id", "id = \"go\"", "id = \"run\""),
        ("commands.title", "\"Go\"", "\"Run\""),
        ("commands.when", "\"always\"", "\"scan\""),
        ("commands.places", "\"scan-done\"", "\"start\""),
        ("commands.i18n", "\"走\"", "\"跑\""),
        (
            "contents.insights",
            "[requires]",
            "[contents]\ninsights = [\"rules.toml\"]\n[requires]",
        ),
        (
            "contents.export-templates",
            "[requires]",
            "[contents]\nexport-templates = [\"t.sktpl\"]\n[requires]",
        ),
        (
            "contents.class-colors",
            "[requires]",
            "[contents]\nclass-colors = \"c.toml\"\n[requires]",
        ),
    ];
    /// Those that may differ; and `manifest`, of which there is one.
    const FREE: [&str; 3] = ["version", "description", "manifest"];

    fn put(dir: &Path, toml: &str, page: &str) {
        std::fs::write(dir.join("plugin.toml"), toml).unwrap();
        for (name, text) in [
            ("index.html", page),
            ("other.html", page),
            ("icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
            ("icon2.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
            ("rules.toml", ""),
            ("t.sktpl", ""),
            ("c.toml", ""),
        ] {
            std::fs::write(dir.join(name), text).unwrap();
        }
    }

    struct Desk {
        _tmp: tempfile::TempDir,
        dir: PathBuf,
        at: Anchor,
        agreed: (Manifest, Files),
    }

    impl Desk {
        fn new() -> Desk {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join("dist");
            std::fs::create_dir(&dir).unwrap();
            put(&dir, TOML, "<p>1");
            let files = Files::read_folder(&dir).unwrap();
            let manifest = Manifest::read_for(&files, &host()).unwrap();
            Desk {
                at: Anchor::of(&dir).unwrap(),
                _tmp: tmp,
                dir,
                agreed: (manifest, files),
            }
        }
        fn read(&self) -> Result<Copy, No> {
            read(&self.at, (&self.agreed.0, &self.agreed.1), &host())
        }
    }

    fn host() -> Host {
        Host::new("0.3.8")
    }

    #[test]
    fn other_code_is_taken_and_nothing_else() {
        let d = Desk::new();
        put(
            &d.dir,
            &TOML
                .replace("1.0.0", "1.0.1")
                .replace("What it is.", "Other.")
                .replace("它是什么。", "别的。"),
            "<p>2",
        );
        let c = d.read().unwrap();
        assert_eq!(c.files.text("index.html"), Some("<p>2"));
        assert_ne!(c.fingerprint, d.agreed.1.fingerprint());

        let mut wrong = Vec::new();
        for (field, from, to) in CHANGES {
            assert!(TOML.contains(from), "{field}: {from}");
            put(&d.dir, &TOML.replacen(from, to, 1), "<p>2");
            match d.read() {
                Err(No::More(_)) => (),
                // (there is only one interface so far: another number is a mistake)
                Err(No::Yet(_)) if *field == "requires.api" => (),
                Ok(_) => wrong.push(format!("{field}: taken")),
                Err(No::Yet(why)) => wrong.push(format!("{field}: {why}")),
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
        // the icon shows in the window
        put(&d.dir, TOML, "<p>2");
        std::fs::write(
            d.dir.join("icon.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><path/></svg>",
        )
        .unwrap();
        assert!(matches!(d.read(), Err(No::More(_))));
    }

    /// A field that is new in the manifest needs a line in [`CHANGES`].
    #[test]
    fn every_field_of_the_manifest_is_tried() {
        let schema = super::super::manifest::schema();
        let names = |v: &serde_json::Value| -> Vec<String> {
            let p = v["properties"].as_object();
            p.into_iter().flatten().map(|(k, _)| k.clone()).collect()
        };
        let parts = [
            ("RawRequires", "requires"),
            ("RawPage", "page"),
            ("RawPermission", "permissions"),
            ("RawEndpoint", "endpoints"),
            ("RawSecret", "secrets"),
            ("RawSetting", "settings"),
            ("RawOption", "options"),
            ("RawCommand", "commands"),
            ("RawContents", "contents"),
        ];
        let known: BTreeSet<&str> = parts.iter().map(|p| p.0).collect();
        for def in schema["$defs"]
            .as_object()
            .unwrap()
            .iter()
            .filter(|(_, d)| d["properties"].is_object())
        {
            assert!(known.contains(def.0.as_str()), "{} is new", def.0);
        }
        let mut all: BTreeSet<String> = names(&schema).into_iter().collect();
        all.retain(|n| !FREE.contains(&n.as_str()) && !parts.iter().any(|p| p.1 == n));
        for (def, part) in parts {
            all.extend(
                names(&schema["$defs"][def])
                    .iter()
                    .map(|n| format!("{part}.{n}")),
            );
        }
        let tried: BTreeSet<String> = CHANGES.iter().map(|c| c.0.to_owned()).collect();
        assert_eq!(tried, all);
    }

    #[test]
    fn half_written_is_waited_for() {
        let d = Desk::new();
        let yet = |what: &str| assert!(matches!(d.read(), Err(No::Yet(_))), "{what}");
        std::fs::remove_file(d.dir.join("plugin.toml")).unwrap();
        yet("without a manifest");
        put(&d.dir, TOML.split("entry").next().unwrap(), "");
        yet("half of the manifest");
        std::fs::remove_dir_all(&d.dir).unwrap();
        yet("the folder is made anew");
        std::fs::create_dir(&d.dir).unwrap();
        put(&d.dir, TOML, "<p>3");
        assert!(d.read().is_ok());
    }

    #[cfg(unix)]
    fn link(to: &Path, at: &Path) -> bool {
        std::os::unix::fs::symlink(to, at).is_ok()
    }
    /// (a link needs a right that not everybody has; the test says so then)
    #[cfg(windows)]
    fn link(to: &Path, at: &Path) -> bool {
        std::os::windows::fs::symlink_dir(to, at).is_ok()
    }

    #[test]
    fn another_place_under_the_same_name_ends_it() {
        let d = Desk::new();
        let other = d.dir.with_file_name("other");
        std::fs::rename(&d.dir, &other).unwrap();
        if !link(&other, &d.dir) {
            eprintln!("no links can be made here: not tried");
            return;
        }
        assert!(matches!(d.read(), Err(No::More(_))));
        assert!(Anchor::of(&d.dir).is_err(), "a link can't be chosen either");
        // nor is a link in it followed
        let e = Desk::new();
        assert!(link(&other, &e.dir.join("sub")));
        assert!(matches!(e.read(), Err(No::Yet(_))));
    }
}
