//! Folders on this computer's drives that a cloud service keeps in sync (docs/places.md): OneDrive,
//! iCloud, Dropbox, Nextcloud and others. What is deleted there is also deleted online and on the
//! user's other devices, and some of the files are only online.
//!
//! Where the services say so themselves:
//!
//! * Windows: the sync roots registered with the system (`SyncRootManager` in the registry, this
//!   user's only), OneDrive's own accounts, Dropbox' `info.json`, Nextcloud's and ownCloud's
//!   configuration;
//! * macOS: `~/Library/Mobile Documents` (iCloud) and `~/Library/CloudStorage/<service>-…`, told by
//!   their paths alone: looking into them would raise a consent prompt (`privacy.rs`);
//! * Linux: Dropbox' `info.json`, the `onedrive` client's configuration, Nextcloud's, ownCloud's.
//!
//! The configuration files belong to other programs: they are read up to a size, and what cannot be
//! read or makes no sense counts as absent. Only a folder's path and the service's name are taken
//! from them, never an account. The answer is kept for a minute ([`sync_folders`]).

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use sk_protocol::place::{SyncRelation, SyncedBy};
use sk_store::{Flags, NodeId, Nodes};

/// Most bytes read of another program's configuration file.
const CONFIG_MAX: u64 = 1 << 20;
/// Most folders taken from one source.
const FOLDERS_MAX: usize = 64;
/// The folders are looked up again after this long.
const KEEP: Duration = Duration::from_secs(60);

/// A folder a cloud service keeps in sync.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncFolder {
    /// Absolute, as the system writes it
    pub path: String,
    /// The service's name ("OneDrive"), never an account
    pub service: String,
    /// The service has a command that frees the space here and keeps the files online
    pub free_up: bool,
}

/// The folders in sync on this computer.
#[derive(Clone, Debug, Default)]
pub struct SyncFolders {
    list: Vec<(String, SyncFolder)>, // by comparable path
}

/// Which of the system's files are safe to open for their contents.
///
/// A file whose contents are only online must not be opened: reading it downloads it, and a folder
/// of them fills the disk that SpaceKnife is asked to empty. Every feature that reads file contents
/// (previews, duplicates, a scan inside archives) asks this first. `flags` are the scan's; without
/// a scan, [`contents_here_on_disk`] asks the system.
pub fn contents_here(flags: Flags) -> bool {
    !flags.intersects(Flags::CLOUD | Flags::OFFLINE)
}

/// [`contents_here`] by the attributes the file has now (its directory entry, not its contents);
/// false when they cannot be read.
pub fn contents_here_on_disk(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        attributes_here(meta.file_attributes())
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        meta.st_flags() & SF_DATALESS == 0
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = meta;
        true // Linux has no mark for it: the clients there keep the files, or are a drive of their own
    }
}

/// Windows' attributes of a file whose contents are here: none of OFFLINE, RECALL_ON_OPEN and
/// RECALL_ON_DATA_ACCESS.
pub fn attributes_here(attributes: u32) -> bool {
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x4_0000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    attributes & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) == 0
}

// --------------------------------------------------------------------------- paths

/// A path to compare with others: normalized, case folded where the system ignores case.
fn key(path: &str) -> String {
    let norm = sk_store::names::normpath(path.as_bytes());
    let k = String::from_utf8_lossy(&sk_store::names::normcase(&norm)).into_owned();
    if cfg!(target_os = "macos") {
        k.to_lowercase()
    } else {
        k
    }
}

fn is_sep(c: char) -> bool {
    c == std::path::MAIN_SEPARATOR || (cfg!(windows) && c == '/')
}

/// `inner` lies below `outer` (both comparable).
fn below(inner: &str, outer: &str) -> bool {
    let outer = outer.trim_end_matches(is_sep);
    inner
        .strip_prefix(outer)
        .is_some_and(|rest| rest.starts_with(is_sep) && rest.len() > 1)
}

