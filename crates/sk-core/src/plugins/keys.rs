//! The users' keys and the plugins they are for: whether one is still there, where they are kept,
//! moving them (docs/plugins.md, section 7.3). [`super::vault`] does the keeping.

use std::cell::RefCell;
use std::io;

use super::registry;
use super::vault::{Fail, Kept, name_of};
use super::{Error, Installed, KeyState, Plugins, error, io_error};
use crate::tr;

/// Shortest passphrase taken: against whoever finds the drive, not to look like rules.
const SHORTEST: usize = 6;
const LONGEST: usize = 200;

/// What the plugins page says about where the keys are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyPlaces {
    pub offers: Vec<Kept>,
    /// where the next one goes
    pub place: Kept,
    /// why the system's credential store can't be had; "" when it can
    pub no_system: String,
    /// there is a file with a passphrase, and it has to be typed
    pub sealed: bool,
    pub locked: bool,
}

fn fail(e: Fail) -> Error {
    match e {
        Fail::Locked => Error {
            code: "locked",
            message: tr!("先输入口令"),
        },
        Fail::Io(e) => Error {
            code: "io",
            message: tr!("密钥存不进去：{reason}", reason = e.to_string()),
        },
    }
}

impl Plugins {
    /// [`Installed::secret`], and whether the key is still where it was put: a portable copy that
    /// kept it only until it ended, another computer, an entry somebody deleted.
    pub fn key_state(&self, p: &Installed, secret: &str) -> KeyState {
        let state = p.secret(secret);
        if state == KeyState::None {
            return state;
        }
        let kept = p.record.secrets.get(secret);
        let there = kept.and_then(|b| Kept::parse(&b.kept));
        let there = kept.zip(there);
        match there.is_some_and(|(b, k)| self.vault.has(k, &name_of(&p.id, secret, b))) {
            true => state,
            false => KeyState::Gone,
        }
    }

    /// The key itself, for a request to the address it is for.
    pub fn key(&self, p: &Installed, secret: &str) -> Result<Option<String>, Fail> {
        let kept = p.record.secrets.get(secret);
        let Some((b, kept)) = kept.and_then(|b| Some((b, Kept::parse(&b.kept)?))) else {
            return Ok(None);
        };
        self.vault.get(kept, &name_of(&p.id, secret, b))
    }

    pub fn key_places(&self) -> KeyPlaces {
        let (offers, no_system) = self.vault.offers();
        let (sealed, locked) = self.vault.sealed();
        KeyPlaces {
            place: self.vault.place(&offers),
            offers,
            no_system,
            sealed,
            locked,
        }
    }

    /// Saves a key where the user wants the keys. The record comes first: a key without one is what a
    /// power cut left, and swept at the next start ([`super::vault::Vault::clean`]).
    pub(super) fn put_key(
        &self,
        id: &str,
        secret: &str,
        value: &str,
        mut of: registry::Bound,
    ) -> Result<(), Error> {
        let before = self.get(id);
        let before = before.and_then(|p| p.record.secrets.get(secret).cloned());
        let place = self.key_places().place;
        place.as_str().clone_into(&mut of.kept);
        let name = name_of(id, secret, &of);
        self.fill(id, |_, r| {
            r.secrets.insert(secret.to_owned(), of.clone());
            true
        })?;
        if let Err(e) = self.vault.set(place, &name, value) {
            self.fill(id, |_, r| {
                match &before {
                    Some(b) => r.secrets.insert(secret.to_owned(), b.clone()),
                    None => r.secrets.remove(secret),
                };
                true
            })?;
            return Err(fail(e));
        }
        for other in Kept::ALL.into_iter().filter(|k| *k != place) {
            if let Err(e) = self.vault.forget_in(other, &name) {
                tracing::warn!("the key {name} is still in {}: {e}", other.as_str());
            }
        }
        // the one before, when it was for something else
        let old = before.map(|b| name_of(id, secret, &b));
        if let Some(old) = old.filter(|old| *old != name) {
            self.vault.forget(&old).ok();
        }
        self.load(self.on());
        Ok(())
    }

    /// The user says that a key may go to the address its endpoint has now: from then on it is kept
    /// for that one.
    pub fn confirm_secret(&self, id: &str, secret: &str) -> Result<(), Error> {
        let Some(p) = self.get(id) else {
            return super::not_installed(id);
        };
        let now = p.manifest.as_ref().and_then(|m| {
            let s = m.secret(secret)?;
            Some((p.address_there(&s.endpoint)?.0.url(), s.how()))
        });
        let was = p.record.secrets.get(secret);
        let (Some(_), Some((to, how))) = (was, now) else {
            return error("refused", tr!("清单里没有这一项"));
        };
        let Some(value) = self.key(&p, secret).map_err(fail)? else {
            return error("refused", tr!("密钥已经不在了，要重新填"));
        };
        let kept = String::new();
        self.put_key(id, secret, &value, registry::Bound { to, how, kept })
    }

    /// The passphrase, typed by the user: right, and the keys can be had until the program ends.
    pub fn unlock_keys(&self, passphrase: &str) -> Result<(), Error> {
        match self.vault.unlock(passphrase) {
            Ok(true) => Ok(()),
            Ok(false) => error("passphrase", tr!("口令不对")),
            Err(e) => Err(fail(Fail::Io(e))),
        }
    }

