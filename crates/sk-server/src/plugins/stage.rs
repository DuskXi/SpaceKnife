//! What a plugin puts into the Delete basket (docs/plugins.md, section 5.4). The user is asked
//! first, by the program, with what the program itself finds out about every item: a model may say
//! that `Documents` is a cache. Nothing the plugin says is in the question.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{Value, json};
use sk_core::insights::{Cleanup, Insight, InsightKind};
use sk_core::plugins::Installed;
use sk_core::plugins::manifest::{Permission, visible};
use sk_core::tr;
use sk_protocol::ops::{ItemClass, ItemFacts, ItemKnown};
use sk_protocol::plugins::{PluginAskWhat, PluginStageAsk, PluginStageItem};
use sk_protocol::scan::ScanSource;
use sk_store::{Kind, NodeId, Nodes};

use super::View;
use super::api::{CallResult, error};
use super::asking::{self, NO_FOR, Said};
use super::scans::within;
use crate::app::Server;
use crate::scans::ScanHandle;

/// Items in one question.
const MOST: usize = sk_core::ops::basket::PLUGIN_ITEMS;
/// The file classes with what people made themselves, and from what share of an item on it counts
/// as theirs.
const PERSONAL: [&str; 3] = ["doc", "image", "video"];
const PERSONAL_SHARE: f64 = 0.2;
/// To look at the items on the disk again before the user is asked: the scan can be an old one.
const LOOK_AGAIN: Duration = Duration::from_secs(6);

/// What the user didn't want in the basket a moment ago, by plugin.
#[derive(Default)]
pub struct Refused(Mutex<Vec<Unwanted>>);

struct Unwanted {
    plugin: String,
    path: PathBuf,
    at: Instant,
    times: u32,
}

impl Refused {
    /// The same again, or something that has it inside, that the user said no to twice. (Once may
    /// have been about another thing in the list: they take that out and try again.)
    fn has(&self, plugin: &str, path: &Path) -> bool {
        let mut no = self.0.lock();
        no.retain(|n| n.at.elapsed() < NO_FOR);
        no.iter()
            .any(|n| n.plugin == plugin && n.times > 1 && within(&n.path, path))
    }

    fn add(&self, plugin: &str, paths: impl Iterator<Item = PathBuf>) {
        let mut no = self.0.lock();
        for path in paths {
            let same = |n: &&mut Unwanted| {
                n.plugin == plugin && within(&n.path, &path) && within(&path, &n.path)
            };
            match no.iter_mut().find(same) {
                Some(n) => (n.at, n.times) = (Instant::now(), n.times + 1),
                None => no.push(Unwanted {
                    plugin: plugin.to_owned(),
                    path,
                    at: Instant::now(),
                    times: 1,
                }),
            }
        }
    }
}

fn known(i: Insight) -> Option<ItemKnown> {
    // an extension pack's words are somebody else's
    i.pack.is_empty().then(|| ItemKnown {
        title: i.title,
        reason: i.reason,
        keep: i.cleanup == Cleanup::Keep,
        // (what a build makes again has its own words when there is something else in it)
        care: matches!(i.cleanup, Cleanup::Tool | Cleanup::Review) && i.kind != InsightKind::Build,
        // (a rule for build output knows the folder's name; caches are full of pictures anyway)
        doubtful: i.kind == InsightKind::Build,
        inside: if i.inside {
            visible(&i.path)
        } else {
            String::new()
        },
    })
}

