//! plugin.*: the installed plugins and the user's switches over them (docs/plugins.md). The work is
//! in [`sk_core::plugins`]; nothing here runs a plugin.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use sk_core::plugins::address::{Address, Reach};
use sk_core::plugins::advisories::Told;
use sk_core::plugins::explain::{NoticeKind, notices};
use sk_core::plugins::git::repository::Repository;
use sk_core::plugins::manifest::{Host, Manifest, Permission, Place, SettingKind, When};
use sk_core::plugins::official;
use sk_core::plugins::registry::Source;
use sk_core::plugins::shelf::{Checked, Shelf};
use sk_core::plugins::signed::{Keys, Paper};
use sk_core::plugins::vault::{Kept, Vault};
use sk_core::plugins::{Consent, Dirs, Error, Icon, Installed, KeyState, Plugins, Preview, State};
use sk_core::plugins::{content::Content, explain};
use sk_core::tr;
use sk_protocol::EmptyResult;
use sk_protocol::methods::{
    PluginAnswer, PluginAskBasket, PluginCatalogMethod, PluginCommandMethod, PluginContextMethod,
    PluginEnable, PluginEndpointMethod, PluginFollow, PluginForgetKeys, PluginHideHome,
    PluginInspect, PluginInstall, PluginKeysMethod, PluginListMethod, PluginLogMethod,
    PluginOrderMethod, PluginPermissionMethod, PluginPlaceMethod, PluginQuote,
    PluginRequestsMethod, PluginRollback, PluginSecretMethod, PluginSeen, PluginSettingMethod,
    PluginShow, PluginUninstall, PluginUnlock, PluginUpdatesMethod, PluginsChanged,
};
use sk_protocol::plugins::{
    PluginAdvisory, PluginCatalog, PluginChange, PluginChangedFile, PluginCommand, PluginEndpoint,
    PluginEndpointResult, PluginFileChange, PluginFollowed, PluginInfo, PluginKeyPlace, PluginKeys,
    PluginLeft, PluginList, PluginLog, PluginLogLine, PluginNotice, PluginNoticeKind, PluginOffer,
    PluginOpens, PluginPermission, PluginPlace, PluginPlaceName, PluginPreview, PluginReplaces,
    PluginRequest, PluginRequests, PluginSecret, PluginSetting, PluginSettingKind,
    PluginSettingOption, PluginSource, PluginSourceKind, PluginState, PluginUpdate, PluginWhen,
    PluginsEvent,
};

use crate::app::{Config, Server};
use crate::plugins::api::own_ports;
use crate::plugins::outside::Outside;
use crate::plugins::{Answer, Whereabouts, following, net, repo, shelf, updates};
use crate::rpc::{Call, Router, RpcError, RpcResult};
use crate::topics::TopicRegistry;

/// The plugins of a server with this configuration; nothing is read yet ([`apply`]).
pub fn manager(config: &Config) -> Plugins {
    let version = config
        .app_version
        .as_deref()
        .unwrap_or(env!("CARGO_PKG_VERSION"));
    let code = config.no_plugin_code.map_or(Ok(()), Err);
    let portable = config.install_kind.as_deref() == Some("portable");
    let keys = config.local_catalog.as_ref().map_or(Keys::OURS, |l| l.keys);
    Plugins::new(
        Dirs::user(),
        Host::new(version),
        code,
        Vault::of_this_copy(portable),
        Shelf::of_user(keys, config.local_repositories),
    )
}

/// The switch over all plugins is as `on` says, which asks the settings: read what is installed when
/// that is news (off from the start as well: what is installed is shown all the same).
pub fn apply(server: &Arc<Server>, on: impl Fn() -> bool) {
    let before = sk_core::classes::version();
    if !server.plugins.follow(on) {
        return;
    }
    let server = server.clone();
    server
        .rt
        .clone()
        .spawn(async move { announce(&server, before).await });
}

/// Another process changed what is installed.
pub async fn poll(server: &Arc<Server>) {
    let before = sk_core::classes::version();
    let s = server.clone();
    let look = move || s.plugins.stale() && s.plugins.reload();
    let changed = crate::compute::blocking(look).await;
    if changed.unwrap_or(false) {
        announce(server, before).await;
    }
}