    /// Keeps the keys there from now on: those that are elsewhere are moved, and nothing stays
    /// behind. `passphrase`: for [`Kept::Sealed`], a new one or that of the file there is.
    pub fn keep_keys(&self, to: Kept, passphrase: &str) -> Result<(), Error> {
        let places = self.key_places();
        if !places.offers.contains(&to) {
            return error("refused", tr!("这里不能这样存"));
        }
        let mut made = false;
        if to == Kept::Sealed {
            if places.sealed {
                if places.locked {
                    self.unlock_keys(passphrase)?;
                }
            } else {
                let len = passphrase.chars().count();
                if !(SHORTEST..=LONGEST).contains(&len) {
                    return error(
                        "refused",
                        tr!(
                            "口令要 {short} 到 {long} 个字",
                            short = SHORTEST,
                            long = LONGEST
                        ),
                    );
                }
                self.vault.seal(passphrase).map_err(|e| fail(Fail::Io(e)))?;
                made = true;
            }
        }
        let undo_file = |e: Error| {
            if made {
                self.vault.drop_sealed().ok();
            }
            e
        };
        // name → where it was
        let moved: RefCell<Vec<(String, Kept)>> = RefCell::default();
        let why = RefCell::new(None);
        let done = registry::change_or(
            &self.dirs.registry,
            |r| {
                for (id, p) in &mut r.plugins {
                    for (secret, b) in &mut p.secrets {
                        let Some(from) = Kept::parse(&b.kept).filter(|k| *k != to) else {
                            continue;
                        };
                        let name = name_of(id, secret, b);
                        let value = self.vault.get(from, &name);
                        let put = value.and_then(|v| match v {
                            None => Ok(false), // gone already: it stays "to be typed again"
                            Some(v) => self.vault.set(to, &name, &v).map(|()| true),
                        });
                        match put {
                            Ok(false) => {}
                            Ok(true) => {
                                to.as_str().clone_into(&mut b.kept);
                                moved.borrow_mut().push((name, from));
                            }
                            Err(e) => {
                                *why.borrow_mut() = Some(fail(e));
                                return Err(io::Error::other("a key could not be moved"));
                            }
                        }
                    }
                }
                Ok(())
            },
            || {
                for (name, _) in moved.borrow().iter() {
                    self.vault.forget_in(to, name).ok();
                }
            },
        );
        if let Err(e) = done {
            return Err(undo_file(why.take().unwrap_or_else(|| io_error(&e))));
        }
        // written: now the old ones
        let mut left = None;
        for (name, from) in moved.borrow().iter() {
            if let Err(e) = self.vault.forget_in(*from, name) {
                left = Some((from.as_str(), e));
            }
        }
        if to != Kept::Sealed && self.vault.sealed_names().is_empty() {
            self.vault.drop_sealed().map_err(|e| fail(Fail::Io(e)))?;
        }
        self.vault.choose(to).map_err(|e| fail(Fail::Io(e)))?;
        self.load(self.on());
        match left {
            None => Ok(()),
            Some((from, e)) => error(
                "left",
                tr!(
                    "密钥已经搬过去了，但原来那里（{from}）还有一份没删掉：{reason}",
                    from = place_name(from),
                    reason = e.to_string()
                ),
            ),
        }
    }

    /// A forgotten passphrase: the file goes, and with it the keys in it.
    pub fn drop_sealed_keys(&self) -> Result<(), Error> {
        self.vault.drop_sealed().map_err(|e| fail(Fail::Io(e)))?;
        self.load(self.on());
        Ok(())
    }

    /// Every key of every plugin, of this copy and of any other this user ever had on this computer:
    /// a portable copy's folder can be gone and its keys still there. How many were in the system's
    /// credential store.
    pub fn forget_all_keys(&self) -> Result<usize, Error> {
        let n = self.vault.forget_everything();
        let n = n.map_err(|e| fail(Fail::Io(e)))?;
        let done = registry::change(&self.dirs.registry, |r| {
            let all = r.plugins.values_mut().chain(r.previous.values_mut());
            all.for_each(|p| p.secrets.clear());
            Ok(())
        });
        done.map_err(|e| io_error(&e))?;
        self.load(self.on());
        Ok(n)
    }
}

/// A place in the user's words.
pub fn place_name(kept: &str) -> &'static str {
    use crate::i18n::t;
    match Kept::parse(kept) {
        Some(Kept::System) => t("系统凭据库"),
        Some(Kept::Sealed) => t("用口令加密的文件"),
        Some(Kept::File) => t("没有加密的文件"),
        Some(Kept::Memory) | None => t("这次运行"),
    }
}

/// What could not be deleted is said, or the user takes it for gone.
pub(super) fn still_there(left: Result<(), (Kept, io::Error)>) -> Result<(), Error> {
    left.or_else(|(place, e)| {
        error(
            "left",
            tr!(
                "密钥没有删掉，还在{place}里：{reason}",
                place = place_name(place.as_str()),
                reason = e.to_string()
            ),
        )
    })
}
