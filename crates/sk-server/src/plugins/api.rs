//! What a plugin's page may ask for (`sk.…`, docs/plugins.md, sections 5 and 6). Every call is
//! checked here, when it comes: the plugin is still on, asked for the permission, and the user
//! still allows it. There is nothing here that deletes, moves, runs or reads a file's content, so
//! no permission can turn it on.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sk_core::export::{PACK_ENDINGS, pack_may_write};
use sk_core::i18n::t;
use sk_core::plugins::address::reach_of;
use sk_core::plugins::manifest::Permission;
use sk_core::plugins::vault::Fail;
use sk_core::plugins::{Installed, KeyState};
use sk_core::tr;
use sk_protocol::methods::PluginAsk;
use sk_protocol::plugins::{PluginAskEvent, PluginAskWhat};
use tokio::sync::{mpsc, oneshot};

use super::net::{self, Counts, Part, Target};
use super::{Answer, NetLine, View};
use crate::app::Server;
use crate::rpc::RpcError;
use crate::tools::{Need, answers, need_of};

/// Calls of one page under way at once.
pub const AT_ONCE: usize = 8;
/// Requests of one page under way at once.
pub const REQUESTS: usize = 4;
/// Largest answer to a call (a request's pieces are smaller).
const MAX_ANSWER: usize = 1 << 20;
/// A file to be saved, as text.
const MAX_FILE: usize = 20 << 20;
/// Between two notices of a plugin, two calls to show something in the window, two to open the
/// settings: each takes the user away from what they were doing.
const TOAST_EVERY: std::time::Duration = std::time::Duration::from_secs(2);
const REVEAL_EVERY: std::time::Duration = std::time::Duration::from_secs(1);
const FILL_EVERY: std::time::Duration = std::time::Duration::from_secs(5);
/// How long a request waits for the user to type the passphrase.
const PASSPHRASE: std::time::Duration = std::time::Duration::from_secs(600);
/// How long the user may take in a file dialog.
pub const ANSWER_WAIT: std::time::Duration = std::time::Duration::from_secs(600);

/// Why a call failed, as the page gets it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallError {
    pub code: &'static str,
    pub message: String,
}

pub type CallResult = Result<Value, CallError>;

pub fn error<T>(code: &'static str, message: impl Into<String>) -> Result<T, CallError> {
    Err(CallError {
        code,
        message: message.into(),
    })
}

pub fn denied<T>(p: Permission) -> Result<T, CallError> {
    error(
        "PERMISSION_DENIED",
        format!("the user has not allowed {}", p.as_str()),
    )
}

impl From<RpcError> for CallError {
    fn from(e: RpcError) -> CallError {
        // what a page can do something about has a code of its own
        let code = e.data.as_ref().and_then(|d| d["code"].as_str());
        CallError {
            code: if code == Some("TOO_MANY") {
                "TOO_MANY"
            } else {
                "FAILED"
            },
            message: e.message,
        }
    }
}

/// The permission a call needs; None: it needs none, or isn't one. Which tools a plugin may use is
/// asked with [`need_of`].
pub fn needs(call: &str, args: &Value) -> Option<Need> {
    Some(match call {
        "tools.call" => return need_of(args["name"].as_str().unwrap_or("")),
        "view.reveal" | "view.hover" => Need::All(&[Permission::ScanRead]),
        "net.fetch" | "net.part" => Need::All(&[Permission::Net]),
        "files.part" | "files.save" => Need::All(&[Permission::FilesSave]),
        _ => return None,
    })
}

fn args<T: DeserializeOwned>(v: Value) -> Result<T, CallError> {
    serde_json::from_value(v).or_else(|e| error("BAD_REQUEST", e.to_string()))
}

/// The plugin of a view as it is now: still on, or no call is answered.
pub fn plugin_of(server: &Server, view: &View) -> Result<Installed, CallError> {
    let p = server
        .plugins
        .get(&view.plugin)
        .filter(|p| server.plugins.on() && p.works());
    match p {
        Some(p) => Ok(p),
        None => error("PERMISSION_DENIED", "the plugin is switched off"),
    }
}

/// Whether the plugin may use a permission now.
pub fn allows(p: &Installed, permission: Permission) -> bool {
    p.manifest.as_ref().is_some_and(|m| m.asks(permission)) && p.record.allows(permission)
}