/// Something else changed the plugins (a view that found files changed, one that kept crashing).
pub fn changed(server: &Arc<Server>) {
    let before = sk_core::classes::version();
    let server = server.clone();
    server
        .rt
        .clone()
        .spawn(async move { announce(&server, before).await });
}

/// Tells every session; recolours the views when the plugins' class colours changed.
async fn announce(server: &Arc<Server>, classes_before: u64) {
    server.plugin_host.recheck(server);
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
        via: String::new(),
    };
    if let Source::Repository {
        url,
        path,
        tag,
        commit,
        verified,
        via,
    } = s
    {
        out.via.clone_from(via);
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
                shows: a.permission.shows().is_some(),
            })
            .collect(),
        notices: lines(notices(
            m,
            content,
            from,
            &allowed,
            explain::fixed_addresses(m),
        )),
        endpoints: Vec::new(),
        secrets: Vec::new(),
        settings: Vec::new(),
        commands: m
            .commands
            .iter()
            .map(|c| PluginCommand {
                id: c.id.clone(),
                title: c.title.shown(),
                when: match c.when {
                    When::Always => PluginWhen::Always,
                    When::Scan => PluginWhen::Scan,
                    When::Selection => PluginWhen::Selection,
                },
            })
            .collect(),
        places: m
            .places()
            .into_iter()
            .map(|(place, c)| PluginPlace {
                place: PluginPlaceName::from_str(place.as_str()).unwrap_or(PluginPlaceName::Title),
                command: c.map_or_else(String::new, |c| c.id.clone()),
                title: c.map_or_else(String::new, |c| c.title.shown()),
                shown: true,
                new: false,
            })
            .collect(),
        opens: m
            .page
            .iter()
            .flat_map(|p| &p.opens)
            .filter_map(|o| PluginOpens::from_str(o.as_str()))
            .collect(),
        width: m.page.as_ref().map_or(0, |p| i64::from(p.width)),
        height: m.page.as_ref().map_or(0, |p| i64::from(p.height)),
        waits: m.page.as_ref().is_some_and(|p| p.waits),
        quotes: m.page.as_ref().is_some_and(|p| p.quotes),
        following: String::new(),
        busy: false,
        cpu_ms: 0,
        hide_home: true,
        ask_basket: true,
        files: 0,
        bytes: 0,
        enabled: false,
        state: PluginState::Good,
        problem: String::new(),
        changed_files: Vec::new(),
        installed_at: 0,
        update: None,
        previous: String::new(),
        previous_apart: false,
        advisories: Vec::new(),
        previous_advisories: Vec::new(),
    }
}

/// What the user fills in for a plugin, as it is now.
fn filled(plugins: &Plugins, out: &mut PluginInfo, p: &Installed, m: &Manifest) {
    out.endpoints = m
        .endpoints
        .iter()
        .map(|e| {
            let at = p.address_there(&e.id);
            PluginEndpoint {
                id: e.id.clone(),
                title: e.title.shown(),
                url: at.as_ref().map_or_else(String::new, |(a, _)| a.url()),
                placeholder: e.placeholder.clone(),
                fixed: !e.url.is_empty(),
                reach: at.map_or_else(String::new, |(_, r)| reach_name(r).to_owned()),
                allowed: p.address(&e.id).is_some(),
                new: false,
                suggest: e.suggest.clone(),
            }
        })
        .collect();
    out.secrets = m
        .secrets
        .iter()
        .map(|s| {
            let state = plugins.key_state(p, &s.id);
            PluginSecret {
                id: s.id.clone(),
                title: s.title.shown(),
                endpoint: s.endpoint.clone(),
                set: matches!(state, KeyState::Ready | KeyState::OtherAddress),
                gone: state == KeyState::Gone,
                other_address: state == KeyState::OtherAddress,
                kept: p
                    .record
                    .secrets
                    .get(&s.id)
                    .map_or_else(String::new, |b| b.kept.clone()),
            }
        })
        .collect();
    let values = p.settings();
    out.settings = m
        .settings
        .iter()
        .map(|s| {
            let (kind, min, max, options) = match &s.kind {
                SettingKind::Text { .. } => (PluginSettingKind::Text, None, None, Vec::new()),
                SettingKind::Number { min, max, .. } => (
                    PluginSettingKind::Number,
                    Some(*min),
                    Some(*max),
                    Vec::new(),
                ),
                SettingKind::Switch { .. } => (PluginSettingKind::Switch, None, None, Vec::new()),
                SettingKind::Choice { options, .. } => {
                    let options = options.iter().map(|(value, title)| PluginSettingOption {
                        value: value.clone(),
                        title: title.shown(),
                    });
                    (PluginSettingKind::Choice, None, None, options.collect())
                }
            };
            PluginSetting {
                key: s.key.clone(),
                title: s.title.shown(),
                description: s.description.shown(),
                kind,
                value: values.get(&s.key).cloned().unwrap_or_default(),
                min,
                max,
                options,
            }
        })
        .collect();
}

