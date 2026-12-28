//! The system's credential store: Windows' Credential Manager, macOS's keychain, the Secret Service
//! (GNOME Keyring, KWallet) on Linux. Each has `set`, `get`, `has`, `delete`, `all` (the names of
//! what this program put there) and `there`. [`Store`] is what the rest sees of it: tests have one
//! of their own and never touch the user's.

use std::collections::BTreeMap;
use std::io;
use std::sync::Arc;

use parking_lot::Mutex;

/// What every name begins with; the user sees it in the store.
pub const PREFIX: &str = "SpaceKnife plugin";

pub trait Store: Send + Sync {
    fn set(&self, name: &str, value: &str) -> io::Result<()>;
    fn get(&self, name: &str) -> Option<String>;
    /// Whether it is there, without asking the user for anything.
    fn has(&self, name: &str) -> bool;
    /// One that isn't there is fine.
    fn delete(&self, name: &str) -> io::Result<()>;
    /// Every name that begins with [`PREFIX`].
    fn all(&self) -> io::Result<Vec<String>>;
    /// Why there is none.
    fn there(&self) -> Result<(), String>;
}

/// The user's.
pub struct TheSystems;

impl Store for TheSystems {
    fn set(&self, name: &str, value: &str) -> io::Result<()> {
        here::set(name, value)
    }

    fn get(&self, name: &str) -> Option<String> {
        here::get(name)
    }

    fn has(&self, name: &str) -> bool {
        here::has(name)
    }

    fn delete(&self, name: &str) -> io::Result<()> {
        here::delete(name)
    }

    fn all(&self) -> io::Result<Vec<String>> {
        here::all()
    }

    fn there(&self) -> Result<(), String> {
        here::there()
    }
}

/// One for tests: as good as a computer's. `refuses`: why nothing can be put there.
#[derive(Clone, Default)]
pub struct Pretend {
    pub keys: Arc<Mutex<BTreeMap<String, String>>>,
    pub refuses: Arc<Mutex<Option<String>>>,
    /// gives nothing up (it is locked)
    pub keeps: Arc<Mutex<bool>>,
    pub missing: bool,
}

impl Store for Pretend {
    fn set(&self, name: &str, value: &str) -> io::Result<()> {
        if let Some(why) = &*self.refuses.lock() {
            return Err(io::Error::other(why.clone()));
        }
        self.keys.lock().insert(name.to_owned(), value.to_owned());
        Ok(())
    }

    fn get(&self, name: &str) -> Option<String> {
        self.keys.lock().get(name).cloned()
    }

    fn has(&self, name: &str) -> bool {
        self.keys.lock().contains_key(name)
    }

    fn delete(&self, name: &str) -> io::Result<()> {
        if *self.keeps.lock() {
            return Err(io::Error::other("it is locked"));
        }
        self.keys.lock().remove(name);
        Ok(())
    }

    fn all(&self) -> io::Result<Vec<String>> {
        let keys = self.keys.lock();
        let ours = keys.keys().filter(|n| n.starts_with(PREFIX));
        Ok(ours.cloned().collect())
    }

    fn there(&self) -> Result<(), String> {
        match self.missing {
            true => Err("no store here".into()),
            false => Ok(()),
        }
    }
}

