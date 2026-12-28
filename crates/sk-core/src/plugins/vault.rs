//! The keys users type for plugins (docs/plugins.md, section 7.3). A plugin never sees one: the
//! server puts it into the one request header the manifest names.
//!
//! They are kept in the system's credential store: Windows' Credential Manager, macOS's keychain,
//! the Secret Service (GNOME Keyring, KWallet) on Linux. Without one they are in a file only the
//! user can read (the plugins page says so). A portable copy keeps them in memory only, so that a
//! lost USB drive has none on it. An isolated home (tests, servers) has its own file and never
//! touches the user's credential store.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;

/// Longest key taken.
pub const MAX_BYTES: usize = 2000;

/// Where a key is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    /// the system's credential store
    System,
    /// a file only the user can read
    File,
    /// this process, until it ends
    Memory,
}

impl Kept {
    pub const fn as_str(self) -> &'static str {
        match self {
            Kept::System => "system",
            Kept::File => "file",
            Kept::Memory => "memory",
        }
    }
}

pub struct Vault {
    /// what is tried first
    kind: Kept,
    file: PathBuf,
    memory: Mutex<BTreeMap<String, String>>,
}

impl Vault {
    pub fn new(kind: Kept, file: PathBuf) -> Vault {
        Vault {
            kind,
            file,
            memory: Mutex::default(),
        }
    }

    /// For this copy of the program: `portable`, or one with folders of its own.
    pub fn of_this_copy(portable: bool) -> Vault {
        let kind = match (portable, crate::paths::relocated()) {
            (true, _) => Kept::Memory,
            (false, true) => Kept::File,
            (false, false) => Kept::System,
        };
        Vault::new(kind, crate::paths::config_dir().join("plugin-secrets.json"))
    }

    /// Keeps a key; where. One the plugin had before is replaced, wherever it was.
    pub fn set(&self, plugin: &str, secret: &str, value: &str) -> io::Result<Kept> {
        let name = name_of(plugin, secret);
        let kept = match self.kind {
            Kept::System => match system::set(&name, value) {
                Ok(()) => Kept::System,
                Err(e) => {
                    tracing::warn!(
                        "the system's credential store can't be used ({e}): kept in a file"
                    );
                    Kept::File
                }
            },
            other => other,
        };
        if kept == Kept::File {
            self.change_file(|all| {
                all.insert(name.clone(), value.to_owned());
            })?;
        } else if self.kind == Kept::System {
            self.change_file(|all| {
                all.remove(&name);
            })?;
        }
        if kept == Kept::Memory {
            self.memory.lock().insert(name, value.to_owned());
        }
        Ok(kept)
    }

    pub fn get(&self, plugin: &str, secret: &str) -> Option<String> {
        let name = name_of(plugin, secret);
        if self.kind == Kept::Memory {
            return self.memory.lock().get(&name).cloned();
        }
        let system = (self.kind == Kept::System)
            .then(|| system::get(&name))
            .flatten();
        system.or_else(|| read(&self.file).remove(&name))
    }

    /// Forgets a key wherever it is; one that isn't there is fine.
    pub fn forget(&self, plugin: &str, secret: &str) {
        let name = name_of(plugin, secret);
        self.memory.lock().remove(&name);
        if self.kind == Kept::System {
            system::delete(&name);
        }
        if let Err(e) = self.change_file(|all| {
            all.remove(&name);
        }) {
            tracing::warn!("plugin-secrets.json: {e}");
        }
    }

    fn change_file(&self, f: impl FnOnce(&mut BTreeMap<String, String>)) -> io::Result<()> {
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // read again under the lock between processes, as the registry is
        let _lock = super::registry::lock(&self.file)?;
        let before = read(&self.file);
        let mut all = before.clone();
        f(&mut all);
        if all == before {
            return Ok(());
        }
        if all.is_empty() {
            return std::fs::remove_file(&self.file);
        }
        write_private(&self.file, &serde_json::to_string(&all)?)
    }
}

/// A plugin's id has no `/`.
fn name_of(plugin: &str, secret: &str) -> String {
    format!("{plugin}/{secret}")
}

fn read(file: &Path) -> BTreeMap<String, String> {
    std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// A new file only the user can read, then in the old one's place. (On Windows the user's own
/// folders are closed to other users; the file is used there in isolated homes only.)
fn write_private(file: &Path, text: &str) -> io::Result<()> {
    use std::io::Write as _;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    f.write_all(text.as_bytes())?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, file)
}

/// The label the user sees in the system's credential store, before the name.
const SERVICE: &str = "SpaceKnife plugin";