/// What SpaceKnife knows of an item of a scan.
pub fn facts(h: &ScanHandle, node: NodeId) -> ItemFacts {
    let mut known = sk_core::insights::match_node(&h.store.read(), node, None).and_then(known);
    let seen = h.progress();
    let as_of = seen.finished_at.or(seen.started_at);
    let as_of = as_of.map_or(0, |t| t.timestamp());
    let Ok(s) = crate::handlers::scan::summary_of(h, node, 1) else {
        if let Some(k) = &mut known {
            k.doubtful = false; // nobody looked into it
        }
        return ItemFacts {
            as_of,
            known,
            ..ItemFacts::default()
        };
    };
    let all: i64 = s.classes.iter().map(|c| c.bytes).sum();
    let files: i64 = s.classes.iter().map(|c| c.files).sum();
    let theirs = s
        .classes
        .iter()
        .filter(|c| PERSONAL.contains(&c.class_id.as_str()));
    let (bytes, count) = theirs.fold((0, 0), |a, c| (a.0 + c.bytes, a.1 + c.files));
    let share = |part: i64, of: i64| of > 0 && part as f64 >= PERSONAL_SHARE * of as f64;
    let personal = share(bytes, all) || share(count, files);
    if let Some(k) = &mut known {
        k.doubtful &= personal && k.inside.is_empty();
    }
    ItemFacts {
        files,
        latest_mtime: s.latest_mtime,
        as_of,
        personal,
        classes: s
            .classes
            .into_iter()
            .take(4)
            .map(|c| ItemClass {
                class_id: c.class_id,
                bytes: c.bytes,
                files: c.files,
            })
            .collect(),
        known,
    }
}

/// The same of these folders, as they are on the disk now, by path: of all of them, or of the
/// smaller ones when there is no time for all. (A file is what the scan says of it.)
fn facts_now(server: &Server, mut dirs: Vec<(String, i64)>) -> HashMap<String, (ItemFacts, i64)> {
    let until = Instant::now() + LOOK_AGAIN;
    let mut out = HashMap::new();
    let mut read = |of: &[String], most: Duration| {
        let Some(h) = server.scans.peek(of, most) else {
            return false;
        };
        let found: Vec<_> = {
            let nodes = h.store.read();
            let at = |p: &String| nodes.find_shown(Path::new(p));
            let all = of.iter().filter_map(|p| Some((p.clone(), at(p)?)));
            all.map(|(p, n)| (p, n, nodes.tot_alloc(n))).collect()
        };
        for (path, node, alloc) in found {
            let mut now = facts(&h, node);
            now.as_of = chrono::Utc::now().timestamp();
            out.insert(path, (now, alloc));
        }
        true
    };
    dirs.sort_by_key(|d| d.1);
    let all: Vec<String> = dirs.into_iter().map(|d| d.0).collect();
    if !all.is_empty() && !read(&all, LOOK_AGAIN / 2) {
        for one in &all {
            // (one that can't be read at all is no reason not to look at the others)
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            read(std::slice::from_ref(one), left);
        }
    }
    out
}

/// Of an item whose scan is not open any more, or that the user put there: only what the rules say.
pub fn known_at(path: &str, dir: bool, alloc: i64) -> Option<ItemKnown> {
    let kind = if dir { Kind::Dir } else { Kind::File };
    let mut known = sk_core::insights::match_path(path, kind, Some(alloc), None).and_then(known)?;
    known.doubtful = false; // nobody looked into it
    Some(known)
}

/// The first is what the user should see first.
fn worth_a_look(f: &ItemFacts) -> u8 {
    match &f.known {
        Some(k) if k.keep => 0,
        None if f.personal => 1,
        Some(k) if k.care => 2,
        Some(k) if k.doubtful => 3,
        None => 4,
        Some(_) => 5,
    }
}

/// What a call would put into the basket.
struct Look {
    ask: PluginStageAsk,
    /// as the plugin named them, and where they are
    fresh: Vec<(String, PathBuf)>,
    refused: Vec<Value>,
    missing: Vec<String>,
}