const fn reach_name(r: Reach) -> &'static str {
    match r {
        Reach::Public => "public",
        Reach::Loopback => "loopback",
        Reach::Lan => "lan",
    }
}

/// An address the user typed: what it is now, and whether it may be used. Ok(None): it is in the
/// local network and the user has not been asked about that yet.
async fn check_address(
    server: &Arc<Server>,
    url: &str,
    lan: bool,
) -> Result<Option<(Address, Reach)>, String> {
    let a = Address::parse(url)?;
    let reach = match net::look_up(&a).await {
        Ok(r) => r,
        Err(net::LookUp::Refused) => {
            return Err(tr!("这个地址不是公网、局域网或这台电脑上的，不能用"));
        }
        // no answer now: it can only be meant as a public one, and has to be that when it is used
        Err(net::LookUp::Unknown) if a.https => Reach::Public,
        Err(net::LookUp::Unknown) => {
            return Err(tr!("现在找不到这台主机：{host}", host = a.host.as_str()));
        }
    };
    if reach != Reach::Public && !a.allows(reach) {
        return Err(tr!(
            "{host} 这样的域名以后能改成指向你网络里别的设备：不用 https 时，主机要写成 IP 地址（如 192.168.1.5），或者 .local 这类只在局域网里有的名字",
            host = a.host.as_str()
        ));
    }
    if !a.allows(reach) {
        return Err(tr!("公网的地址要用 https://，不然密钥和文件名会明文传过去"));
    }
    if reach == Reach::Loopback && own_ports(server).contains(&a.port) {
        return Err(tr!("这是 SpaceKnife 自己的端口"));
    }
    if reach == Reach::Lan && !lan {
        return Ok(None);
    }
    Ok(Some((a, reach)))
}

fn installed(plugins: &Plugins, p: &Installed) -> PluginInfo {
    let r = &p.record;
    let mut out = match &p.manifest {
        Some(m) => describe(m, &p.content, &p.source(), |x| r.allows(x), |_| false),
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
            source: source(&p.source()),
            code: false,
            contents: String::new(),
            permissions: Vec::new(),
            notices: Vec::new(),
            endpoints: Vec::new(),
            secrets: Vec::new(),
            settings: Vec::new(),
            commands: Vec::new(),
            places: Vec::new(),
            opens: Vec::new(),
            width: 0,
            height: 0,
            waits: false,
            quotes: false,
            following: String::new(),
            busy: false,
            cpu_ms: 0,
            hide_home: true,
            ask_basket: true,
            files: 0,
            bytes: 0,
            enabled: false,
            state: PluginState::Good,
            problem: String::new(),
            changed_files: Vec::new(),
            installed_at: 0,
            update: None,
            previous: String::new(),
            previous_apart: false,
            advisories: Vec::new(),
            previous_advisories: Vec::new(),
        },
    };
    out.icon = icon(&p.icon);
    out.notices = lines(p.notices());
    if let Some(m) = &p.manifest {
        filled(plugins, &mut out, p, m);
    }
    out.hide_home = r.hide_home;
    out.ask_basket = r.ask_basket;
    for x in &mut out.places {
        x.shown = !r.hidden.contains(x.place.as_str());
    }
    out.enabled = r.enabled;
    out.installed_at = r.installed_at;
    out.advisories = told(&p.told);
    (out.files, out.bytes) = (p.files as i64, p.bytes as i64);
    if p.checked == Checked::Gone {
        out.notices.push(PluginNotice {
            kind: PluginNoticeKind::Source,
            text: String::new(),
            strong: tr!("仓库里已经没有这个标签，没法核对是不是作者发布的。"),
        });
    }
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