/// One call of a page. A request's answer goes out in pieces before the call's own. `place`, `hover`:
/// where it stands among those for the store, and among the hovers ([`super::hover::Hovers::line_up`]).
pub async fn call(
    server: &Arc<Server>,
    view: &Arc<View>,
    id: u64,
    name: &str,
    a: Value,
    place: Option<super::Place>,
    hover: u64,
) -> CallResult {
    let p = plugin_of(server, view)?;
    if let Some(no) = needs(name, &a).and_then(|n| n.missing(|x| allows(&p, x))) {
        return denied(no);
    }
    let hide = Home::of(&p);
    let tool_name = (name == "tools.call").then(|| a["name"].as_str().unwrap_or("").to_owned());
    let answer = match name {
        "context" => Ok(context(server, view, &p)),
        "tools.list" => Ok(tools(view, &p)),
        "tools.call" => tool(server, view, &p, a, &hide).await,
        "view.reveal" => reveal(server, view, a, &hide).await,
        "net.fetch" => fetch(server, view, &p, id, a).await,
        "net.part" => {
            let a: BodyPart = args(a)?;
            let mut all = view.bodies.lock();
            let mut body = match all.iter().position(|b| b.0 == a.body) {
                Some(i) => all.remove(i).1,
                None => String::new(),
            };
            if body.len() + a.text.len() > MAX_BODY {
                return error("TOO_LARGE", "the body of a request is at most 16 MB");
            }
            body.push_str(&a.text);
            all.push((a.body, body));
            // one that was begun and never sent makes room
            if all.len() > BODIES {
                all.remove(0);
            }
            Ok(Value::Null)
        }
        "secrets.has" => {
            let a: Id = args(a)?;
            let (s, has) = (server.clone(), p.clone());
            // (one that the user didn't want to unlock is as good as none)
            let unwanted = view.no_passphrase.load(Ordering::Relaxed);
            let ready = move || {
                let there = s.plugins.key_state(&has, &a.id) == KeyState::Ready;
                there && !(unwanted && s.plugins.vault.sealed().1)
            };
            Ok(json!(crate::compute::blocking(ready).await?))
        }
        "secrets.ask" => {
            let a: Id = args(a)?;
            let known = |m: &sk_core::plugins::manifest::Manifest| {
                m.secret(&a.id).is_some() || m.endpoint(&a.id).is_some()
            };
            if !p.manifest.as_deref().is_some_and(known) {
                return error("BAD_REQUEST", "the manifest has no such secret or endpoint");
            }
            view.not_again(&view.fill, FILL_EVERY)?;
            ask(server, view, PluginAskWhat::Fill, |e| e.name = a.id);
            Ok(Value::Null)
        }
        "endpoints.get" => {
            // where it is, to show it; the page can't change it
            let a: Id = args(a)?;
            Ok(p.address(&a.id).map_or(
                Value::Null,
                |(at, reach)| json!({ "host": at.authority(), "reach": reach }),
            ))
        }
        "settings.get" => Ok(Value::Object(p.settings())),
        "store.get" => {
            let a: Key = args(a)?;
            let value = view.with_store(server, place, move |s| s.get(&a.key));
            Ok(json!({ "value": value.await? }))
        }
        "store.set" => {
            let a: KeyValue = args(a)?;
            view.may_write(a.value.to_string().len())?;
            let set = view.with_store(server, place, move |s| s.set(&a.key, &a.value));
            stored(set.await?)
        }
        "store.delete" => {
            let a: Key = args(a)?;
            let gone = view.with_store(server, place, move |s| s.delete(&a.key));
            stored(gone.await?)
        }
        "store.keys" => {
            let all =
                |s: &mut sk_core::plugins::storage::Storage| json!(s.keys().collect::<Vec<_>>());
            Ok(view.with_store(server, place, all).await?)
        }
        "files.part" => {
            let a: TextArg = args(a)?;
            let mut draft = view.draft.lock();
            if draft.len() + a.text.len() > MAX_FILE {
                draft.clear();
                return error("TOO_LARGE", "a file is at most 20 MB");
            }
            draft.push_str(&a.text);
            Ok(Value::Null)
        }
        "files.save" => save(server, view, a).await,
        "view.hover" => super::hover::hover(server, view, a, &hide, hover).await,
        "toast" => {
            let a: TextArg = args(a)?;
            view.not_again(&view.toast, TOAST_EVERY)?;
            let text: String = a.text.chars().take(200).collect();
            let text = sk_core::plugins::manifest::visible(&text);
            ask(server, view, PluginAskWhat::Toast, |e| e.name = text);
            Ok(Value::Null)
        }
        _ => error("UNKNOWN", format!("there is no {name:?}")),
    }?;
    // what plugins are written against is made from these types: in every test they are held together
    if cfg!(debug_assertions)
        && let Err(e) = answers::check_call(name, tool_name.as_deref(), &answer)
    {
        panic!("the answer is not what its type says (tools/answers.rs): {e}");
    }
    if answer.to_string().len() > MAX_ANSWER {
        return error("TOO_LARGE", "the answer is larger than 1 MB: ask for less");
    }
    Ok(answer)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Key {
    key: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeyValue {
    key: String,
    value: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TextArg {
    text: String,
}

fn stored(r: Result<(), sk_core::plugins::storage::StoreError>) -> CallResult {
    use sk_core::plugins::storage::StoreError;
    r.map(|()| Value::Null).map_err(|e| CallError {
        code: match e {
            StoreError::Full => "QUOTA",
            StoreError::Key => "BAD_REQUEST",
            StoreError::Io(_) => "FAILED",
        },
        message: e.to_string(),
    })
}

// ------------------------------------------------------------------ what it sees

/// What the page is told of the window: always the language and the theme; where the user is only
/// with `scan.read`.
pub fn context(server: &Server, view: &View, p: &Installed) -> Value {
    let c = server.plugin_host.context.lock().clone();
    let mut out = json!({
        "language": sk_core::i18n::language().as_str(),
        // ("" until the window has said what it shows)
        "theme": if c.theme == "dark" { "dark" } else { "light" },
        "plugin": { "id": view.plugin, "version": view.manifest.version.to_string() },
        "app": { "version": server.plugins.host.version.to_string() },
        "scan": null,
    });
    if allows(p, Permission::ScanRead) && !c.scan_id.is_empty() {
        out["scan"] = json!({
            "scan_id": c.scan_id, "folder": c.folder, "selected": c.selected,
            "filter": c.filter, "filter_syntax": c.filter_syntax,
        });
        Home::of(p).hide(&mut out["scan"]);
    }
    out
}

/// The tools it may use now, as a model's function calls describe them.
fn tools(view: &View, p: &Installed) -> Value {
    let all = view.toolbox.list();
    let may = all
        .into_iter()
        .filter(|t| need_of(t.name).is_some_and(|n| n.missing(|x| allows(p, x)).is_none()));
    may.map(|t| {
        json!({
            "name": t.name, "title": t.title, "description": t.description,
            "input_schema": t.input_schema, "read_only": t.read_only,
        })
    })
    .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ToolArgs {
    name: String,
    #[serde(default)]
    args: Value,
}

async fn tool(
    server: &Arc<Server>,
    view: &Arc<View>,
    p: &Installed,
    a: Value,
    home: &Home,
) -> CallResult {
    let mut a: ToolArgs = args(a)?;
    // checked in `call` already when it is one a plugin may use
    if need_of(&a.name).is_none() || !view.toolbox.has(&a.name) {
        return error("UNKNOWN", format!("there is no tool {:?}", a.name));
    }
    if a.args.is_null() {
        a.args = json!({});
    }
    home.expand(&mut a.args);
    let compared = a.name == "compare_folders";
    let surveyed = a.name == "survey";
    let of = a.args["scan_id"].as_str().unwrap_or("");
    server.plugin_host.count_single(view, &a.name);
    let _looks = super::looking::begin(server, view, &a.name, &a.args);
    let out = if a.name == "scan" {
        super::scans::scan(server, view, p, a.args).await
    } else if a.name == "stage_for_deletion" {
        super::stage::stage(server, view, p, a.args).await
    } else if a.name == "show" {
        super::show::show(server, view, a.args).await
    } else if view.verdict(of) == Some(super::scans::Verdict::No) {
        super::scans::declined(p, "this")
    } else {
        view.toolbox.run(a.name, a.args).await.map_err(Into::into)
    };
    let mut out = out.map_err(|e| home.hide_error(e))?;
    if !allows(p, Permission::ScanRead)
        && let Some(o) = out.as_object_mut()
    {
        o.remove("current_path"); // the names in a folder being scanned
    }
    if compared {
        home.hide_below(&mut out);
    }
    if surveyed {
        home.hide_names(&mut out);
    }
    home.hide(&mut out);
    Ok(out)
}

/// The user's folder as `~` in what a plugin gets, and back in what it says (docs/plugins.md,
/// section 15, 5): the folder's name is often the user's. Other names stay as they are.
pub struct Home(Option<String>);

impl Home {
    pub fn of(p: &Installed) -> Home {
        let home = sk_core::paths::home_dir().to_string_lossy().into_owned();
        let whole = home.trim_end_matches(['/', '\\']).to_owned();
        Home((p.record.hide_home && whole.len() > 3).then_some(whole))
    }

    /// In every text of a value, wherever the folder stands as a whole.
    pub fn hide(&self, v: &mut Value) {
        let Some(home) = &self.0 else { return };
        match v {
            Value::String(s) => {
                if let Some(new) = hide_in(s, home) {
                    *s = new;
                }
            }
            Value::Array(a) => a.iter_mut().for_each(|x| self.hide(x)),
            Value::Object(o) => {
                let is_home = o
                    .get("path")
                    .and_then(Value::as_str)
                    .is_some_and(|p| same(p, home));
                if is_home && let Some(name) = o.get_mut("name") {
                    *name = json!("~");
                }
                // keys can be paths too
                let mut out = serde_json::Map::new();
                for (k, mut x) in std::mem::take(o) {
                    self.hide(&mut x);
                    out.insert(hide_in(&k, home).unwrap_or(k), x);
                }
                *o = out;
            }
            _ => {}
        }
    }

    /// The same in a comparison's paths, which are below its two folders: `lenny\Music` below
    /// `C:\Users` is `~\Music`.
    fn hide_below(&self, v: &mut Value) {
        let Some(home) = &self.0 else { return };
        let tail = |side: &Value| {
            let folder = side.as_str()?.trim_end_matches(['/', '\\']);
            let rest = home.get(folder.len()..).filter(|_| {
                home.get(..folder.len())
                    .is_some_and(|start| same(start, folder))
            })?;
            let rest = rest.strip_prefix(['/', '\\'])?;
            (!rest.is_empty()).then(|| rest.replace('\\', "/"))
        };
        let tails: Vec<String> = [&v["left"], &v["right"]]
            .into_iter()
            .filter_map(tail)
            .collect();
        fn walk(v: &mut Value, tails: &[String]) {
            match v {
                Value::Array(a) => a.iter_mut().for_each(|x| walk(x, tails)),
                Value::Object(o) => {
                    if let Some(Value::String(p)) = o.get_mut("path") {
                        for t in tails {
                            let is_it = p
                                .get(..t.len())
                                .is_some_and(|s| same(&s.replace('\\', "/"), t))
                                && p[t.len()..]
                                    .chars()
                                    .next()
                                    .is_none_or(|c| "/\\".contains(c));
                            if is_it {
                                let last = t.rfind('/').map_or(0, |i| i + 1);
                                *p = format!("{}~{}", &p[..last], &p[t.len()..]);
                                break;
                            }
                        }
                    }
                    o.values_mut().for_each(|x| walk(x, tails));
                }
                _ => {}
            }
        }
        walk(v, &tails);
    }

    /// The same in a survey's rows, which list bare names of what lies in and next to an item:
    /// `lenny` in `C:\Users` is `~`.
    fn hide_names(&self, v: &mut Value) {
        let Some((up, name)) = self.0.as_deref().and_then(|h| h.rsplit_once(['/', '\\'])) else {
            return;
        };
        let is_up = |p: &str| same(p.trim_end_matches(['/', '\\']), up);
        let tables = v["tables"].as_object_mut().into_iter().flatten();
        for row in tables.flat_map(|(_, t)| t["rows"].as_array_mut().into_iter().flatten()) {
            let path = row["path"].as_str().unwrap_or("").to_owned();
            let next_to = path.rsplit_once(['/', '\\']).map_or("", |x| x.0);
            for (key, there) in [
                ("inside", is_up(&path)),
                ("inside_except", is_up(&path)),
                ("beside", is_up(next_to)),
            ] {
                let names = row.get_mut(key).filter(|_| there);
                for n in names.and_then(Value::as_array_mut).into_iter().flatten() {
                    if n.as_str().is_some_and(|n| same(n, name)) {
                        *n = json!("~");
                    }
                }
            }
        }
    }

    /// Why a tool failed often names the path, as it was understood.
    fn hide_error(&self, e: impl Into<CallError>) -> CallError {
        let mut e = e.into();
        let Some(home) = &self.0 else { return e };
        // (an argument that was wrong is quoted there as Rust writes a text: `\` twice)
        for home in [home.clone(), home.replace('\\', "\\\\")] {
            if let Some(new) = hide_in(&e.message, &home) {
                e.message = new;
            }
        }
        e
    }

    /// `~/x` in an argument is the user's folder.
    pub fn expand(&self, v: &mut Value) {
        let Some(home) = &self.0 else { return };
        match v {
            Value::String(s) => {
                if let Some(rest) = s.strip_prefix('~')
                    && (rest.is_empty() || rest.starts_with(['/', '\\']))
                {
                    *s = format!("{home}{rest}");
                } else if let Some(at) = home.rfind(['/', '\\'])
                    && s.get(..=at).is_some_and(|start| same(start, &home[..=at]))
                    && let Some(rest) = s[at + 1..].strip_prefix('~')
                    && (rest.is_empty() || rest.starts_with(['/', '\\']))
                {
                    // a comparison's path put together with its folder: `C:\Users\~\Music`
                    *s = format!("{home}{rest}");
                }
            }
            Value::Array(a) => a.iter_mut().for_each(|x| self.expand(x)),
            Value::Object(o) => o.values_mut().for_each(|x| self.expand(x)),
            _ => {}
        }
    }
}

fn same(a: &str, b: &str) -> bool {
    if cfg!(any(windows, target_os = "macos")) {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

/// `text` with every whole `home` in it as `~`; None when there is none.
fn hide_in(text: &str, home: &str) -> Option<String> {
    let mut out = String::new();
    let mut rest = text;
    let mut found = false;
    while !rest.is_empty() {
        let end = home.len();
        let here = rest.get(..end).is_some_and(|s| same(s, home))
            && rest[end..]
                .chars()
                .next()
                .is_none_or(|c| !(c.is_alphanumeric() || "._-".contains(c)));
        if here {
            out.push('~');
            rest = &rest[end..];
            found = true;
        } else {
            let c = rest.chars().next()?;
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    found.then_some(out)
}

// ------------------------------------------------------------------ what the window does for it

/// Tells the interface what a plugin asks of it; the number of the question.
pub fn ask(
    server: &Server,
    view: &View,
    what: PluginAskWhat,
    fill: impl FnOnce(&mut PluginAskEvent),
) -> u64 {
    let request = view.questions.fetch_add(1, Ordering::Relaxed);
    let mut e = PluginAskEvent {
        view: view.id.clone(),
        plugin: view.plugin.clone(),
        request,
        what,
        name: String::new(),
        scan_id: String::new(),
        path: String::new(),
        scan: None,
        stage: None,
        show: None,
        hover: None,
        front: false,
    };
    fill(&mut e);
    server.broadcast::<PluginAsk>(&e, None);
    request
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reveal {
    scan_id: String,
    path: String,
}

async fn reveal(server: &Arc<Server>, view: &View, a: Value, home: &Home) -> CallResult {
    let mut path = json!(args::<Reveal>(a.clone())?.path);
    home.expand(&mut path);
    let a: Reveal = args(a)?;
    let path = path.as_str().unwrap_or("").to_owned();
    view.not_again(&view.reveal, REVEAL_EVERY)?;
    // only what is in the scan: nothing else is shown to the user as if it were
    let found = view
        .toolbox
        .run(
            "describe".into(),
            json!({ "scan_id": a.scan_id, "path": path }),
        )
        .await
        .map_err(|e| home.hide_error(e))?;
    ask(server, view, PluginAskWhat::Reveal, |e| {
        e.scan_id = a.scan_id;
        e.path = found["path"].as_str().unwrap_or(&path).to_owned();
    });
    Ok(Value::Null)
}

/// The name proposed for a plugin's file: no folder, and an ending of plain text (the same as for
/// an extension pack's reports, and for the same reasons).
fn file_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(80)
        .collect();
    let clean = clean.trim_matches([' ', '.']).to_owned();
    let ok = clean.rsplit_once('.').is_some_and(|(stem, e)| {
        !stem.is_empty() && PACK_ENDINGS.contains(&e.to_ascii_lowercase().as_str())
    });
    match (clean.is_empty(), ok) {
        (true, _) => "untitled.txt".into(),
        (_, true) => clean,
        (_, false) => format!("{clean}.txt"),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    name: String,
}

/// The user chooses where, every time; the page learns whether, not where.
async fn save(server: &Arc<Server>, view: &Arc<View>, a: Value) -> CallResult {
    let a: Save = args(a)?;
    let text = std::mem::take(&mut *view.draft.lock());
    let (tx, rx) = oneshot::channel();
    let request = {
        // one question at a time: behind a file dialog the window can't be used
        let mut answers = view.answers.lock();
        if !answers.is_empty() {
            return error(
                "BUSY",
                "the user is still choosing where to save the last one",
            );
        }
        let request = ask(server, view, PluginAskWhat::Save, |e| {
            e.name = file_name(&a.name)
        });
        answers.insert(request, tx);
        request
    };
    let chosen = tokio::time::timeout(ANSWER_WAIT, rx).await;
    view.answers.lock().remove(&request);
    let Ok(Ok(Answer::Path(Some(path)))) = chosen else {
        return Ok(json!({ "saved": false }));
    };
    if !pack_may_write(&path) {
        let why = tr!(
            "没有保存：插件的文件只能存成 {endings}",
            endings = PACK_ENDINGS.join(t("、"))
        );
        ask(server, view, PluginAskWhat::Toast, |e| e.name = why);
        return Ok(json!({ "saved": false }));
    }
    let path = std::path::PathBuf::from(path);
    let written = crate::compute::blocking(move || {
        sk_core::update::write_atomic(&path, &text).map_err(|e| {
            tr!(
                "写不了 {path}：{reason}",
                path = path.display().to_string(),
                reason = crate::util::os_message(&e)
            )
        })
    })
    .await?;
    if let Err(why) = written {
        // for the user, with the path; the page hears only that it failed
        ask(server, view, PluginAskWhat::Toast, |e| e.name = why);
        return error("FAILED", "the file could not be written");
    }
    Ok(json!({ "saved": true }))
}

// ------------------------------------------------------------------ requests

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fetch {
    endpoint: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    method: String,
    #[serde(default)]
    headers: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    body: String,
    /// the body came before, in pieces, under this number
    parts: Option<u64>,
}

/// A piece of the body of a request to come, which it names with `parts`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BodyPart {
    body: u64,
    text: String,
}

/// The body of one request.
const MAX_BODY: usize = 16 << 20;
/// How many of them a page may have here: v1.js sends one after the other, and the next may begin
/// before the request of the last one took it.
const BODIES: usize = 2;

/// The user has not typed this address, or not ticked it, or not any more.
pub fn no_address<T>() -> Result<T, CallError> {
    error(
        "NOT_CONFIGURED",
        "the user has not entered or ticked this address",
    )
}

/// A key of the plugin's that the user typed; None: it isn't there any more, or they don't want to
/// type the passphrase it is encrypted with. That is asked for once.
async fn key(
    server: &Arc<Server>,
    view: &View,
    p: &Installed,
    secret: &str,
) -> Result<Option<String>, CallError> {
    let mut asked = false;
    loop {
        // before looking: an answer right after it counts
        let answered = server.plugin_host.passphrase.notified();
        let mut answered = std::pin::pin!(answered);
        answered.as_mut().enable();
        let (s, p2, id) = (server.clone(), p.clone(), secret.to_owned());
        match crate::compute::blocking(move || s.plugins.key(&p2, &id)).await? {
            Ok(value) => return Ok(value),
            Err(Fail::Io(e)) => {
                tracing::warn!("plugin {}: its key can't be read: {e}", p.id);
                return Ok(None);
            }
            Err(Fail::Locked) => {}
        }
        if view.no_passphrase.load(Ordering::Relaxed) {
            return Ok(None);
        }
        if !asked {
            ask(server, view, PluginAskWhat::Unlock, |_| {});
            asked = true;
        }
        if tokio::time::timeout(PASSPHRASE, answered).await.is_err() {
            return Ok(None);
        }
    }
}

async fn fetch(
    server: &Arc<Server>,
    view: &Arc<View>,
    p: &Installed,
    id: u64,
    a: Value,
) -> CallResult {
    let mut a: Fetch = args(a)?;
    if let Some(number) = a.parts {
        let mut all = view.bodies.lock();
        let Some(i) = all.iter().position(|b| b.0 == number) else {
            return error("BAD_REQUEST", format!("there is no body {number}"));
        };
        a.body = all.remove(i).1;
    }
    let post = match a.method.to_ascii_uppercase().as_str() {
        "" | "GET" => false,
        "POST" => true,
        _ => return error("BAD_REQUEST", "the method is GET or POST"),
    };
    let known = p
        .manifest
        .as_ref()
        .is_some_and(|m| m.endpoint(&a.endpoint).is_some());
    if !known {
        return error(
            "BAD_REQUEST",
            format!("the manifest has no endpoint {:?}", a.endpoint),
        );
    }
    let Some((address, reach)) = p.address(&a.endpoint) else {
        return no_address();
    };
    let Ok(_slot) = view.requests.clone().try_acquire_owned() else {
        return error("BUSY", format!("at most {REQUESTS} requests at once"));
    };
    // the keys of this address, and of this one only
    let mut keys = Vec::new();
    for s in p
        .manifest
        .iter()
        .flat_map(|m| &m.secrets)
        .filter(|s| s.endpoint == a.endpoint)
    {
        if p.secret(&s.id) != KeyState::Ready {
            continue;
        }
        // there was one: without it the other side would only say that it is wrong
        let Some(value) = key(server, view, p, &s.id).await? else {
            return error(
                "NOT_CONFIGURED",
                "the key is not there any more, or locked: the user has to enter it",
            );
        };
        let whole = s.format.replacen("{}", &value, 1);
        if let (Ok(n), Ok(v)) = (s.header.parse(), whole.parse()) {
            keys.push((n, v, value));
        }
    }
    // asking for a passphrase may have taken minutes: what the user changed meanwhile counts, and
    // the key was read for the address of before
    let now = plugin_of(server, view)?;
    let same = now.address(&a.endpoint) == Some((address.clone(), reach))
        && now.record.secrets == p.record.secrets;
    if !same || !allows(&now, Permission::Net) {
        return error(
            "NOT_CONFIGURED",
            "the user changed this address or its key in the meantime: nothing was sent",
        );
    }
    let headers = net::headers_of(
        a.headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
        p.manifest
            .as_ref()
            .and_then(|m| m.endpoint(&a.endpoint))
            .map_or(&[], |e| e.headers.as_slice()),
        &keys,
    )?;
    let own = own_ports(server);
    let agent = format!(
        "SpaceKnife/{} (plugin {})",
        server.plugins.host.version, view.plugin
    );
    let host = address.authority();
    let line = NetLine::start(&host, a.path.split('?').next().unwrap_or(""), post);
    let counts = parking_lot::Mutex::new(Counts::default());
    // written also when this future is dropped: the page cancelled it, or it had to go
    let mut entry = Entry {
        server,
        view,
        counts: &counts,
        line: Some(line),
        error: "cancelled".into(),
    };
    let request = net::Request {
        target: Target { address, reach },
        path: a.path,
        post,
        headers,
        keys,
        body: a.body.into_bytes(),
    };
    let (tx, mut rx) = mpsc::channel(4);
    // (`rx` goes with this one: when the page is gone, the request ends)
    let hand_on = async move {
        while let Some(part) = rx.recv().await {
            let part = match part {
                Part::Head { status, headers } => json!({ "status": status, "headers": headers }),
                Part::Text(t) => json!({ "text": t }),
            };
            if !view.send_wait(&json!({ "id": id, "part": part })).await {
                break;
            }
        }
    };
    let (done, ()) = tokio::join!(net::send(request, &own, &agent, &counts, tx), hand_on);
    entry.error = done
        .as_ref()
        .err()
        .map_or_else(String::new, |e| e.message.clone());
    drop(entry);
    done?;
    Ok(Value::Null)
}

impl From<net::NetError> for CallError {
    fn from(e: net::NetError) -> CallError {
        CallError {
            code: e.code,
            message: e.message,
        }
    }
}

/// Puts a request into the plugin's list when it is over, however that came.
struct Entry<'a> {
    server: &'a Arc<Server>,
    view: &'a View,
    counts: &'a parking_lot::Mutex<Counts>,
    line: Option<NetLine>,
    error: String,
}

impl Drop for Entry<'_> {
    fn drop(&mut self) {
        if let Some(line) = self.line.take() {
            let counts = self.counts.lock().clone();
            self.server
                .plugin_host
                .sent(&self.view.plugin, line.end(counts, &self.error));
        }
    }
}

/// The ports this program listens on: the backend's and the MCP server's.
pub fn own_ports(server: &Server) -> net::OwnPorts {
    let mcp = server.settings.get_int("advanced.mcp_port");
    [i64::from(server.port()), mcp]
        .into_iter()
        .filter_map(|p| u16::try_from(p).ok())
        .collect()
}

/// Whether an address written as numbers is one no request goes to, whatever the user says.
pub fn hopeless(a: &sk_core::plugins::address::Address) -> bool {
    a.ip().is_some_and(|ip| reach_of(ip).is_none())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a page can do something about it knows by a code, not by the words.
    #[test]
    fn too_much_has_a_code_of_its_own() {
        let code = |e: RpcError| CallError::from(e).code;
        let e = RpcError::invalid_params("x");
        assert_eq!(code(e.clone()), "FAILED");
        assert_eq!(
            code(e.clone().with_data(json!({"code": "TOO_MANY"}))),
            "TOO_MANY"
        );
        assert_eq!(code(e.with_data(json!({"code": "OTHER"}))), "FAILED");
        let sets = ["made".to_owned(), "project".to_owned()];
        let e = crate::tools::too_much(&sk_core::survey::Refused::Members(1), &sets);
        assert!(e.message.contains("\"project\""), "{}", e.message);
        assert_eq!(code(e), "TOO_MANY");
    }

    #[test]
    fn the_users_folder_is_hidden_where_it_is_whole() {
        let home = if cfg!(windows) {
            r"C:\Users\lenny"
        } else {
            "/home/lenny"
        };
        let h = Home(Some(home.to_owned()));
        let sep = std::path::MAIN_SEPARATOR;
        let mut v = json!({
            "path": home, "name": "lenny",
            "list": [format!("{home}{sep}a.txt"), format!("{home}2{sep}a"), "lenny", format!("“{home}” is large")],
            format!("{home}{sep}k"): 1,
        });
        h.hide(&mut v);
        assert_eq!(v["path"], "~");
        assert_eq!(v["name"], "~");
        assert_eq!(
            v["list"],
            json!([
                format!("~{sep}a.txt"),
                format!("{home}2{sep}a"),
                "lenny",
                "“~” is large"
            ])
        );
        assert_eq!(v[format!("~{sep}k")], 1);
        let mut a = json!({ "path": "~/a", "paths": ["~", "~x", "b~"] });
        h.expand(&mut a);
        assert_eq!(
            a,
            json!({ "path": format!("{home}/a"), "paths": [home, "~x", "b~"] })
        );
        let mut same = json!([home]);
        Home(None).hide(&mut same);
        assert_eq!(same, json!([home]));
    }

    #[test]
    fn a_comparisons_paths_hide_the_users_folder_too() {
        let (home, up, sep) = if cfg!(windows) {
            (r"C:\Users\lenny", r"C:\Users", "\\")
        } else {
            ("/home/lenny", "/home", "/")
        };
        let h = Home(Some(home.to_owned()));
        let mut v = json!({
            "left": up, "right": "/other",
            "only_left": {"count": 1, "items": [
                {"path": "lenny"}, {"path": format!("lenny{sep}a")}, {"path": "lenny2"}, {"path": format!("x{sep}lenny")},
            ]},
        });
        h.hide_below(&mut v);
        let paths: Vec<&str> = v["only_left"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["path"].as_str().unwrap())
            .collect();
        assert_eq!(
            paths,
            ["~", &format!("~{sep}a"), "lenny2", &format!("x{sep}lenny")]
        );
        // what moved has a path at both ends
        let mut v = json!({
            "left": up, "right": up,
            "moved": {"items": [{"from": {"path": format!("lenny{sep}a")}, "to": {"path": format!("lenny{sep}b")}}]},
            "only_left": {"items": [{"path": format!("lenny{sep}a"), "moved_to": {"path": format!("lenny{sep}b")}}]},
        });
        h.hide_below(&mut v);
        assert!(!v.to_string().contains("lenny"), "{v}");
        // from the top
        let mut v = json!({"left": home.split(sep).next().unwrap().to_owned() + sep, "items": [{"path": home[up.rfind(sep).unwrap() + 1..].to_owned() + sep + "b"}]});
        h.hide_below(&mut v);
        assert_eq!(
            v["items"][0]["path"],
            format!("{}{sep}~{sep}b", &up[up.rfind(sep).unwrap() + 1..])
        );
        // put together with its folder and given back
        let mut a = json!({"path": format!("{up}{sep}~{sep}a"), "other": format!("{up}{sep}~a")});
        h.expand(&mut a);
        assert_eq!(
            a,
            json!({"path": format!("{home}{sep}a"), "other": format!("{up}{sep}~a")})
        );
        let e = h.hide_error(RpcError::invalid_params(format!("no {home}{sep}x")));
        assert_eq!(e.message, format!("no ~{sep}x"));
        // quoted, as it is when an argument was wrong
        let said = format!("sort {:?}: unknown", format!("{home}{sep}x"));
        let e = h.hide_error(RpcError::invalid_params(said));
        assert!(
            e.message.starts_with("sort \"~") && !e.message.contains("lenny"),
            "{}",
            e.message
        );
    }

    #[test]
    fn a_surveys_names_hide_the_users_folder_too() {
        let (home, up, sep) = if cfg!(windows) {
            (r"C:\Users\lenny", r"C:\Users", "\\")
        } else {
            ("/home/lenny", "/home", "/")
        };
        let mut v = json!({"tables": {"t": {"rows": [
            {"path": up, "inside": ["Public", "lenny"], "inside_except": ["lenny"]},
            {"path": format!("{up}{sep}Public"), "beside": ["lenny", "x"], "inside": ["lenny"]},
            {"path": format!("{home}{sep}lenny"), "beside": ["lenny"]},
        ]}}});
        Home(Some(home.to_owned())).hide_names(&mut v);
        let rows = &v["tables"]["t"]["rows"];
        assert_eq!(rows[0]["inside"], json!(["Public", "~"]));
        assert_eq!(rows[0]["inside_except"], json!(["~"]));
        assert_eq!(rows[1]["beside"], json!(["~", "x"]));
        // others of the name are not the user's folder
        assert_eq!(rows[1]["inside"], json!(["lenny"]));
        assert_eq!(rows[2]["beside"], json!(["lenny"]));
    }

    #[test]
    fn names_for_files() {
        for (name, want) in [
            ("list.csv", "list.csv"),
            ("run.bat", "run.bat.txt"),
            ("a/../b.log", "a_.._b.log"),
            ("notes.md", "notes.md.txt"),
            ("page.xml", "page.xml.txt"),
            ("", "untitled.txt"),
            (".md", "md.txt"),
            ("x\u{0}y.txt", "x_y.txt"),
            ("page.html", "page.html.txt"),
        ] {
            assert_eq!(file_name(name), want, "{name:?}");
        }
    }
}
