//! What the pointer is on in a plugin's page lights up in the picture beside it (docs/plugins.md,
//! section 5.6). Nothing of the picture is changed, and nothing is told that `scan.read` does not
//! give anyway. Which blocks those are is found out here, among those that are drawn; whether it is
//! the moment for it, the window knows.

use std::collections::VecDeque;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use sk_core::view::lit::{self, Lit};
use sk_protocol::filter::FilterSyntax;
use sk_protocol::filter_expr::Query;
use sk_protocol::plugins::{PluginAskWhat, PluginHover, PluginHovered};
use tokio::sync::oneshot;

use super::View;
use super::api::{self, CallResult, Home, error};
use crate::app::Server;
use crate::compute::{self, Latest};
use crate::tools::plain_path;

const PATHS: usize = 200;
/// Ten times a second; of what comes faster only the last is looked at.
const EVERY: Duration = Duration::from_millis(100);
/// For the blocks, and for the window's answer: it has to keep up with a hand.
const WITHIN: Duration = Duration::from_millis(400);
/// For a filter over the whole scan, while the pointer stays where it is.
const FILTER_WITHIN: Duration = Duration::from_secs(3);
/// Filters looked up lately, for a picture as it is.
const KEPT: usize = 16;

/// What a page asked to light up.
#[derive(Default)]
pub struct Hovers {
    /// the number of the last one
    newest: tokio::sync::watch::Sender<u64>,
    last: Mutex<Option<Instant>>,
    waits: Mutex<Option<(u64, oneshot::Sender<PluginHovered>)>>,
    finding: Latest<()>,
    known: Arc<Mutex<VecDeque<(Known, Lit)>>>,
}

/// The view, its frame, and the filter.
type Known = (String, u64, String);

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    #[serde(default)]
    scan_id: Option<String>,
    #[serde(default)]
    paths: Option<Vec<String>>,
    #[serde(default)]
    class_id: Option<String>,
    #[serde(default)]
    filter: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

fn not_lit(why: &str) -> CallResult {
    Ok(json!({"shown": 0, "why": why}))
}

fn parse(text: &str) -> Result<Query, String> {
    let r = crate::views::current_vocab().parse_as(FilterSyntax::Skf, text, None);
    let why = r.diagnostics.first();
    let why = why.map(|d| format!("the filter does not parse: {:?} at {}", d.code, d.start));
    let query = r.query.filter(|q| !q.is_empty());
    query.ok_or_else(|| why.unwrap_or_else(|| "the filter is empty".into()))
}

/// The window's answer.
pub fn answered(view: &View, request: u64, h: PluginHovered) {
    let mut waits = view.hovers.waits.lock();
    if waits.as_ref().is_some_and(|w| w.0 == request)
        && let Some((_, tx)) = waits.take()
    {
        let _ = tx.send(h);
    }
}

