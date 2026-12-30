//! `spaceknife-cli plugin new`: a plugin to begin with, in TypeScript, with Vue, with React or with
//! nothing. What it writes is in packages/plugin-templates; the package it is written with
//! (packages/plugin-sdk) goes along, into the plugin's own folder, so that both fit this SpaceKnife
//! and nothing of it has to come from a registry.

use std::path::Path;

use clap::ValueEnum;
use sk_core::plugins::manifest;
use sk_core::tr;

use crate::cli::{eprint_line, print_line};

include!(concat!(env!("OUT_DIR"), "/plugin_files.rs"));

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Template {
    Vue,
    React,
    VanillaTs,
}

impl Template {
    fn folder(self) -> &'static str {
        match self {
            Template::Vue => "vue",
            Template::React => "react",
            Template::VanillaTs => "vanilla-ts",
        }
    }
}

/// Where a file of packages/ goes in the new plugin; None when it isn't for this template.
fn place(name: &str, template: Template) -> Option<String> {
    let rest = match name.strip_prefix("plugin-templates/") {
        // (what every template has the same is in `shared`)
        Some(rest) => match rest.split_once('/')? {
            (t, file) if t == "shared" || t == template.folder() => file.to_owned(),
            _ => return None,
        },
        None => format!("sdk/{}", name.strip_prefix("plugin-sdk/")?),
    };
    // (a .gitignore of a template's own would count in this repository)
    Some(match rest.as_str() {
        "_gitignore" => ".gitignore".to_owned(),
        _ => rest,
    })
}

/// `my-plugin` of a folder called "My Plugin".
fn slug(folder: &str) -> String {
    let mut out = String::new();
    for c in folder.chars() {
        match c.to_ascii_lowercase() {
            c if c.is_ascii_alphanumeric() => out.push(c),
            _ if !out.is_empty() && !out.ends_with('-') => out.push('-'),
            _ => {}
        }
    }
    let out = out.trim_end_matches('-');
    if out.is_empty() { "plugin" } else { out }.to_owned()
}

/// The files of a new plugin: path below its folder, and what is in it.
pub fn files(folder: &str, id: Option<&str>, template: Template) -> Vec<(String, Vec<u8>)> {
    let slug = slug(folder);
    let id = id.map_or_else(|| format!("me.{slug}"), str::to_owned);
    // the last part of the id, as a name to begin with: "space-report" is "Space report"
    let mut name = slug.replace('-', " ");
    name[..1].make_ascii_uppercase();
    let fill = |bytes: &[u8]| match std::str::from_utf8(bytes) {
        Ok(text) => text
            .replace("{{id}}", &id)
            .replace("{{slug}}", &slug)
            .replace("{{name}}", &name)
            .replace("{{app}}", env!("CARGO_PKG_VERSION"))
            .into_bytes(),
        Err(_) => bytes.to_vec(),
    };
    let all = FILES.iter().filter_map(|(from, bytes)| {
        let to = place(from, template)?;
        let bytes = match to.starts_with("sdk/") {
            true => bytes.to_vec(),
            false => fill(bytes),
        };
        Some((to, bytes))
    });
    all.collect()
}

pub fn new_plugin(to: &Path, id: Option<&str>, template: Template) -> i32 {
    let id_is = |id: &str| match manifest::id_ok(id) {
        true => manifest::id_for(id, false),
        false => Err(tr!(
            "插件的 id 要像 yourname.plugin-name：小写字母、数字和连字符，中间有一个点"
        )),
    };
    if let Some(Err(why)) = id.map(id_is) {
        eprint_line(&why);
        return 1;
    }
    let shown = to.display().to_string();
    // nothing is written over: only a folder that is new or empty
    if to.exists() && to.read_dir().map_or(true, |mut d| d.next().is_some()) {
        eprint_line(&tr!("{path} 已经有了，而且不是空的", path = shown));
        return 1;
    }
    let folder = std::path::absolute(to).unwrap_or_else(|_| to.to_owned());
    let folder = folder.file_name().unwrap_or_default().to_string_lossy();
    let write = || -> std::io::Result<()> {
        for (name, bytes) in files(&folder, id, template) {
            let path = to.join(name);
            std::fs::create_dir_all(path.parent().unwrap_or(to))?;
            std::fs::write(path, bytes)?;
        }
        // where this SpaceKnife is, for the preview and for packing. Not for the repository
        let here = std::env::current_exe()?;
        std::fs::create_dir_all(to.join(".sk"))?;
        std::fs::write(
            to.join(".sk").join("cli.json"),
            serde_json::json!({ "cli": here }).to_string(),
        )
    };
    if let Err(e) = write() {
        let reason = crate::util::os_message(&e);
        eprint_line(&tr!(
            "写不了 {path}：{reason}",
            path = shown,
            reason = reason
        ));
        return 1;
    }
    print_line(&tr!("写好了 {path}。接下来：", path = shown.clone()));
    let folder = match shown.contains(' ') {
        true => format!("\"{shown}\""),
        false => shown,
    };
    print_line("");
    print_line(&format!("  cd {folder}"));
    print_line("  npm install");
    print_line("  npm run dev");
    print_line("");
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use sk_core::plugins::manifest::Host;

    #[test]
    fn every_template_is_a_plugin() {
        for t in Template::value_variants() {
            let all = files("My Space Report", None, *t);
            let text = |name: &str| {
                let f = all.iter().find(|(n, _)| n == name);
                String::from_utf8(f.unwrap_or_else(|| panic!("{t:?}: {name}")).1.clone()).unwrap()
            };
            // as it is written SpaceKnife can read its manifest, and says that it has to be built
            let folder = tempfile::tempdir().unwrap();
            for (name, bytes) in &all {
                let path = folder.path().join(name);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, bytes).unwrap();
            }
            let host = Host::new(env!("CARGO_PKG_VERSION"));
            let (found, problems) = sk_core::plugins::check(folder.path(), &host, false);
            assert_eq!(problems.len(), 1, "{t:?}: {problems:?}");
            assert!(problems[0].contains("src/main.ts"), "{t:?}: {problems:?}");
            let m = found.unwrap().0;
            assert_eq!(m.id, "me.my-space-report");
            assert_eq!(m.name.shown(), "My space report");
            for name in ["package.json", ".gitignore", "README.md", "index.html"] {
                assert!(!text(name).contains("{{"), "{t:?}: {name}");
            }
            assert!(text("package.json").contains("\"file:./sdk\""));
            assert!(!text("sdk/generated/tools.d.ts").is_empty());
            let names: std::collections::BTreeSet<_> = all.iter().map(|(n, _)| n).collect();
            assert_eq!(names.len(), all.len(), "{t:?}: a file twice");
            assert!(!names.iter().any(|n| n.contains("node_modules")));
        }
    }

    #[test]
    fn names_of_folders() {
        for (folder, is) in [
            ("My Space Report", "my-space-report"),
            ("a_b.c", "a-b-c"),
            ("空间", "plugin"),
            ("--x--", "x"),
        ] {
            assert_eq!(slug(folder), is);
        }
    }
}
