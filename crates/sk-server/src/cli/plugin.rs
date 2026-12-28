//! `plugin`: for those who write plugins (docs/plugins.md): `check` says what is wrong with one,
//! `pack` makes its `.skplugin`. Neither installs nor runs anything.

use std::path::{Path, PathBuf};

use clap::Subcommand;
use sk_core::plugins::manifest::Host;
use sk_core::plugins::{self, NoCode, Plugins, explain};
use sk_core::tr;

use super::{eprint_line, print_line};

#[derive(Debug, Subcommand)]
pub enum PluginCommand {
    /// Check a plugin (a folder or a .skplugin file): its manifest, files and content.
    Check { path: PathBuf },
    /// Check a plugin's folder and pack it as <id>-<version>.skplugin.
    Pack {
        path: PathBuf,
        /// The file or folder to write to; the current folder when left out.
        #[arg(long, short)]
        out: Option<PathBuf>,
    },
}

pub fn plugin(cmd: PluginCommand) -> i32 {
    super::apply_language();
    match cmd {
        PluginCommand::Check { path } => check(&path).map_or(1, |_| 0),
        PluginCommand::Pack { path, out } => pack(&path, out),
    }
}

/// What [`sk_core::plugins::check`] found, printed; None when something is wrong.
fn check(path: &Path) -> Option<(String, plugins::package::Files)> {
    let (found, problems) = plugins::check(path, &Host::new(env!("CARGO_PKG_VERSION")));
    if let Some((m, content, files)) = &found {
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
        print_line(&tr!("没有发现问题"));
        return found.map(|(m, _, files)| (format!("{}-{}", m.id, m.version), files));
    }
    for p in &problems {
        eprint_line(&format!("✗ {p}"));
    }
    None
}

fn pack(path: &Path, out: Option<PathBuf>) -> i32 {
    let Some((name, files)) = check(path) else {
        return 1;
    };
    let name = format!("{name}.skplugin");
    let to = match out {
        Some(o) if o.is_dir() => o.join(name),
        Some(o) => o,
        None => PathBuf::from(name),
    };
    match std::fs::write(&to, plugins::pack(&files)) {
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
        let host = Host::new(env!("CARGO_PKG_VERSION"));
        let vault = plugins::vault::Vault::of_this_copy(false);
        let shelf = plugins::shelf::Shelf::of_user(plugins::signed::Keys::OURS, false);
        let none = Err(NoCode::NoWindow);
        Plugins::new(plugins::Dirs::user(), host, none, vault, shelf).load(true);
    }
}