fn look(server: &Server, h: &ScanHandle, plugin: &str, paths: Vec<String>) -> Look {
    let hidden = crate::handlers::view::hidden_list(&server.settings);
    let nodes = h.store.read();
    let mut found: Vec<(String, NodeId)> = Vec::new();
    let mut missing = Vec::new();
    for p in paths {
        match nodes.find_shown(Path::new(&p)) {
            Some(n) if found.iter().any(|f| f.1 == n) => {}
            Some(n) => found.push((p, n)),
            None => missing.push(p),
        }
    }
    let ids: Vec<i64> = found.iter().map(|f| i64::from(f.1)).collect();
    let no = server.ops.basket.refuses(&nodes, &ids, plugin);
    let mut refused = Vec::new();
    let mut fresh = Vec::new();
    for ((path, n), no) in found.into_iter().zip(no) {
        let at = nodes.path(n);
        let no = no.or_else(|| {
            let lately = server.plugin_host.unwanted.has(plugin, &at);
            lately.then(|| tr!("用户刚才两次没有同意放它"))
        });
        match no {
            Some(reason) => refused.push(json!({"path": path, "reason": reason})),
            None => fresh.push((path, n, at)),
        }
    }
    // what is inside another of them goes with that one
    let inside = |n: NodeId| nodes.ancestors(n).any(|a| fresh.iter().any(|f| f.1 == a));
    let top: Vec<NodeId> = fresh.iter().map(|f| f.1).filter(|n| !inside(*n)).collect();
    let folder = common(&nodes, &top);
    let alloc_of = |n: NodeId| match nodes.is_dir(n) {
        true => nodes.tot_alloc(n),
        false => nodes.alloc(n),
    };
    let (path_of, sizes): (Vec<PathBuf>, Vec<(bool, i64)>) = top
        .iter()
        .map(|&n| (nodes.path(n), (nodes.is_dir(n), alloc_of(n))))
        .unzip();
    let around = folder.map(|f| (nodes.path(f), nodes.tot_alloc(f)));
    // where it is, and what the picture doesn't show of it: they aren't in the basket yet
    let hidden = sk_core::view::hidden_folders(&nodes, &hidden);
    let holds = |n: NodeId| {
        let inside = |x: &&NodeId| nodes.ancestors(**x).any(|a| a == n);
        hidden.iter().filter(inside).count() as i64
    };
    let places: Vec<_> = top
        .iter()
        .map(|&n| (h.place_of(&nodes, n, None), holds(n)))
        .collect();
    drop(nodes); // the summaries read it themselves
    let text = |p: &Path| p.to_string_lossy().into_owned();
    // (a name that is no text can't be asked for by it)
    let named = |(p, s): &(&PathBuf, &(bool, i64))| s.0 && p.to_str().is_some();
    let dirs = path_of.iter().zip(&sizes).filter(named);
    let mut now = facts_now(server, dirs.map(|(p, s)| (text(p), s.1)).collect());
    let mut items: Vec<PluginStageItem> = top
        .iter()
        .zip(path_of)
        .zip(sizes)
        .zip(places)
        .map(|(((&n, path), (dir, alloc)), (place, hidden))| {
            let now = now.remove(&text(&path));
            let (facts, alloc) = now.unwrap_or_else(|| (facts(h, n), alloc));
            server.ops.seen(&path, &facts);
            PluginStageItem {
                path: visible(&path.to_string_lossy()),
                dir,
                alloc,
                facts,
                place,
                hidden,
            }
        })
        .collect();
    // the order is not the plugin's: what the user has to look at is not in the middle of a long
    // list of things that are fine
    items.sort_by_key(|i| (worth_a_look(&i.facts), std::cmp::Reverse(i.alloc)));
    let there = server.ops.basket.of_plugin(plugin);
    Look {
        ask: PluginStageAsk {
            alloc: items.iter().map(|i| i.alloc).sum(),
            items,
            folder: around
                .as_ref()
                .map_or_else(String::new, |f| visible(&f.0.to_string_lossy())),
            folder_alloc: around.map_or(0, |f| f.1),
            there: there.0,
            there_alloc: there.1,
            quiet: server.plugin_host.lately.quiet(plugin),
        },
        fresh: fresh.into_iter().map(|(p, _, at)| (p, at)).collect(),
        refused,
        missing,
    }
}

/// The deepest folder with all of them inside, when they are several and it is not a whole scan or
/// drive: a folder taken apart is still that folder.
fn common(nodes: &Nodes, of: &[NodeId]) -> Option<NodeId> {
    let (first, rest) = of.split_first().filter(|(_, rest)| !rest.is_empty())?;
    nodes
        .ancestors(*first)
        .find(|a| rest.iter().all(|n| nodes.ancestors(*n).any(|x| x == *a)))
        .filter(|a| nodes.depth(*a) > 1)
}

