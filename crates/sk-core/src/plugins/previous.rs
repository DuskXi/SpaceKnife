//! The version before the installed one, kept to go back to without the network (docs/plugins.md,
//! section 8.5): its files, its record, and the data as it was before the update.
//!
//! `plugin-previous/<id>/<the start of its fingerprint>/{files,data}`; its record is in the
//! registry. The folder's name says which record it belongs to: after a power cut one without the
//! other is found out and not used.
//!
//! There is one place only. An update goes on from the data, so nothing is lost when the one before
//! that goes. But after the user went back, what is kept has data of its own: before that goes they
//! are told ([`Plugins::loses`]).

use std::cell::Cell;
use std::io;
use std::path::{Path, PathBuf};

use super::manifest::Manifest;
use super::package::Files;
use super::registry::{self, Record, Registry};
use super::vault::name_of;
use super::{
    Aside, Dirs, Error, Plugins, error, io_error, not_installed, remove, rename, rename_if_there,
};
use crate::tr;

/// The dialog is of something that isn't so any more.
pub(super) fn changed_since() -> Error {
    Error {
        code: "changed",
        message: tr!("它刚被别的窗口改过"),
    }
}

impl Dirs {
    fn previous_of(&self, id: &str) -> PathBuf {
        self.data.join("plugin-previous").join(id)
    }

    pub(super) fn previous(&self, id: &str, record: &Record) -> PathBuf {
        let letters = record.fingerprint.chars();
        let name: String = letters
            .filter(char::is_ascii_alphanumeric)
            .take(16)
            .collect();
        self.previous_of(id).join(name)
    }
}

/// Copies a folder of plain files; one that isn't there makes none.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let entries = match std::fs::read_dir(from) {
        Ok(e) => e,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    std::fs::create_dir_all(to)?;
    for e in entries {
        let e = e?;
        let (kind, to) = (e.file_type()?, to.join(e.file_name()));
        if kind.is_dir() {
            copy(&e.path(), &to)?;
        } else if kind.is_file() {
            std::fs::copy(e.path(), to)?;
        }
    }
    Ok(())
}

/// The record of `was` (`m`) as it is gone back to from `now` (`newer`). Its settings are those of
/// then, but what the user took away since stays taken away.
fn again(was: Record, m: &Manifest, now: &Record, newer: Option<&Manifest>) -> Record {
    let mut r = was;
    for (name, allowed) in &mut r.permissions {
        *allowed &= now.permissions.get(name) != Some(&false);
    }
    for (endpoint, ticked) in &mut r.addresses {
        *ticked &= now.addresses.get(endpoint) != Some(&false);
    }
    r.hide_home |= now.hide_home;
    r.ask_basket |= now.ask_basket;
    // nothing goes to an address the user has replaced or taken out since: theirs are those of now,
    // but for one the newer version did not ask them for
    let theirs = |m: &Manifest, k: &str| m.endpoint(k).is_some_and(|e| e.url.is_empty());
    r.endpoints
        .retain(|k, _| newer.is_some_and(|n| !theirs(n, k)));
    let typed = now.endpoints.iter().filter(|(k, _)| theirs(m, k));
    r.endpoints
        .extend(typed.map(|(k, to)| (k.clone(), to.clone())));
    // the keys there are now were typed for the address the newer record says: when that isn't the
    // one of then, the user is asked before one goes there (section 7.3)
    r.secrets = now.secrets.clone();
    r.secrets.retain(|k, _| m.secret(k).is_some());
    r.seen.extend(now.seen.iter().cloned());
    r.enabled = now.enabled;
    r.enabled_at = chrono::Utc::now().timestamp();
    r
}

impl Plugins {
    /// Before an update, under the lock: the data as it is now is put beside the place its version's
    /// files go to.
    pub(super) fn keep_data(&self, id: &str, before: &Record) -> io::Result<()> {
        let place = self.dirs.previous(id, before);
        remove(&place)?;
        std::fs::create_dir_all(&place)?;
        copy(&self.dirs.storage(id), &place.join("data"))
    }

    /// After an update: the files that were moved aside go there too, and what was kept before
    /// goes. When that fails there is nothing to go back to; the update is done all the same.
    pub(super) fn keep_files(&self, id: &str, before: &Record, aside: &Path) {
        let place = self.dirs.previous(id, before);
        if let Err(e) = rename_if_there(aside, &place.join("files")) {
            tracing::warn!("plugin {id}: the version before can't be kept: {e}");
        }
        self.forget_previous(id, Some(&place));
    }

    /// Removes what was kept of `id`, but for `keep`.
    pub(super) fn forget_previous(&self, id: &str, keep: Option<&Path>) {
        let of = self.dirs.previous_of(id);
        for e in std::fs::read_dir(&of).into_iter().flatten().flatten() {
            if Some(e.path().as_path()) != keep {
                remove(&e.path()).ok();
            }
        }
        if keep.is_none() {
            remove(&of).ok();
        }
    }

