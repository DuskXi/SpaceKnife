//! What the user points a plugin to in the window (docs/plugins.md, section 5.5). Which things it is
//! their hand decides, in the window; what is said of them the program looks up here. A plugin can
//! neither ask for it nor point by itself, and it is told nothing that `scan.read` would not give.

use std::sync::Arc;

use serde_json::{Value, json};
use sk_core::layout::rows::kind;
use sk_core::plugins::manifest::Permission;
use sk_core::summary::summarize_node;
use sk_core::tr;
use sk_protocol::plugins::{PluginQuoteFrom, PluginQuoteParams, PluginQuoted};
use sk_protocol::scan::ScanSource;
use sk_store::Nodes;

use super::api::{self, Home};
use crate::app::Server;
use crate::ops_service::stale_nodes;
use crate::rpc::{RpcError, RpcResult};
use crate::scans::ScanHandle;
use crate::session::Session;

/// At once; of more, the largest.
const ITEMS: usize = 50;
/// Bytes of a message.
const MOST: usize = 256 << 10;

/// A block of the picture, or an item that isn't drawn.
enum What {
    Node(u32),
    /// many small ones in one block: the folder they are in, how many, how large
    Rest(u32, u32),
    /// what is of one class in a folder
    Class(u32),
}

/// Whether there is such a class, group or kind.
fn is_class(scan: &ScanHandle, nodes: &Nodes, id: &str) -> bool {
    let tree = scan.ctx.basis.classes(nodes).kinds.tree.clone();
    scan.ctx.basis.class_ids().iter().any(|c| **c == *id) || tree.details_of(id).contains(&true)
}

/// How many files of a class, a group or a kind there are below `node`, and how large.
fn class_in(scan: &ScanHandle, nodes: &Nodes, node: u32, id: &str) -> Option<(i64, i64)> {
    let walk = summarize_node(&scan.ctx.basis, nodes, node, 0);
    let sum = walk.summary()?;
    let classes = scan.ctx.basis.classes(nodes);
    if let Some(i) = scan.ctx.basis.class_ids().iter().position(|c| **c == *id) {
        return Some((*sum.class_files.get(i)?, *sum.class_bytes.get(i)?));
    }
    let of = classes.kinds.tree.details_of(id);
    let of = of.iter().zip(&sum.details).filter(|(of, _)| **of);
    Some(of.fold((0, 0), |a, (_, d)| (a.0 + d.0, a.1 + d.1)))
}

