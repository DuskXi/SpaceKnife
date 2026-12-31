//! view.*: open / close, navigation, selection, settings, filter, tags, results; visual.list
//! (Python `server/view_handlers.py`).

use std::sync::Arc;
use std::sync::atomic::Ordering;

use sk_core::composition::Purpose;
use sk_core::layout::registry;
use sk_core::settings::{SettingsError, Values, folder_list};
use sk_core::tr;
use sk_core::view::{FolderHide, results_page, showable};
use sk_protocol::filter_expr::Expr;
use sk_protocol::methods::*;
use sk_protocol::settings::SettingValue;
use sk_protocol::view::{HiddenFolderInfo, ViewListResult, ViewLit, VisualInfo, VisualListResult};
use sk_protocol::{EmptyResult, ErrorCode};

use crate::compute::Latest;
use crate::lit::{self, Ask, Places, Special};
use crate::rpc::{Router, RpcError, RpcResult};
use crate::topics::TopicRegistry;
use crate::views::{apply_settings, settings_key};

/// The setting 「要隐藏的文件夹」: its folders one per line.
pub const HIDDEN_FOLDERS: &str = "treemap.hidden_folders";

pub fn hidden_list(st: &sk_core::settings::SettingsStore) -> Vec<String> {
    folder_list(&st.get_str(HIDDEN_FOLDERS))
}

