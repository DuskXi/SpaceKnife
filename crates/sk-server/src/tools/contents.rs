//! What the tools say a folder looks like by what is in it (docs/composition.md). Only words of a
//! fixed set and numbers: nothing of a file's name can get to an assistant this way. It is never a
//! reason to delete something, and has no part in which folders are cleanup candidates.

use serde_json::{Value, json};
use sk_core::composition::{Group, Groups, Look, Place};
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

fn folder(path: String, p: &Place) -> Value {
    let mut v = json!({"path": path, "size_on_disk": p.bytes, "size_on_disk_text": size_text(p.bytes),
                       "files": p.files, "by": p.by.as_str()});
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
}

/// A folder's space by what it is for.
pub fn purposes(nodes: &Nodes, g: &Groups) -> Vec<Value> {
    let whole = g.weight.max(1) as f64;
    let one = |x: &Group| {
        let places = x.places.iter();
        let places: Vec<Value> = places
            .map(|p| folder(nodes.path_printable(p.node), p))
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

#[cfg(test)]
mod tests {
    use super::super::answers::{Contents, LooksLike, PurposeFolder};
    use super::*;
    use sk_core::composition::{By, Kind, Material, Part, Reason, Sure, Why};

    fn reads<T: serde::de::DeserializeOwned>(v: &Value, all: &[&str]) {
        assert!(all.iter().all(|k| !v[k].is_null()), "{all:?}: {v}");
        serde_json::from_value::<T>(v.clone()).unwrap_or_else(|e| panic!("{e}: {v}"));
    }

    /// What most answers leave out has a type as well (answers.rs): no other test comes by it.
    #[test]
    fn what_is_rarely_said_is_typed_too() {
        let part = Part {
            material: Material::ALL[0],
            files: 3,
            bytes: 5,
            share: 0.5,
            detail: None,
        };
        let reason = |material| Reason {
            why: Why::Share,
            material,
            value: 50,
        };
        let look = Look {
            kind: Kind::SourceProject,
            sure: Some(Sure::Medium),
            also: Some(Kind::Dataset),
            count: 2,
            why: vec![reason(Some(Material::ALL[0])), reason(None)],
            parts: vec![part],
            bytes: 10,
            files: 6,
            untold: Vec::new(),
            tree: 0,
        };
        let some = ["sure", "how_many", "also_like"];
        reads::<Contents>(&full(&look), &some);
        reads::<LooksLike>(&short(&look), &some);
        for by in [By::Rule, By::Place, By::Look, By::Files] {
            let p = Place {
                node: 0,
                by,
                kind: Some(Kind::Dataset),
                sure: Some(Sure::High),
                rule: None,
                partly: true,
                bytes: 5,
                weight: 5,
                files: 3,
            };
            reads::<PurposeFolder>(
                &folder("C:\\a".into(), &p),
                &["looks_like", "sure", "only_some_of_it"],
            );
        }
    }
}