/// A path other programs wrote, usable as a folder in sync: absolute, and not a whole drive (which
/// would mark everything on it). `windows`: Windows' spelling (the rules are tested everywhere).
fn usable(path: &str, windows: bool) -> Option<String> {
    let p = path.trim();
    if p.is_empty() || p.len() > 4096 || p.contains('\0') {
        return None;
    }
    let (native, sep) = if windows {
        (p.replace('/', "\\"), '\\')
    } else {
        (p.to_owned(), '/')
    };
    let b = native.as_bytes();
    let absolute = if windows {
        (b.len() > 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\')
            || native.starts_with("\\\\")
    } else {
        native.starts_with('/')
    };
    let native = native.trim_end_matches(sep);
    let whole = if windows { 3 } else { 1 };
    (absolute && native.len() > whole && !native.split(sep).any(|part| part == ".."))
        .then(|| native.to_owned())
}

/// iCloud's folder, and the parent of the other services', in a home folder of macOS.
const MOBILE_DOCUMENTS: &str = "/Library/Mobile Documents";
const CLOUD_STORAGE: &str = "/Library/CloudStorage";

/// A macOS path in (or at) a cloud service's folder, told by the path alone: the service, and the
/// length of the folder's own path. Any platform's, so a snapshot from a Mac is read the same.
pub fn mac_sync_folder(path: &str) -> Option<(String, usize)> {
    let rest = path.strip_prefix("/Users/")?;
    let home = "/Users/".len() + rest.find('/')?;
    let tail = &path[home..];
    if let Some(after) = tail.strip_prefix(MOBILE_DOCUMENTS) {
        let at = home + MOBILE_DOCUMENTS.len();
        return (after.is_empty() || after.starts_with('/')).then(|| ("iCloud".to_owned(), at));
    }
    let after = tail.strip_prefix(CLOUD_STORAGE)?.strip_prefix('/')?;
    let name = after.split('/').next().filter(|n| !n.is_empty())?;
    let at = home + CLOUD_STORAGE.len() + 1 + name.len();
    Some((storage_service(name)?, at))
}

/// The service of a folder in `~/Library/CloudStorage`: `GoogleDrive-lenny@example.com` →
/// "Google Drive". The account after the hyphen is left out.
fn storage_service(folder: &str) -> Option<String> {
    let id = folder.split('-').next()?.trim();
    if id.is_empty() || id.starts_with('.') {
        return None;
    }
    service_name(id)
}

/// The name of a service from the identifier it registered with; None when that is not one to show.
fn service_name(id: &str) -> Option<String> {
    let low: String = id
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect();
    const KNOWN: &[(&str, &str)] = &[
        ("onedrive", "OneDrive"),
        ("sharepoint", "SharePoint"),
        ("icloud", "iCloud"),
        ("googledrive", "Google Drive"),
        ("drivefs", "Google Drive"),
        ("dropbox", "Dropbox"),
        ("nextcloud", "Nextcloud"),
        ("owncloud", "ownCloud"),
        ("protondrive", "Proton Drive"),
        ("pcloud", "pCloud"),
        ("box", "Box"),
        ("mega", "MEGA"),
    ];
    if let Some((_, name)) = KNOWN.iter().find(|(k, _)| low.starts_with(k)) {
        return Some((*name).to_owned());
    }
    // another service: its own identifier, unless it could hold an account or an id
    let plain = (2..=32).contains(&id.chars().count())
        && id.chars().any(char::is_alphabetic)
        && id
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '.' | '_' | '&'))
        && id.chars().filter(char::is_ascii_digit).count() <= 4;
    plain.then(|| id.to_owned())
}

impl SyncFolders {
    pub fn new(folders: impl IntoIterator<Item = SyncFolder>) -> SyncFolders {
        let mut list: Vec<(String, SyncFolder)> = Vec::new();
        for f in folders {
            let k = key(&f.path);
            // the first source that names a folder counts (the system's own list comes first)
            if !list.iter().any(|(other, _)| *other == k) {
                list.push((k, f));
            }
        }
        SyncFolders { list }
    }

    pub fn iter(&self) -> impl Iterator<Item = &SyncFolder> {
        self.list.iter().map(|(_, f)| f)
    }

    /// Which services keep `path` in sync, and which have a folder of theirs inside it.
    pub fn of(&self, path: &str) -> Vec<SyncedBy> {
        let k = key(path);
        let mut out: Vec<SyncedBy> = Vec::new();
        for (folder, f) in &self.list {
            let relation = if *folder == k {
                SyncRelation::Root
            } else if below(&k, folder) {
                SyncRelation::Inside
            } else if below(folder, &k) {
                SyncRelation::Contains
            } else {
                continue;
            };
            let same = |s: &&mut SyncedBy| s.service == f.service && s.relation == relation;
            match out.iter_mut().find(same) {
                Some(s) => s.free_up |= f.free_up,
                None => out.push(SyncedBy {
                    service: f.service.clone(),
                    relation,
                    free_up: f.free_up,
                }),
            }
        }
        if out.is_empty()
            && let Some((service, at)) = mac_sync_folder(path)
        {
            let root = path.trim_end_matches('/').len() == at;
            out.push(SyncedBy {
                service,
                relation: if root {
                    SyncRelation::Root
                } else {
                    SyncRelation::Inside
                },
                free_up: false,
            });
        }
        // the nearest first: what the item is in or is itself, then what it holds
        out.sort_by_key(|s| s.relation == SyncRelation::Contains);
        out
    }