/// `sk.view.hover(…)`; null: nothing any more.
pub async fn hover(
    server: &Arc<Server>,
    view: &Arc<View>,
    mut a: Value,
    home: &Home,
) -> CallResult {
    let mut mine = 0;
    view.hovers.newest.send_modify(|n| {
        *n += 1;
        mine = *n;
    });
    let newest = || *view.hovers.newest.borrow() == mine;
    if a.is_null() {
        api::ask(server, view, PluginAskWhat::Hover, |e| {
            e.hover = Some(PluginHover::default());
        });
        return Ok(Value::Null);
    }
    home.expand(&mut a);
    let a: Args = match serde_json::from_value(a) {
        Ok(a) => a,
        Err(e) => return error("BAD_REQUEST", e.to_string()),
    };
    let ways = [a.paths.is_some(), a.class_id.is_some(), a.filter.is_some()];
    if ways.iter().filter(|w| **w).count() != 1 {
        return error("BAD_REQUEST", "give one of paths, class_id and filter");
    }
    let color = a.color.unwrap_or_default();
    let hex = |c: &str| {
        c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
    };
    if !color.is_empty() && !hex(&color) {
        return error("BAD_REQUEST", "a color is #rrggbb");
    }
    if a.paths.as_ref().is_some_and(|p| p.len() > PATHS) {
        return error("BAD_REQUEST", format!("at most {PATHS} paths"));
    }
    let query = match a.filter.as_deref().map(parse) {
        Some(Err(why)) => return error("BAD_REQUEST", why),
        Some(Ok(q)) => Some(q),
        None => None,
    };

    let wait = {
        let mut last = view.hovers.last.lock();
        let now = Instant::now();
        let at = last.map_or(now, |t| (t + EVERY).max(now));
        *last = Some(at.min(now + EVERY));
        at.min(now + EVERY) - now
    };
    tokio::time::sleep(wait).await;
    if !newest() {
        return not_lit("not_now");
    }

    let at = server.plugin_host.context.lock().clone();
    let host = server.views.lookup(&at.view_id);
    let wanted = a.scan_id.as_ref().is_none_or(|id| *id == at.scan_id);
    let Some(host) = host.filter(|_| wanted && !at.scan_id.is_empty()) else {
        return not_lit("not_here");
    };
    let class_id = a.class_id.unwrap_or_default();
    let (paths, text) = (a.paths, a.filter.unwrap_or_default());
    let (view_id, known) = (host.id.clone(), view.hovers.known.clone());
    let (h, k) = (host.clone(), known.clone());
    let look = move || {
        let v = h.view.lock();
        let key: Known = (h.id.clone(), v.last.as_ref()?.serial, text);
        let found = k.lock().iter().find(|k| k.0 == key).map(|k| k.1.clone());
        Some((v.ctx.clone(), key, found))
    };
    let looked = view.hovers.finding.run((), look);
    let Ok(Ok(Some((ctx, key, found)))) = tokio::time::timeout(WITHIN, looked).await else {
        return not_lit("not_now");
    };
    // the filter over the whole scan, as the filter box does it, and not while the view is held;
    // it ends as soon as the pointer is on something else
    let r = match query.filter(|_| found.is_none()) {
        Some(q) => {
            let (caller, of) = (view.toolbox.caller(), ctx.clone());
            let all = compute::on_behalf(caller, true, async move {
                compute::compute(move || of.evaluate(&q, None)).await
            });
            let mut newest = view.hovers.newest.subscribe();
            let r = tokio::select! {
                r = tokio::time::timeout(FILTER_WITHIN, all) => r,
                _ = newest.wait_for(|n| *n != mine) => return not_lit("not_now"),
            };
            let Ok(Ok(r)) = r else {
                return not_lit("not_now");
            };
            Some(r)
        }
        None => None,
    };
    let find = move || {
        let v = host.view.lock();
        let frame = v.last.as_ref().filter(|f| f.serial == key.1)?;
        let nodes = ctx.store.read();
        let lit = if let Some(paths) = paths {
            let ids: Vec<_> = paths
                .iter()
                .map(|p| nodes.find_shown(Path::new(&plain_path(p))))
                .collect();
            let users = nodes.find_shown(&sk_core::paths::home_dir());
            let roots = nodes.roots();
            lit::of_nodes(&frame.draw, &nodes, &ids, |n| {
                roots.contains(&n) || Some(n) == users
            })
        } else if let Some(r) = r {
            let lit = lit::of_filter(&frame.draw, &nodes, &r);
            let mut known = known.lock();
            if known.len() >= KEPT {
                known.pop_front();
            }
            known.push_back((key, lit.clone()));
            lit
        } else {
            found.unwrap_or_default()
        };
        Some((frame.generation, lit))
    };
    let found = view.hovers.finding.run((), find);
    let Ok(Ok(Some((generation, lit)))) = tokio::time::timeout(WITHIN, found).await else {
        return not_lit("not_now");
    };
    if !newest() {
        return not_lit("not_now");
    }
    if class_id.is_empty() && lit.nodes.is_empty() && lit.inside.is_empty() {
        // what was lit before is not it
        api::ask(server, view, PluginAskWhat::Hover, |e| {
            e.hover = Some(PluginHover::default());
        });
        return Ok(json!({"shown": 0, "nearest": 0, "outside": lit.outside}));
    }

    let (tx, rx) = oneshot::channel();
    let (shown, nearest) = (lit.nodes.len(), lit.inside.len());
    let by_class = !class_id.is_empty();
    let request = api::ask(server, view, PluginAskWhat::Hover, |e| {
        // (set before it goes out, or the answer could be there first)
        e.hover = Some(PluginHover {
            view_id,
            generation,
            nodes: lit.nodes,
            inside: lit.inside,
            class_id,
            color,
        });
        *view.hovers.waits.lock() = Some((e.request, tx));
    });
    debug_assert!(request > 0);
    match tokio::time::timeout(WITHIN, rx).await {
        Ok(Ok(h)) if h.lit => Ok(json!({
            "shown": if by_class { h.blocks } else { (shown + nearest) as i64 },
            "nearest": nearest,
            "outside": lit.outside,
        })),
        _ => not_lit("not_now"),
    }
}
