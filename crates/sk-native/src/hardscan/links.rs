//! Hard links counted once while a scan runs (spaceknife.scan.scanner.Scanner._fold): the
//! `(dev, ino)` of every file that may have more than one name and was already counted, kept
//! across the scan's slices.
//!
//! Two kinds of rows can be another name of a counted file:
//!
//! - `nlink > 1`: the listing says so (POSIX). Few, so their `(dev, ino)` go into a set;
//! - `nlink == 0`: the listing gives the file's id but not how many names it has (NTFS, ReFS).
//!   That is every file of the volume, so a bit each, in blocks of 512 ids (80 bytes with their
//!   key). NTFS's ids are record numbers, which lie close together: about 1.3 MB for 8 million
//!   files. ReFS's lie together folder by folder: 1.2 bytes a file, counted on 80,000 files.
//!
//! What is marked while the scan runs depends on which name came in first, which differs from run
//! to run. [`LinkSet::repeated`] names the files found under several names; once the tree is
//! complete the store settles which of them counts (`sk_store::links`).

use crate::columns::ino_key;
use crate::util::{FxHashMap, FxHashSet};

use super::Entries;
use super::common::{flag, kind};

/// Ids one block of bits covers, as a shift: small, since a folder's files are often few and
/// number on from where the folder's earlier files stopped.
const BLOCK: u32 = 9;
type Bits = [u64; 1 << (BLOCK - 6)];

/// The files a scan has counted, across its slices (see the module docs).
#[derive(Default, Debug, Clone)]
pub struct LinkSet {
    seen: FxHashSet<(u64, u64)>,
    /// `nlink == 0` rows: `(dev, key >> BLOCK)` -> a bit per id
    ids: FxHashMap<(u64, u64), Bits>,
    /// `ino_key` of every file seen under a second name
    repeated: FxHashSet<u64>,
}

impl LinkSet {
    pub fn new() -> Self {
        Self::default()
    }

    /// Goes through a slice's entries in order: a file that may have more than one name
    /// (`nlink > 1`, or 0: not known) whose `(dev, ino)` was counted before (earlier in this
    /// slice or in an earlier one) gets [`flag::HARDLINK_DUP`] in `flags`; the first one is
    /// remembered. Returns how many were marked.
    ///
    /// # Panics
    /// When the columns differ in length.
    pub fn mark(
        &mut self,
        dev: &[u64],
        ino: &[u64],
        nlink: &[u16],
        kinds: &[u8],
        flags: &mut [u32],
    ) -> usize {
        let n = flags.len();
        assert!(
            [dev.len(), ino.len(), nlink.len(), kinds.len()]
                .iter()
                .all(|&len| len == n),
            "LinkSet::mark: columns differ in length"
        );
        let mut marked = 0;
        for i in 0..n {
            if nlink[i] == 1 || kinds[i] != kind::FILE {
                continue;
            }
            let first = if nlink[i] == 0 {
                ino[i] == 0 || self.first_id(dev[i], ino_key(ino[i]))
            } else {
                self.seen.insert((dev[i], ino[i]))
            };
            if !first {
                flags[i] |= flag::HARDLINK_DUP;
                self.repeated.insert(ino_key(ino[i]));
                marked += 1;
            }
        }
        marked
    }

    /// Sets the bit of an id; whether it was clear.
    #[inline]
    fn first_id(&mut self, dev: u64, key: u64) -> bool {
        let block = self.ids.entry((dev, key >> BLOCK)).or_default();
        let at = (key & ((1 << BLOCK) - 1)) as usize;
        let (word, bit) = (&mut block[at / 64], 1u64 << (at % 64));
        let first = *word & bit == 0;
        *word |= bit;
        first
    }

    /// [`LinkSet::mark`] over a slice's entry columns.
    pub fn mark_entries(&mut self, e: &mut Entries) -> usize {
        self.mark(&e.dev, &e.ino, &e.nlink, &e.kind, &mut e.flags)
    }

    /// The [`ino_key`] of every file marked at least once, in no order (files of different
    /// volumes may share one).
    pub fn repeated(&self) -> Vec<u64> {
        self.repeated.iter().copied().collect()
    }

    /// Files remembered because their listing said they have several names.
    pub fn len(&self) -> usize {
        self.seen.len()
    }

    pub fn is_empty(&self) -> bool {
        self.seen.is_empty() && self.ids.is_empty()
    }

    pub fn contains(&self, dev: u64, ino: u64) -> bool {
        self.seen.contains(&(dev, ino))
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }
}
