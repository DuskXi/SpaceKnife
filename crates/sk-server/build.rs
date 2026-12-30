//! Records the compiler version for `system.info` (`ServerInfo.rust`), and takes in the files of a new
//! plugin.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".to_owned());
    let version = Command::new(rustc)
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.split_whitespace().nth(1).map(str::to_owned))
        .unwrap_or_else(|| "unknown".to_owned());
    println!("cargo:rustc-env=SK_RUSTC_VERSION={version}");
    println!("cargo:rerun-if-env-changed=RUSTC");
    plugin_files();
}

/// What `spaceknife-cli plugin new` writes (src/cli/new_plugin.rs): the templates, and the package
/// they are written with, by their paths below packages/.
fn plugin_files() {
    let packages = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages");
    let mut found = Vec::new();
    for part in ["plugin-sdk", "plugin-templates"] {
        files_in(&packages.join(part), part, &mut found);
    }
    found.sort();
    let mut code = String::from("pub static FILES: &[(&str, &[u8])] = &[\n");
    for (name, path) in found {
        writeln!(code, "    ({name:?}, include_bytes!({path:?})),").unwrap();
    }
    code.push_str("];\n");
    let out = std::env::var_os("OUT_DIR").expect("cargo says where");
    std::fs::write(Path::new(&out).join("plugin_files.rs"), code).expect("a file for the build");
}

fn files_in(folder: &Path, name: &str, found: &mut Vec<(String, PathBuf)>) {
    println!("cargo:rerun-if-changed={}", folder.display());
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for e in entries.flatten() {
        let file = e.file_name().to_string_lossy().into_owned();
        // (what tests and builds leave there is not part of it)
        if name == "plugin-sdk" && file == "tests"
            || ["node_modules", "dist", ".sk", "package-lock.json"].contains(&&*file)
        {
            continue;
        }
        let name = format!("{name}/{file}");
        match e.path() {
            p if p.is_dir() => files_in(&p, &name, found),
            p => {
                println!("cargo:rerun-if-changed={}", p.display());
                found.push((name, p));
            }
        }
    }
}
