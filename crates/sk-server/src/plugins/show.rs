//! What a plugin may change of the picture the user looks at (docs/plugins.md, section 5.2): a few
//! fixed things that the user can do as well and undo, never a click on anything. Checked here:
//! the permission, how often, what is named and where it points. Whether it is the moment for it,
//! the window knows: the user comes first there, and it answers what was done.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sk_core::plugins::manifest::visible;
use sk_protocol::plugins::{PluginAskWhat, PluginMark, PluginShow};
use sk_store::{NodeId, Nodes};
use tokio::sync::oneshot;

use super::api::{self, CallResult, error};
use super::{Answer, View};
use crate::app::Server;
use crate::tools::{ShowArgs, plain_path};

const EVERY: Duration = Duration::from_secs(1);
const IN_A_MINUTE: usize = 20;
const NOTE: usize = 200;
const MARKS: usize = 20;
/// For the window to do it: a new view of a large scan takes a while.
const WAIT: Duration = Duration::from_secs(20);
const BUSY_NOW: &str = "NOT_NOW";

/// The tool `show`.
pub async fn show(server: &Arc<Server>, view: &Arc<View>, a: Value) -> CallResult {
    let a: ShowArgs = crate::tools::parse(a)?;
    view.not_again(&view.show, EVERY)?;
    {
        let mut lately = view.shows.lock();
        lately.retain(|t| t.elapsed() < Duration::from_secs(60));
        if lately.len() >= IN_A_MINUTE {
            return error("BUSY", format!("at most {IN_A_MINUTE} times a minute"));
        }
        lately.push(Instant::now());
    }
    let mut not_done = Vec::new();
    let note = visible(a.note.as_deref().unwrap_or("").trim());
    let note: String = note.chars().take(NOTE).collect();
    let back = a.back.unwrap_or(false);

    // which scan; and that it has a tab, or may have one
    let on_screen = server.plugin_host.context.lock().scan_id.clone();
    let scan_id = a
        .scan_id
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or(on_screen);
    let wants_scan = a.path.is_some() || a.highlight.is_some() || a.scan_id.is_some();
    let wants_view =
        a.visual.is_some() || a.depth.is_some() || a.colors.is_some() || a.filter.is_some();
    let scan = server.scans.lookup(&scan_id);
    if scan.is_none() && !back && (wants_scan || wants_view) {
        return error(
            "BAD_REQUEST",
            match a.scan_id {
                Some(_) => "no scan with this scan_id is open: list_scans has those that are",
                None => "there is no scan on the screen: give the scan_id of one (list_scans)",
            },
        );
    }
    let said = &server.plugin_host.said;
    let new = scan.as_ref().filter(|_| !back);
    let new = new.filter(|h| !server.views.has_views(&h.id));
    let new = new.map(|h| h.id.clone());
    if new.is_some() && !said.room(server, &view.plugin) {
        return error(
            "BUSY",
            "too many tabs of this plugin are open: the user has to close one first",
        );
    }

    let mut e = PluginShow {
        back,
        note,
        point_at: a
            .point_at
            .map(|p| p.as_str().to_owned())
            .unwrap_or_default(),
        visual: a.visual.map(|v| v.id().to_owned()),
        depth: a.depth.map(|d| d.clamp(1, 15)),
        colors: a.colors.map(|c| c.id().to_owned()),
        filter: a.filter.clone(),
        ..PluginShow::default()
    };
    if let Some(f) = &e.filter
        && f.chars().count() > 4096
    {
        return error("BAD_REQUEST", "the filter is too long");
    }
    if let Some(h) = scan.filter(|_| !back) {
        e.scan_id = h.id.clone();
        let marks = a.highlight.unwrap_or_default();
        if marks.len() > MARKS {
            not_done.push(
                json!({"what": "highlight", "why": format!("only the first {MARKS} are marked")}),
            );
        }
        let find = move || {
            let nodes = h.store.read();
            let at = |p: &String| nodes.find_shown(Path::new(&plain_path(p)));
            let path = a.path.as_ref().map(|p| (p.clone(), at(p)));
            let marks: Vec<(String, Option<NodeId>)> = marks
                .iter()
                .take(MARKS)
                .map(|p| (p.clone(), at(p)))
                .collect();
            let there: Vec<NodeId> = marks.iter().filter_map(|m| m.1).collect();
            (
                path.map(|(p, n)| (p, n.map(|n| (n, nodes.is_dir(n))))),
                around(&nodes, &there),
                marks,
                h.store.generation(),
            )
        };
        let (path, around, marks, generation) = crate::compute::blocking(find).await?;
        e.generation = generation;
        let missing = |p: &str| json!({"what": p, "why": "there is no such path in this scan"});
        match path {
            Some((_, Some((n, dir)))) => (e.node, e.zoom) = (Some(n), dir),
            Some((p, None)) => not_done.push(missing(&p)),
            // several things: from where all of them can be seen
            None if !marks.is_empty() => {
                (e.node, e.zoom) = (around, true);
            }
            None => {}
        }
        for (path, n) in marks {
            match n {
                Some(node) => e.marks.push(PluginMark { path, node }),
                None => not_done.push(missing(&path)),
            }
        }
    }

    let (tx, rx) = oneshot::channel();
    let request = {
        let mut answers = view.answers.lock();
        if !answers.is_empty() {
            return error(BUSY_NOW, "the user is being asked something");
        }
        let mut tabs = view.tabs.lock();
        tabs.clear(); // (one question at a time: an older one was never answered)
        let request = api::ask(server, view, PluginAskWhat::Show, |ev| ev.show = Some(e));
        tabs.extend(new.map(|id| (request, id)));
        answers.insert(request, tx);
        request
    };
    let done = tokio::time::timeout(WAIT, rx).await;
    view.answers.lock().remove(&request);
    let Ok(Ok(Answer::Shown(done))) = done else {
        return error("FAILED", "the window did not answer");
    };
    if !done.not_now.is_empty() {
        return error(BUSY_NOW, why_not(&done.not_now));
    }
    not_done.extend(
        done.not_done
            .iter()
            .map(|n| json!({"what": n.what, "why": why_not(&n.why)})),
    );
    let c = server.plugin_host.context.lock().clone();
    Ok(json!({
        "done": done.done,
        "not_done": not_done,
        "on_screen": {
            "scan_id": c.scan_id, "folder": c.folder, "selected": c.selected, "filter": c.filter,
            "visual": VISUALS.iter().find(|v| v.1 == done.visual).map(|v| v.0),
            "colors": COLORS.iter().find(|v| v.1 == done.colors).map(|v| v.0),
            "depth": done.depth,
        },
    }))
}