fn told(all: &[Told]) -> Vec<PluginAdvisory> {
    let one = |t: &Told| PluginAdvisory {
        entry: t.entry as i64,
        date: t.date.clone(),
        reason: t.reason.clone(),
        advice: t.advice.clone(),
        mark: t.mark.clone(),
        seen: t.seen,
        more: t.more as i64,
    };
    all.iter().map(one).collect()
}

/// What the plugins page shows of the catalogs.
fn catalog(server: &Arc<Server>, installed: &[Installed]) -> PluginCatalog {
    let out = Outside::of(server);
    let s = &server.plugins.shelf;
    let mut offers: Vec<PluginOffer> = Vec::new();
    let known = official::known();
    let titles = |all: &mut dyn Iterator<Item = Permission>| -> Vec<String> {
        all.map(|p| p.title().to_owned()).collect()
    };
    for (paper, source) in [
        (Paper::Official, Source::Official),
        (Paper::Listed, Source::Listed),
    ] {
        let there = |id: &str| {
            let mut all = installed.iter();
            let p = all.find(|p| p.id == id && p.record.source == source);
            p.map_or_else(String::new, |p| p.record.version.clone())
        };
        let icon_of = |id: &str| known.iter().find(|k| k.id == id).and_then(|k| k.icon);
        let listing = s.catalog(paper).filter(|_| s.on());
        for l in listing.iter().flat_map(|c| &c.plugins) {
            let (newest, skipped) = shelf::newest(&out, l);
            offers.push(PluginOffer {
                id: l.id.clone(),
                name: l.name.shown(),
                description: l.description.shown(),
                icon: icon_of(&l.id).map_or_else(String::new, svg),
                listed: paper == Paper::Listed,
                // (a catalog doesn't say it, but only a plugin with a page can ask for anything)
                code: match known.iter().find(|k| k.id == l.id) {
                    Some(k) => k.code,
                    None => newest.is_none_or(|r| r.permissions().next().is_some()),
                },
                version: newest.map_or_else(String::new, |r| r.version.to_string()),
                size: newest.map_or(0, |r| r.size as i64),
                permissions: newest.map_or_else(Vec::new, |r| titles(&mut r.permissions())),
                problem: match newest {
                    Some(_) => String::new(),
                    None => skipped.first().cloned().unwrap_or_default(),
                },
                installed: there(&l.id),
                by_name: false,
            });
        }
        for k in known.iter().filter(|_| paper == Paper::Official) {
            if offers.iter().any(|o| o.id == k.id) {
                continue;
            }
            offers.push(PluginOffer {
                id: k.id.clone(),
                name: k.name.shown(),
                description: k.description.shown(),
                icon: k.icon.map_or_else(String::new, svg),
                code: k.code,
                permissions: titles(&mut k.permissions.iter().copied()),
                installed: there(&k.id),
                by_name: true,
                ..PluginOffer::default()
            });
        }
    }
    let (advisories_at, catalog_at) = s.fetched_at();
    let tryout = out.local_catalog().and_then(|l| l.folder.as_ref());
    PluginCatalog {
        offers,
        nowhere: server.plugin_host.fetching.nowhere(),
        tryout: tryout.map_or_else(String::new, |f| f.display().to_string()),
        catalog_at,
        advisories_at,
        advisories_made: s.advisories().generated.clone(),
        old: s.on() && shelf::old(&out),
        due: shelf::due(&out),
        problem: server.plugin_host.fetching.problem(),
    }
}

/// An SVG text of the program's own.
fn svg(text: &str) -> String {
    use base64::Engine as _;
    let b = base64::engine::general_purpose::STANDARD.encode(text);
    format!("data:image/svg+xml;base64,{b}")
}