    /// The service that keeps `path` in sync (it is in its folder, or is it), "" for none known.
    pub fn service_of(&self, path: &str) -> String {
        self.of(path)
            .into_iter()
            .find(|s| s.relation != SyncRelation::Contains)
            .map(|s| s.service)
            .unwrap_or_default()
    }

    /// The nodes of a scan that are such folders, sorted.
    pub fn nodes(&self, nodes: &Nodes) -> Vec<NodeId> {
        let mut out: Vec<NodeId> = self
            .iter()
            .filter_map(|f| {
                let p = Path::new(&f.path);
                if cfg!(target_os = "macos") {
                    nodes.find_caseless(p)
                } else {
                    nodes.find_shown(p)
                }
            })
            .filter(|&id| id != 0)
            .collect();
        out.sort_unstable();
        out.dedup();
        out
    }
}

// --------------------------------------------------------------------------- what the services wrote

/// Dropbox' `info.json`: `{"personal": {"path": "…", …}, "business": {…}}`.
pub fn dropbox_folders(json: &str, windows: bool) -> Vec<SyncFolder> {
    let Ok(serde_json::Value::Object(accounts)) = serde_json::from_str(json) else {
        return Vec::new();
    };
    accounts
        .values()
        .filter_map(|a| usable(a.get("path")?.as_str()?, windows))
        .take(FOLDERS_MAX)
        .map(|path| SyncFolder {
            path,
            service: "Dropbox".to_owned(),
            free_up: false,
        })
        .collect()
}

/// Nextcloud's `nextcloud.cfg` and ownCloud's `owncloud.cfg` (Qt settings):
/// `0\Folders\1\localPath=C:/Users/lenny/Nextcloud/` per folder.
pub fn nextcloud_folders(cfg: &str, service: &str, windows: bool) -> Vec<SyncFolder> {
    cfg.lines()
        .filter_map(|line| {
            let (k, v) = line.split_once('=')?;
            let k = k.trim();
            if !k.ends_with("\\localPath") || !k.contains("Folders") {
                return None;
            }
            usable(&qt_value(v.trim()), windows)
        })
        .take(FOLDERS_MAX)
        .map(|path| SyncFolder {
            path,
            service: service.to_owned(),
            free_up: false,
        })
        .collect()
}

/// A value of a Qt settings file: quoted when it holds a comma or the like, `\x4e2d` for
/// characters outside Latin-1, `\\` for a backslash.
fn qt_value(raw: &str) -> String {
    let s = raw
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(raw);
    let mut out = String::with_capacity(s.len());
    let mut units: Vec<u16> = Vec::new();
    let mut chars = s.chars().peekable();
    let flush = |units: &mut Vec<u16>, out: &mut String| {
        out.push_str(&String::from_utf16_lossy(units));
        units.clear();
    };
    while let Some(c) = chars.next() {
        if c != '\\' {
            flush(&mut units, &mut out);
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('x') => {
                let mut hex = String::new();
                while hex.len() < 4 && chars.peek().is_some_and(char::is_ascii_hexdigit) {
                    hex.push(chars.next().unwrap_or_default());
                }
                units.extend(u16::from_str_radix(&hex, 16).ok());
            }
            Some(other) => {
                flush(&mut units, &mut out);
                out.push(other);
            }
            None => {}
        }
    }
    flush(&mut units, &mut out);
    out
}

