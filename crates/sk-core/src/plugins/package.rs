//! A plugin's files, in memory: read from a folder or a `.skplugin` (a zip), within limits and
//! with every name checked, and their fingerprint (docs/plugins.md, section 8.8).
//!
//! What a plugin is made of is always this map, never the disk: it is read once, checked, and
//! everything after (the dialog, the installed copy, the page's files) comes from these bytes. A
//! file changed on disk meanwhile changes nothing.

use std::collections::BTreeMap;
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sha2::{Digest as _, Sha256};

use crate::tr;

/// Files a plugin may have.
pub const MAX_FILES: usize = 2000;
/// Their bytes in all, and a package's size.
pub const MAX_BYTES: u64 = 50 << 20;
/// The longest path, and the deepest.
const MAX_PATH: usize = 180;
const MAX_DEPTH: usize = 12;

/// Left out wherever they are: what systems drop into folders they show, and a repository's own
/// files. Never part of a plugin, so one appearing later is no change to it.
const LITTER: [&str; 3] = [".ds_store", "thumbs.db", "desktop.ini"];

/// Why files can't be a plugin's. `code` tells them apart (tests, the interface); `message` is for
/// the user, in the interface language.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct PackageError {
    pub code: &'static str,
    pub message: String,
}

fn fail<T>(code: &'static str, message: String) -> Result<T, PackageError> {
    Err(PackageError { code, message })
}

/// Files by their path inside the plugin (`/` between the parts).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Files(BTreeMap<String, Arc<[u8]>>);

/// Windows' device names: `con`, `nul.txt`, `com1.x` open a device whatever the folder. By the
/// part before the first dot, any case.
pub fn device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end();
    let s = stem.to_ascii_lowercase();
    matches!(
        s.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || (s.len() == 4
        && (s.starts_with("com") || s.starts_with("lpt"))
        && s.as_bytes()[3].is_ascii_digit())
}

/// A name nobody checked yet, for a message: its first 100 characters, with nothing in them that
/// can't be seen.
pub fn shown(name: &str) -> String {
    let mut out: String = name
        .chars()
        .take(100)
        .flat_map(char::escape_debug)
        .collect();
    if name.chars().nth(100).is_some() {
        out.push('…');
    }
    out
}

/// A path a plugin's file may have: ASCII letters, digits and a few signs, so that it is the same
/// name on every system (no case folding or Unicode forms to disagree about), relative, no `..`.
fn check_path(path: &str) -> Result<(), PackageError> {
    let bad = |why: &'static str| {
        let path = shown(path);
        fail(
            "path",
            tr!("{path}：{why}", path = path, why = crate::i18n::t(why)),
        )
    };
    if path.is_empty() || path.len() > MAX_PATH {
        return bad("路径太长");
    }
    let mut depth = 0;
    for part in path.split('/') {
        depth += 1;
        if part.is_empty() || part == "." || part == ".." {
            return bad("不是插件里的路径");
        }
        if !part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-+@()= ".contains(&b))
        {
            return bad("文件名只能用英文字母、数字、空格和 . _ - + @ ( ) =");
        }
        if part.starts_with(' ') || part.ends_with([' ', '.']) {
            return bad("名字不能以空格开头，也不能以空格或点结尾");
        }
        if device_name(part) {
            return bad("这个名字在 Windows 上是设备名");
        }
    }
    if depth > MAX_DEPTH {
        return bad("文件夹太深");
    }
    Ok(())
}

/// Left out of a plugin ([`LITTER`], and a repository's `.git…`): by any part of the path.
fn litter(path: &str) -> bool {
    path.split('/').any(|part| {
        let p = part.to_ascii_lowercase();
        LITTER.contains(&p.as_str()) || p.starts_with(".git")
    })
}

/// Collects files within the limits, refusing what can't be told apart on a system that folds
/// case.
#[derive(Default)]
pub struct Collector {
    files: BTreeMap<String, Arc<[u8]>>,
    /// lower-case path (of files and of their folders) → as written
    seen: BTreeMap<String, String>,
    /// paths said yes to, their content taken or not yet
    wanted: usize,
    bytes: u64,
}

impl Collector {
    /// Bytes that still fit.
    pub fn room(&self) -> u64 {
        MAX_BYTES - self.bytes
    }