#[cfg(windows)]
mod here {
    use std::io;
    use std::ptr::null_mut;

    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredEnumerateW,
        CredFree, CredReadW, CredWriteW,
    };

    const ERROR_NOT_FOUND: i32 = 1168;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    fn target(name: &str) -> Vec<u16> {
        wide(name)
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

    pub fn has(name: &str) -> bool {
        get(name).is_some()
    }

    pub fn delete(name: &str) -> io::Result<()> {
        let target = target(name);
        // SAFETY: a NUL-terminated name
        if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0 {
            return Ok(());
        }
        match io::Error::last_os_error() {
            e if e.raw_os_error() == Some(ERROR_NOT_FOUND) => Ok(()),
            e => Err(e),
        }
    }

    /// Every name that begins with [`super::PREFIX`].
    pub fn all() -> io::Result<Vec<String>> {
        let filter = wide(&format!("{}*", super::PREFIX));
        let (mut count, mut list) = (0u32, null_mut::<*mut CREDENTIALW>());
        // SAFETY: out pointers; on success the system allocated the list, read here and freed
        unsafe {
            if CredEnumerateW(filter.as_ptr(), 0, &mut count, &mut list) == 0 {
                return match io::Error::last_os_error() {
                    e if e.raw_os_error() == Some(ERROR_NOT_FOUND) => Ok(Vec::new()),
                    e => Err(e),
                };
            }
            let all = std::slice::from_raw_parts(list, count as usize);
            let names = all.iter().map(|c| {
                let at = (**c).TargetName;
                let len = (0..).take_while(|i| *at.add(*i) != 0).count();
                String::from_utf16_lossy(std::slice::from_raw_parts(at, len))
            });
            let names = names.collect();
            CredFree(list.cast());
            Ok(names)
        }
    }

    pub fn there() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod here {
    use std::io;

    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    pub fn set(name: &str, value: &str) -> io::Result<()> {
        set_generic_password(super::PREFIX, name, value.as_bytes()).map_err(io::Error::other)
    }

    pub fn get(name: &str) -> Option<String> {
        String::from_utf8(get_generic_password(super::PREFIX, name).ok()?).ok()
    }

    /// Its attributes, not what is in it: reading that can bring up a question of the system's.
    pub fn has(name: &str) -> bool {
        use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
        let mut search = ItemSearchOptions::new();
        search
            .class(ItemClass::generic_password())
            .service(super::PREFIX)
            .account(name)
            .load_attributes(true)
            .limit(Limit::Max(1));
        search.search().is_ok_and(|found| !found.is_empty())
    }

    /// errSecItemNotFound
    const NOT_FOUND: i32 = -25300;

    pub fn delete(name: &str) -> io::Result<()> {
        match delete_generic_password(super::PREFIX, name) {
            Err(e) if e.code() != NOT_FOUND => Err(io::Error::other(e)),
            _ => Ok(()),
        }
    }

    /// The account names of the service [`super::PREFIX`].
    pub fn all() -> io::Result<Vec<String>> {
        use security_framework::item::{ItemClass, ItemSearchOptions, Limit, SearchResult};
        let mut search = ItemSearchOptions::new();
        search
            .class(ItemClass::generic_password())
            .service(super::PREFIX)
            .load_attributes(true)
            .limit(Limit::All);
        let found = match search.search() {
            Err(e) if e.code() == NOT_FOUND => return Ok(Vec::new()),
            found => found.map_err(io::Error::other)?,
        };
        let name = |r: &SearchResult| r.simplify_dict()?.remove("acct");
        Ok(found.iter().filter_map(name).collect())
    }

    pub fn there() -> Result<(), String> {
        Ok(())
    }
}

/// The Secret Service over the session bus (org.freedesktop.secrets). The value goes over the
/// user's own bus as it is ("plain"): what can listen there can ask the service as well.
#[cfg(all(unix, not(target_os = "macos")))]
mod here {
    use std::collections::HashMap;
    use std::io;
    use std::time::Duration;

    use zbus::blocking::{Connection, Proxy, connection};
    use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};

    const BUS: &str = "org.freedesktop.secrets";
    const ROOT: &str = "/org/freedesktop/secrets";

    const APPLICATION: &str = "spaceknife-plugin";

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

        fn find(&self, of: HashMap<&'static str, String>) -> zbus::Result<Vec<OwnedObjectPath>> {
            let (mut open, locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) =
                self.at(ROOT, "Service")?.call("SearchItems", &(of,))?;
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
            ("application", APPLICATION.to_owned()),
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
            let label = name.to_owned();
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
            let Some(item) = s.find(attributes(name))?.into_iter().next() else {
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

    /// Without asking the user to unlock anything.
    pub fn has(name: &str) -> bool {
        let look = || -> zbus::Result<bool> {
            let s = Service::open()?;
            let (open, locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) = s
                .at(ROOT, "Service")?
                .call("SearchItems", &(attributes(name),))?;
            Ok(!open.is_empty() || !locked.is_empty())
        };
        look().unwrap_or(false)
    }

    pub fn delete(name: &str) -> io::Result<()> {
        let gone = || -> zbus::Result<bool> {
            let s = Service::open()?;
            let mut all = true;
            for item in s.find(attributes(name))? {
                let prompt: OwnedObjectPath = s.at(item.as_str(), "Item")?.call("Delete", &())?;
                all &= s.prompt(&prompt)?;
            }
            Ok(all)
        };
        match gone() {
            Ok(true) => Ok(()),
            Ok(false) => Err(io::Error::other("the store is locked")),
            Err(e) => Err(io::Error::other(e)),
        }
    }

    /// The names of everything this program ever put there.
    pub fn all() -> io::Result<Vec<String>> {
        let list = || -> zbus::Result<Vec<String>> {
            let s = Service::open()?;
            let ours = HashMap::from([("application", APPLICATION.to_owned())]);
            let mut names = Vec::new();
            for item in s.find(ours)? {
                let item = s.at(item.as_str(), "Item")?;
                let mut of: HashMap<String, String> = item.get_property("Attributes")?;
                names.extend(of.remove("name"));
            }
            Ok(names)
        };
        list().map_err(io::Error::other)
    }

    /// Whether there is a store with a place to put things; why not.
    pub fn there() -> Result<(), String> {
        let look = || -> zbus::Result<bool> {
            let s = Service::open()?;
            let home: OwnedObjectPath = s.at(ROOT, "Service")?.call("ReadAlias", &("default",))?;
            Ok(home.as_str() != "/")
        };
        match look() {
            Ok(true) => Ok(()),
            Ok(false) => Err("the store has no default collection".into()),
            Err(e) => Err(e.to_string()),
        }
    }
}