fn preview(p: &Preview) -> PluginPreview {
    let new = |x: Permission| {
        p.replaces
            .as_ref()
            .is_some_and(|r| r.new_permissions.contains(&x))
    };
    // (the lines are of all it asks for: the user can still tick any of it)
    let mut plugin = describe(&p.manifest, &p.content, &p.source, |_| true, new);
    // what the user chose for the installed one goes on; what is new is ticked and marked
    let goes_on = p.replaces.as_ref();
    let goes_on = goes_on.filter(|r| (r.same_owner || r.ask_data) && !r.left);
    if let Some(r) = goes_on {
        for x in &mut plugin.permissions {
            x.allowed = r.allowed.get(&x.name).copied().unwrap_or(true);
        }
        plugin.hide_home = r.hide_home;
        plugin.ask_basket = r.ask_basket;
        let new = &p.replaces.as_ref().unwrap().new_places;
        for x in &mut plugin.places {
            x.shown = !r.hidden.contains(x.place.as_str());
            x.new = new.iter().any(|n| n.as_str() == x.place.as_str());
        }
    }
    // the author's addresses, each with a tick of its own
    let before = goes_on.map(|r| &r.addresses);
    let fixed = p.manifest.endpoints.iter().filter(|e| !e.url.is_empty());
    plugin.endpoints = fixed
        .map(|e| {
            let was = before.and_then(|b| b.get(&e.id).copied());
            PluginEndpoint {
                id: e.id.clone(),
                title: e.title.shown(),
                url: e.url.clone(),
                placeholder: String::new(),
                fixed: true,
                reach: reach_name(Reach::Public).to_owned(),
                allowed: was.unwrap_or(!e.optional),
                new: before.is_some() && was.is_none(),
                suggest: String::new(),
            }
        })
        .collect();
    plugin.icon = icon(&p.icon);
    plugin.advisories = told(&p.told);
    (plugin.files, plugin.bytes) = (p.files.len() as i64, p.files.bytes() as i64);
    PluginPreview {
        preview_id: p.id.clone(),
        plugin,
        replaces: p.replaces.as_ref().map(|r| PluginReplaces {
            version: r.version.clone(),
            source: source(&r.source),
            left: r.left,
            same_source: r.same_owner,
            ask_data: r.ask_data,
            changes: r
                .changes
                .iter()
                .map(|c| PluginChange {
                    text: c.text.clone(),
                    more: c.more,
                })
                .collect(),
            same_version: r.same_version,
            same_files: r.same_files,
            loses: r.loses.clone(),
        }),
        problems: p.problems.clone(),
        versions: Vec::new(),
        skipped: Vec::new(),
    }
}

/// [`list`] beside the other work: it may ask the system's credential store.
async fn listed(server: &Arc<Server>) -> RpcResult<PluginList> {
    let s = server.clone();
    crate::compute::blocking(move || list(&s)).await
}

fn key_place(k: Kept) -> PluginKeyPlace {
    match k {
        Kept::System => PluginKeyPlace::System,
        Kept::Sealed => PluginKeyPlace::Sealed,
        Kept::File => PluginKeyPlace::File,
        Kept::Memory => PluginKeyPlace::Memory,
    }
}

fn keys(server: &Server) -> PluginKeys {
    let k = server.plugins.key_places();
    PluginKeys {
        offers: k.offers.into_iter().map(key_place).collect(),
        place: key_place(k.place),
        no_system: k.no_system,
        sealed: k.sealed,
        locked: k.locked,
        portable: server.config.install_kind.as_deref() == Some("portable"),
    }
}

