//! What the user points a plugin to in the window (docs/plugins.md, section 5.5). Which things it is
//! their hand decides, in the window; what is said of them the program looks up here. A plugin can
//! neither ask for it nor point by itself, and it is told nothing that `scan.read` would not give.

use std::sync::Arc;

use serde_json::{Value, json};
use sk_core::layout::rows::kind;
use sk_core::plugins::manifest::Permission;
use sk_core::tr;
use sk_protocol::plugins::{PluginQuoteFrom, PluginQuoteParams, PluginQuoted};
use sk_protocol::scan::ScanSource;

use super::api::{self, Home};
use crate::app::Server;
use crate::ops_service::stale_nodes;
use crate::rpc::{RpcError, RpcResult};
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
    let v = view.clone();
    let (from, which) = (p.from, p.which.clone());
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
                    found.push((0, What::Node(v.zoom.node)));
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
        let real = |n: u32| n > 0 && (n as usize) < nodes.len();
        // (all that is in several roots together has no path)
        found.retain(|(_, w)| matches!(w, What::Node(n) | What::Rest(n, _) if real(*n)));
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
            })
            .collect();
        Ok((out, items, total))
    });
    let (mut out, mut items, total) = made.await??;

    let home = Home::of(&plugin);
    if from == PluginQuoteFrom::Class {
        // how much of it there is in that folder, as `describe` says it
        let folder = items.first().map(|i| i["path"].clone()).unwrap_or_default();
        let args = json!({"scan_id": out["scan_id"], "path": folder});
        let all = v.toolbox.run("describe".into(), args).await;
        let all = all.map_err(|e| RpcError::invalid_params(e.message))?;
        let of = all["by_class"].as_array().into_iter().flatten();
        let of = of.into_iter().find(|c| c["class"] == which.as_str());
        items = of.map(|c| json!({"kind": "class", "class": which, "in": folder, "size_on_disk": c["size_on_disk"], "files": c["files"]})).into_iter().collect();
    }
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
