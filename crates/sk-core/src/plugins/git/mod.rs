//! A plugin from a git repository (docs/plugins.md, section 8.4): what goes over the wire and what
//! comes back, as pure functions. Nothing in here connects to anything (`sk_server::plugins::repo`
//! does) or writes a file; everything it reads may have been made to do harm.
//!
//! - [`repository`] the address a user types, and when two are the same repository
//! - [`wire`] git's protocol, version 2: the refs, one commit without its history
//! - [`pack`] the objects of a pack file, each checked against its own id
//! - [`tree`] the files of a folder of a commit
//!
//! From the commit's id down everything is checked by content: whoever is in the middle can leave
//! something out (then it fails), not change it. The ids are SHA-1, computed by a version that
//! notices the known ways to make two contents with one id.

pub mod pack;
pub mod repository;
pub mod tree;
pub mod wire;

use crate::tr;

pub use super::package::PackageError as Error;

fn fail<T>(code: &'static str, message: String) -> Result<T, Error> {
    Err(Error { code, message })
}

/// What was sent isn't what git sends: broken, cut short, or made up.
fn garbled<T>(what: &str) -> Result<T, Error> {
    fail("garbled", tr!("仓库给的数据读不懂（{what}）", what = what))
}

fn too_much<T>(what: &str) -> Result<T, Error> {
    fail("too-big", tr!("仓库太大：{what}", what = what))
}

/// An object's id.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Oid([u8; 20]);

impl Oid {
    /// 40 hexadecimal digits, lower case.
    pub fn parse(text: &[u8]) -> Option<Oid> {
        if text.len() != 40 {
            return None;
        }
        let digit = |b: u8| match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            _ => None,
        };
        let mut out = [0; 20];
        for (o, [high, low]) in out.iter_mut().zip(text.as_chunks::<2>().0) {
            *o = digit(*high)? << 4 | digit(*low)?;
        }
        Some(Oid(out))
    }

    pub fn bytes(&self) -> &[u8; 20] {
        &self.0
    }

    fn from_bytes(bytes: &[u8]) -> Option<Oid> {
        Some(Oid(bytes.try_into().ok()?))
    }
}

impl std::fmt::Display for Oid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.iter().try_for_each(|b| write!(f, "{b:02x}"))
    }
}

impl std::fmt::Debug for Oid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Display::fmt(self, f)
    }
}

#[cfg(test)]
mod tests;
