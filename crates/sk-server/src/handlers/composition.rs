//! tree.look, tree.purposes: what folders look like by what is in them (docs/composition.md).

use std::sync::Arc;

use sk_core::composition::{self as c, Groups, Look, Sure};
use sk_protocol::composition::{
    FolderLook, LookPart, LookReason, LookSure, PurposeGroup, PurposePlace, SortedBy,
    TreeLookResult, TreePurposesResult,
};
use sk_protocol::methods::{TreeLook, TreePurposes};
use sk_store::{NodeId, Nodes};

use crate::compute::Latest;
use crate::rpc::{Router, RpcError, RpcResult};
use crate::topics::TopicRegistry;

fn sure(s: Sure) -> LookSure {
    match s {
        Sure::High => LookSure::High,
        Sure::Medium => LookSure::Medium,
    }
}

/// A look as the protocol has it, its texts in the interface language.
fn folder_look(l: &Look) -> FolderLook {
    FolderLook {
        kind: l.kind.as_str().into(),
        name: l.title(),
        sure: l.sure.map(sure),
        also: l.also.map(|k| k.as_str().into()),
        count: i64::from(l.count),
        line: l.line(),
        why: l
            .why
            .iter()
            .map(|r| LookReason {
                why: r.why.as_str().into(),
                material: r.material.map(|m| m.as_str().into()),
                value: r.value,
                text: r.text(),
            })
            .collect(),
        parts: l
            .parts
            .iter()
            .map(|p| LookPart {
                material: p.material.as_str().into(),
                name: match p.material {
                    c::Material::Unknown if !l.untold.is_empty() => {
                        format!("{} ({})", p.material.label(), l.untold.join(" "))
                    }
                    m => m.label().into(),
                },
                files: i64::from(p.files),
                bytes: p.bytes,
                share: p.share,
                detail: p.detail.map(u32::from),
            })
            .collect(),
        files: i64::from(l.files),
        bytes: l.bytes,
        class_version: l.tree,
    }
}

fn purposes(nodes: &Nodes, generation: u64, g: Groups) -> TreePurposesResult {
    let whole = g.weight.max(1) as f64;
    TreePurposesResult {
        groups: g
            .list
            .into_iter()
            .map(|x| PurposeGroup {
                purpose: x.purpose.as_str().into(),
                name: x.purpose.label().into(),
                files: i64::from(x.files),
                bytes: x.bytes,
                share: x.weight as f64 / whole,
                places: x
                    .places
                    .iter()
                    .map(|p| PurposePlace {
                        node: p.node,
                        path: nodes.path_printable(p.node),
                        by: match p.by {
                            c::By::Rule => SortedBy::Rule,
                            c::By::Place => SortedBy::Place,
                            c::By::Look => SortedBy::Contents,
                            c::By::Files => SortedBy::Files,
                        },
                        kind: p.kind.map(|k| k.as_str().into()),
                        name: p.rule.clone().or_else(|| p.kind.map(|k| k.label().into())),
                        sure: p.sure.map(sure),
                        partly: p.partly,
                        files: i64::from(p.files),
                        bytes: p.bytes,
                    })
                    .collect(),
                more: i64::from(x.more),
                more_bytes: x.more_bytes,
                detail: x.detail.map(u32::from),
            })
            .collect(),
        files: i64::from(g.files),
        bytes: g.bytes,
        generation,
        class_version: g.tree,
    }
}

pub fn failed(e: sk_store::StoreError) -> RpcError {
    RpcError::internal(format!("the scan could not be read: {e}"))
}

/// Whether a rule of SpaceKnife's or the user's names the folder.
fn known(nodes: &Nodes, node: NodeId) -> bool {
    node != 0 && sk_core::insights::match_node(nodes, node, None).is_some_and(|i| i.pack.is_empty())
}

pub fn install(r: &mut Router, _t: &mut TopicRegistry) {
    // the card under the pointer asks for one folder after another: only the last one counts
    let latest = Arc::new(Latest::<String>::new());
    let sorted = latest.clone();
    r.add::<TreeLook, _, _>(move |call, p| {
        let latest = latest.clone();
        async move {
            let h = call.server.scans.get(&p.scan_id)?;
            h.check_node(p.node)?;
            let key = format!("tree.look:{}", call.session.id);
            latest
                .run(key, move || -> RpcResult<TreeLookResult> {
                    let look = h.look(p.node).map_err(failed)?;
                    let nodes = h.store.read();
                    Ok(TreeLookResult {
                        look: folder_look(&look),
                        known: known(&nodes, p.node),
                    })
                })
                .await?
        }
    });
    r.add::<TreePurposes, _, _>(move |call, p| {
        let latest = sorted.clone();
        async move {
            let h = call.server.scans.get(&p.scan_id)?;
            h.check_node(p.node)?;
            let key = format!("tree.purposes:{}", call.session.id);
            latest
                .run(key, move || -> RpcResult<TreePurposesResult> {
                    let nodes = h.store.read();
                    let classes = h.ctx.basis.classes(&nodes);
                    let g = c::groups_in(&nodes, p.node, p.places as usize, &classes);
                    let g = g.map_err(failed)?;
                    Ok(purposes(&nodes, h.store.generation(), g))
                })
                .await?
        }
    });
}