/// The window has answered: if it opened a tab, that is one of the plugin's, whether or not the
/// plugin still waits. (Only now: one that wasn't opened would stay in memory with nothing to close
/// it by.)
pub fn answered(server: &Server, view: &View, request: u64) {
    let tab = view.tabs.lock().remove(&request);
    if let Some(id) = tab.filter(|id| server.views.has_views(id)) {
        server.plugin_host.said.tab(&view.plugin, &id);
        view.toolbox.show(&id, true);
    }
}

/// What the tool calls a picture or its colours, and what the program does.
pub const VISUALS: [(&str, &str); 3] = [
    ("treemap", "treemap"),
    ("flame", "flame"),
    ("polar", "flame_polar"),
];
pub const COLORS: [(&str, &str); 4] = [
    ("type", "class"),
    ("age", "time"),
    ("branch", "branch"),
    ("flat", "flat"),
];

/// The window's reasons, for the plugin's author or a model.
fn why_not(why: &str) -> &'static str {
    match why {
        "theirs" => {
            "the user is using the window themselves: leave the picture to them until they come \
             back to the plugin and ask for something"
        }
        "background" => "the window is not in front",
        "asking" => "a dialog or a menu is open",
        "dragging" => "the user is moving or typing something",
        "hidden" => "the plugin's page is hidden",
        "small" => "too small to be seen as a block of its own from here: show its folder instead",
        "comparing" => "the user is comparing two scans in that tab",
        "ours" => "beside that part of the window only SpaceKnife's own words are shown",
        "nothing" => "nothing was changed by the plugin",
        "not_there" => "that part of the window is not on the screen now",
        _ => "it could not be done",
    }
}

/// The folder from where all of these can be seen: the deepest with all of them in it.
fn around(nodes: &Nodes, of: &[NodeId]) -> Option<NodeId> {
    let (first, rest) = of.split_first()?;
    nodes
        .ancestors(*first)
        .find(|a| rest.iter().all(|n| nodes.ancestors(*n).any(|x| x == *a)))
}
