//! Where data really is: on this computer, on a server, with a cloud service. Facts for the marks
//! and the notes of the front ends; what to do about them is the user's to decide.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::macros::str_enum;

str_enum! {
    /// Where a drive's data is. `local`: this computer's own disks (also virtual disks, encrypted
    /// containers and removable drives); `lan`: a server in the local network; `network`: a server
    /// elsewhere, or one whose place is not known; `cloud`: a cloud service or online storage;
    /// `host`: the computer this virtual machine runs on; `other`: a drive a program provides, and
    /// where that takes its data from is not known.
    pub enum PlaceKind {
        Local = "local",
        Lan = "lan",
        Network = "network",
        Cloud = "cloud",
        Host = "host",
        Other = "other",
    }
}

impl Default for PlaceKind {
    fn default() -> Self {
        PlaceKind::Local
    }
}

impl PlaceKind {
    /// Not one of this computer's own drives.
    pub fn away(self) -> bool {
        self != PlaceKind::Local
    }
}

str_enum! {
    /// How an item lies to a folder a cloud service keeps in sync.
    pub enum SyncRelation {
        Inside = "inside",
        Root = "root",
        Contains = "contains",
    }
}

str_enum! {
    /// Why a scan did not go into a folder: another drive is mounted there, or the folder is only
    /// online and listing it would download it.
    pub enum NotEntered {
        Mount = "mount",
        Online = "online",
    }
}

/// A cloud service that keeps an item (or something in it) in sync.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
pub struct SyncedBy {
    /// Its name ("OneDrive"); never an account
    pub service: String,
    pub relation: SyncRelation,
    /// The service is known to have a command that frees the space here and keeps the files online (OneDrive's "Free up space")
    #[serde(default)]
    pub free_up: bool,
}

/// What is known of an item that is not only on this computer.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct NodePlace {
    /// The drive it is on; for a folder another drive is mounted on, that drive
    #[serde(default)]
    pub drive: PlaceKind,
    /// The service or protocol behind that drive ("Google Drive", "SMB"); '' when not known
    #[serde(default)]
    pub service: String,
    /// The server path of that drive (\\server\share, host:/export)
    #[serde(default)]
    pub server: String,
    #[serde(default)]
    pub synced: Vec<SyncedBy>,
    /// Files in it (or itself) whose contents are only online; None: not counted
    #[serde(default)]
    pub online_files: Option<i64>,
    /// Their bytes that are not on this computer
    #[serde(default)]
    pub online_bytes: Option<i64>,
    /// The scan did not go into this folder, and why
    #[serde(default)]
    pub not_entered: Option<NotEntered>,
}

impl NodePlace {
    /// Nothing to tell: an ordinary item on one of this computer's drives.
    pub fn is_plain(&self) -> bool {
        !self.drive.away()
            && self.synced.is_empty()
            && self.online_files.unwrap_or(0) == 0
            && self.not_entered.is_none()
    }
}