    /// Checks `path` before its content is read; false: left out.
    pub fn wants(&mut self, path: &str) -> Result<bool, PackageError> {
        if litter(path) {
            return Ok(false);
        }
        check_path(path)?;
        if self.wanted >= MAX_FILES {
            return fail("too-many", tr!("文件太多：最多 {n} 个", n = MAX_FILES));
        }
        // the folders on the way, then the file: the same spelling every time, and never both a
        // file and a folder
        let clash = |other: &str| {
            fail::<()>(
                "case",
                tr!(
                    "{a} 和 {b} 在不分大小写的系统上是同一个名字",
                    a = path,
                    b = other
                ),
            )
        };
        for (i, _) in path.match_indices('/') {
            let dir = &path[..i];
            match self.seen.get(&dir.to_ascii_lowercase()) {
                Some(s) if s != &format!("{dir}/") => clash(s.trim_end_matches('/'))?,
                Some(_) => {}
                None => {
                    self.seen
                        .insert(dir.to_ascii_lowercase(), format!("{dir}/"));
                }
            }
        }
        if let Some(s) = self.seen.get(&path.to_ascii_lowercase()) {
            clash(s.trim_end_matches('/'))?;
        }
        self.seen.insert(path.to_ascii_lowercase(), path.to_owned());
        self.wanted += 1;
        Ok(true)
    }

    /// Checks a folder that is named by itself (a repository's), before what is in it: the same rules,
    /// and the same name only once. False: left out with everything in it.
    pub fn wants_folder(&mut self, path: &str) -> Result<bool, PackageError> {
        if litter(path) {
            return Ok(false);
        }
        check_path(path)?;
        let before = self
            .seen
            .insert(path.to_ascii_lowercase(), format!("{path}/"));
        match before {
            None => Ok(true),
            Some(other) => fail(
                "case",
                tr!(
                    "{a} 和 {b} 在不分大小写的系统上是同一个名字",
                    a = path,
                    b = other.trim_end_matches('/')
                ),
            ),
        }
    }

    /// Takes the content of a path [`Collector::wants`] said yes to.
    pub fn add(&mut self, path: &str, content: Vec<u8>) -> Result<(), PackageError> {
        if content.len() as u64 > self.room() {
            return too_big();
        }
        self.bytes += content.len() as u64;
        self.files.insert(path.to_owned(), content.into());
        Ok(())
    }

    pub fn done(self) -> Files {
        Files(self.files)
    }
}

pub fn too_big<T>() -> Result<T, PackageError> {
    fail("too-big", tr!("太大：最多 {n} MB", n = MAX_BYTES >> 20))
}

fn io_error(path: &Path, e: &io::Error) -> PackageError {
    PackageError {
        code: "io",
        message: tr!(
            "读不了 {path}：{reason}",
            path = path,
            reason = e.to_string()
        ),
    }
}

impl Files {
    pub fn get(&self, path: &str) -> Option<&Arc<[u8]>> {
        self.0.get(path)
    }

    /// The text of a file (None: not there, or not UTF-8).
    pub fn text(&self, path: &str) -> Option<&str> {
        std::str::from_utf8(self.0.get(path)?).ok()
    }

