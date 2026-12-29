//! The official plugins as this program knows them without asking anybody: the manifests and icons
//! below `plugins/`, for `plugins::official`.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn main() {
    let root = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets it"));
    let dir = root.join("../../plugins");
    println!("cargo:rerun-if-changed=build.rs");
    // (watched also while it isn't there; of a folder cargo looks at all that is in it)
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut all: Vec<PathBuf> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("plugin.toml").is_file())
        .collect();
    all.sort();
    let file = |p: &Path, name: &str| Some(p.join(name)).filter(|p| p.is_file());
    let mut out = String::from("&[\n");
    for p in &all {
        let manifest = file(p, "plugin.toml").expect("looked for above");
        write!(out, "(include_str!({manifest:?}), ").unwrap();
        match file(p, "icon.svg") {
            Some(icon) => writeln!(out, "Some(include_str!({icon:?}))),").unwrap(),
            None => out.push_str("None),\n"),
        }
    }
    out.push(']');
    let to = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets it"));
    std::fs::write(to.join("official_plugins.rs"), out).expect("written");
}
