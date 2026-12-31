//! What the pointer is on in a plugin's page lights up in the picture beside it (docs/plugins.md,
//! section 5.6). Nothing of the picture is changed, and nothing is told that `scan.read` does not
//! give anyway. Which blocks those are is found out by [`crate::lit`]; whether it is the moment for
//! it, the window knows.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use sk_core::plugins::manifest::Permission;
use sk_protocol::filter::FilterSyntax;
use sk_protocol::filter_expr::Expr;
use sk_protocol::plugins::{PluginAskWhat, PluginHover, PluginHovered};
use tokio::sync::{oneshot, watch};

use super::View;
use super::api::{self, CallResult, Home, error};
use crate::app::Server;
use crate::lit::{self, Ask, Found, Meaning, Places, Special};
use crate::views::ViewHost;

const PATHS: usize = 200;
/// Ten times a second; of what comes faster only the last is looked at.
const EVERY: Duration = Duration::from_millis(100);
/// For the window's answer.
const WITHIN: Duration = Duration::from_millis(400);
/// For a condition over the whole scan, while the pointer stays where it is; the user is told of it
/// when it isn't there at once.
const FIND_WITHIN: Duration = Duration::from_secs(10);
/// What the page doesn't say again stays lit for so long; the window counts the same.
const LASTS: Duration = Duration::from_secs(10);

/// What a page asked to light up.
#[derive(Default)]
pub struct Hovers {
    /// how many it asked for: each has its number from when it came ([`Hovers::line_up`])
    asked: AtomicU64,
    /// the last of them that was looked at: what came before that is over, whenever its task runs
    seen: Mutex<u64>,
    /// the one that is looked up, or lit; changed under `seen`
    newest: watch::Sender<u64>,
    last: Mutex<Option<Instant>>,
    waits: Mutex<Option<(u64, oneshot::Sender<PluginHovered>)>>,
    flight: Mutex<Option<Flying>>,
}

/// A condition that is being looked up: for which of them, and its answer to come.
struct Flying(u64, Looked, watch::Receiver<Option<Value>>);

/// The view, the color, and what for.
#[derive(Clone)]
struct Looked(String, String, Meaning);

impl Hovers {
    /// The number of one that comes now. Every call has a task of its own, and those run in any order:
    /// numbered there, the one before could pass for the later one, and stay lit.
    pub fn line_up(&self) -> u64 {
        self.asked.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// Whatever came before this one is over; false: this one is, something came after it.
    fn begin(&self, mine: u64) -> bool {
        let mut seen = self.seen.lock();
        if mine < *seen {
            return false;
        }
        *seen = mine;
        self.newest.send_replace(mine);
        true
    }

    /// Does `f` if nothing has come after this one, and nothing can until it is done.
    fn if_newest<T>(&self, mine: u64, f: impl FnOnce() -> T) -> Option<T> {
        let _seen = self.seen.lock();
        (*self.newest.borrow() == mine).then(f)
    }

    /// The answer to come when the same is looked up already, for this one as well.
    fn same(&self, mine: u64, what: &Looked) -> Option<watch::Receiver<Option<Value>>> {
        let mut seen = self.seen.lock();
        let flight = self.flight.lock();
        let Flying(of, looked, answer) = flight.as_ref()?;
        let same = (&looked.0, &looked.1) == (&what.0, &what.1) && looked.2.same(&what.2);
        // (one that is over already only says so)
        (same && mine > *seen && *of == *self.newest.borrow()).then(|| {
            *seen = mine;
            answer.clone()
        })
    }
}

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

/// `sk.view.hover(…)`; null: nothing any more. `mine`: [`Hovers::line_up`], from when it came.
pub async fn hover(
    server: &Arc<Server>,
    view: &Arc<View>,
    mut a: Value,
    home: &Home,
    mine: u64,
) -> CallResult {
    if let Some(at) = &server.config.plugin_fault {
        at("hover");
    }
    let hovers = &view.hovers;
    if a.is_null() {
        if hovers.begin(mine) {
            hovers.if_newest(mine, || tell(server, view, None));
        }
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
        hovers.begin(mine);
        return not_lit("not_here");
    };
    let of = Meaning::of(&ask).map(|m| Looked(host.id.clone(), color.clone(), m));
    // the page says it again while the same is still looked up: one answer for both
    if let Some(mut answer) = of.as_ref().and_then(|of| hovers.same(mine, of))
        && let Ok(v) = answer.wait_for(Option::is_some).await
        && let Some(v) = v.clone()
    {
        return Ok(v);
    }

    if !hovers.begin(mine) {
        return not_lit("not_now");
    }
    let newest = || *hovers.newest.borrow() == mine;
    let wait = {
        let mut last = hovers.last.lock();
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
                .is_some_and(|f| f.2.same_channel(&self.1.subscribe()))
            {
                *f = None;
            }
        }
    }
    let flight = of.map(|of| {
        let (tx, rx) = watch::channel(None);
        *hovers.flight.lock() = Some(Flying(mine, of, rx));
        Flight(hovers, tx)
    });
    let out = light(server, view, host, ask, color, mine).await;
    if let (Some(f), Ok(v)) = (&flight, &out) {
        f.1.send_replace(Some(v.clone()));
    }
    out
}

/// What the window is told; None: nothing is like that.
fn lit_now(view_id: &str, f: Found, special: Special, color: &str) -> Option<PluginHover> {
    let lit = f.lit;
    if lit.total == 0 && lit.missing == 0 && lit.nodes.is_empty() && f.inside.is_empty() {
        return None;
    }
    Some(PluginHover {
        view_id: view_id.to_owned(),
        generation: f.generation,
        finding: false,
        late: false,
        reading: false,
        again: false,
        nodes: lit.nodes,
        inside: f.inside,
        special: match special {
            Special::None => "",
            Special::Free => "free",
            Special::Unknown => "unknown",
        }
        .to_owned(),
        levels: f.levels,
        outside: lit.outside as u32,
        missing: lit.missing as u32,
        total: lit.total,
        seen: lit.seen,
        hidden: lit.hidden,
        color: color.to_owned(),
    })
}

