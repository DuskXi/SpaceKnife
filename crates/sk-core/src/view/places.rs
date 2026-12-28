//! What a scan shows apart from a cloud service or another drive (docs/places.md): the folders a
//! service keeps in sync, files whose contents are only online, mount points the scan did not
//! enter. As marks for the blocks of a frame ([`Known::marks`]) and as facts about one item
//! ([`facts`]: the hover card, the details panel, the delete basket, the assistants' tools).

use std::path::Path;
use std::sync::Arc;

use parking_lot::Mutex;
use sk_protocol::place::{NodePlace, NotEntered, PlaceKind};
use sk_store::{Flags, Kind, NodeId, Nodes};

use super::state::flag;
use crate::cloud::{self, SyncFolders};
use crate::volume::{self, MountPlace, VolumeInfo};

/// The nodes of one store that are such folders, for one state of the store and of the computer.
pub struct Known {
    version: u64,
    folders: Arc<SyncFolders>,
    mounts: Arc<Vec<MountPlace>>,
    /// sorted
    synced: Vec<NodeId>,
    /// where a drive that is not this computer's is mounted; sorted
    away: Vec<NodeId>,
}

/// [`Known`] of a store, shared by its views.
#[derive(Default)]
pub struct PlaceCache {
    known: Mutex<Option<Arc<Known>>>,
}

impl PlaceCache {
    pub fn new() -> PlaceCache {
        PlaceCache::default()
    }

    pub fn known(&self, nodes: &Nodes) -> Arc<Known> {
        let folders = cloud::sync_folders();
        let mounts = volume::mount_places();
        let mut kept = self.known.lock();
        if let Some(k) = &*kept
            && k.version == nodes.version()
            && Arc::ptr_eq(&k.folders, &folders)
            && Arc::ptr_eq(&k.mounts, &mounts)
        {
            return k.clone();
        }
        let mut away: Vec<NodeId> = mounts
            .iter()
            .filter(|m| m.place.kind.away())
            .filter_map(|m| nodes.find_shown(Path::new(&m.mount_point)))
            .filter(|&id| id != 0 && nodes.parent(id) > 0) // a scan's root says it by its volume
            .collect();
        away.sort_unstable();
        away.dedup();
        let known = Arc::new(Known {
            version: nodes.version(),
            synced: folders.nodes(nodes),
            away,
            folders,
            mounts,
        });
        *kept = Some(known.clone());
        known
    }
}

impl Known {
    /// The [`flag`] bits of a node's block.
    pub fn marks(&self, nodes: &Nodes, id: NodeId) -> u16 {
        if id == 0 || id as usize >= nodes.len() {
            return 0;
        }
        let mut out = 0;
        let flags = nodes.flags(id);
        if nodes.kind(id) != Kind::Dir {
            if !flags.intersects(Flags::CLOUD) {
                return 0;
            }
            // part of it downloaded (an MFT scan sees how much): solid, but from the cloud
            return if nodes.alloc(id) > 0 {
                flag::ONLINE | flag::SYNCED
            } else {
                flag::ONLINE
            };
        }
        if self.synced.binary_search(&id).is_ok() || mac_folder(nodes, id) {
            out |= flag::SYNCED;
        }
        if self.away.binary_search(&id).is_ok() {
            out |= flag::AWAY;
        }
        match not_entered(nodes, id) {
            Some(NotEntered::Mount) => out |= flag::NOT_ENTERED,
            Some(NotEntered::Online) => out |= flag::ONLINE,
            None => {}
        }
        out
    }
}

/// A node's path; one of a snapshot from Linux or a Mac with `/` all through, on Windows too.
fn path_of(nodes: &Nodes, id: NodeId) -> String {
    let path = nodes.path_lossy(id);
    if cfg!(windows) && path.starts_with('/') {
        path.replace('\\', "/")
    } else {
        path
    }
}

/// A cloud service's own folder on a Mac, by its path (`~/Library/Mobile Documents`,
/// `~/Library/CloudStorage/<service>-…`): also in a snapshot from another computer.
fn mac_folder(nodes: &Nodes, id: NodeId) -> bool {
    let up = nodes.parent(id);
    let candidate = nodes.name_bytes(id) == b"Mobile Documents"
        || (up > 0 && nodes.name_bytes(up as NodeId) == b"CloudStorage");
    candidate && {
        let path = path_of(nodes, id);
        cloud::mac_sync_folder(&path).is_some_and(|(_, at)| at == path.len())
    }
}

