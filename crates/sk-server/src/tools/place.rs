//! What the tools say of an item that is not only on this computer (docs/places.md): facts, and
//! what follows from them when it is deleted. Never advice against it: the user decides.

use serde_json::{Map, Value, json};
use sk_protocol::place::{NodePlace, NotEntered, PlaceKind, SyncRelation};

/// A drive that is not this computer's, in words: "on \\nas\media, a server in the local network
/// (SMB)". None for this computer's own.
fn drive_text(kind: PlaceKind, service: &str, server: &str) -> Option<String> {
    let by = |s: &str| {
        if s.is_empty() {
            String::new()
        } else {
            format!(" ({s})")
        }
    };
    let on = if server.is_empty() { "on " } else { "on {}, " };
    let on = on.replace("{}", server);
    Some(match kind {
        PlaceKind::Local => return None,
        PlaceKind::Lan => format!("{on}a server in the local network{}", by(service)),
        PlaceKind::Network => format!("{on}a network drive{}", by(service)),
        PlaceKind::Cloud if service.is_empty() => format!("{on}a cloud drive"),
        PlaceKind::Cloud => format!("{on}a cloud drive of {service}"),
        PlaceKind::Host => {
            format!("{on}a folder shared by the computer this virtual machine runs on")
        }
        PlaceKind::Other => {
            format!("{on}a drive some program provides; where its data is isn't known")
        }
    })
}