/// The `onedrive` client for Linux: `sync_dir = "~/OneDrive"` in its configuration, that folder when
/// it says nothing. `signed_in`: it has been set up (its token is there); without a `sync_dir` of
/// its own only then.
pub fn onedrive_linux_folder(config: Option<&str>, signed_in: bool, home: &str) -> Option<String> {
    let named = config.and_then(|c| {
        c.lines().rev().find_map(|line| {
            let (k, v) = line.trim().split_once('=')?;
            (k.trim() == "sync_dir").then(|| v.trim().trim_matches('"').to_owned())
        })
    });
    if named.is_none() && !signed_in {
        return None;
    }
    let dir = named.unwrap_or_else(|| "~/OneDrive".to_owned());
    let dir = match dir.strip_prefix("~/") {
        Some(rest) => format!("{}/{rest}", home.trim_end_matches('/')),
        None => dir,
    };
    usable(&dir, false)
}

/// A sync root registered with Windows: its key's name and this user's folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncRoot {
    /// `OneDrive!S-1-5-21-…!Personal`: the provider, the user, the account
    pub id: String,
    pub path: String,
}

/// The folders of the sync roots registered with Windows. The service is the provider in the id;
/// the display name next to it can hold the account and is not read.
pub fn windows_folders(roots: &[SyncRoot]) -> Vec<SyncFolder> {
    roots
        .iter()
        .take(FOLDERS_MAX)
        .filter_map(|r| {
            let service = service_name(r.id.split('!').next()?.trim())
                // a provider without a name to show still keeps the folder in sync
                .unwrap_or_default();
            // OneDrive keeps files online only on demand: Explorer has 「释放空间」 for them
            let free_up = matches!(service.as_str(), "OneDrive" | "SharePoint");
            Some(SyncFolder {
                path: usable(&r.path, true)?,
                service,
                free_up,
            })
        })
        .collect()
}

// --------------------------------------------------------------------------- this computer