pub async fn quote(
    server: &Arc<Server>,
    session: &Arc<Session>,
    p: PluginQuoteParams,
) -> RpcResult<PluginQuoted> {
    let gone = || RpcError::invalid_params(tr!("插件没有开着，或者不收引用"));
    let view = server.plugin_host.get(&p.view).ok_or_else(gone)?;
    let plugin = api::plugin_of(server, &view).map_err(|_| gone())?;
    let takes = view.manifest.page.as_ref().is_some_and(|x| x.quotes);
    if !takes || !api::allows(&plugin, Permission::ScanRead) {
        return Err(gone());
    }
    let host = server.views.get(session, &p.view_id)?;
    let Some(scan) = server.scans.lookup(&host.scan_id) else {
        return Err(RpcError::invalid_params(tr!("对比里的东西还不能引用")));
    };
    let made = crate::compute::blocking(move || {
        // the picture first, and let go of it: as the palette's lookup
        let mut found: Vec<(i64, What)> = Vec::new();
        let mut out = json!({"scan_id": scan.id, "from": p.from.as_str()});
        {
            let v = host.view.lock();
            let frame = v.last.as_ref().filter(|f| f.generation == p.generation);
            let frame = frame.ok_or_else(stale_nodes)?;
            let draw = &frame.draw;
            if v.filter.active() {
                out["filter"] = json!(v.filter.text);
                out["filter_syntax"] = json!(v.filter.syntax.as_str());
            }
            match p.from {
                PluginQuoteFrom::Items => {
                    for key in &p.keys {
                        let row = draw.row(*key);
                        match row.map(|r| (r, draw.kind[r])) {
                            Some((r, kind::SMALL | kind::MORE)) => {
                                let folder = draw.node[r].max(0) as u32;
                                found.push((draw.size[r], What::Rest(folder, draw.count[r])));
                            }
                            Some((_, kind::FREE | kind::UNKNOWN)) => (), // (no items)
                            // (a row of a list need not be drawn)
                            _ if key >> 30 == 0 => found.push((0, What::Node(*key))),
                            _ => return Err(stale_nodes()),
                        }
                    }
                }
                PluginQuoteFrom::View => {
                    found.push((0, What::Node(v.zoom.node)));
                    out["view"] = json!({
                        "visual": v.visual, "levels": v.detail, "color_mode": v.color_mode().as_str(),
                    });
                }
                PluginQuoteFrom::Class => {
                    out["class"] = json!(p.which);
                    found.push((0, What::Class(v.zoom.node)));
                }
                PluginQuoteFrom::Special => {
                    let of = if p.which == "free" {
                        kind::FREE
                    } else {
                        kind::UNKNOWN
                    };
                    let rows = draw.kind.iter().zip(&draw.size);
                    let size: i64 = rows.filter(|(k, _)| **k == of).map(|(_, s)| *s).sum();
                    out["special"] = json!({"name": p.which, "size_on_disk": size});
                    found.push((0, What::Node(v.zoom.node)));
                }
            }
        }
        let nodes = scan.store.read();
        if scan.store.generation() != p.generation {
            return Err(stale_nodes());
        }
        if scan.source == ScanSource::Snapshot
            && let Some(at) = scan.saved.as_ref().and_then(|s| s.finished_at)
        {
            out["snapshot_of"] = json!(at);
        }
        if p.from == PluginQuoteFrom::Class && !is_class(&scan, &nodes, &p.which) {
            return Err(RpcError::invalid_params(tr!(
                "没有「{id}」这个类别",
                id = p.which
            )));
        }
        let real = |n: u32| n > 0 && (n as usize) < nodes.len();
        // (all that is in several roots together has no path)
        found.retain(
            |(_, w)| matches!(w, What::Node(n) | What::Rest(n, _) | What::Class(n) if real(*n)),
        );
        for (size, w) in &mut found {
            if let What::Node(n) = w {
                *size = nodes.effective_size(*n).1;
            }
        }
        found.sort_by_key(|f| std::cmp::Reverse(f.0));
        let total = found.len();
        found.truncate(ITEMS);
        let classes = scan.ctx.basis.classes(&nodes);
        let ids = scan.ctx.basis.class_ids();
        let items: Vec<Value> = found
            .into_iter()
            .map(|(size, w)| match w {
                What::Node(n) => crate::tools::item_json(&scan, &nodes, n, &classes, &ids),
                What::Rest(folder, count) => json!({
                    "kind": "rest", "in": nodes.path_printable(folder),
                    "size_on_disk": size, "count": count,
                }),
                What::Class(folder) => {
                    let (files, size) = class_in(&scan, &nodes, folder, &p.which).unwrap_or((0, 0));
                    json!({
                        "kind": "class", "class": p.which, "in": nodes.path_printable(folder),
                        "size_on_disk": size, "files": files,
                    })
                }
            })
            .collect();
        Ok((out, items, total))
    });
    let (mut out, mut items, total) = made.await??;

    let home = Home::of(&plugin);
    let mut room = MOST - 4096;
    let fits = |i: &&Value| {
        let size = i.to_string().len() + 1;
        let fits = size <= room;
        room = room.saturating_sub(size);
        fits
    };
    let given = items.iter().take_while(fits).count();
    items.truncate(given);
    out["items"] = json!(items);
    out["total"] = json!(total);
    home.hide(&mut out);
    if !view.send(&json!({"event": "quote", "data": out})) {
        return Err(gone());
    }
    Ok(PluginQuoted {
        given: given as u32,
        total: total as u32,
    })
}