    /// Under the lock: a going back that was interrupted had put what is kept in the plugin's place;
    /// from there it comes back (`what`: "files" or "data").
    pub(super) fn kept_again(&self, r: &Registry, id: &str, place: &Path, what: &str) {
        if let Some(p) = r.previous.get(id) {
            let to = self.dirs.previous(id, p);
            std::fs::create_dir_all(&to).ok();
            rename_if_there(place, &to.join(what)).ok();
        }
    }

    /// Under the lock: what is kept without a record for it goes.
    pub(super) fn sweep_previous(&self, r: &Registry) {
        let dir = self.dirs.data.join("plugin-previous");
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let id = e.file_name().to_string_lossy().into_owned();
            let keep = r.previous.get(&id).map(|p| self.dirs.previous(&id, p));
            self.forget_previous(&id, keep.as_deref());
        }
    }

    /// The version whose data is gone for good when a plugin with this fingerprint takes the place of
    /// `now`: `kept`, when the user went back from it. "": none.
    pub(super) fn loses(
        &self,
        id: &str,
        (now, kept): (&Record, Option<&Record>),
        fingerprint: &str,
    ) -> String {
        let there = |k: &&Record| self.dirs.previous(id, k).join("files").is_dir();
        // (the same files once more change nothing about it)
        let k = kept.filter(|k| k.apart && now.fingerprint != fingerprint);
        k.filter(there)
            .map_or_else(String::new, |k| k.version.clone())
    }

    /// The version there is to go back to.
    pub fn previous(&self, id: &str) -> Option<Record> {
        let r = self.inner.lock().previous.get(id).cloned()?;
        let there = self.dirs.previous(id, &r).join("files").is_dir();
        there.then_some(r)
    }

    /// Goes back to the version before, with its settings and what it had stored then; the one there
    /// is now becomes the one to go back to. Nothing is fetched.
    pub fn rollback(&self, id: &str) -> Result<(), Error> {
        let (Some(now), Some(to)) = (self.get(id), self.previous(id)) else {
            return not_installed(id);
        };
        let from = self.dirs.previous(id, &to);
        let files = Files::read_folder(&from.join("files"))?;
        if files.fingerprint() != to.fingerprint {
            return error("changed", tr!("留着的那一版被改过，不能退回去"));
        }
        // it may have been kept by a program that ran other plugins than this one
        let m = Manifest::read_for(&files, &self.host).map_err(|r| Error {
            code: "manifest",
            message: r.problems.join("\n"),
        })?;
        if let Some(why) = m.unfit(&self.host) {
            return error("refused", why);
        }
        let aside = Aside::new(&self.dirs, id);
        let there = self.dirs.previous(id, &now.record);
        let (place, data) = (self.dirs.files(id), self.dirs.storage(id));
        let moved = Cell::new((false, false));
        let swap = |r: &mut Registry| -> io::Result<Vec<String>> {
            self.sweep(r);
            let (is, was) = (r.plugins.get(id).cloned(), r.previous.get(id).cloned());
            let (Some(mut is), Some(was)) = (is, was) else {
                return Err(io::ErrorKind::Interrupted.into());
            };
            if is.fingerprint != now.record.fingerprint || was.fingerprint != to.fingerprint {
                return Err(io::ErrorKind::Interrupted.into());
            }
            aside.begin_back(r);
            aside.move_files()?;
            aside.move_data()?;
            rename(&from.join("files"), &place)?;
            moved.set((true, false));
            rename_if_there(&from.join("data"), &data)?;
            moved.set((true, true));
            registry::write(
                &self.dirs.digests(id),
                &serde_json::to_string(&files.digests())?,
            )?;
            let mut back = again(was, &m, &is, now.manifest.as_deref());
            (back.apart, is.apart) = (false, true);
            let gone = is.secrets.iter();
            let gone = gone.filter(|(k, _)| !back.secrets.contains_key(*k));
            let gone = gone.map(|(k, b)| name_of(id, k, b)).collect();
            r.plugins.insert(id.to_owned(), back);
            r.previous.insert(id.to_owned(), is);
            Ok(gone)
        };
        let undo = || {
            // only what came from there goes back there
            let (files, stored) = moved.get();
            if files {
                rename_if_there(&place, &from.join("files")).ok();
            }
            if stored {
                rename_if_there(&data, &from.join("data")).ok();
            }
            aside.put_back();
        };
        let done = registry::change_or(&self.dirs.registry, swap, undo);
        let (gone, _) = done.map_err(|e| match e.kind() {
            io::ErrorKind::Interrupted => changed_since(),
            _ => io_error(&e),
        })?;
        // written: the newer one's files and data are now what is kept
        remove(&there).ok();
        let kept = std::fs::create_dir_all(&there)
            .and_then(|()| rename_if_there(&aside.aside(&place), &there.join("files")))
            .and_then(|()| rename_if_there(&aside.aside(&data), &there.join("data")));
        if let Err(e) = kept {
            tracing::warn!("plugin {id}: the newer version can't be kept: {e}");
        }
        aside.drop_all();
        self.forget_previous(id, Some(&there));
        for secret in gone {
            self.vault.forget(&secret).ok();
        }
        self.reload();
        Ok(())
    }
}