#[cfg(windows)]
mod system {
    use std::io;
    use std::ptr::null_mut;

    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    fn target(name: &str) -> Vec<u16> {
        wide(&format!("{}/{name}", super::SERVICE))
    }

    pub fn set(name: &str, value: &str) -> io::Result<()> {
        let (mut target, mut user) = (target(name), wide("SpaceKnife"));
        let mut blob = value.as_bytes().to_vec();
        let c = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            // this user on this computer: not carried to others with a roaming profile
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: user.as_mut_ptr(),
            Flags: 0,
            Comment: null_mut(),
            LastWritten: Default::default(),
            AttributeCount: 0,
            Attributes: null_mut(),
            TargetAlias: null_mut(),
        };
        // SAFETY: every pointer is to a local that outlives the call
        if unsafe { CredWriteW(&c, 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn get(name: &str) -> Option<String> {
        let target = target(name);
        let mut c: *mut CREDENTIALW = null_mut();
        // SAFETY: an out pointer; on success the system allocated the credential, read here and freed
        unsafe {
            if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut c) == 0 || c.is_null() {
                return None;
            }
            let (at, len) = ((*c).CredentialBlob, (*c).CredentialBlobSize as usize);
            let bytes = if at.is_null() {
                Vec::new()
            } else {
                std::slice::from_raw_parts(at, len).to_vec()
            };
            CredFree(c.cast());
            String::from_utf8(bytes).ok()
        }
    }

    pub fn delete(name: &str) {
        let target = target(name);
        // SAFETY: a NUL-terminated name
        unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::io;

    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    pub fn set(name: &str, value: &str) -> io::Result<()> {
        set_generic_password(super::SERVICE, name, value.as_bytes()).map_err(io::Error::other)
    }

    pub fn get(name: &str) -> Option<String> {
        String::from_utf8(get_generic_password(super::SERVICE, name).ok()?).ok()
    }

    pub fn delete(name: &str) {
        let _ = delete_generic_password(super::SERVICE, name);
    }
}

/// The Secret Service over the session bus (org.freedesktop.secrets). The value goes over the
/// user's own bus as it is ("plain"): what can listen there can ask the service as well.
#[cfg(all(unix, not(target_os = "macos")))]
mod system {
    use std::collections::HashMap;
    use std::io;
    use std::time::Duration;

    use zbus::blocking::{Connection, Proxy, connection};
    use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};

    const BUS: &str = "org.freedesktop.secrets";
    const ROOT: &str = "/org/freedesktop/secrets";

    type Secret = (OwnedObjectPath, Vec<u8>, Vec<u8>, String);

    struct Service {
        bus: Connection,
        session: OwnedObjectPath,
    }

    impl Service {
        fn open() -> zbus::Result<Service> {
            let bus = connection::Builder::session()?
                // the user may be asked to unlock the store
                .method_timeout(Duration::from_secs(60))
                .build()?;
            let (_, session): (OwnedValue, OwnedObjectPath) =
                Service::proxy(&bus, ROOT, "Service")?
                    .call("OpenSession", &("plain", Value::from("")))?;
            Ok(Service { bus, session })
        }

        fn proxy(bus: &Connection, path: &str, kind: &str) -> zbus::Result<Proxy<'static>> {
            Proxy::new(
                bus,
                BUS,
                path.to_owned(),
                format!("org.freedesktop.Secret.{kind}"),
            )
        }

        fn at(&self, path: &str, kind: &str) -> zbus::Result<Proxy<'static>> {
            Service::proxy(&self.bus, path, kind)
        }

        /// Waits for a prompt of the store ("/" is none); false when the user said no.
        fn prompt(&self, path: &ObjectPath<'_>) -> zbus::Result<bool> {
            if path.as_str() == "/" {
                return Ok(true);
            }
            let p = self.at(path.as_str(), "Prompt")?;
            let mut done = p.receive_signal("Completed")?;
            p.call_method("Prompt", &(""))?;
            let Some(m) = done.next() else {
                return Ok(false);
            };
            let (dismissed, _): (bool, OwnedValue) = m.body().deserialize()?;
            Ok(!dismissed)
        }

        fn unlock(&self, path: &ObjectPath<'_>) -> zbus::Result<bool> {
            let (_, prompt): (Vec<OwnedObjectPath>, OwnedObjectPath) =
                self.at(ROOT, "Service")?.call("Unlock", &(vec![path],))?;
            self.prompt(&prompt)
        }

