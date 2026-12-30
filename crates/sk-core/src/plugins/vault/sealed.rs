//! Keys in a file that goes along with a portable copy, encrypted with a passphrase of the user's
//! (docs/plugins.md, section 7.3).
//!
//! The passphrase becomes a key with Argon2id (its cost and salt are in the file), and each of the
//! plugins' keys is encrypted with that on its own (ChaCha20-Poly1305, a random nonce, its name
//! authenticated along, so that one can't be put in another's place). Which keys there are can be
//! read without the passphrase, what they are can't. A forgotten passphrase is lost: there is no
//! other way in. The passphrase itself is written nowhere, not in a log either.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::rand::{SecureRandom as _, SystemRandom};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize as _, Zeroizing};

/// What a guess costs: 64 MB and three passes, a good part of a second.
pub const COST: Cost = Cost {
    memory: 64 << 10,
    passes: 3,
};
/// A file that asks for more than this was not written by this program.
const MOST: Cost = Cost {
    memory: 1 << 20,
    passes: 20,
};
/// The name under which a fixed text is kept: it tells a wrong passphrase from a right one while
/// there is no key yet. (No plugin's key has a name without `/`.)
const CHECK: &str = "check";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cost {
    /// KiB
    pub memory: u32,
    pub passes: u32,
}

/// The file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sealed {
    format: u32,
    cost: Cost,
    salt: String,
    /// name → nonce and box, base64
    keys: BTreeMap<String, String>,
}

const FORMAT: u32 = 1;

/// What the passphrase became, while the program runs.
pub struct Key(LessSafeKey);

fn broken() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "the file can't be read")
}

pub fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut out = [0; N];
    let made = SystemRandom::new().fill(&mut out);
    made.map_err(|_| io::Error::other("no random numbers"))?;
    Ok(out)
}

fn derive(passphrase: &str, salt: &[u8], cost: Cost) -> io::Result<Key> {
    let params = Params::new(cost.memory, cost.passes, 1, Some(32));
    let params = params.map_err(|_| broken())?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, &mut *key)
        .map_err(|_| broken())?;
    let key = UnboundKey::new(&CHACHA20_POLY1305, &*key).map_err(|_| broken())?;
    Ok(Key(LessSafeKey::new(key)))
}

impl Sealed {
    /// A new one, without keys.
    pub fn new(passphrase: &str, cost: Cost) -> io::Result<(Sealed, Key)> {
        let salt = random::<16>()?;
        let key = derive(passphrase, &salt, cost)?;
        let mut s = Sealed {
            format: FORMAT,
            cost,
            salt: BASE64.encode(salt),
            keys: BTreeMap::new(),
        };
        s.put(&key, CHECK, "SpaceKnife")?;
        Ok((s, key))
    }

    /// The file; None: there is none. One that can't be read is an error, not no file.
    pub fn read(file: &Path) -> io::Result<Option<Sealed>> {
        let bytes = match std::fs::read(file) {
            Ok(b) => b,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let s: Sealed = serde_json::from_slice(&bytes).map_err(|_| broken())?;
        let asks_much = s.cost.memory > MOST.memory || s.cost.passes > MOST.passes;
        if s.format != FORMAT || asks_much {
            return Err(broken());
        }
        Ok(Some(s))
    }

    /// The key, when the passphrase is right.
    pub fn open(&self, passphrase: &str) -> io::Result<Option<Key>> {
        let salt = BASE64.decode(&self.salt).map_err(|_| broken())?;
        let key = derive(passphrase, &salt, self.cost)?;
        Ok(self.opens(&key).then_some(key))
    }

    /// Whether this key is of the passphrase the file has now.
    pub fn opens(&self, key: &Key) -> bool {
        self.take(key, CHECK).is_some()
    }

    pub fn put(&mut self, key: &Key, name: &str, value: &str) -> io::Result<()> {
        let nonce = random::<NONCE_LEN>()?;
        let mut sealed = value.as_bytes().to_vec();
        key.0
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(name.as_bytes()),
                &mut sealed,
            )
            .map_err(|_| io::Error::other("can't be encrypted"))?;
        let whole = [&nonce[..], &sealed].concat();
        self.keys.insert(name.to_owned(), BASE64.encode(whole));
        Ok(())
    }

    pub fn take(&self, key: &Key, name: &str) -> Option<String> {
        let whole = BASE64.decode(self.keys.get(name)?).ok()?;
        let (nonce, sealed) = whole.split_at_checked(NONCE_LEN)?;
        let mut plain = sealed.to_vec();
        let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
        let aad = Aad::from(name.as_bytes());
        let out = key.0.open_in_place(nonce, aad, &mut plain).ok()?;
        let text = std::str::from_utf8(out).ok().map(str::to_owned);
        plain.zeroize();
        text
    }

    pub fn has(&self, name: &str) -> bool {
        name != CHECK && self.keys.contains_key(name)
    }

    pub fn remove(&mut self, name: &str) {
        if name != CHECK {
            self.keys.remove(name);
        }
    }

    /// Of the plugins' keys.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        let all = self.keys.keys().map(String::as_str);
        all.filter(|n| *n != CHECK)
    }
}