/// Tells the window what is lit; whether it is, None: it didn't say, or something came after `mine`.
async fn show(server: &Arc<Server>, view: &View, mine: u64, h: PluginHover) -> Option<bool> {
    let (tx, rx) = oneshot::channel();
    view.hovers.if_newest(mine, || {
        api::ask(server, view, PluginAskWhat::Hover, |e| {
            // (set before it goes out, or the answer could be there first)
            *view.hovers.waits.lock() = Some((e.request, tx));
            e.hover = Some(h);
        })
    })?;
    Some(tokio::time::timeout(WITHIN, rx).await.ok()?.ok()?.lit)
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
    let tell = |h| view.hovers.if_newest(mine, || tell(server, view, h));
    let (view_id, scan_id) = (host.id.clone(), host.scan_id.clone());
    let until = Instant::now() + LASTS;
    let redrawn = host.redrawn.subscribe();
    let slow = |generation| {
        let finding = PluginHover {
            view_id: view_id.clone(),
            generation,
            finding: true,
            ..PluginHover::default()
        };
        tell(Some(finding));
    };
    // it ends as soon as the pointer is on something else
    let mut newer = view.hovers.newest.subscribe();
    let find = lit::find(server, host.clone(), ask.clone(), slow);
    let found = tokio::select! {
        r = tokio::time::timeout(FIND_WITHIN, find) => r,
        _ = newer.wait_for(|n| *n != mine) => return not_lit("not_now"),
    };
    if !newest() {
        return not_lit("not_now");
    }
    let Ok(Some(f)) = found else {
        let late = PluginHover {
            view_id: view_id.clone(),
            late: true,
            reading: server.monitors.reading(&scan_id),
            ..PluginHover::default()
        };
        tell(Some(late));
        return not_lit("not_now");
    };
    let (outside, missing) = (f.lit.outside, f.lit.missing);
    let Some(h) = lit_now(&view_id, f, ask.special, &color) else {
        // nothing is like that: what was lit before is not it
        tell(None);
        return Ok(json!({"shown": 0, "nearest": 0, "outside": outside, "missing": missing}));
    };
    let nearest = h.inside.len();
    let block = usize::from(!h.special.is_empty() && h.total > 0);
    let answer = json!({
        "shown": h.nodes.len() + nearest + block,
        "nearest": nearest,
        "outside": outside,
        "missing": missing,
        "size_on_disk": h.total,
        "in_view": h.seen,
    });
    let shown = show(server, view, mine, h).await;
    if shown == Some(false) {
        return not_lit("not_now");
    }
    // (no word yet from a window that is busy: it lights up all the same, a moment later)
    let stays = Stays {
        host,
        ask,
        color,
        mine,
        redrawn,
    };
    let work = stays.follow(server.clone(), view.clone());
    let until = tokio::time::Instant::from_std(until);
    let caller = view.toolbox.caller();
    server
        .rt
        .spawn(crate::compute::on_behalf(caller, true, async move {
            tokio::time::timeout_at(until, work).await
        }));
    if shown.is_none() {
        return not_lit("not_now");
    }
    Ok(answer)
}

/// Something that is lit, for as long as the page means it.
struct Stays {
    host: Arc<ViewHost>,
    ask: Ask,
    color: String,
    mine: u64,
    redrawn: watch::Receiver<u64>,
}

impl Stays {
    /// While files change the picture is drawn anew again and again, and the page knows nothing of
    /// it: the same is looked up in each new one. The window leaves what is lit as it is till then.
    async fn follow(mut self, server: Arc<Server>, view: Arc<View>) {
        let mut newer = view.hovers.newest.subscribe();
        let other = newer.wait_for(|n| *n != self.mine);
        let again = async {
            let mut gone = false;
            while self.redrawn.changed().await.is_ok() {
                let there = !view.ended.load(std::sync::atomic::Ordering::Relaxed)
                    && api::plugin_of(&server, &view)
                        .is_ok_and(|p| api::allows(&p, Permission::ScanRead));
                if !there {
                    return;
                }
                let t = Instant::now();
                let find = lit::find(&server, self.host.clone(), self.ask.clone(), |_| ());
                // (None: drawn anew once more meanwhile, and that one comes next)
                if let Some(f) = find.await {
                    let h = lit_now(&self.host.id, f, self.ask.special, &self.color);
                    let blocks = |h: &PluginHover| {
                        !h.nodes.is_empty() || !h.inside.is_empty() || !h.special.is_empty()
                    };
                    // (a folder that is read again is empty for a moment: only twice in a row counts)
                    let was_gone = std::mem::replace(&mut gone, !h.as_ref().is_some_and(blocks));
                    match h {
                        _ if gone && !was_gone => (),
                        None => {
                            let out = || tell(&server, &view, None);
                            view.hovers.if_newest(self.mine, out);
                            return;
                        }
                        Some(h) => {
                            let h = PluginHover { again: true, ..h };
                            if show(&server, &view, self.mine, h).await == Some(false) {
                                return;
                            }
                        }
                    }
                }
                // a condition over a large scan is work: no more than a third of the time
                tokio::time::sleep(EVERY.max(t.elapsed() * 2)).await;
            }
        };
        tokio::select! {
            () = again => (),
            _ = other => (),
        }
    }
}