        fn find(&self, name: &str) -> zbus::Result<Vec<OwnedObjectPath>> {
            let (mut open, locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) = self
                .at(ROOT, "Service")?
                .call("SearchItems", &(attributes(name),))?;
            for p in locked {
                if self.unlock(&p)? {
                    open.push(p);
                }
            }
            Ok(open)
        }
    }

    fn attributes(name: &str) -> HashMap<&'static str, String> {
        HashMap::from([
            ("application", "spaceknife-plugin".to_owned()),
            ("name", name.to_owned()),
        ])
    }

    pub fn set(name: &str, value: &str) -> io::Result<()> {
        let store = || -> zbus::Result<bool> {
            let s = Service::open()?;
            let home: OwnedObjectPath = s.at(ROOT, "Service")?.call("ReadAlias", &("default",))?;
            if home.as_str() == "/" {
                return Ok(false);
            }
            if !s.unlock(&home)? {
                return Ok(false);
            }
            let label = format!("{}/{name}", super::SERVICE);
            let properties: HashMap<&str, Value<'_>> = HashMap::from([
                ("org.freedesktop.Secret.Item.Label", Value::from(label)),
                (
                    "org.freedesktop.Secret.Item.Attributes",
                    Value::from(attributes(name)),
                ),
            ]);
            let secret: Secret = (
                s.session.clone(),
                Vec::new(),
                value.as_bytes().to_vec(),
                "text/plain".into(),
            );
            let (_, prompt): (OwnedObjectPath, OwnedObjectPath) = s
                .at(home.as_str(), "Collection")?
                .call("CreateItem", &(properties, secret, true))?;
            s.prompt(&prompt)
        };
        match store() {
            Ok(true) => Ok(()),
            Ok(false) => Err(io::Error::other("the store is locked, or there is none")),
            Err(e) => Err(io::Error::other(e)),
        }
    }

    pub fn get(name: &str) -> Option<String> {
        let read = || -> zbus::Result<Option<Vec<u8>>> {
            let s = Service::open()?;
            let Some(item) = s.find(name)?.into_iter().next() else {
                return Ok(None);
            };
            let (secret,): (Secret,) = s
                .at(item.as_str(), "Item")?
                .call("GetSecret", &(&s.session,))?;
            Ok(Some(secret.2))
        };
        match read() {
            Ok(v) => String::from_utf8(v?).ok(),
            Err(e) => {
                tracing::debug!("the Secret Service: {e}");
                None
            }
        }
    }

    pub fn delete(name: &str) {
        let gone = || -> zbus::Result<()> {
            let s = Service::open()?;
            for item in s.find(name)? {
                let prompt: OwnedObjectPath = s.at(item.as_str(), "Item")?.call("Delete", &())?;
                s.prompt(&prompt)?;
            }
            Ok(())
        };
        if let Err(e) = gone() {
            tracing::debug!("the Secret Service: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_only_the_user_reads() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("config").join("plugin-secrets.json");
        let v = Vault::new(Kept::File, file.clone());
        assert_eq!(v.get("a.b", "k"), None);
        assert_eq!(v.set("a.b", "k", "one").unwrap(), Kept::File);
        v.set("a.b", "k", "two").unwrap();
        v.set("a.c", "k", "other").unwrap();
        assert_eq!(v.get("a.b", "k").as_deref(), Some("two"));
        // another start
        assert_eq!(
            Vault::new(Kept::File, file.clone())
                .get("a.c", "k")
                .as_deref(),
            Some("other")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(
                std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        v.forget("a.b", "k");
        v.forget("a.b", "k");
        assert_eq!(v.get("a.b", "k"), None);
        v.forget("a.c", "k");
        assert!(!file.exists());
    }

    #[test]
    fn a_portable_copy_writes_none() {
        let tmp = tempfile::tempdir().unwrap();
        let v = Vault::new(Kept::Memory, tmp.path().join("plugin-secrets.json"));
        assert_eq!(v.set("a.b", "k", "one").unwrap(), Kept::Memory);
        assert_eq!(v.get("a.b", "k").as_deref(), Some("one"));
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
        v.forget("a.b", "k");
        assert_eq!(v.get("a.b", "k"), None);
    }

    /// The real credential store, with a name of this test's own that it removes again. By hand:
    /// `SK_TEST_VAULT=1 cargo test -p sk-core --lib vault`.
    #[test]
    fn the_systems_store() {
        if std::env::var_os("SK_TEST_VAULT").is_none() {
            return;
        }
        let name = format!("test.{}/k", std::process::id());
        system::set(&name, "schlüssel 钥匙").unwrap();
        system::set(&name, "second").unwrap();
        assert_eq!(system::get(&name).as_deref(), Some("second"));
        system::delete(&name);
        assert_eq!(system::get(&name), None);
    }
}