/// The tool `stage_for_deletion`, for a plugin.
pub async fn stage(server: &Arc<Server>, view: &Arc<View>, p: &Installed, a: Value) -> CallResult {
    let (scan_id, paths) = crate::tools::stage_places(&a)?;
    if paths.len() > MOST {
        return error("BAD_REQUEST", format!("at most {MOST} items at once"));
    }
    // a snapshot says what was there once: the model would choose what the user gets to see
    if let Some(h) = server.scans.lookup(&scan_id)
        && h.source != ScanSource::Scan
    {
        return error(
            "BAD_REQUEST",
            "that is a snapshot of an earlier time: scan the folder now and use that scan",
        );
    }
    let run = |a: Value| view.toolbox.run("stage_for_deletion".into(), a);
    if !p.record.ask_basket {
        return Ok(run(a).await?);
    }
    let h = server.scans.get(&scan_id)?;
    let (s, id) = (server.clone(), view.plugin.clone());
    let l = crate::compute::compute(move || look(&s, &h, &id, paths)).await?;
    if l.fresh.is_empty() {
        let state = server.ops.state(server).await?;
        let state = serde_json::to_value(&state).unwrap_or_default();
        let mut out = json!({"added": 0, "merged": 0, "already_covered": 0, "replaced": 0, "refused": [], "basket": crate::tools::basket_json(&state, Some(&view.plugin))});
        finish(&mut out, l.refused, l.missing);
        return Ok(out);
    }
    let (ask, need) = (l.ask, Permission::BasketStage);
    if server.plugin_host.lately.shut(&view.plugin, need) {
        return asking::not_now("They can put these there themselves in the picture.");
    }
    let fill = |e: &mut sk_protocol::plugins::PluginAskEvent| e.stage = Some(ask);
    let said = asking::may(server, view, need, PluginAskWhat::Stage, fill, || None).await?;
    if matches!(said, Said::Yes { .. }) {
        let paths: Vec<&String> = l.fresh.iter().map(|f| &f.0).collect();
        let mut out = run(json!({"scan_id": scan_id, "paths": paths})).await?;
        finish(&mut out, l.refused, l.missing);
        return Ok(out);
    }
    if matches!(said, Said::No) {
        let all = l.fresh.into_iter().map(|f| f.1);
        server.plugin_host.unwanted.add(&view.plugin, all);
    }
    declined()
}

fn declined<T>() -> Result<T, super::api::CallError> {
    error(
        "DECLINED",
        "The user was asked and does not want these in the Delete basket. Nothing was put there. \
         Don't ask for it again unless they bring it up.",
    )
}

/// What wasn't even asked about, with why.
fn finish(out: &mut Value, refused: Vec<Value>, missing: Vec<String>) {
    let add = |out: &mut Value, key: &str, more: Vec<Value>| {
        if more.is_empty() {
            return;
        }
        match out[key].as_array_mut() {
            Some(all) => all.extend(more),
            None => out[key] = Value::Array(more),
        }
    };
    add(out, "refused", refused);
    add(
        out,
        "not_in_scan",
        missing.into_iter().map(Value::String).collect(),
    );
    out["note"] = json!(
        "Nothing was deleted. The user reviews the basket in SpaceKnife and deletes from there."
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a rule says to clean another way, or to look at first, is not among what can simply go.
    #[test]
    fn what_is_lost_when_it_is_deleted() {
        let at = |path: &str, dir| known_at(path, dir, 1 << 30);
        let safe = at("/home/lenny/work/node_modules", true).unwrap();
        assert!(!safe.care && !safe.keep);
        let git = at("/home/lenny/work/.git", true).unwrap();
        assert!(git.keep);
        let disk = at("/data/machines/one.vmdk", false).unwrap();
        assert!(disk.care && !disk.keep, "{disk:?}");
        // to look at first as well, but a build makes it again: forty of them hide no chat history
        let built = at("/home/lenny/work/game/target", true).unwrap();
        assert!(!built.care && !built.doubtful, "{built:?}");
        let fact = |known| ItemFacts {
            known,
            ..ItemFacts::default()
        };
        let personal = ItemFacts {
            personal: true,
            ..ItemFacts::default()
        };
        let order = [
            fact(Some(git)),
            personal,
            fact(Some(disk)),
            fact(None),
            fact(Some(safe)),
        ];
        assert!(order.is_sorted_by_key(worth_a_look), "{order:?}");
    }
}
