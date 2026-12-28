//! plugin.*: the installed plugins and the user's switches over them (docs/plugins.md). The work is
//! in [`sk_core::plugins`]; nothing here runs a plugin.

use std::path::Path;
use std::sync::Arc;

use sk_core::plugins::explain::{NoticeKind, notices};
use sk_core::plugins::manifest::{Host, Manifest, Permission};
use sk_core::plugins::registry::Source;
use sk_core::plugins::{Consent, Dirs, Error, Icon, Installed, Plugins, Preview, State};
use sk_core::plugins::{content::Content, explain};
use sk_core::tr;
use sk_protocol::methods::{
    PluginEnable, PluginHideHome, PluginInspect, PluginInstall, PluginListMethod,
    PluginPermissionMethod, PluginUninstall, PluginsChanged,
};
use sk_protocol::plugins::{
    PluginChangedFile, PluginFileChange, PluginInfo, PluginList, PluginNotice, PluginNoticeKind,
    PluginPermission, PluginPreview, PluginReplaces, PluginSource, PluginSourceKind, PluginState,
    PluginsEvent,
};

use crate::app::{Config, Server};
use crate::rpc::{Call, Router, RpcError, RpcResult};
use crate::topics::TopicRegistry;

/// The plugins of a server with this configuration; nothing is read yet ([`apply`]).
pub fn manager(config: &Config) -> Plugins {
    let version = config
        .app_version
        .as_deref()
        .unwrap_or(env!("CARGO_PKG_VERSION"));
    let code = config.no_plugin_code.map_or(Ok(()), Err);
    Plugins::new(Dirs::user(), Host::new(version), code)
}

/// The switch over all plugins is as the settings say: read what is installed when that is news.
pub fn apply(server: &Arc<Server>, on: bool) {
    if server.plugins.on() == on {
        return;
    }
    let before = sk_core::classes::version();
    server.plugins.load(on);
    let server = server.clone();
    server
        .rt
        .clone()
        .spawn(async move { announce(&server, before).await });
}

/// Another process changed what is installed.
pub async fn poll(server: &Arc<Server>) {
    if !server.plugins.stale() {
        return;
    }
    let before = sk_core::classes::version();
    let s = server.clone();
    let changed = crate::compute::blocking(move || s.plugins.load(s.plugins.on())).await;
    if changed.unwrap_or(false) {
        announce(server, before).await;
    }
}

/// Tells every session; recolours the views when the plugins' class colours changed.
async fn announce(server: &Arc<Server>, classes_before: u64) {
    let event = PluginsEvent {
        enabled: server.plugins.on(),
    };
    server.broadcast::<PluginsChanged>(&event, None);
    if sk_core::classes::version() != classes_before {
        super::classes::announce(server).await;
    }
}

fn icon(i: &Icon) -> String {
    use base64::Engine as _;
    i.as_ref().map_or_else(String::new, |(kind, bytes)| {
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        format!("data:{kind};base64,{data}")
    })
}

fn source(s: &Source) -> PluginSource {
    let kind = match s {
        Source::File => PluginSourceKind::File,
        Source::Official => PluginSourceKind::Official,
        Source::Listed => PluginSourceKind::Listed,
        Source::Repository { .. } => PluginSourceKind::Repository,
    };
    let mut out = PluginSource {
        kind,
        url: String::new(),
        path: String::new(),
        tag: String::new(),
        commit: String::new(),
        verified: false,
    };
    if let Source::Repository {
        url,
        path,
        tag,
        commit,
        verified,
    } = s
    {
        (out.url, out.path) = (url.clone(), path.clone());
        (out.tag, out.commit, out.verified) = (tag.clone(), commit.clone(), *verified);
    }
    out
}

fn lines(list: Vec<explain::Notice>) -> Vec<PluginNotice> {
    list.into_iter()
        .map(|n| PluginNotice {
            kind: match n.kind {
                NoticeKind::See => PluginNoticeKind::See,
                NoticeKind::Send => PluginNoticeKind::Send,
                NoticeKind::Do => PluginNoticeKind::Do,
                NoticeKind::Content => PluginNoticeKind::Content,
                NoticeKind::Risk => PluginNoticeKind::Risk,
                NoticeKind::Source => PluginNoticeKind::Source,
            },
            text: n.text,
            strong: n.strong,
        })
        .collect()
}

/// What a manifest says, with `allowed` and `new` by permission.
fn describe(
    m: &Manifest,
    content: &Content,
    from: &Source,
    allowed: impl Fn(Permission) -> bool,
    new: impl Fn(Permission) -> bool,
) -> PluginInfo {
    PluginInfo {
        id: m.id.clone(),
        name: m.name.shown(),
        description: m.description.shown(),
        version: m.version.to_string(),
        author: m.author.clone(),
        license: m.license.clone(),
        homepage: m.homepage.clone(),
        icon: String::new(),
        source: source(from),
        code: m.has_code(),
        contents: explain::content_line(content),
        permissions: m
            .permissions
            .iter()
            .map(|a| PluginPermission {
                name: a.permission.as_str().to_owned(),
                title: a.permission.title().to_owned(),
                what: explain::what(a.permission).to_owned(),
                why: a.why.shown(),
                allowed: allowed(a.permission),
                new: new(a.permission),
            })
            .collect(),
        notices: lines(notices(m, content, from, &allowed)),
        hide_home: true,
        files: 0,
        bytes: 0,
        enabled: false,
        state: PluginState::Good,
        problem: String::new(),
        changed_files: Vec::new(),
        installed_at: 0,
    }
}