/// Why the scan did not go into a folder, when it was for a drive mounted there or because its
/// contents are only online.
fn not_entered(nodes: &Nodes, id: NodeId) -> Option<NotEntered> {
    let flags = nodes.flags(id);
    if nodes.kind(id) != Kind::Dir || nodes.child_count(id) > 0 {
        return None;
    }
    if flags.intersects(Flags::MOUNT) {
        return Some(NotEntered::Mount);
    }
    flags.intersects(Flags::CLOUD).then_some(NotEntered::Online)
}

/// What is known of an item by its path and the drive it is on. `online`: its files whose contents
/// are only online, and their bytes that are not here (None: not counted).
pub fn facts_of_path(
    path: &str,
    volume: Option<&VolumeInfo>,
    online: Option<(i64, i64)>,
) -> NodePlace {
    let mut out = NodePlace {
        synced: cloud::sync_folders().of(path),
        online_files: online.map(|o| o.0),
        online_bytes: online.map(|o| o.1),
        ..NodePlace::default()
    };
    if let Some(v) = volume {
        out.drive = v.place;
        out.service = v.service.clone();
        out.server = v.remote_path.clone();
    }
    out
}

/// The mount that holds `path`: the deepest one, and of several at one place the last (the one seen).
fn mounted_at<'a>(mounts: &'a [MountPlace], path: &str) -> Option<&'a MountPlace> {
    mounts
        .iter()
        .filter(|m| {
            let top = m.mount_point.trim_end_matches('/');
            path.strip_prefix(top)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
        .max_by_key(|m| m.mount_point.len())
}

/// The folders among `ids` the scan did not go into that are worth telling: a drive mounted there
/// now, or a folder only online. Not the system's own file systems (`/proc`, a snap's image), and
/// not a mount that is not there any more. Those of servers and clouds first.
pub fn skipped(nodes: &Nodes, ids: &[NodeId]) -> Vec<(NodeId, String, NodePlace)> {
    let mounts = volume::mount_places();
    let mut out: Vec<(NodeId, String, NodePlace)> = ids
        .iter()
        .filter_map(|&id| {
            let place = facts(nodes, id, None, None)?;
            let path = path_of(nodes, id);
            let told = match place.not_entered? {
                NotEntered::Online => true,
                NotEntered::Mount => mounts.iter().any(|m| m.mount_point == path),
            };
            told.then_some((id, path, place))
        })
        .collect();
    out.sort_by(|a, b| {
        let here = |p: &NodePlace| !p.drive.away() && p.not_entered == Some(NotEntered::Mount);
        (here(&a.2), &a.1).cmp(&(here(&b.2), &b.1))
    });
    out
}

/// What is known of a node when it is not only on this computer; None: nothing to tell.
pub fn facts(
    nodes: &Nodes,
    id: NodeId,
    volume: Option<&VolumeInfo>,
    online: Option<(i64, i64)>,
) -> Option<NodePlace> {
    if id == 0 || id as usize >= nodes.len() {
        return None;
    }
    let path = path_of(nodes, id);
    let mut out = facts_of_path(&path, volume, online);
    if nodes.kind(id) == Kind::File && nodes.flags(id).intersects(Flags::CLOUD) {
        out.online_files = Some(1);
        out.online_bytes = Some((nodes.size(id) - nodes.alloc(id)).max(0));
    }
    out.not_entered = not_entered(nodes, id);
    // a drive mounted below the scan's root, whether the scan went in or not
    let mounts = volume::mount_places();
    let root = volume.map_or("", |v| v.mount_point.as_str());
    match mounted_at(&mounts, &path).filter(|m| m.mount_point.len() > root.len()) {
        Some(m) if m.mount_point == path || out.not_entered != Some(NotEntered::Mount) => {
            out.drive = m.place.kind;
            out.service = m.place.service.clone();
            out.server = m.server.clone();
        }
        _ if out.not_entered == Some(NotEntered::Mount) => {
            // some drive (it may be gone now): nothing says that it isn't this computer's
            out.drive = PlaceKind::Local;
            out.service = String::new();
            out.server = String::new();
        }
        _ => {}
    }
    (!out.is_plain()).then_some(out)
}
