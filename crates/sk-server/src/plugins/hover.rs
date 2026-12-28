//! What the pointer is on in a plugin's page lights up in the picture beside it (docs/plugins.md,
//! section 5.6). Nothing of the picture is changed, and nothing is told that `scan.read` does not
//! give anyway. Which blocks those are is found out by [`crate::lit`]; whether it is the moment for
//! it, the window knows.

use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use sk_protocol::filter::FilterSyntax;
use sk_protocol::filter_expr::Expr;
use sk_protocol::plugins::{PluginAskWhat, PluginHover, PluginHovered};
use tokio::sync::{oneshot, watch};

use super::View;
use super::api::{self, CallResult, Home, error};
use crate::app::Server;
use crate::lit::{self, Ask, Meaning, Places, Special};
use crate::views::ViewHost;

const PATHS: usize = 200;
/// Ten times a second; of what comes faster only the last is looked at.
const EVERY: Duration = Duration::from_millis(100);
/// For the window's answer.
const WITHIN: Duration = Duration::from_millis(400);
/// For a condition over the whole scan, while the pointer stays where it is; the user is told of it
/// when it isn't there at once.
const FIND_WITHIN: Duration = Duration::from_secs(10);

/// What a page asked to light up.
#[derive(Default)]
pub struct Hovers {
    /// the number of the last one
    newest: watch::Sender<u64>,
    last: Mutex<Option<Instant>>,
    waits: Mutex<Option<(u64, oneshot::Sender<PluginHovered>)>>,
    /// a condition that is being looked up, and its answer to come
    flight: Mutex<Option<(Looked, watch::Receiver<Option<Value>>)>>,
}

/// The view, the color, and what for.
#[derive(Clone)]
struct Looked(String, String, Meaning);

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
    special: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

fn not_lit(why: &str) -> CallResult {
    Ok(json!({"shown": 0, "why": why}))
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

/// Tells the window; None: nothing any more.
fn tell(server: &Arc<Server>, view: &View, h: Option<PluginHover>) {
    api::ask(server, view, PluginAskWhat::Hover, |e| {
        e.hover = Some(h.unwrap_or_default());
    });
}

/// `sk.view.hover(…)`; null: nothing any more.
pub async fn hover(
    server: &Arc<Server>,
    view: &Arc<View>,
    mut a: Value,
    home: &Home,
) -> CallResult {
    let next = || {
        let mut mine = 0;
        view.hovers.newest.send_modify(|n| {
            *n += 1;
            mine = *n;
        });
        mine
    };
    if a.is_null() {
        next();
        tell(server, view, None);
        return Ok(Value::Null);
    }
    home.expand(&mut a);
    let a: Args = match serde_json::from_value(a) {
        Ok(a) => a,
        Err(e) => return error("BAD_REQUEST", e.to_string()),
    };
    let which = a.paths.is_some() || a.class_id.is_some() || a.filter.is_some();
    if a.special.is_some() == which {
        return error(
            "BAD_REQUEST",
            "give paths, class_id and filter (together: what they all hold for), or special alone",
        );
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
    let special = a.special.unwrap_or_default();
    let Some(special) = Special::parse(&special) else {
        return error("BAD_REQUEST", "special is \"free\" or \"unknown\"");
    };
    let filter = a.filter.as_deref().map(|f| (f, FilterSyntax::Skf));
    let query = match lit::condition(filter, a.class_id.map(Expr::Class)) {
        Ok(q) => q,
        Err(why) => return error("BAD_REQUEST", why),
    };
    let ask = Ask {
        places: a.paths.map(Places::Paths),
        query,
        special,
        ..Ask::default()
    };

    let at = server.plugin_host.context.lock().clone();
    let host = server.views.lookup(&at.view_id);
    let wanted = a.scan_id.as_ref().is_none_or(|id| *id == at.scan_id);
    let Some(host) = host.filter(|_| wanted && !at.scan_id.is_empty()) else {
        next();
        return not_lit("not_here");
    };
    let of = Meaning::of(&ask).map(|m| Looked(host.id.clone(), color.clone(), m));
    // the page says it again while the same is still looked up: one answer for both
    let flight = view.hovers.flight.lock().clone();
    if let (Some(of), Some((doing, mut answer))) = (&of, flight)
        && (&doing.0, &doing.1) == (&of.0, &of.1)
        && doing.2.same(&of.2)
        && let Ok(v) = answer.wait_for(Option::is_some).await
        && let Some(v) = v.clone()
    {
        return Ok(v);
    }

    let mine = next();
    let newest = || *view.hovers.newest.borrow() == mine;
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

    /// What is looked up, for as long as it is.
    struct Flight<'a>(&'a Hovers, watch::Sender<Option<Value>>);
    impl Drop for Flight<'_> {
        fn drop(&mut self) {
            let mut f = self.0.flight.lock();
            if f.as_ref()
                .is_some_and(|f| f.1.same_channel(&self.1.subscribe()))
            {
                *f = None;
            }
        }
    }
    let flight = of.clone().map(|of| {
        let (tx, rx) = watch::channel(None);
        *view.hovers.flight.lock() = Some((of, rx));
        Flight(&view.hovers, tx)
    });
    let out = light(server, view, host, ask, color, mine).await;
    if let (Some(f), Ok(v)) = (&flight, &out) {
        f.1.send_replace(Some(v.clone()));
    }
    out
}