/// A configuration file of another program, up to [`CONFIG_MAX`]; None when it is absent, larger, no
/// text, not a file, or only online itself.
fn config(path: &Path) -> Option<String> {
    use std::io::Read;
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > CONFIG_MAX || !contents_here_on_disk(path) {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(CONFIG_MAX + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > CONFIG_MAX {
        return None;
    }
    let text = String::from_utf8(bytes).ok()?;
    Some(
        text.strip_prefix('\u{feff}')
            .map_or(text.clone(), str::to_owned),
    )
}

/// The folders found through configuration files, given where programs keep them.
fn from_configs(
    dropbox: &[std::path::PathBuf],
    qt: &[(std::path::PathBuf, &str)],
) -> Vec<SyncFolder> {
    let mut out = Vec::new();
    for p in dropbox {
        out.extend(
            config(p)
                .map(|t| dropbox_folders(&t, cfg!(windows)))
                .unwrap_or_default(),
        );
    }
    for (p, service) in qt {
        out.extend(
            config(p)
                .map(|t| nextcloud_folders(&t, service, cfg!(windows)))
                .unwrap_or_default(),
        );
    }
    out
}

#[cfg(windows)]
fn look() -> Vec<SyncFolder> {
    let mut out = windows_folders(&registry::sync_roots());
    // OneDrive without files on demand registers no sync root
    out.extend(
        registry::onedrive_accounts()
            .iter()
            .filter_map(|p| usable(p, true))
            .map(|path| SyncFolder {
                path,
                service: "OneDrive".to_owned(),
                free_up: false,
            }),
    );
    let dir = |var: &str| std::env::var_os(var).map(std::path::PathBuf::from);
    let (roaming, local) = (dir("APPDATA"), dir("LOCALAPPDATA"));
    let dropbox: Vec<_> = [&local, &roaming]
        .into_iter()
        .flatten()
        .map(|d| d.join("Dropbox").join("info.json"))
        .collect();
    let qt: Vec<_> = [&roaming, &local]
        .into_iter()
        .flatten()
        .flat_map(|d| {
            [
                (d.join("Nextcloud").join("nextcloud.cfg"), "Nextcloud"),
                (d.join("ownCloud").join("owncloud.cfg"), "ownCloud"),
            ]
        })
        .collect();
    out.extend(from_configs(&dropbox, &qt));
    out
}

#[cfg(target_os = "macos")]
fn look() -> Vec<SyncFolder> {
    let home = crate::paths::home_dir();
    // iCloud's folder: that it is there may be asked (only listing it asks for consent). The other
    // services' folders are told by their paths when a scan shows them ([`mac_sync_folder`])
    let mut out = Vec::new();
    let icloud = home.join("Library/Mobile Documents");
    if std::fs::symlink_metadata(&icloud).is_ok() {
        out.push(SyncFolder {
            path: icloud.to_string_lossy().into_owned(),
            service: "iCloud".to_owned(),
            free_up: false,
        });
    }
    let prefs = home.join("Library/Preferences");
    out.extend(from_configs(
        &[home.join(".dropbox/info.json")],
        &[
            (prefs.join("Nextcloud/nextcloud.cfg"), "Nextcloud"),
            (prefs.join("ownCloud/owncloud.cfg"), "ownCloud"),
        ],
    ));
    out
}

#[cfg(all(unix, not(target_os = "macos")))]
fn look() -> Vec<SyncFolder> {
    let home = crate::paths::home_dir();
    let configs = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home.join(".config"));
    let mut out = from_configs(
        &[home.join(".dropbox/info.json")],
        &[
            (configs.join("Nextcloud/nextcloud.cfg"), "Nextcloud"),
            (configs.join("ownCloud/owncloud.cfg"), "ownCloud"),
        ],
    );
    let dir = configs.join("onedrive");
    let signed_in = std::fs::symlink_metadata(dir.join("refresh_token")).is_ok();
    let text = config(&dir.join("config"));
    if let Some(path) = onedrive_linux_folder(text.as_deref(), signed_in, &home.to_string_lossy()) {
        out.push(SyncFolder {
            path,
            service: "OneDrive".to_owned(),
            free_up: false,
        });
    }
    out
}

#[cfg(windows)]
mod registry {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_ENUMERATE_SUB_KEYS, KEY_QUERY_VALUE,
        KEY_WOW64_64KEY, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
    };

    const SYNC_ROOTS: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager";
    const ONEDRIVE: &str = r"Software\Microsoft\OneDrive\Accounts";
    /// Sub-keys looked at.
    const KEYS_MAX: u32 = 256;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// The names of a key's sub-keys (none when it cannot be opened).
    fn subkeys(root: HKEY, path: &str) -> Vec<String> {
        let mut key: HKEY = null_mut();
        let p = wide(path);
        let access = KEY_ENUMERATE_SUB_KEYS | KEY_QUERY_VALUE | KEY_WOW64_64KEY;
        // SAFETY: NUL-terminated path, out pointer to a local; the key is closed below.
        if unsafe { RegOpenKeyExW(root, p.as_ptr(), 0, access, &mut key) } != ERROR_SUCCESS {
            return Vec::new();
        }
        let mut out = Vec::new();
        for i in 0..KEYS_MAX {
            let mut name = [0u16; 256]; // a key's name has at most 255 units
            let mut len = name.len() as u32;
            // SAFETY: buffer of `len` units, the other out values are not asked for.
            let r = unsafe {
                RegEnumKeyExW(
                    key,
                    i,
                    name.as_mut_ptr(),
                    &mut len,
                    null(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                )
            };
            if r != ERROR_SUCCESS {
                break;
            }
            out.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        // SAFETY: opened above.
        unsafe { RegCloseKey(key) };
        out
    }

    /// A text value of a key.
    fn text(root: HKEY, path: &str, value: &str) -> Option<String> {
        let (p, v) = (wide(path), wide(value));
        let mut buf = vec![0u16; 4096];
        let mut size = (buf.len() * 2) as u32;
        // SAFETY: NUL-terminated names, buffer of `size` bytes; the text is NUL-terminated by the call.
        let r = unsafe {
            RegGetValueW(
                root,
                p.as_ptr(),
                v.as_ptr(),
                RRF_RT_REG_SZ,
                null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if r != ERROR_SUCCESS {
            return None;
        }
        let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
        Some(String::from_utf16_lossy(&buf[..n]))
    }

    /// This user's registered sync roots.
    pub fn sync_roots() -> Vec<super::SyncRoot> {
        let Ok(sid) = crate::ops::win::user_sid() else {
            return Vec::new();
        };
        subkeys(HKEY_LOCAL_MACHINE, SYNC_ROOTS)
            .into_iter()
            .filter_map(|id| {
                let path = format!(r"{SYNC_ROOTS}\{id}\UserSyncRoots");
                let path = text(HKEY_LOCAL_MACHINE, &path, &sid)?;
                Some(super::SyncRoot { id, path })
            })
            .collect()
    }

    /// The folders of the accounts OneDrive is signed in to.
    pub fn onedrive_accounts() -> Vec<String> {
        subkeys(HKEY_CURRENT_USER, ONEDRIVE)
            .into_iter()
            .filter_map(|a| text(HKEY_CURRENT_USER, &format!(r"{ONEDRIVE}\{a}"), "UserFolder"))
            .collect()
    }
}

struct Kept {
    at: Instant,
    folders: Arc<SyncFolders>,
}

static KEPT: Mutex<Option<Kept>> = Mutex::new(None);
/// Tests and demonstrations: these instead of this computer's.
static FIXED: Mutex<Option<Arc<SyncFolders>>> = Mutex::new(None);

/// This computer's folders in sync, looked up at most once a minute. Reads the registry and a few
/// small files, never the folders themselves.
pub fn sync_folders() -> Arc<SyncFolders> {
    if let Some(f) = &*FIXED.lock() {
        return f.clone();
    }
    let mut kept = KEPT.lock();
    if let Some(k) = kept.as_ref().filter(|k| k.at.elapsed() < KEEP) {
        return k.folders.clone();
    }
    // another program's files: whatever is in them, it must not end a scan
    let found = std::panic::catch_unwind(look).unwrap_or_default();
    let old = kept.as_ref().map(|k| &k.folders);
    let folders = match old {
        // the same as before: the same `Arc`, so what was worked out with it stays
        Some(o) if o.iter().eq(SyncFolders::new(found.clone()).iter()) => o.clone(),
        _ => Arc::new(SyncFolders::new(found)),
    };
    *kept = Some(Kept {
        at: Instant::now(),
        folders: folders.clone(),
    });
    folders
}

/// Tests and demonstrations: the folders in sync are these (None: this computer's again).
#[doc(hidden)]
pub fn set_sync_folders(folders: Option<Vec<SyncFolder>>) {
    *FIXED.lock() = folders.map(|f| Arc::new(SyncFolders::new(f)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use SyncRelation::*;

    fn folder(path: &str, service: &str) -> SyncFolder {
        SyncFolder {
            path: path.to_owned(),
            service: service.to_owned(),
            free_up: service == "OneDrive",
        }
    }

    /// A path in the platform's own spelling.
    fn p(path: &str) -> String {
        if cfg!(windows) {
            format!("C:{}", path.replace('/', "\\"))
        } else {
            path.to_owned()
        }
    }

    fn paths(f: &[SyncFolder]) -> Vec<(&str, &str)> {
        f.iter()
            .map(|f| (f.path.as_str(), f.service.as_str()))
            .collect()
    }

    #[test]
    fn what_a_path_has_to_do_with_the_folders() {
        let f = SyncFolders::new([
            folder(&p("/home/lenny/OneDrive"), "OneDrive"),
            folder(&p("/home/lenny/work/Dropbox"), "Dropbox"),
            folder(&p("/home/lenny/OneDrive"), "SharePoint"), // named twice: the first counts
        ]);
        let of = |path: &str| -> Vec<(String, SyncRelation)> {
            f.of(&p(path))
                .into_iter()
                .map(|s| (s.service, s.relation))
                .collect()
        };
        let one = |s: &str, r| vec![(s.to_owned(), r)];
        assert_eq!(of("/home/lenny/OneDrive"), one("OneDrive", Root));
        assert_eq!(of("/home/lenny/OneDrive/"), one("OneDrive", Root));
        assert_eq!(of("/home/lenny/OneDrive/a/b.txt"), one("OneDrive", Inside));
        assert_eq!(of("/home/lenny/work"), one("Dropbox", Contains));
        assert_eq!(
            of("/home/lenny"),
            [
                ("OneDrive".to_owned(), Contains),
                ("Dropbox".to_owned(), Contains)
            ]
        );
        // names that only begin alike
        assert!(of("/home/lenny/OneDrive - old").is_empty());
        assert!(of("/home/lenny/OneDriveBackup/x").is_empty());
        assert!(of("/home/lenny/Pictures").is_empty());
        assert!(f.of(&p("/home/lenny/OneDrive/x"))[0].free_up);
        assert_eq!(f.service_of(&p("/home/lenny/OneDrive/x")), "OneDrive");
        assert_eq!(f.service_of(&p("/home/lenny")), "");
        if cfg!(windows) {
            assert_eq!(f.service_of(r"c:\HOME\lenny\onedrive\X"), "OneDrive");
        }
    }

    #[test]
    fn mac_folders_are_told_by_their_paths() {
        let f = |p: &str| mac_sync_folder(p).map(|(s, n)| (s, p[..n].to_owned()));
        let icloud = "/Users/lenny/Library/Mobile Documents";
        assert_eq!(f(icloud), Some(("iCloud".into(), icloud.into())));
        assert_eq!(
            f("/Users/lenny/Library/Mobile Documents/com~apple~CloudDocs/a.txt"),
            Some(("iCloud".into(), icloud.into()))
        );
        for (dir, service) in [
            ("OneDrive-Personal", "OneDrive"),
            ("OneDrive-SharedLibraries-Contoso", "OneDrive"),
            ("GoogleDrive-lenny@example.com", "Google Drive"),
            ("Dropbox", "Dropbox"),
            ("Box-Box", "Box"),
            ("ProtonDrive-lenny@example.com", "Proton Drive"),
            ("Tresorit-lenny@example.com", "Tresorit"),
        ] {
            let root = format!("/Users/lenny/Library/CloudStorage/{dir}");
            assert_eq!(f(&root), Some((service.to_owned(), root.clone())), "{dir}");
            assert_eq!(f(&format!("{root}/x")), Some((service.to_owned(), root)));
        }
        for other in [
            "/Users/lenny/Library/CloudStorage",
            "/Users/lenny/Library/CloudStorage/.DS_Store",
            "/Users/lenny/Library/Mobile Documents 2/x",
            "/Users/lenny/Library/Caches/CloudStorage/x",
            "/Users/lenny/Documents",
            "/Library/Mobile Documents",
            "C:\\Users\\lenny\\Library",
        ] {
            assert_eq!(f(other), None, "{other}");
        }
        let none = SyncFolders::default();
        assert_eq!(
            none.of("/Users/lenny/Library/CloudStorage/Dropbox/a")[0].relation,
            Inside
        );
    }

    #[test]
    fn registered_sync_roots() {
        let root = |id: &str, path: &str| SyncRoot {
            id: id.into(),
            path: path.into(),
        };
        let found = windows_folders(&[
            root(
                "OneDrive!S-1-5-21-1-2-3-1001!Personal",
                r"C:\Users\lenny\OneDrive",
            ),
            root(
                "OneDrive!S-1-5-21-1-2-3-1001!Business1|0123456789abcdef",
                r"C:\Users\lenny\Contoso\Team - Documents",
            ),
            root(
                "iCloudDrive!S-1-5-21-1-2-3-1001!x",
                r"C:\Users\lenny\iCloudDrive\",
            ),
            root("SomeSync!S-1-5-21-1-2-3-1001!lenny@example.com", r"D:\Sync"),
            // an id that is an account: the folder counts, the account is not shown
            root("lenny@example.com!S-1!x", r"D:\Other"),
            root("Dropbox!S-1!x", r"D:\"), // a whole drive: not believed
            root("Dropbox!S-1!x", "relative"),
            root("Dropbox!S-1!x", r"C:\Users\lenny\..\..\Windows"),
            root("", r"C:\Users\lenny\Nameless"),
        ]);
        assert_eq!(
            paths(&found),
            [
                (r"C:\Users\lenny\OneDrive", "OneDrive"),
                (r"C:\Users\lenny\Contoso\Team - Documents", "OneDrive"),
                (r"C:\Users\lenny\iCloudDrive", "iCloud"),
                (r"D:\Sync", "SomeSync"),
                (r"D:\Other", ""),
                (r"C:\Users\lenny\Nameless", ""),
            ]
        );
        let free: Vec<bool> = found.iter().map(|f| f.free_up).collect();
        assert_eq!(free, [true, true, false, false, false, false]);
    }

    #[test]
    fn dropbox_says_where_it_is() {
        for (home, windows) in [(r"C:\Users\lenny\", true), ("/home/lenny/", false)] {
            let (a, b) = (format!("{home}Dropbox"), format!("{home}Dropbox (Contoso)"));
            let json = serde_json::json!({
                "personal": {"path": a, "host": 1, "is_team": false},
                "business": {"path": b},
                "broken": {"path": 3},
                "relative": {"path": "Dropbox"},
                "text": "x",
            });
            let mut got = dropbox_folders(&json.to_string(), windows);
            got.sort_by(|x, y| x.path.cmp(&y.path));
            assert_eq!(
                paths(&got),
                [(a.as_str(), "Dropbox"), (b.as_str(), "Dropbox")]
            );
            for bad in ["", "null", "[]", "{", "\"x\"", "{\"personal\": null}"] {
                assert!(dropbox_folders(bad, windows).is_empty(), "{bad}");
            }
        }
    }

    #[test]
    fn nextcloud_says_where_its_folders_are() {
        for (home, windows) in [("C:/Users/lenny", true), ("/home/lenny", false)] {
            let cfg = format!(
                "[General]\nclientVersion=3.14\n\n[Accounts]\n\
                 0\\Folders\\1\\localPath={home}/Nextcloud/\n0\\Folders\\1\\targetPath=/\n\
                 0\\FoldersWithPlaceholders\\2\\localPath=\"{home}/a, b/\"\n\
                 1\\Folders\\1\\localPath={home}/\\x4e91\\x76d8\n0\\user=lenny@example.com\n\
                 0\\url=https://cloud.example.com\n0\\Folders\\3\\localPath=\n\
                 localPath={home}/not\n"
            );
            let got = nextcloud_folders(&cfg, "Nextcloud", windows);
            let native = |s: &str| {
                let s = format!("{home}/{s}");
                if windows { s.replace('/', "\\") } else { s }
            };
            assert_eq!(
                got.iter().map(|f| f.path.clone()).collect::<Vec<_>>(),
                [native("Nextcloud"), native("a, b"), native("云盘")]
            );
        }
        assert!(nextcloud_folders("no settings at all", "Nextcloud", false).is_empty());
    }

    #[test]
    fn the_onedrive_client_for_linux() {
        let f = |c: Option<&str>, signed: bool| onedrive_linux_folder(c, signed, "/home/lenny");
        assert_eq!(f(None, false), None);
        assert_eq!(f(None, true).as_deref(), Some("/home/lenny/OneDrive"));
        assert_eq!(f(Some("# sync_dir = \"~/x\"\n"), false), None);
        assert_eq!(
            f(Some("threads = \"4\"\nsync_dir = \"~/Cloud\"\n"), false).as_deref(),
            Some("/home/lenny/Cloud")
        );
        assert_eq!(f(Some("sync_dir=\"/\""), true), None);
    }

    #[test]
    fn a_configuration_file_is_not_trusted() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("info.json");
        assert_eq!(config(&file), None);
        std::fs::write(&file, b"\xff\xfe\x00").unwrap();
        assert_eq!(config(&file), None); // no text
        std::fs::write(&file, vec![b' '; CONFIG_MAX as usize + 1]).unwrap();
        assert_eq!(config(&file), None); // too large
        std::fs::write(&file, "\u{feff}{}").unwrap();
        assert_eq!(config(&file).as_deref(), Some("{}"));
        assert_eq!(config(tmp.path()), None); // a folder
    }

    /// The gate of every feature that reads file contents.
    #[test]
    fn contents_that_are_only_online_are_not_read() {
        assert!(contents_here(Flags::NONE));
        assert!(contents_here(
            Flags::HIDDEN | Flags::SPARSE | Flags::REPARSE
        ));
        assert!(!contents_here(Flags::CLOUD));
        assert!(!contents_here(Flags::OFFLINE));
        assert!(!contents_here(Flags::CLOUD | Flags::ARCHIVE));
        // Windows' attributes: archive, sparse and reparse point are fine
        assert!(attributes_here(0x20 | 0x200 | 0x400));
        for recall in [0x1000, 0x4_0000, 0x40_0000] {
            assert!(!attributes_here(0x20 | recall));
        }
        // a pinned file (「始终保留在此设备上」) is here
        assert!(attributes_here(0x20 | 0x8_0000));
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("a.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(contents_here_on_disk(&file));
        assert!(!contents_here_on_disk(&tmp.path().join("absent")));
    }

    /// OFFLINE is an attribute any program may set: the file system says a file has it, and it is
    /// not opened.
    #[cfg(windows)]
    #[test]
    fn an_offline_file_on_disk_is_not_read() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::SetFileAttributesW;
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("archived.txt");
        std::fs::write(&file, "x").unwrap();
        let w: Vec<u16> = file.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: NUL-terminated path.
        assert_ne!(unsafe { SetFileAttributesW(w.as_ptr(), 0x1000) }, 0);
        assert!(!contents_here_on_disk(&file));
        assert_eq!(config(&file), None);
    }

    #[test]
    fn looking_at_this_computer_never_fails() {
        for f in sync_folders().iter() {
            assert!(!f.service.contains('@') && usable(&f.path, cfg!(windows)).is_some());
        }
    }
}