fn list(server: &Arc<Server>) -> PluginList {
    let (plugins, mut problem) = server.plugins.list();
    if server.config.no_plugins {
        problem = tr!("这次启动用了 --no-plugins，插件都不起作用；下次照常");
    }
    PluginList {
        enabled: server.plugins.on(),
        no_code: server
            .plugins
            .code
            .err()
            .map_or_else(String::new, |no| no.reason().to_owned()),
        no_sandbox: server.plugin_host.no_sandbox(),
        plugins: plugins
            .iter()
            .map(|p| {
                let mut out = installed(&server.plugins, p);
                out.busy = server.plugin_host.busy(&p.id);
                out.following = server.plugin_host.followed_from(&p.id);
                if let Some(m) = &p.manifest {
                    out.name = server.plugin_host.name_of(&p.id, m);
                }
                let spent = crate::tools::caller_of(server, &p.id).spent();
                out.cpu_ms = i64::try_from(spent.as_millis()).unwrap_or(i64::MAX);
                if let Some(r) = server.plugins.previous(&p.id) {
                    (out.previous, out.previous_apart) = (r.version, r.apart);
                }
                out.previous_advisories = told(&server.plugins.told_of_previous(&p.id));
                let news = server.plugin_host.updates.of(&p.id, &p.record);
                let news = news.or_else(|| shelf::news(&Outside::of(server), p));
                out.update = news.map(|n| PluginUpdate {
                    version: n.version,
                    commits: n.commits,
                    retagged: n.retagged,
                    problem: n.problem,
                });
                out
            })
            .collect(),
        checked_at: server.plugin_host.updates.checked_at(),
        keys: Some(keys(server)),
        catalog: Some(catalog(server, &plugins)),
        left: server
            .plugins
            .left()
            .into_iter()
            .map(|(id, l)| PluginLeft {
                id,
                name: l.name,
                version: l.version,
            })
            .collect(),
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

/// [`crate::plugins::PluginHost::hold`], where it may wait for what is still written.
async fn hold(call: &Call, plugin: &str) -> RpcResult<crate::plugins::Held> {
    let (server, plugin) = (call.server.clone(), plugin.to_owned());
    crate::compute::blocking(move || server.plugin_host.hold(&server, &plugin)).await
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
    listed(&server).await
}

pub fn install(r: &mut Router, _t: &mut TopicRegistry) {
    r.add::<PluginListMethod, _, _>(|call, _| async move {
        by_the_user(&call)?;
        listed(&call.server).await
    });

    r.add::<PluginInspect, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let server = call.server.clone();
        if !p.repository.is_empty() {
            let local = server.config.local_repositories;
            let r = Repository::parse(&p.repository, local).map_err(RpcError::invalid_request)?;
            let found = repo::find(&Outside::of(&server), &r, &p.version)
                .await
                .map_err(refused)?;
            let looked =
                crate::compute::blocking(move || server.plugins.inspect(found.files, found.source));
            let mut out = preview(&*looked.await?.map_err(refused)?);
            (out.versions, out.skipped) = (found.versions, found.skipped);
            // (right after what is wrong with this one)
            if let Some(where_to) = found.built {
                out.problems.insert(out.problems.len().min(1), where_to);
            }
            return Ok(out);
        }
        if !p.catalog.is_empty() {
            let out = Outside::of(&server);
            let found = shelf::find(&out, &p.catalog, &p.version);
            let found = found.await.map_err(refused)?;
            let looked =
                crate::compute::blocking(move || server.plugins.inspect(found.files, found.source));
            let mut out = preview(&*looked.await?.map_err(refused)?);
            (out.versions, out.skipped) = (found.versions, found.skipped);
            return Ok(out);
        }
        let found = crate::compute::blocking(move || match p.id.is_empty() {
            true => server.plugins.inspect_path(Path::new(&p.path)),
            false => server.plugins.inspect_installed(&p.id),
        });
        found.await?.map(|p| preview(&p)).map_err(refused)
    });

    r.add::<PluginInstall, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let id = call.server.plugins.previewed(&p.preview_id);
        let id = id.unwrap_or_default();
        let _held = hold(&call, &id).await?;
        let done = change(call, move |plugins| {
            let consent = Consent {
                permissions: p.permissions,
                addresses: p.addresses,
                hide_home: p.hide_home,
                keep_data: p.keep_data,
                seen: p.seen.into_iter().collect(),
            };
            plugins.install(&p.preview_id, &consent).map(|_| ())
        });
        done.await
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

    r.add::<PluginFollow, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let server = call.server.clone();
        let done = crate::compute::blocking(move || {
            let host = &server.plugin_host;
            if p.folder.is_empty() {
                // (another one's is not ended by a click that came late)
                if !host.followed_from(&p.id).is_empty() {
                    host.unfollow(&server, None);
                }
                return Ok(String::new());
            }
            let folder = Path::new(&p.folder);
            let by = following::synced_by(folder);
            if !by.is_empty() && !p.sure {
                return Ok(by);
            }
            host.follow(&server, &p.id, folder)
                .map(|()| String::new())
                .map_err(RpcError::invalid_request)
        });
        let synced_by = done.await??;
        announce(&call.server, sk_core::classes::version()).await;
        let list = listed(&call.server).await?;
        Ok(PluginFollowed { synced_by, list })
    });

    r.add::<PluginPlaceMethod, _, _>(|call, p| {
        change(call, move |plugins| {
            let place = Place::parse(p.place.as_str()).unwrap_or(Place::Title);
            plugins.show_in(&p.id, place, p.shown)
        })
    });

    r.add::<PluginOrderMethod, _, _>(|call, p| change(call, move |plugins| plugins.order(p.ids)));

    r.add::<PluginAskBasket, _, _>(|call, p| {
        change(call, move |plugins| plugins.ask_basket(&p.id, p.ask))
    });

    r.add::<PluginEndpointMethod, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let server = call.server.clone();
        let answer = |accepted, ask_lan, problem: String, list| PluginEndpointResult {
            accepted,
            ask_lan,
            problem,
            list,
        };
        if let Some(allowed) = p.allowed {
            let now = change(call, move |plugins| {
                plugins.allow_address(&p.id, &p.endpoint, allowed)
            });
            return Ok(answer(true, false, String::new(), now.await?));
        }
        let to = if p.url.trim().is_empty() {
            None
        } else {
            match check_address(&server, &p.url, p.lan).await {
                Ok(Some(a)) => Some(a),
                Ok(None) => return Ok(answer(false, true, String::new(), listed(&server).await?)),
                Err(why) => return Ok(answer(false, false, why, listed(&server).await?)),
            }
        };
        let now = change(call, move |plugins| {
            plugins.set_endpoint(&p.id, &p.endpoint, to.as_ref().map(|(a, r)| (a, *r)))
        });
        Ok(answer(true, false, String::new(), now.await?))
    });

    r.add::<PluginSecretMethod, _, _>(|call, p| {
        change(call, move |plugins| match &p.value {
            Some(v) => plugins.set_secret(&p.id, &p.secret, Some(v)),
            None => plugins.confirm_secret(&p.id, &p.secret),
        })
    });

    r.add::<PluginSettingMethod, _, _>(|call, p| {
        change(call, move |plugins| {
            plugins.set_setting(&p.id, &p.key, &p.value)
        })
    });

    r.add::<PluginContextMethod, _, _>(|call, p| async move {
        by_the_user(&call)?;
        crate::compute::blocking(move || {
            let theme = p.theme;
            let at = Whereabouts::of(&call.server, &call.session, p.view_id.as_deref(), &theme);
            if p.touched {
                call.server.plugin_host.taken(&at.scan_id);
            }
            call.server.plugin_host.set_context(&call.server, at);
        })
        .await?;
        Ok(EmptyResult {})
    });

    r.add::<PluginCommandMethod, _, _>(|call, p| async move {
        by_the_user(&call)?;
        if p.stop {
            call.server.plugin_host.stop_work(&p.view);
            return Ok(EmptyResult {});
        }
        if !call.server.plugin_host.command(&p.view, &p.command) {
            return Err(RpcError::invalid_params(tr!(
                "插件没有开着，或者没有这个命令"
            )));
        }
        Ok(EmptyResult {})
    });

    r.add::<PluginQuote, _, _>(|call, p| async move {
        by_the_user(&call)?;
        crate::plugins::quote::quote(&call.server, &call.session, p).await
    });

    r.add::<PluginAnswer, _, _>(|call, p| async move {
        by_the_user(&call)?;
        if let Some(h) = p.hovered {
            if let Some(v) = call.server.plugin_host.get(&p.view) {
                crate::plugins::hover::answered(&v, p.request, h);
            }
            return Ok(EmptyResult {});
        }
        if let Some(shown) = p.shown {
            // the page hears of the picture as it is now before it hears what was done
            let server = call.server.clone();
            crate::compute::blocking(move || {
                let theme = server.plugin_host.theme();
                let view = p.view_id.as_deref();
                let at = Whereabouts::of(&server, &call.session, view, &theme);
                server.plugin_host.set_context(&server, at);
                let host = &server.plugin_host;
                if let Some(v) = host.get(&p.view) {
                    crate::plugins::show::answered(&server, &v, p.request);
                }
                host.answer(&p.view, p.request, Answer::Shown(shown));
            })
            .await?;
            return Ok(EmptyResult {});
        }
        let answer = match p.may {
            Some(s) => Answer::May {
                allow: s.allow,
                remember: s.remember,
            },
            None => Answer::Path(p.path),
        };
        call.server.plugin_host.answer(&p.view, p.request, answer);
        Ok(EmptyResult {})
    });

    r.add::<PluginRequestsMethod, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let all = call.server.plugin_host.requests(&p.id).into_iter();
        Ok(PluginRequests {
            requests: all
                .map(|l| PluginRequest {
                    at: l.at,
                    host: l.host,
                    path: l.path,
                    method: if l.post { "POST" } else { "GET" }.to_owned(),
                    status: i64::from(l.counts.status),
                    sent: l.counts.sent as i64,
                    received: l.counts.received as i64,
                    ms: l.ms,
                    error: l.error,
                })
                .collect(),
        })
    });

    r.add::<PluginShow, _, _>(|call, p| async move {
        by_the_user(&call)?;
        call.server.plugin_host.show(&call.server, &p.id);
        Ok(EmptyResult {})
    });

    r.add::<PluginLogMethod, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let lines = call.server.plugin_host.log(&p.id).into_iter();
        Ok(PluginLog {
            lines: lines
                .map(|l| PluginLogLine {
                    at: l.at,
                    level: l.level,
                    text: l.text,
                })
                .collect(),
        })
    });

    r.add::<PluginUpdatesMethod, _, _>(|call, _| async move {
        by_the_user(&call)?;
        updates::check(&Outside::of(&call.server)).await;
        listed(&call.server).await
    });

    r.add::<PluginCatalogMethod, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let out = Outside::of(&call.server);
        if p.force || shelf::due(&out) {
            shelf::refresh(&out).await;
        }
        listed(&call.server).await
    });

    r.add::<PluginKeysMethod, _, _>(|call, p| {
        change(call, move |plugins| {
            let to = match p.place {
                PluginKeyPlace::System => Kept::System,
                PluginKeyPlace::Sealed => Kept::Sealed,
                PluginKeyPlace::File => Kept::File,
                PluginKeyPlace::Memory => Kept::Memory,
            };
            plugins.keep_keys(to, &p.passphrase)
        })
    });

    r.add::<PluginUnlock, _, _>(|call, p| async move {
        by_the_user(&call)?;
        let host = &call.server.plugin_host;
        let wants = p.passphrase.is_some();
        if let Some(passphrase) = p.passphrase {
            let s = call.server.clone();
            let done = crate::compute::blocking(move || s.plugins.unlock_keys(&passphrase));
            done.await?.map_err(refused)?;
        }
        for v in host.all() {
            v.no_passphrase.store(!wants, Ordering::Relaxed);
        }
        host.passphrase.notify_waiters();
        host.recheck(&call.server); // the pages may look again what they have
        listed(&call.server).await
    });

    r.add::<PluginForgetKeys, _, _>(|call, p| {
        change(call, move |plugins| match p.sealed_only {
            true => plugins.drop_sealed_keys(),
            false => plugins.forget_all_keys().map(|_| ()),
        })
    });

    r.add::<PluginSeen, _, _>(|call, p| {
        change(call, move |plugins| {
            plugins.seen(&p.id, &p.marks.iter().cloned().collect())
        })
    });

    r.add::<PluginRollback, _, _>(|call, p| async move {
        by_the_user(&call)?;
        // what the newer version still writes would go to the older one's data
        let _held = hold(&call, &p.id).await?;
        change(call, move |plugins| plugins.rollback(&p.id)).await
    });

    r.add::<PluginUninstall, _, _>(|call, p| async move {
        by_the_user(&call)?;
        // (what it wrote after that would be there for good, or for the next one with its id)
        let _held = hold(&call, &p.id).await?;
        change(call, move |plugins| plugins.uninstall(&p.id, p.keep_data)).await
    });
}
