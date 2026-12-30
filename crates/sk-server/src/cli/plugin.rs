//! `plugin`: for those who write plugins (docs/plugins.md): `check` says what is wrong with one,
//! `pack` makes its `.skplugin`, `new` writes one to begin with. None installs or runs anything.

use std::path::{Path, PathBuf};

use clap::Subcommand;
use sk_core::plugins::manifest::{Host, Manifest};
use sk_core::plugins::traces::{Kind, Trace, Who, traces};
use sk_core::plugins::{self, NoCode, Plugins, explain};
use sk_core::tr;

use super::new_plugin::{Template, new_plugin};
use super::{eprint_line, print_line};

#[derive(Debug, Subcommand)]
pub enum PluginCommand {
    /// Write a new plugin into a new folder: TypeScript, with Vue, React or nothing.
    New {
        path: PathBuf,
        #[arg(long, short, value_enum, default_value = "vue")]
        template: Template,
        /// `yourname.plugin-name`; made of the folder's name when left out.
        #[arg(long)]
        id: Option<String>,
    },
    /// Check a plugin (a folder or a .skplugin file): its manifest, files and content, and that no
    /// path of this computer or user name is in it.
    Check {
        path: PathBuf,
        /// A path or name that was found and is meant to be there, as it was shown. Can be repeated.
        #[arg(long, value_name = "TEXT")]
        allow: Vec<String>,
        /// As the next version of this program would: the official plugins are written along with
        /// it, before its number goes up (.github/workflows/ci.yml). What is published isn't
        /// checked this way: [`PluginCommand::Pack`] goes by the version this is.
        #[arg(long, hide = true)]
        next: bool,
        /// It is one of this program's own (plugins/ in its repository): those have ids and names that
        /// no other may have.
        #[arg(long, hide = true)]
        official: bool,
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
        /// As for `check`.
        #[arg(long, value_name = "TEXT")]
        allow: Vec<String>,
        /// As for `check`.
        #[arg(long, hide = true)]
        official: bool,
    },
    /// Write two snapshots of a made-up disk, for a plugin's preview, into a data folder of its own.
    #[command(hide = true)]
    Sample { home: PathBuf },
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
        PluginCommand::New { path, template, id } => new_plugin(&path, id.as_deref(), template),
        PluginCommand::Sample { home } => match super::sample::write(&home) {
            Ok(paths) => {
                for p in paths {
                    print_line(&p.display().to_string());
                }
                0
            }
            Err(e) => {
                eprint_line(&format!("✗ {e}"));
                1
            }
        },
        PluginCommand::Check {
            path,
            allow,
            next,
            official,
        } => {
            let mut host = this_program();
            host.version.patch += u64::from(next);
            check(&path, &host, official, &allow, false).map_or(1, |_| 0)
        }
        PluginCommand::Pack {
            path,
            out,
            json,
            allow,
            official,
        } => pack(&path, out, json, official, &allow),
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
        let keys = keys
            .of(paper)
            .ok_or("this program has no key for that yet")?;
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

/// What [`sk_core::plugins::check`] and [`traces`] found, printed; None when something is wrong.
fn check(
    path: &Path,
    host: &Host,
    official: bool,
    allow: &[String],
    quiet: bool,
) -> Option<(Manifest, plugins::package::Files)> {
    let (found, problems) = plugins::check(path, host, official);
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
    let told = match &found {
        Some((m, _, files)) => traces(m, files, &Who::here(), allow),
        None => Vec::new(),
    };
    if problems.is_empty() && told.is_empty() {
        if !quiet {
            print_line(&tr!("没有发现问题"));
        }
        return found.map(|(m, _, files)| (m, files));
    }
    for p in &problems {
        eprint_line(&format!("✗ {p}"));
    }
    print_traces(&told);
    None
}

fn print_traces(told: &[Trace]) {
    const SHOWN: usize = 10;
    for t in &told[..told.len().min(SHOWN)] {
        let what = match t.kind {
            Kind::Home => tr!("你的用户文件夹"),
            Kind::Name => tr!("你的用户名"),
            Kind::Folder => tr!("某个用户的文件夹"),
        };
        let place = match t.line {
            0 => tr!("{file} 的文件名", file = t.file.as_str()),
            line => format!("{}:{line}:{}", t.file, t.column),
        };
        eprint_line(&format!("✗ {place}  {}（{what}）", t.text));
    }
    if told.len() > SHOWN {
        eprint_line(&tr!("  还有 {n} 处", n = told.len() - SHOWN));
    }
    if let Some(first) = told.first() {
        eprint_line(&tr!(
            "装插件的人都看得到这些。请从文件里去掉；是有意写的，就加上 --allow 再来一次，例如 --allow \"{text}\"",
            text = first.text.as_str()
        ));
    }
}

fn pack(path: &Path, out: Option<PathBuf>, json: bool, official: bool, allow: &[String]) -> i32 {
    let Some((m, files)) = check(path, &this_program(), official, allow, json) else {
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