async fn light(
    server: &Arc<Server>,
    view: &Arc<View>,
    host: Arc<ViewHost>,
    ask: Ask,
    color: String,
    mine: u64,
) -> CallResult {
    let newest = || *view.hovers.newest.borrow() == mine;
    let view_id = host.id.clone();
    let special = match ask.special {
        Special::None => "",
        Special::Free => "free",
        Special::Unknown => "unknown",
    };
    let mut said = false;
    let slow = |generation| {
        said = true;
        let finding = PluginHover {
            view_id: view_id.clone(),
            generation,
            finding: true,
            ..PluginHover::default()
        };
        tell(server, view, Some(finding));
    };
    // it ends as soon as the pointer is on something else
    let mut newer = view.hovers.newest.subscribe();
    let found = tokio::select! {
        r = tokio::time::timeout(FIND_WITHIN, lit::find(host, ask, slow)) => r,
        _ = newer.wait_for(|n| *n != mine) => return not_lit("not_now"),
    };
    if !newest() {
        return not_lit("not_now");
    }
    let Ok(Some(f)) = found else {
        if said {
            tell(server, view, None);
        }
        return not_lit("not_now");
    };
    let lit = f.lit;
    if lit.total == 0 && lit.missing == 0 && lit.nodes.is_empty() && f.inside.is_empty() {
        // nothing is like that: what was lit before is not it
        tell(server, view, None);
        return Ok(
            json!({"shown": 0, "nearest": 0, "outside": lit.outside, "missing": lit.missing}),
        );
    }

    let (tx, rx) = oneshot::channel();
    let nearest = f.inside.len();
    let shown = lit.nodes.len() + nearest + usize::from(!special.is_empty() && lit.total > 0);
    let request = api::ask(server, view, PluginAskWhat::Hover, |e| {
        // (set before it goes out, or the answer could be there first)
        e.hover = Some(PluginHover {
            view_id: view_id.clone(),
            generation: f.generation,
            finding: false,
            nodes: lit.nodes,
            inside: f.inside,
            special: special.to_owned(),
            levels: f.levels,
            outside: lit.outside as u32,
            missing: lit.missing as u32,
            total: lit.total,
            seen: lit.seen,
            color,
        });
        *view.hovers.waits.lock() = Some((e.request, tx));
    });
    debug_assert!(request > 0);
    match tokio::time::timeout(WITHIN, rx).await {
        Ok(Ok(h)) if h.lit => Ok(json!({
            "shown": shown,
            "nearest": nearest,
            "outside": lit.outside,
            "missing": lit.missing,
            "size_on_disk": lit.total,
            "in_view": lit.seen,
        })),
        _ => not_lit("not_now"),
    }
}