    pub fn paths(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &Arc<[u8]>)> {
        self.0.iter().map(|(k, v)| (k.as_str(), v))
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn bytes(&self) -> u64 {
        self.0.values().map(|v| v.len() as u64).sum()
    }

    /// The files under `dir`, by their paths inside it (`""`: all of them).
    pub fn under(&self, dir: &str) -> Files {
        if dir.is_empty() {
            return self.clone();
        }
        let prefix = format!("{dir}/");
        Files(
            self.0
                .iter()
                .filter_map(|(k, v)| Some((k.strip_prefix(&prefix)?.to_owned(), v.clone())))
                .collect(),
        )
    }

    /// A folder's files. A link (or junction) anywhere in it is refused, not followed.
    pub fn read_folder(dir: &Path) -> Result<Files, PackageError> {
        let mut c = Collector::default();
        let mut entries = 0usize;
        let mut queue: Vec<(PathBuf, String)> = vec![(dir.to_path_buf(), String::new())];
        while let Some((folder, at)) = queue.pop() {
            for e in std::fs::read_dir(&folder).map_err(|e| io_error(&folder, &e))? {
                let e = e.map_err(|e| io_error(&folder, &e))?;
                entries += 1;
                if entries > MAX_FILES * 4 {
                    return fail("too-many", tr!("文件太多：最多 {n} 个", n = MAX_FILES));
                }
                let name = e.file_name();
                let Some(name) = name.to_str() else {
                    let shown = name.to_string_lossy().into_owned();
                    return fail(
                        "path",
                        tr!(
                            "{path}：{why}",
                            path = shown,
                            why = crate::i18n::t("名字不是合法的 Unicode")
                        ),
                    );
                };
                let path = if at.is_empty() {
                    name.to_owned()
                } else {
                    format!("{at}/{name}")
                };
                if litter(&path) {
                    continue;
                }
                let kind = e.file_type().map_err(|err| io_error(&e.path(), &err))?;
                if kind.is_dir() {
                    check_path(&path)?;
                    queue.push((e.path(), path));
                } else if kind.is_file() {
                    if c.wants(&path)? {
                        let file = std::fs::File::open(e.path())
                            .map_err(|err| io_error(&e.path(), &err))?;
                        let mut content = Vec::new();
                        file.take(c.room() + 1)
                            .read_to_end(&mut content)
                            .map_err(|err| io_error(&e.path(), &err))?;
                        c.add(&path, content)?;
                    }
                } else {
                    return fail(
                        "link",
                        tr!("{path} 是链接：插件里只能有普通的文件和文件夹", path = path),
                    );
                }
            }
        }
        Ok(c.done())
    }

    /// The files of a `.skplugin` (a zip). One folder around everything is taken off, as when a
    /// folder is zipped by hand.
    pub fn read_archive(bytes: &[u8]) -> Result<Files, PackageError> {
        let files = super::zip::read(bytes)?;
        if files.get(super::manifest::FILE).is_none() {
            let mut tops = files.paths().map(|p| p.split('/').next().unwrap_or(""));
            if let Some(top) = tops.next()
                && tops.all(|t| t == top)
                && files
                    .get(&format!("{top}/{}", super::manifest::FILE))
                    .is_some()
            {
                return Ok(files.under(top));
            }
        }
        Ok(files)
    }

    /// A folder or a `.skplugin` file, whichever `path` is.
    pub fn read(path: &Path) -> Result<Files, PackageError> {
        let meta = std::fs::metadata(path).map_err(|e| io_error(path, &e))?;
        if meta.is_dir() {
            // some other folder, perhaps a large one: said at once, without reading it
            if !path.join(super::manifest::FILE).is_file() {
                return fail("manifest", super::manifest::no_manifest());
            }
            return Files::read_folder(path);
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|e| io_error(path, &e))?;
        if bytes.len() as u64 > MAX_BYTES {
            return too_big();
        }
        Files::read_archive(&bytes)
    }

    /// What identifies the content: every file's path, length and SHA-256, in path order, hashed
    /// again. The same files give the same one however they were packed.
    pub fn fingerprint(&self) -> String {
        fingerprint_of(&self.digests())
    }

    /// Every file's length and SHA-256.
    pub fn digests(&self) -> Digests {
        self.0
            .iter()
            .map(|(k, v)| (k.clone(), (v.len() as u64, hex(&Sha256::digest(v)))))
            .collect()
    }

    /// Writes the files into `dir`, a new folder.
    pub fn write(&self, dir: &Path) -> io::Result<()> {
        std::fs::create_dir_all(dir.parent().unwrap_or(dir))?;
        std::fs::create_dir(dir)?;
        for (path, content) in &self.0 {
            // every part was checked: relative, no `..`, no separators of its own
            let file = path
                .split('/')
                .fold(dir.to_path_buf(), |d, part| d.join(part));
            if let Some(parent) = file.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&file, content)?;
        }
        Ok(())
    }
}

/// Every file's length and SHA-256, by path.
pub type Digests = BTreeMap<String, (u64, String)>;

pub fn fingerprint_of(digests: &Digests) -> String {
    let mut h = Sha256::new();
    for (path, (len, sha)) in digests {
        h.update(path.as_bytes());
        h.update([0]);
        h.update(len.to_string().as_bytes());
        h.update([0]);
        h.update(sha.as_bytes());
        h.update(b"\n");
    }
    hex(&h.finalize())
}

/// What differs between two sets of files: a sign (`+` new, `-` gone, `~` changed) and the path.
pub fn differences(before: &Digests, now: &Digests) -> Vec<(char, String)> {
    let mut out: Vec<(char, String)> = now
        .iter()
        .filter_map(|(p, d)| match before.get(p) {
            None => Some(('+', p.clone())),
            Some(b) if b != d => Some(('~', p.clone())),
            Some(_) => None,
        })
        .collect();
    out.extend(
        before
            .keys()
            .filter(|p| !now.contains_key(*p))
            .map(|p| ('-', p.clone())),
    );
    out.sort_by(|a, b| a.1.cmp(&b.1));
    out
}

pub fn sha256(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

#[cfg(test)]
#[path = "tests/package.rs"]
mod tests;