fn list(names: &[&str]) -> String {
    match names {
        [] => String::new(),
        [one] => (*one).to_owned(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}

fn named(service: &str) -> &str {
    if service.is_empty() {
        "a cloud service"
    } else {
        service
    }
}

/// What deleting an item means beyond this computer's disk, one sentence each; empty when nothing.
pub fn if_deleted(p: &NodePlace) -> Vec<String> {
    let mut out = Vec::new();
    let of = |contains: bool| -> Vec<&str> {
        p.synced
            .iter()
            .filter(|s| (s.relation == SyncRelation::Contains) == contains)
            .map(|s| named(&s.service))
            .collect()
    };
    let (by, holds) = (of(false), of(true));
    if !by.is_empty() {
        out.push(format!(
            "{} keeps it in sync: deleting it here also deletes it online and on the user's other \
             devices.",
            list(&by)
        ));
        if p.synced
            .iter()
            .any(|s| s.free_up && s.service == "OneDrive")
        {
            out.push(
                "To free only the space on this computer, OneDrive's \"Free up space\" keeps the \
                 files online."
                    .to_owned(),
            );
        }
    }
    if !holds.is_empty() {
        out.push(format!(
            "The whole folder {} keeps in sync is in it: deleting that may also delete the files \
             online and on the user's other devices.",
            list(&holds)
        ));
    }
    match p.drive {
        PlaceKind::Local | PlaceKind::Other => {}
        PlaceKind::Cloud => {
            out.push("It is on a cloud drive: deleting it deletes it in the cloud.".to_owned());
        }
        _ => out.push(format!(
            "It is {}: deleting it deletes it there, not on this computer.",
            drive_text(p.drive, "", &p.server).unwrap_or_default()
        )),
    }
    let online = p.online_files.unwrap_or(0);
    if online > 0 {
        out.push(format!(
            "{online} of its files are only online: deleting them frees no space on this computer."
        ));
    }
    out
}

/// The facts as the tools answer them; None when the item is an ordinary one of this computer.
pub fn place_json(p: &NodePlace) -> Option<Value> {
    if p.is_plain() {
        return None;
    }
    let mut out = Map::new();
    if let Some(text) = drive_text(p.drive, &p.service, &p.server) {
        out.insert("drive".into(), json!(p.drive));
        out.insert("drive_is".into(), json!(text));
    }
    let of = |contains: bool| -> Vec<&str> {
        p.synced
            .iter()
            .filter(|s| (s.relation == SyncRelation::Contains) == contains)
            .map(|s| named(&s.service))
            .collect()
    };
    let (by, holds) = (of(false), of(true));
    if !by.is_empty() {
        out.insert("synced_by".into(), json!(by));
    }
    if !holds.is_empty() {
        out.insert("holds_synced_folder_of".into(), json!(holds));
    }
    if let Some(n) = p.online_files.filter(|n| *n > 0) {
        let bytes = p.online_bytes.unwrap_or(0);
        out.insert(
            "only_online".into(),
            json!({"files": n, "bytes": bytes, "bytes_text": super::size_text(bytes)}),
        );
    }
    if let Some(why) = p.not_entered {
        let why = match why {
            NotEntered::Mount => "another drive is mounted here: the scan did not go in",
            NotEntered::Online => {
                "the folder is only online: the scan did not go in, listing it would download it"
            }
        };
        out.insert("not_scanned".into(), json!(why));
    }
    let after = if_deleted(p);
    if !after.is_empty() {
        out.insert("if_deleted".into(), json!(after.join(" ")));
    }
    Some(Value::Object(out))
}

/// Adds the facts of a protocol answer's `place` to a tool's, as `location`; nothing for an
/// ordinary item.
pub fn add(out: &mut Value, place: &Value) {
    let facts = serde_json::from_value::<NodePlace>(place.clone()).ok();
    if let Some(v) = facts.as_ref().and_then(place_json) {
        out["location"] = v;
    }
}

/// A volume that is not this computer's, in words; null for this computer's own.
pub fn volume_json(volume: &Value) -> Value {
    let s = |k: &str| volume[k].as_str().unwrap_or_default();
    PlaceKind::from_str(s("place"))
        .and_then(|kind| drive_text(kind, s("service"), s("remote_path")))
        .map_or(Value::Null, |t| json!(t))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sk_protocol::place::SyncedBy;

    fn synced(service: &str, relation: SyncRelation, free_up: bool) -> SyncedBy {
        SyncedBy {
            service: service.into(),
            relation,
            free_up,
        }
    }

    #[test]
    fn an_ordinary_item_says_nothing() {
        assert_eq!(place_json(&NodePlace::default()), None);
        let counted = NodePlace {
            online_files: Some(0),
            online_bytes: Some(0),
            ..NodePlace::default()
        };
        assert_eq!(place_json(&counted), None);
        let mut out = json!({"path": "x"});
        add(&mut out, &Value::Null);
        assert_eq!(out, json!({"path": "x"}));
    }

    #[test]
    fn what_deleting_a_synced_item_does() {
        let p = NodePlace {
            synced: vec![synced("OneDrive", SyncRelation::Inside, true)],
            online_files: Some(3),
            online_bytes: Some(5 << 20),
            ..NodePlace::default()
        };
        let v = place_json(&p).unwrap();
        assert_eq!(v["synced_by"], json!(["OneDrive"]));
        assert_eq!(v["only_online"]["files"], 3);
        let text = v["if_deleted"].as_str().unwrap();
        assert!(text.contains("OneDrive keeps it in sync") && text.contains("other devices"));
        assert!(text.contains("Free up space") && text.contains("frees no space"));
        assert!(v.get("drive").is_none());
        // a service whose own command isn't known: only the first half
        let p = NodePlace {
            synced: vec![synced("Dropbox", SyncRelation::Root, false)],
            ..NodePlace::default()
        };
        assert!(!if_deleted(&p).join(" ").contains("Free up"));
        // a folder that holds one: no certainty claimed
        let p = NodePlace {
            synced: vec![synced("", SyncRelation::Contains, false)],
            ..NodePlace::default()
        };
        let text = if_deleted(&p).join(" ");
        assert!(text.contains("a cloud service") && text.contains("may also"));
    }

    #[test]
    fn drives_that_are_not_this_computers() {
        let v = json!({"place": "lan", "service": "SMB", "remote_path": r"\\nas\media"});
        assert_eq!(
            volume_json(&v),
            json!(r"on \\nas\media, a server in the local network (SMB)")
        );
        assert_eq!(
            volume_json(&json!({"place": "local", "service": ""})),
            Value::Null
        );
        assert_eq!(volume_json(&json!({})), Value::Null);
        let p = NodePlace {
            drive: PlaceKind::Lan,
            service: "SMB".into(),
            server: r"\\nas\media".into(),
            ..NodePlace::default()
        };
        assert!(if_deleted(&p)[0].contains(r"\\nas\media"));
        // a drive nobody knows the place of: no claim about what deleting does
        let p = NodePlace {
            drive: PlaceKind::Other,
            ..NodePlace::default()
        };
        assert!(if_deleted(&p).is_empty() && place_json(&p).is_some());
    }
}
