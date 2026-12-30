//! What a plugin keeps (`sk.store`, docs/plugins.md, section 5): JSON values by key, 16 MB in all,
//! a file each in its data folder. A key never becomes a file name; its hash does.
//!
//! The program may run twice, and one of them uninstalls or replaces a plugin whose page is open in
//! the other. So the folder has a mark, made when the page opens and gone with the folder: what is
//! under another one is not read or written, and only opening a page makes the folder.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

use super::package::hex;

pub const MAX_BYTES: u64 = 16 << 20;
pub const MAX_KEYS: usize = 4096;
/// Longest key, bytes.
pub const MAX_KEY: usize = 200;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("the store is full: at most {} MB and {MAX_KEYS} keys", MAX_BYTES >> 20)]
    Full,
    #[error("a key is 1 to {MAX_KEY} bytes long")]
    Key,
    #[error("the store can't be written: {0}")]
    Io(#[from] io::Error),
}

const MARK: &str = ".id";

/// The mark of a plugin's data folder, which is made where there is none.
pub fn mark(folder: &Path) -> io::Result<String> {
    use std::io::Write as _;
    std::fs::create_dir_all(folder)?;
    let new = hex(&super::vault::random::<8>()?);
    let mut file = std::fs::OpenOptions::new();
    match file.write(true).create_new(true).open(folder.join(MARK)) {
        Ok(mut f) => f.write_all(new.as_bytes()).map(|()| new),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            std::fs::read_to_string(folder.join(MARK))
        }
        Err(e) => Err(e),
    }
}

/// Whether there is anything in a plugin's data folder but its mark.
pub fn holds_any(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok_and(|all| all.flatten().any(|e| e.file_name() != MARK))
}

/// The values of one plugin. Sizes are kept in memory, values on disk.
pub struct Storage {
    folder: PathBuf,
    /// what [`mark`] said when the plugin was opened
    mark: String,
    dir: PathBuf,
    /// key → the bytes of its file
    sizes: BTreeMap<String, u64>,
}

impl Storage {
    /// What is in a plugin's data folder, as long as that has this mark; files that aren't this
    /// store's are left alone.
    pub fn open(folder: PathBuf, mark: String) -> Storage {
        let mut out = Storage {
            dir: folder.join("store"),
            folder,
            mark,
            sizes: BTreeMap::new(),
        };
        if out.here() {
            out.sizes = Storage::sizes(&out.dir);
        }
        out
    }

    /// Whether the folder is still the one it was.
    fn here(&self) -> bool {
        std::fs::read_to_string(self.folder.join(MARK)).is_ok_and(|m| m == self.mark)
    }

    fn sizes(dir: &Path) -> BTreeMap<String, u64> {
        let mut sizes = BTreeMap::new();
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(text) = std::fs::read(e.path()) else {
                continue;
            };
            let key = serde_json::from_slice::<Value>(&text)
                .ok()
                .and_then(|v| v["key"].as_str().map(str::to_owned));
            if let Some(key) = key
                && e.file_name().to_str() == Some(&name_of(&key))
            {
                sizes.insert(key, text.len() as u64);
            }
        }
        sizes
    }

    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.sizes.keys().map(String::as_str)
    }

    pub fn bytes(&self) -> u64 {
        self.sizes.values().sum()
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        self.sizes.get(key).filter(|_| self.here())?;
        let text = std::fs::read(self.dir.join(name_of(key))).ok()?;
        let mut v: Value = serde_json::from_slice(&text).ok()?;
        v.get_mut("value").map(Value::take)
    }

    pub fn set(&mut self, key: &str, value: &Value) -> Result<(), StoreError> {
        if key.is_empty() || key.len() > MAX_KEY {
            return Err(StoreError::Key);
        }
        let text = json!({ "key": key, "value": value }).to_string();
        let old = self.sizes.get(key).copied();
        let after = self.bytes() - old.unwrap_or(0) + text.len() as u64;
        if after > MAX_BYTES || (old.is_none() && self.sizes.len() >= MAX_KEYS) {
            return Err(StoreError::Full);
        }
        self.still_here()?;
        // (never the folder itself: it may have gone just now)
        match std::fs::create_dir(&self.dir) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e.into()),
            _ => {}
        }
        super::registry::write_into(&self.dir.join(name_of(key)), &text)?;
        self.sizes.insert(key.to_owned(), text.len() as u64);
        Ok(())
    }

    pub fn delete(&mut self, key: &str) -> Result<(), StoreError> {
        if self.sizes.contains_key(key) {
            self.still_here()?;
            std::fs::remove_file(self.dir.join(name_of(key)))?;
            self.sizes.remove(key);
        }
        Ok(())
    }
}

impl Storage {
    fn still_here(&self) -> io::Result<()> {
        let gone = || io::Error::other("the plugin was uninstalled or replaced");
        self.here().then_some(()).ok_or_else(gone)
    }
}

fn name_of(key: &str) -> String {
    format!("{}.json", &hex(&Sha256::digest(key.as_bytes()))[..40])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_stay_and_the_limit_is_real() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("plugin-data").join("lenny.page");
        let dir = folder.join("store");
        let id = mark(&folder).unwrap();
        assert_eq!(mark(&folder).unwrap(), id);
        assert!(!holds_any(&folder));
        let mut s = Storage::open(folder.clone(), id.clone());
        assert_eq!(s.get("a"), None);
        for key in ["a", "../../evil", "CON", "对话/1", "A"] {
            s.set(key, &json!({ "for": key })).unwrap();
        }
        assert!(matches!(s.set("", &json!(1)), Err(StoreError::Key)));
        assert!(matches!(
            s.set(&"k".repeat(201), &json!(1)),
            Err(StoreError::Key)
        ));
        std::fs::write(dir.join("other.json"), r#"{"key":"x","value":1}"#).unwrap();
        // nothing but its folder has files
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);

        assert!(holds_any(&folder));
        let mut again = Storage::open(folder.clone(), id.clone());
        assert_eq!(
            again.keys().collect::<Vec<_>>(),
            ["../../evil", "A", "CON", "a", "对话/1"]
        );
        assert_eq!(again.get("A"), Some(json!({ "for": "A" })));
        again.delete("a").unwrap();
        again.delete("a").unwrap();
        assert_eq!(again.get("a"), None);

        // 16 MB: an error, not something quietly dropped, and what was there stays
        let big = json!("x".repeat(5 << 20));
        for key in ["1", "2", "3"] {
            again.set(key, &big).unwrap();
        }
        assert!(matches!(again.set("4", &big), Err(StoreError::Full)));
        assert_eq!(again.get("4"), None);
        assert_eq!(again.get("3"), Some(big.clone()));
        // the same key anew counts once
        again.set("3", &big).unwrap();
        assert!(again.bytes() <= MAX_BYTES);

        // another program uninstalled it: nothing brings the folder back
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(matches!(again.set("a", &json!(1)), Err(StoreError::Io(_))));
        assert!(!folder.exists() && again.get("3").is_none());
        // and installed another of the same name: neither sees what the other keeps
        let mut other = Storage::open(folder.clone(), mark(&folder).unwrap());
        assert!(again.set("3", &json!("mine")).is_err());
        other.set("3", &json!("theirs")).unwrap();
        assert_eq!(again.get("3"), None);
        assert!(again.delete("3").is_err());
        assert_eq!(other.get("3"), Some(json!("theirs")));
    }
}
