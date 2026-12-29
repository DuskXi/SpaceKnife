//! `plugin`: for those who write plugins (docs/plugins.md): `check` says what is wrong with one,
//! `pack` makes its `.skplugin`. Neither installs nor runs anything.

use std::path::{Path, PathBuf};

use clap::Subcommand;
use sk_core::plugins::manifest::{Host, Manifest};
use sk_core::plugins::{self, NoCode, Plugins, explain};
use sk_core::tr;

use super::{eprint_line, print_line};

#[derive(Debug, Subcommand)]
pub enum PluginCommand {
    /// Check a plugin (a folder or a .skplugin file): its manifest, files and content.
    Check {
        path: PathBuf,
        /// As the next version of this program would: the official plugins are written along with
        /// it, before its number goes up (.github/workflows/ci.yml). What is published isn't
        /// checked this way: [`PluginCommand::Pack`] goes by the version this is.
        #[arg(long, hide = true)]
        next: bool,
    },
    /// Check a plugin's folder and pack it as <id>-<version>.skplugin.
    Pack {
        path: PathBuf,
        /// The file or folder to write to; the current folder when left out.
        #[arg(long, short)]
        out: Option<PathBuf>,
        /// Print what a catalog says of it, as JSON, instead of words.
        #[arg(long)]
        json: bool,
    },
    /// For the workflow that publishes the official plugins (docs/plugins.md, section 8.6): one of
    /// its files as this program reads it, as JSON. An error when the program would not take it.
    #[command(hide = true)]
    Paper {
        /// official, listed or advisories
        paper: String,
        file: PathBuf,
        /// The file is what is to be signed, not a signed one.
        #[arg(long)]
        text: bool,
    },
    /// A TOML file as JSON, for the same.
    #[command(hide = true)]
    Toml { file: PathBuf },
}

pub fn plugin(cmd: PluginCommand) -> i32 {
    super::apply_language();
    match cmd {
        PluginCommand::Check { path, next } => {
            let mut host = this_program();
            host.version.patch += u64::from(next);
            check(&path, &host, false).map_or(1, |_| 0)
        }
        PluginCommand::Pack { path, out, json } => pack(&path, out, json),
        PluginCommand::Paper { paper, file, text } => done(paper_of(&paper, &file, text)),
        PluginCommand::Toml { file } => done(toml_of(&file)),
    }
}

fn done(made: Result<serde_json::Value, String>) -> i32 {
    match made {
        Ok(v) => {
            print_line(&v.to_string());
            0
        }
        Err(e) => {
            eprint_line(&e);
            1
        }
    }
}

fn read(file: &Path) -> Result<Vec<u8>, String> {
    std::fs::read(file).map_err(|e| format!("{}: {}", file.display(), crate::util::os_message(&e)))
}

fn toml_of(file: &Path) -> Result<serde_json::Value, String> {
    let text = String::from_utf8(read(file)?).map_err(|e| e.to_string())?;
    toml::from_str(&text).map_err(|e| format!("{}: {e}", file.display()))
}

fn paper_of(name: &str, file: &Path, text: bool) -> Result<serde_json::Value, String> {
    use plugins::signed::{MAX_BYTES, Paper, open};
    let all = [Paper::Official, Paper::Listed, Paper::Advisories];
    let paper = all.into_iter().find(|p| p.name() == name);
    let paper = paper.ok_or_else(|| format!("there is no {name:?}"))?;
    let bytes = read(file)?;
    let (text, spare) = if text {
        let text = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        (text, false)
    } else {
        let keys = crate::plugins::tryout::KEYS;
        let keys = keys.of(paper).ok_or("this program has no keys yet")?;
        let o = open(paper, &bytes, keys)?;
        (o.text, o.spare)
    };
    if text.len() > MAX_BYTES / 2 {
        return Err("it is too long: programs take 4 MB of it, signed".into());
    }
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if paper == Paper::Advisories {
        let known = plugins::advisories::Advisories::read(&text, false)?;
        let given = v["advisories"]
            .as_array()
            .map_or(0, |a| a.iter().filter(|e| e["withdrawn"] != true).count());
        if known.count() != given {
            return Err(format!(
                "this program understands {} of the {given} entries: a wrong field, or a number \
                 that is there twice",
                known.count()
            ));
        }
    } else {
        plugins::catalog::Catalog::read(paper, &text)?;
    }
    Ok(serde_json::json!({"serial": v["serial"], "spare": spare, "text": text}))
}

fn this_program() -> Host {
    Host::new(env!("CARGO_PKG_VERSION"))
}

/// What [`sk_core::plugins::check`] found, printed; None when something is wrong.
fn check(path: &Path, host: &Host, quiet: bool) -> Option<(Manifest, plugins::package::Files)> {
    let (found, problems) = plugins::check(path, host);
    if let Some((m, content, files)) = found.as_ref().filter(|_| !quiet) {
        let kind = match m.has_code() {
            true => tr!("带代码的插件"),
            false => tr!("扩展包"),
        };
        print_line(&format!(
            "{} {}  {}（{kind}）",
            m.id,
            m.version,
            m.name.shown()
        ));
        let brings = explain::content_line(content);
        if !brings.is_empty() {
            print_line(&format!("  {brings}"));
        }
        for a in &m.permissions {
            print_line(&format!("  {}  {}", a.permission.as_str(), a.why.shown()));
        }
        print_line(&tr!(
            "  {n} 个文件，{size}，指纹 {fingerprint}",
            n = files.len(),
            size = sk_core::fmt::size(files.bytes() as f64),
            fingerprint = files.fingerprint()
        ));
    }
    if problems.is_empty() {
        if !quiet {
            print_line(&tr!("没有发现问题"));
        }
        return found.map(|(m, _, files)| (m, files));
    }
    for p in &problems {
        eprint_line(&format!("✗ {p}"));
    }
    None
}

fn pack(path: &Path, out: Option<PathBuf>, json: bool) -> i32 {
    let Some((m, files)) = check(path, &this_program(), json) else {
        return 1;
    };
    let name = format!("{}-{}.skplugin", m.id, m.version);
    let to = match out {
        Some(o) if o.is_dir() => o.join(name),
        Some(o) => o,
        None => PathBuf::from(name),
    };
    let bytes = plugins::pack(&files);
    match std::fs::write(&to, &bytes) {
        Ok(()) if json => {
            let mut facts = plugins::catalog::facts(&m, &files, &bytes);
            facts["release"]["path"] = to.display().to_string().into();
            print_line(&facts.to_string());
            0
        }
        Ok(()) => {
            print_line(&tr!("写好了 {path}", path = to.display().to_string()));
            0
        }
        Err(e) => {
            eprint_line(&tr!(
                "写不了 {path}：{reason}",
                path = to.display().to_string(),
                reason = crate::util::os_message(&e)
            ));
            1
        }
    }
}

/// The installed extension packs' rules, templates and colours, for a command that runs without
/// the server; nothing while the settings have plugins switched off.
pub fn use_packs() {
    let on = sk_core::settings::SettingsStore::new(None).get_bool("plugins.enabled");
    if on {
        let host = this_program();
        let vault = plugins::vault::Vault::of_this_copy(false);
        let shelf = plugins::shelf::Shelf::of_user(plugins::signed::Keys::OURS, false);
        let none = Err(NoCode::NoWindow);
        Plugins::new(plugins::Dirs::user(), host, none, vault, shelf).load(true);
    }
}