fn installed(p: &Installed) -> PluginInfo {
    let r = &p.record;
    let mut out = match &p.manifest {
        Some(m) => describe(m, &p.content, &r.source, |x| r.allows(x), |_| false),
        // unreadable: what the record knows
        None => PluginInfo {
            id: p.id.clone(),
            name: p.id.clone(),
            description: String::new(),
            version: r.version.clone(),
            author: String::new(),
            license: String::new(),
            homepage: String::new(),
            icon: String::new(),
            source: source(&r.source),
            code: false,
            contents: String::new(),
            permissions: Vec::new(),
            notices: Vec::new(),
            hide_home: true,
            files: 0,
            bytes: 0,
            enabled: false,
            state: PluginState::Good,
            problem: String::new(),
            changed_files: Vec::new(),
            installed_at: 0,
        },
    };
    out.icon = icon(&p.icon);
    out.hide_home = r.hide_home;
    out.enabled = r.enabled;
    out.installed_at = r.installed_at;
    (out.files, out.bytes) = (p.files as i64, p.bytes as i64);
    match &p.state {
        State::Good => {}
        State::Unfit(why) => (out.state, out.problem) = (PluginState::Unfit, why.clone()),
        State::Broken(why) => (out.state, out.problem) = (PluginState::Broken, why.clone()),
        State::Changed(files) => {
            out.state = PluginState::Changed;
            out.problem = tr!("它的文件和你同意的不一样了，已经停用");
            out.changed_files = files
                .iter()
                .map(|(sign, path)| PluginChangedFile {
                    change: match sign {
                        '+' => PluginFileChange::Added,
                        '-' => PluginFileChange::Removed,
                        _ => PluginFileChange::Changed,
                    },
                    path: path.clone(),
                })
                .collect();
        }
    }
    out
}

fn preview(p: &Preview) -> PluginPreview {
    let new = |x: Permission| {
        p.replaces
            .as_ref()
            .is_some_and(|r| r.new_permissions.contains(&x))
    };
    let mut plugin = describe(&p.manifest, &p.content, &p.source, |_| true, new);
    plugin.icon = icon(&p.icon);
    (plugin.files, plugin.bytes) = (p.files.len() as i64, p.files.bytes() as i64);
    PluginPreview {
        preview_id: p.id.clone(),
        plugin,
        replaces: p.replaces.as_ref().map(|r| PluginReplaces {
            version: r.version.clone(),
            source: source(&r.source),
            same_source: r.same_owner,
            ask_data: r.ask_data,
        }),
        problems: p.problems.clone(),
    }
}

fn list(server: &Server) -> PluginList {
    let (plugins, problem) = server.plugins.list();
    PluginList {
        enabled: server.plugins.on(),
        no_code: server
            .plugins
            .code
            .err()
            .map_or_else(String::new, |no| no.reason().to_owned()),
        plugins: plugins.iter().map(installed).collect(),
        problem,
    }
}

fn refused(e: Error) -> RpcError {
    RpcError::invalid_request(e.message)
}

/// Only the user's own windows: an assistant's calls (MCP) come through an internal session, and
/// nothing it is told may install a plugin or give one more permissions.
fn by_the_user(call: &Call) -> RpcResult<()> {
    if call.session.is_internal() {
        return Err(RpcError::invalid_request("not for MCP"));
    }
    Ok(())
}

/// Runs `work` on the plugins, tells every session, and answers with the list.
async fn change(
    call: Call,
    work: impl FnOnce(&Plugins) -> Result<(), Error> + Send + 'static,
) -> RpcResult<PluginList> {
    by_the_user(&call)?;
    let server = call.server.clone();
    let before = sk_core::classes::version();
    let s = server.clone();
    let done = crate::compute::blocking(move || work(&s.plugins)).await?;
    // also after a refusal: a plugin's files may have been found changed
    announce(&server, before).await;
    done.map_err(refused)?;
    Ok(list(&server))
}

pub fn install(r: &mut Router, _t: &mut TopicRegistry) {
    r.add::<PluginListMethod, _, _>(|call, _| async move {
        by_the_user(&call)?;
        Ok(list(&call.server))
    });

    r.add::<PluginInspect, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let server = call.server.clone();
        let found = crate::compute::blocking(move || match p.id.is_empty() {
            true => server.plugins.inspect_path(Path::new(&p.path)),
            false => server.plugins.inspect_installed(&p.id),
        });
        found.await?.map(|p| preview(&p)).map_err(refused)
    });

    r.add::<PluginInstall, _, _>(|call, p| {
        change(call, move |plugins| {
            let consent = Consent {
                permissions: p.permissions,
                hide_home: p.hide_home,
                keep_data: p.keep_data,
            };
            plugins.install(&p.preview_id, &consent).map(|_| ())
        })
    });

    r.add::<PluginEnable, _, _>(|call, p| {
        change(call, move |plugins| plugins.enable(&p.id, p.enabled))
    });

    r.add::<PluginPermissionMethod, _, _>(|call, p| {
        change(call, move |plugins| {
            match Permission::parse(&p.permission) {
                Some(x) => plugins.allow(&p.id, x, p.allowed),
                None => Err(Error {
                    code: "refused",
                    message: tr!("没有 {name} 这个权限", name = p.permission),
                }),
            }
        })
    });

    r.add::<PluginHideHome, _, _>(|call, p| {
        change(call, move |plugins| plugins.hide_home(&p.id, p.hide_home))
    });

    r.add::<PluginUninstall, _, _>(|call, p| {
        change(call, move |plugins| plugins.uninstall(&p.id, p.keep_data))
    });
}
