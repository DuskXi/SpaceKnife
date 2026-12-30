//! A pack file (gitformat-pack): its objects, whole, by the ids their contents give.
//!
//! A few hundred bytes can unfold to anything: what an object says it is long is counted before
//! room is made for it, all objects count (also those nobody asks for later), and so does what a
//! delta makes of its base.

use std::collections::HashMap;

use flate2::{Decompress, FlushDecompress, Status};
use sha1_checked::{Digest as _, Sha1};

use super::{Error, Oid, fail, garbled, too_much};
use crate::tr;

const MAX_OBJECTS: usize = 50_000;
/// One object, and all of them, unfolded.
const MAX_OBJECT: usize = 50 << 20;
const MAX_ALL: usize = 200 << 20;
/// Deltas on deltas.
const MAX_CHAIN: usize = 250;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Commit,
    Tree,
    Blob,
    Tag,
}

impl Kind {
    const fn name(self) -> &'static str {
        match self {
            Kind::Commit => "commit",
            Kind::Tree => "tree",
            Kind::Blob => "blob",
            Kind::Tag => "tag",
        }
    }
}

/// The objects of a pack by their ids.
#[derive(Default)]
pub struct Objects(HashMap<Oid, (Kind, Vec<u8>)>);

impl Objects {
    /// An object of this kind. One that isn't there is an error, never "no such file": whoever is
    /// in the middle could have left it out.
    pub fn get(&self, id: Oid, kind: Kind) -> Result<&[u8], Error> {
        match self.0.get(&id) {
            Some((k, data)) if *k == kind => Ok(data),
            Some(_) => garbled(&format!("{id} is no {}", kind.name())),
            None => fail(
                "missing",
                tr!("仓库给的内容不全：少了 {id}", id = id.to_string()),
            ),
        }
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// The id of a content.
pub fn id_of(kind: Kind, data: &[u8]) -> Result<Oid, Error> {
    let head = format!("{} {}\0", kind.name(), data.len());
    hash(&[head.as_bytes(), data])
}

/// The SHA-1 of `parts`; content that was made to share its hash with another is refused.
pub fn hash(parts: &[&[u8]]) -> Result<Oid, Error> {
    let mut h = Sha1::new();
    parts.iter().for_each(|p| h.update(p));
    let r = h.try_finalize();
    if r.has_collision() {
        return fail(
            "collision",
            tr!("仓库里有伪造的内容：两份不同的内容用了同一个编号"),
        );
    }
    let id: &[u8] = r.hash();
    Oid::from_bytes(id).map_or_else(|| garbled("sha1"), Ok)
}

/// What an entry is made from.
enum Base {
    /// it is whole
    Whole(Kind),
    /// a delta on an earlier entry
    Entry(usize),
    /// a delta on an object by its id, anywhere in the pack
    Id(Oid),
}

pub fn read(pack: &[u8]) -> Result<Objects, Error> {
    let Some((body, sum)) = pack.split_last_chunk::<20>() else {
        return garbled("pack");
    };
    let mut h = Sha1::new();
    h.update(body);
    if h.try_finalize().hash().as_slice() != sum {
        return garbled("pack checksum");
    }
    let word = |at: usize| {
        let b = body.get(at..at + 4)?;
        Some(u32::from_be_bytes(b.try_into().ok()?) as usize)
    };
    if !body.starts_with(b"PACK") || !matches!(word(4), Some(2 | 3)) {
        return garbled("pack header");
    }
    let count = word(8).unwrap_or(0);
    if count > MAX_OBJECTS {
        return too_much(&tr!("里面的东西太多，最多 {n} 个", n = MAX_OBJECTS));
    }

    // every entry, unfolded; deltas wait for their bases
    let mut room = MAX_ALL;
    let mut at = 12;
    let mut starts: HashMap<usize, usize> = HashMap::new(); // offset → entry
    let mut entries: Vec<(Base, Vec<u8>)> = Vec::new();
    for n in 0..count {
        let start = at;
        let (kind, len) = head(body, &mut at)?;
        let base = match kind {
            1 => Base::Whole(Kind::Commit),
            2 => Base::Whole(Kind::Tree),
            3 => Base::Whole(Kind::Blob),
            4 => Base::Whole(Kind::Tag),
            6 => {
                let back = offset(body, &mut at)?;
                match start.checked_sub(back).and_then(|o| starts.get(&o)) {
                    Some(e) => Base::Entry(*e),
                    None => return garbled("delta offset"),
                }
            }
            7 => {
                let id = body.get(at..at + 20).and_then(Oid::from_bytes);
                at += 20;
                match id {
                    Some(id) => Base::Id(id),
                    None => return garbled("delta base"),
                }
            }
            _ => return garbled("object type"),
        };
        take(&mut room, len)?;
        let data = inflate(body, &mut at, len)?;
        starts.insert(start, n);
        entries.push((base, data));
    }
    if at != body.len() {
        return garbled("pack length");
    }
    drop(starts);

    // from the whole ones outward, each entry once
    let mut on_entry: HashMap<usize, Vec<usize>> = HashMap::new();
    let mut on_id: HashMap<Oid, Vec<usize>> = HashMap::new();
    let mut ready: Vec<(usize, Kind, usize)> = Vec::new();
    for (n, (base, _)) in entries.iter().enumerate() {
        match base {
            Base::Whole(kind) => ready.push((n, *kind, 0)),
            Base::Entry(e) => on_entry.entry(*e).or_default().push(n),
            Base::Id(id) => on_id.entry(*id).or_default().push(n),
        }
    }
    let mut out = Objects::default();
    let mut done = 0;
    while let Some((n, kind, chain)) = ready.pop() {
        done += 1;
        let data = std::mem::take(&mut entries[n].1);
        let id = id_of(kind, &data)?;
        let mut waiting = on_entry.remove(&n).unwrap_or_default();
        waiting.extend(on_id.remove(&id).unwrap_or_default());
        if !waiting.is_empty() && chain >= MAX_CHAIN {
            return too_much(&tr!("内容叠得太深"));
        }
        for d in waiting {
            let whole = apply(&data, &entries[d].1, &mut room)?;
            entries[d].1 = whole;
            ready.push((d, kind, chain + 1));
        }
        out.0.insert(id, (kind, data));
    }
    if done != count {
        return fail("missing", tr!("仓库给的内容不全：有的内容缺了它的底本"));
    }
    Ok(out)
}

/// Counts what is about to be unfolded, before room is made for it.
fn take(room: &mut usize, len: usize) -> Result<(), Error> {
    if len > MAX_OBJECT {
        return too_much(&tr!("有一个文件超过 {n} MB", n = MAX_OBJECT >> 20));
    }
    match room.checked_sub(len) {
        Some(left) => {
            *room = left;
            Ok(())
        }
        None => too_much(&tr!("展开以后超过 {n} MB", n = MAX_ALL >> 20)),
    }
}

/// An entry's type and length: 3 and 4 bits, then 7 a byte while the highest is set.
fn head(body: &[u8], at: &mut usize) -> Result<(u8, usize), Error> {
    let mut next = || {
        let b = body.get(*at).copied();
        *at += 1;
        b
    };
    let Some(first) = next() else {
        return garbled("object header");
    };
    let mut len = u64::from(first & 15);
    let (mut more, mut shift) = (first & 128 != 0, 4);
    while more {
        let (Some(b), true) = (next(), shift < 57) else {
            return garbled("object header");
        };
        len |= u64::from(b & 127) << shift;
        shift += 7;
        more = b & 128 != 0;
    }
    let len = usize::try_from(len).unwrap_or(usize::MAX);
    Ok((first >> 4 & 7, len))
}

/// How far back a delta's base is; every further byte also adds one, so each number has one spelling.
fn offset(body: &[u8], at: &mut usize) -> Result<usize, Error> {
    let mut out = 0usize;
    for n in 0..8 {
        let Some(b) = body.get(*at).copied() else {
            break;
        };
        *at += 1;
        if n > 0 {
            out += 1;
        }
        out = out << 7 | usize::from(b & 127);
        if b & 128 == 0 {
            return Ok(out);
        }
    }
    garbled("delta offset")
}

/// Exactly `len` bytes from the zlib stream at `at`.
fn inflate(body: &[u8], at: &mut usize, len: usize) -> Result<Vec<u8>, Error> {
    let Some(input) = body.get(*at..) else {
        return garbled("zlib");
    };
    let mut z = Decompress::new(true);
    // grown with what comes, not made at once: the length is only what it says
    let mut out = Vec::with_capacity(len.min(64 << 10));
    loop {
        // twice as much each time, and never more than one byte beyond what it says (to notice more)
        if out.len() == out.capacity() {
            let next = (out.len() * 2).clamp(64 << 10, (len + 1).max(64 << 10));
            out.reserve_exact(next.max(out.len() + 1) - out.len());
        }
        let before = (z.total_in(), z.total_out());
        let rest = &input[z.total_in() as usize..];
        let status = z.decompress_vec(rest, &mut out, FlushDecompress::None);
        if out.len() > len {
            return garbled("object length");
        }
        match status {
            Ok(Status::StreamEnd) => break,
            Ok(_) if (z.total_in(), z.total_out()) != before => {}
            _ => return garbled("zlib"),
        }
    }
    if out.len() != len {
        return garbled("object length");
    }
    *at += z.total_in() as usize;
    Ok(out)
}

/// What a delta makes of its base.
fn apply(base: &[u8], delta: &[u8], room: &mut usize) -> Result<Vec<u8>, Error> {
    let mut at = 0;
    let mut size = || {
        let (mut n, mut shift) = (0u64, 0);
        loop {
            let b = delta.get(at).copied().filter(|_| shift < 57)?;
            at += 1;
            n |= u64::from(b & 127) << shift;
            shift += 7;
            if b & 128 == 0 {
                return usize::try_from(n).ok();
            }
        }
    };
    let (Some(from), Some(to)) = (size(), size()) else {
        return garbled("delta");
    };
    if from != base.len() {
        return garbled("delta");
    }
    take(room, to)?;
    let mut out = Vec::with_capacity(to);
    let mut code = delta[at..].iter();
    while let Some(&op) = code.next() {
        let piece = if op & 128 != 0 {
            // a piece of the base: which bytes of its start and length follow is in the bits
            let mut number = |bits: std::ops::Range<u8>| {
                let mut n = 0usize;
                for (i, bit) in bits.enumerate() {
                    if op & 1 << bit != 0 {
                        n |= usize::from(*code.next()?) << (8 * i);
                    }
                }
                Some(n)
            };
            let (Some(start), Some(len)) = (number(0..4), number(4..7)) else {
                return garbled("delta");
            };
            let len = if len == 0 { 0x10000 } else { len };
            base.get(start..start.saturating_add(len))
        } else {
            // so many bytes of the delta itself; none at all is not in use
            let rest = code.as_slice();
            let piece = rest.get(..usize::from(op)).filter(|p| !p.is_empty());
            code = rest.get(usize::from(op)..).unwrap_or_default().iter();
            piece
        };
        match piece {
            Some(p) if out.len() + p.len() <= to => out.extend(p),
            _ => return garbled("delta"),
        }
    }
    if out.len() != to {
        return garbled("delta");
    }
    Ok(out)
}