pub fn install(r: &mut Router, _t: &mut TopicRegistry) {
    r.add::<ViewOpen, _, _>(|call, p| async move {
        let server = &call.server;
        let host = server.views.open(server, &call.session, &p)?;
        server
            .views
            .act(&host, Some(call.id.clone()), |_| Ok((true, "open")))
            .await
    });

    r.add::<ViewClose, _, _>(|call, p| async move {
        call.server.views.get(&call.session, &p.view_id)?;
        call.server.views.close(&p.view_id);
        Ok(EmptyResult {})
    });

    r.add::<ViewList, _, _>(|call, p| async move {
        let session_id = call.session.id.clone();
        let hosts: Vec<_> = call
            .server
            .views
            .all()
            .into_iter()
            .filter(|h| {
                h.session_id == session_id && p.scan_id.as_deref().is_none_or(|s| s == h.scan_id)
            })
            .collect();
        crate::compute::blocking(move || {
            let mut views: Vec<_> = hosts
                .iter()
                .map(|h| {
                    (
                        h.id.clone(),
                        sk_core::view::view_state(&h.view.lock(), &h.scan_id),
                    )
                })
                .collect();
            views.sort_by_key(|(id, _)| id.trim_start_matches("view-").parse::<u64>().unwrap_or(0));
            ViewListResult {
                views: views.into_iter().map(|(_, s)| s).collect(),
            }
        })
        .await
    });

    macro_rules! nav {
        ($marker:ty, $reason:literal, $f:expr) => {
            r.add::<$marker, _, _>(|call, p| async move {
                let host = call.server.views.get(&call.session, &p.view_id)?;
                call.server
                    .views
                    .act(&host, Some(call.id.clone()), move |v| {
                        Ok(($f(v, &p), $reason))
                    })
                    .await
            });
        };
    }
    nav!(
        ViewRender,
        "render",
        |_: &mut sk_core::view::View, _: &sk_protocol::view::ViewIdParams| true
    );
    nav!(
        ViewZoom,
        "zoom",
        |v: &mut sk_core::view::View, p: &sk_protocol::view::ViewZoomParams| v.zoom_into(p.key)
    );
    nav!(
        ViewBack,
        "back",
        |v: &mut sk_core::view::View, _: &sk_protocol::view::ViewIdParams| v.go_back()
    );
    nav!(
        ViewForward,
        "forward",
        |v: &mut sk_core::view::View, _: &sk_protocol::view::ViewIdParams| v.go_forward()
    );
    nav!(
        ViewUp,
        "up",
        |v: &mut sk_core::view::View, _: &sk_protocol::view::ViewIdParams| v.go_up()
    );
    nav!(
        ViewHome,
        "home",
        |v: &mut sk_core::view::View, _: &sk_protocol::view::ViewIdParams| v.go_home()
    );
    nav!(
        ViewSelect,
        "select",
        |v: &mut sk_core::view::View, p: &sk_protocol::view::ViewSelectParams| {
            if v.selected == p.key {
                false
            } else {
                v.select(p.key);
                true
            }
        }
    );
    nav!(
        ViewTag,
        "tag",
        |v: &mut sk_core::view::View, p: &sk_protocol::view::ViewTagParams| v.tag_selected(p.color)
    );
    nav!(
        ViewReveal,
        "reveal",
        |v: &mut sk_core::view::View, p: &sk_protocol::view::ViewRevealParams| v.reveal(p.key)
    );

    r.add::<ViewSet, _, _>(|call, p| async move {
        let host = call.server.views.get(&call.session, &p.view_id)?;
        let caps = call.session.capabilities().to_vec();
        call.server
            .views
            .act(&host, Some(call.id.clone()), move |v| {
                let (before, visual) = (settings_key(v), v.visual.clone());
                apply_settings(v, &p.settings, &caps)?;
                let changed = settings_key(v) != before;
                // another visualization: the frontend cross-fades instead of re-laying out in place
                Ok((
                    changed,
                    if v.visual != visual {
                        "visual"
                    } else {
                        "settings"
                    },
                ))
            })
            .await
    });

    r.add::<ViewFilter, _, _>(|call, p| async move {
        let host = call.server.views.get(&call.session, &p.view_id)?;
        let generation = crate::compute::came();
        host.filter_gen.fetch_max(generation, Ordering::SeqCst);
        let h = host.clone();
        call.server
            .views
            .act(&host, Some(call.id.clone()), move |v| {
                if h.filter_gen.load(Ordering::SeqCst) != generation {
                    return Ok((false, "filter")); // a newer expression is already waiting: skip this one
                }
                let canon = |v: &sk_core::view::View| {
                    let q = v.filter.query.as_ref();
                    q.map(|q| (q.syntax, q.canonical.clone()))
                };
                let before = (
                    canon(v),
                    v.filter.result.as_ref().map(|r| Arc::as_ptr(r) as usize),
                );
                v.set_filter_as(p.syntax, &p.text, p.cursor);
                let after = (
                    canon(v),
                    v.filter.result.as_ref().map(|r| Arc::as_ptr(r) as usize),
                );
                Ok((after != before, "filter"))
            })
            .await
    });

    r.add::<VisualList, _, _>(|call, _| async move {
        let caps = call.session.capabilities();
        let mut visuals: Vec<VisualInfo> = registry::all_visuals()
            .into_iter()
            .map(|v| {
                let available = showable(&v.id, caps).is_some();
                VisualInfo {
                    name: sk_core::i18n::t(&v.title_id).to_owned(),
                    id: v.id,
                    layout: v.layout.to_owned(),
                    icon: v.icon,
                    order: i64::from(v.order),
                    compare: v.compare,
                    free_space: v.free_space,
                    default_color: v.default_color,
                    available,
                    reason: (!available).then(|| tr!("这种可视化在当前界面不可用")),
                }
            })
            .collect();
        visuals.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        Ok(VisualListResult { visuals })
    });

    r.add::<ViewLitMethod, _, _>(|call, p| async move {
        let host = call.server.views.get(&call.session, &p.view_id)?;
        let special = Special::parse(&p.special);
        let special = special.ok_or_else(|| RpcError::invalid_params("special: free, unknown"))?;
        let and = p.class_id.map(Expr::Class).into_iter();
        let and = and.chain(p.tag.map(Expr::Tag));
        let filter = p.filter.as_deref().map(|f| (f, p.syntax));
        let query = lit::condition(filter, and).map_err(RpcError::invalid_params)?;
        let purpose = match &p.purpose {
            None => None,
            Some(word) => {
                let found = Purpose::ALL.iter().find(|x| x.as_str() == word);
                let found = found.ok_or_else(|| RpcError::invalid_params("no such purpose"))?;
                Some(*found)
            }
        };
        let places = match (p.nodes, p.generation, p.paths) {
            (Some(n), Some(g), None) => Some(Places::Nodes(n, g)),
            (None, _, p) => p.map(Places::Paths),
            _ => return Err(RpcError::invalid_params("nodes with generation, or paths")),
        };
        let nothing = places.is_none() && query.is_none() && purpose.is_none();
        if (special == Special::None) == nothing {
            return Err(RpcError::invalid_params(
                "places, a condition, or special alone",
            ));
        }
        // a newer one of this view ends it
        let mine = crate::compute::came();
        host.lights.newest.send_modify(|n| *n = (*n).max(mine));
        let mut newer = host.lights.newest.subscribe();
        let ask = Ask {
            places,
            query,
            purpose,
            special,
        };
        let found = tokio::select! {
            f = lit::find(&call.server, host.clone(), ask, |_| ()) => f,
            _ = newer.wait_for(|n| *n != mine) => return Err(RpcError::superseded()),
        };
        // (no picture yet, or the tree was numbered anew: nothing of it is there)
        let f = found.map(|f| ViewLit {
            generation: f.generation,
            nodes: f.lit.nodes,
            inside: f.inside,
            levels: f.levels,
            outside: f.lit.outside as u32,
            missing: f.lit.missing as u32,
            total: f.lit.total,
            seen: f.lit.seen,
            hidden: f.lit.hidden,
        });
        Ok(f.unwrap_or_default())
    });

    // 「在画面中隐藏这个文件夹」 / 「不再隐藏这个文件夹」 (UI-W5-53): the setting as it is now
    r.add::<ViewHiddenFolder, _, _>(|call, p| async move {
        let host = call.server.views.get(&call.session, &p.view_id)?;
        let st = call.server.settings.clone();
        crate::compute::blocking(move || {
            let list = hidden_list(&st);
            let mut info = HiddenFolderInfo::default();
            match host.view.lock().folder_hide(p.node, p.generation, &list) {
                FolderHide::Hide(path) => info.path = path,
                FolderHide::Listed(entries) => info.listed = entries,
                FolderHide::No(why) => info.reason = why,
            }
            info
        })
        .await
    });

    r.add::<ViewHideFolder, _, _>(|call, p| async move {
        let host = call.server.views.get(&call.session, &p.view_id)?;
        let st = call.server.settings.clone();
        // the views follow the change as for settings.update (their listeners)
        let res: RpcResult<()> = crate::compute::blocking(move || {
            // read, change, write; changed by someone else in between: again on top of that
            for _ in 0..3 {
                let version = st.version();
                let list = hidden_list(&st);
                let choice = host.view.lock().folder_hide(p.node, p.generation, &list);
                let next: Vec<String> = match (p.hide, choice) {
                    (_, FolderHide::No(why)) => return Err(RpcError::invalid_params(why)),
                    (true, FolderHide::Hide(path)) => list.into_iter().chain([path]).collect(),
                    (false, FolderHide::Listed(entries)) => {
                        list.into_iter().filter(|e| !entries.contains(e)).collect()
                    }
                    _ => return Ok(()), // as asked already
                };
                let patch = Values::from([(
                    HIDDEN_FOLDERS.to_owned(),
                    SettingValue::Str(next.join("\n")),
                )]);
                match st.update(&patch, Some(version)) {
                    Err(SettingsError::Conflict(_)) => continue,
                    done => return done.map(|_| ()).map_err(super::settings::mapped),
                }
            }
            Err(RpcError::new(
                ErrorCode::SettingsConflict,
                "the settings kept changing; try again",
            ))
        })
        .await?;
        res?;
        Ok(call.server.settings.state())
    });

    let latest: Arc<Latest<(String, u32, u32)>> = Arc::new(Latest::new());
    r.add::<ViewResultsMethod, _, _>(move |call, p| {
        let latest = latest.clone();
        async move {
            let host = call.server.views.get(&call.session, &p.view_id)?;
            let _guard = host.lock.lock().await;
            let h = host.clone();
            latest
                .run((p.view_id.clone(), p.offset, p.limit), move || {
                    let mut v = h.view.lock();
                    if let Some(s) = p.sort {
                        v.results_sort = s;
                    }
                    let mut cache = h.results.lock();
                    results_page(
                        &v,
                        &mut cache,
                        h.seq.load(Ordering::SeqCst),
                        p.offset as usize,
                        p.limit as usize,
                    )
                })
                .await
        }
    });
}
