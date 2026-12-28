//! What the tools say a folder looks like by what is in it (docs/composition.md). Only words of a
//! fixed set and numbers: nothing of a file's name can get to an assistant this way. It is never a
//! reason to delete something, and has no part in which folders are cleanup candidates.

use serde_json::{Value, json};
use sk_core::composition::{Group, Groups, Look};
use sk_store::Nodes;

use super::size_text;

fn percent(share: f64) -> f64 {
    (share * 1000.0).round() / 10.0
}

fn head(l: &Look) -> Value {
    let mut v = json!({"looks_like": l.kind.as_str()});
    if let Some(s) = l.sure {
        v["sure"] = json!(s.as_str());
    }
    if l.count > 1 {
        v["how_many"] = json!(l.count);
    }
    if let Some(k) = l.also {
        v["also_like"] = json!(k.as_str());
    }
    v
}

/// All that is known, for one folder.
pub fn full(l: &Look) -> Value {
    let mut v = head(l);
    v["seen_by"] = l
        .why
        .iter()
        .map(|r| {
            let mut w = json!({"sign": r.why.as_str(), "value": r.value});
            if let Some(m) = r.material {
                w["of"] = json!(m.as_str());
            }
            w
        })
        .collect();
    v["made_of"] = l
        .parts
        .iter()
        .map(|p| {
            json!({"kind": p.material.as_str(), "percent": percent(p.share), "files": p.files,
                   "size_on_disk": p.bytes})
        })
        .collect();
    v["text"] = json!(l.line());
    v
}

/// The most of it, for one row of many.
pub fn short(l: &Look) -> Value {
    let mut v = head(l);
    let most: serde_json::Map<String, Value> = l
        .parts
        .iter()
        .take(3)
        .map(|p| (p.material.as_str().to_owned(), json!(percent(p.share))))
        .collect();
    if !most.is_empty() {
        v["percent"] = Value::Object(most);
    }
    v
}

/// A folder's space by what it is for.
pub fn purposes(nodes: &Nodes, g: &Groups) -> Vec<Value> {
    let whole = g.weight.max(1) as f64;
    let one = |x: &Group| {
        let places: Vec<Value> = x
            .places
            .iter()
            .map(|p| {
                let mut v = json!({"path": nodes.path_printable(p.node), "size_on_disk": p.bytes,
                                   "size_on_disk_text": size_text(p.bytes), "files": p.files,
                                   "by": p.by.as_str()});
                if let Some(k) = p.kind {
                    v["looks_like"] = json!(k.as_str());
                }
                if let Some(s) = p.sure {
                    v["sure"] = json!(s.as_str());
                }
                if p.partly {
                    v["only_some_of_it"] = json!(true);
                }
                v
            })
            .collect();
        let mut v = json!({"purpose": x.purpose.as_str(), "size_on_disk": x.bytes,
                           "size_on_disk_text": size_text(x.bytes),
                           "percent": percent(x.weight as f64 / whole), "files": x.files,
                           "folders": places});
        if x.more > 0 {
            v["more_folders"] = json!(x.more);
            v["more_size_on_disk"] = json!(x.more_bytes);
        }
        v
    };
    g.list.iter().map(one).collect()
}
