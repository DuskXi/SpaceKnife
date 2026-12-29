//! A catalog in a folder of this computer, signed with a key that everybody has: to try out what the
//! user sees of the official plugins, from finding one to a newer version and back, before there is
//! anything to fetch (`tools/plugins/test_catalog.mjs` makes the folder). Only in a program built for
//! it (the cargo feature `test-catalog`), and only with a home of its own: what such a program takes
//! for official must not be so for the user's. `tools/package_checks.mjs` looks for [`MARK`] in every
//! file that a release ships.

use sk_core::plugins::signed::Keys;

use super::shelf::LocalCatalog;

/// The keys that `spaceknife-cli plugin paper` takes a signature by.
#[cfg(not(feature = "test-catalog"))]
pub const KEYS: Keys = Keys::OURS;

#[cfg(not(feature = "test-catalog"))]
pub fn from_env() -> Option<LocalCatalog> {
    None
}

#[cfg(feature = "test-catalog")]
pub const MARK: &str = "SPACEKNIFE-TRYOUT-CATALOG";

/// Their private halves are made from words that are in the tool.
#[cfg(feature = "test-catalog")]
pub const KEYS: Keys = {
    use sk_core::plugins::signed::{Key, Pair};
    Keys {
        official: Some(Pair {
            used: Key {
                name: "tryout-1",
                public: [
                    249, 34, 167, 124, 24, 145, 94, 2, 73, 77, 14, 22, 3, 99, 199, 84, 34, 26, 135,
                    172, 192, 67, 7, 168, 122, 99, 119, 252, 35, 171, 250, 217,
                ],
            },
            spare: Key {
                name: "tryout-2",
                public: [
                    196, 142, 235, 65, 170, 228, 138, 48, 212, 87, 175, 28, 160, 126, 227, 132,
                    222, 6, 63, 152, 35, 91, 22, 128, 2, 169, 8, 199, 100, 186, 52, 71,
                ],
            },
        }),
        listed: None,
    }
};

#[cfg(feature = "test-catalog")]
pub fn from_env() -> Option<LocalCatalog> {
    let folder = std::env::var_os("SPACEKNIFE_TRYOUT_CATALOG").filter(|f| !f.is_empty())?;
    if std::env::var_os("SPACEKNIFE_HOME").is_none_or(|h| h.is_empty()) {
        tracing::error!("{MARK}: not used without a SPACEKNIFE_HOME of its own");
        return None;
    }
    tracing::info!("{MARK}: official plugins come from {}", folder.display());
    Some(LocalCatalog {
        keys: KEYS,
        places: Vec::new(),
        folder: Some(folder.into()),
        start: std::time::Duration::from_secs(1),
    })
}
