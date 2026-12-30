//! The three files the program takes from its own places, and whose signature is on them
//! (docs/plugins.md, section 8.6). The signature is in the file it is for:
//!
//! `{ "signed": "<the file's own JSON, as text>", "signatures": [{ "key": "…", "sig": "<base64>" }] }`
//!
//! What is signed (Ed25519) is three lines: `SpaceKnife plugins`, the file's name ([`Paper::name`]),
//! the text. So a signature for one of them is none for another. Nothing in the text is looked at
//! before a signature on it was found good.

use base64::Engine as _;
use ring::signature::{ED25519, UnparsedPublicKey};
use serde::Deserialize;

use crate::tr;

/// Longest file taken.
pub const MAX_BYTES: usize = 4 << 20;
/// Signatures looked at in one file.
const MAX_SIGNATURES: usize = 8;

/// The files there are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Paper {
    /// what is known against certain plugins, of every source
    Advisories,
    Official,
    Listed,
}

impl Paper {
    /// In what is signed, and in [`super::shelf`]'s notes: never changed.
    pub const fn name(self) -> &'static str {
        match self {
            Paper::Advisories => "advisories",
            Paper::Official => "official",
            Paper::Listed => "listed",
        }
    }

    /// Where it is, below one of the places.
    pub const fn path(self) -> &'static str {
        match self {
            Paper::Advisories => "advisories.json",
            Paper::Official => "v1/official.json",
            Paper::Listed => "v1/listed.json",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Key {
    pub name: &'static str,
    pub public: [u8; 32],
}

/// The key that is used, and the one kept offline for the day the first is lost: once a file with
/// that one's signature was seen, the first is good for nothing any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pair {
    pub used: Key,
    pub spare: Key,
}

/// Who may sign what. The listed plugins' keys can sign nothing else.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Keys {
    pub official: Option<Pair>,
    pub listed: Option<Pair>,
}

impl Keys {
    /// The keys built into the program. The repository's owner made them and has the private halves; the
    /// first is also in `.github/workflows/plugins.yml` (tools/tests/plugin_catalog.test.mjs). There
    /// are none for listed plugins yet: their catalog isn't asked for.
    pub const OURS: Keys = Keys {
        official: Some(Pair {
            used: Key {
                name: "official-1",
                public: [
                    232, 195, 181, 202, 70, 115, 175, 215, 233, 109, 79, 245, 90, 227, 183, 158,
                    15, 111, 92, 209, 18, 148, 249, 137, 106, 143, 61, 161, 196, 57, 138, 81,
                ],
            },
            spare: Key {
                name: "official-2",
                public: [
                    74, 253, 54, 181, 234, 26, 226, 216, 22, 31, 154, 108, 168, 215, 52, 244, 17,
                    72, 64, 120, 100, 87, 24, 173, 83, 52, 28, 199, 157, 33, 78, 44,
                ],
            },
        }),
        listed: None,
    };

    pub const fn of(&self, paper: Paper) -> Option<&Pair> {
        match paper {
            Paper::Advisories | Paper::Official => self.official.as_ref(),
            Paper::Listed => self.listed.as_ref(),
        }
    }
}

/// A file with a good signature.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Opened {
    pub text: String,
    /// signed (also) with the spare key
    pub spare: bool,
    /// goes up with every edition of the file
    pub serial: u64,
}

#[derive(Deserialize)]
struct Envelope {
    signed: String,
    signatures: Vec<Signature>,
}

#[derive(Deserialize)]
struct Signature {
    key: String,
    sig: String,
}

/// The bytes a signature is for.
pub fn message(paper: Paper, text: &str) -> Vec<u8> {
    format!("SpaceKnife plugins\n{}\n{text}", paper.name()).into_bytes()
}

/// Reads such a file. The error is for the user.
pub fn open(paper: Paper, bytes: &[u8], keys: &Pair) -> Result<Opened, String> {
    if bytes.len() > MAX_BYTES {
        return Err(tr!("文件太大"));
    }
    let e: Envelope = serde_json::from_slice(bytes).map_err(|_| tr!("文件读不懂"))?;
    let message = message(paper, &e.signed);
    let good = |key: &Key| {
        let mut of_it = e.signatures.iter().take(MAX_SIGNATURES);
        of_it.any(|s| {
            s.key == key.name
                && base64::engine::general_purpose::STANDARD
                    .decode(&s.sig)
                    .is_ok_and(|sig| {
                        UnparsedPublicKey::new(&ED25519, key.public)
                            .verify(&message, &sig)
                            .is_ok()
                    })
        })
    };
    let spare = good(&keys.spare);
    if !spare && !good(&keys.used) {
        return Err(tr!("签名不对"));
    }
    #[derive(Deserialize)]
    struct Head {
        serial: u64,
    }
    let head: Head = serde_json::from_str(&e.signed).map_err(|_| tr!("文件读不懂"))?;
    Ok(Opened {
        serial: head.serial,
        text: e.signed,
        spare,
    })
}
