//! The parser vocabulary of this backend: file classes and what this platform does not record
//! (Python `filter/vocab.py`).

use std::sync::Arc;

use parking_lot::Mutex;
use sk_protocol::classes::localized;
use sk_protocol::filter::{AgeField, AttrName, FilterClassInfo, FilterVocab};
use sk_protocol::filter_syntax::{CompiledVocab, default_vocab};

use crate::classtree::Tree;

/// Attributes the scanner does not collect on POSIX (hidden = dot files is collected everywhere).
pub const POSIX_MISSING_ATTRS: [AttrName; 10] = [
    AttrName::Archive,
    AttrName::System,
    AttrName::Readonly,
    AttrName::Compressed,
    AttrName::Encrypted,
    AttrName::Offline,
    AttrName::Temporary,
    AttrName::Notindexed,
    AttrName::Sparse,
    AttrName::Ads,
];

/// The built-in vocabulary with this platform's unsupported attributes and ages.
pub fn platform_base() -> FilterVocab {
    let mut v = default_vocab();
    if cfg!(windows) {
        v.unsupported_attrs = vec![AttrName::Ads]; // alternate data streams are not collected yet
    } else {
        v.unsupported_attrs = POSIX_MISSING_ATTRS.to_vec();
        if cfg!(target_os = "linux") {
            v.unsupported_attrs.push(AttrName::Cloud); // the clients there leave no mark on a file
            v.unsupported_ages = vec![AgeField::Create]; // no birth time from stat() on Linux
        }
    }
    v
}

/// The vocabulary with the class table `classes` as shown in `language` (built-in classes the user
/// has not renamed take their English names in English), and what is in them (`tree`).
pub fn platform_vocab(classes: &[FilterClassInfo], language: &str, tree: &Tree) -> FilterVocab {
    let mut v = platform_base();
    v.classes = classes.iter().map(|c| localized(c, language)).collect();
    v.kinds = tree.words(language.starts_with("zh"));
    v
}

type Current = Option<((u64, u64, String), Arc<CompiledVocab>)>;

static CURRENT: Mutex<Current> = Mutex::new(None);

/// [`platform_vocab`] compiled, the same object until the tree or `(version, language)` changes (`version`:
/// the class table's, bumped whenever it changes).
pub fn compiled_vocab(
    classes: &[FilterClassInfo],
    version: u64,
    language: &str,
    tree: &Tree,
) -> Arc<CompiledVocab> {
    let mut cur = CURRENT.lock();
    if let Some((key, v)) = &*cur
        && (key.0, key.1) == (version, tree.version)
        && key.2 == language
    {
        return v.clone();
    }
    let v = Arc::new(CompiledVocab::new(platform_vocab(classes, language, tree)));
    *cur = Some(((version, tree.version, language.to_owned()), v.clone()));
    v
}
