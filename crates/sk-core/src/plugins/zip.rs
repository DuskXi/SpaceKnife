//! Reading a `.skplugin`: a zip, by its own small and strict reader (docs/plugins.md, section
//! 8.8). It reads what zip programs write for ordinary files (stored or deflated) and refuses
//! everything a plugin has no use for: encryption, links, zip64, several disks, entries that
//! overlap or that their own header calls something else. Two readers can't disagree about what is
//! inside when there is only one way to read it.
//!
//! The input is untrusted: every offset is checked, and no more is inflated than the entry says,
//! nor than still fits ([`super::package::MAX_BYTES`]).

use std::io::Read as _;

use super::package::{Collector, Files, MAX_FILES, PackageError, too_big};
use crate::i18n::t;
use crate::tr;

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;

fn broken<T>(why: &'static str) -> Result<T, PackageError> {
    Err(PackageError {
        code: "zip",
        message: tr!("不是能用的 .skplugin（zip）文件：{why}", why = t(why)),
    })
}

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        b.get(at..at.checked_add(2)?)?.try_into().ok()?,
    ))
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        b.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}

/// The end-of-directory record: at the end, before a comment of at most 64 KB.
fn end_record(b: &[u8]) -> Option<usize> {
    let last = b.len().checked_sub(22)?;
    let first = last.saturating_sub(u16::MAX as usize);
    (first..=last).rev().find(|&at| {
        u32_at(b, at) == Some(END)
            && u16_at(b, at + 20).is_some_and(|n| at + 22 + n as usize == b.len())
    })
}

struct Entry<'a> {
    name: &'a str,
    method: u16,
    crc: u32,
    packed: usize,
    size: u64,
    header: usize,
}

/// The files in a zip.
pub fn read(b: &[u8]) -> Result<Files, PackageError> {
    let Some(end) = end_record(b) else {
        return broken("找不到目录");
    };
    let field16 = |at: usize| u16_at(b, end + at).unwrap_or(0);
    let field32 = |at: usize| u32_at(b, end + at).unwrap_or(0);
    let count = field16(10) as usize;
    if field16(4) != 0 || field16(6) != 0 || field16(8) as usize != count {
        return broken("分成了几个文件");
    }
    if count == u16::MAX as usize || field32(12) == u32::MAX || field32(16) == u32::MAX {
        return broken("是 zip64");
    }
    if count > MAX_FILES * 2 {
        return Err(PackageError {
            code: "too-many",
            message: tr!("文件太多：最多 {n} 个", n = MAX_FILES),
        });
    }
    let dir = field32(16) as usize;
    if dir.checked_add(field32(12) as usize) != Some(end) {
        return broken("目录的位置不对");
    }

    let mut c = Collector::default();
    let mut entries: Vec<Entry> = Vec::new();
    let mut at = dir;
    for _ in 0..count {
        let Some(head) = b
            .get(at..end)
            .filter(|h| h.len() >= 46 && u32_at(h, 0) == Some(CENTRAL))
        else {
            return broken("目录不完整");
        };
        let f16 = |o: usize| u16_at(head, o).unwrap_or(0);
        let f32 = |o: usize| u32_at(head, o).unwrap_or(0);
        let (name_len, extra, comment) = (f16(28) as usize, f16(30) as usize, f16(32) as usize);
        let Some(name) = head.get(46..46 + name_len) else {
            return broken("目录不完整");
        };
        if head.len() < 46 + name_len + extra + comment {
            return broken("目录不完整");
        }
        at += 46 + name_len + extra + comment;
        let Ok(name) = std::str::from_utf8(name) else {
            return broken("有的文件名不是 UTF-8");
        };
        if f16(8) & 0x2041 != 0 {
            return broken("加了密");
        }
        // made on a Unix: the file type is in the upper half of the attributes
        let unix = if f16(4) >> 8 == 3 {
            (f32(38) >> 16) & 0o170_000
        } else {
            0
        };
        let folder = name.ends_with('/');
        if !matches!(unix, 0 | 0o100_000 | 0o040_000) || (unix == 0o040_000 && !folder) {
            return Err(PackageError {
                code: "link",
                message: tr!("{path} 是链接：插件里只能有普通的文件和文件夹", path = name),
            });
        }
        let (packed, size, header) = (f32(20), f32(24), f32(42));
        if [packed, size, header].contains(&u32::MAX) {
            return broken("是 zip64");
        }
        if folder {
            if size != 0 {
                return broken("文件夹里有内容");
            }
            continue;
        }
        if !c.wants(name)? {
            continue;
        }
        entries.push(Entry {
            name,
            method: f16(10),
            crc: f32(16),
            packed: packed as usize,
            size: u64::from(size),
            header: header as usize,
        });
    }
    if at != end {
        return broken("目录的位置不对");
    }
    if entries.iter().map(|e| e.size).sum::<u64>() > c.room() {
        return too_big();
    }

    // no two entries share bytes: what one zip bomb repeats a thousand times
    entries.sort_by_key(|e| e.header);
    let mut free = 0usize;
    for e in &entries {
        let Some(head) = b
            .get(e.header..dir)
            .filter(|h| h.len() >= 30 && u32_at(h, 0) == Some(LOCAL))
        else {
            return broken("目录和内容对不上");
        };
        let name_len = u16_at(head, 26).unwrap_or(0) as usize;
        let start = 30 + name_len + u16_at(head, 28).unwrap_or(0) as usize;
        let (Some(name), Some(data)) = (
            head.get(30..30 + name_len),
            head.get(start..).and_then(|d| d.get(..e.packed)),
        ) else {
            return broken("目录和内容对不上");
        };
        if name != e.name.as_bytes() || u16_at(head, 8) != Some(e.method) || e.header < free {
            return broken("目录和内容对不上");
        }
        free = e.header + start + e.packed;
        let content = match e.method {
            0 => data.to_vec(),
            8 => {
                let mut out = Vec::with_capacity(e.size as usize);
                if flate2::read::DeflateDecoder::new(data)
                    .take(e.size + 1)
                    .read_to_end(&mut out)
                    .is_err()
                {
                    return broken("内容坏了");
                }
                out
            }
            _ => return broken("用了不支持的压缩方法"),
        };
        let mut crc = flate2::Crc::new();
        crc.update(&content);
        if content.len() as u64 != e.size || crc.sum() != e.crc {
            return broken("内容坏了");
        }
        c.add(e.name, content)?;
    }
    Ok(c.done())
}

/// A zip of `files`, always the same bytes for the same files (no times, one order): what
/// `spaceknife-cli plugin pack` and the official plugins' build write.
pub fn write(files: &Files) -> Vec<u8> {
    use std::io::Write as _;
    let mut out = Vec::new();
    let mut dir = Vec::new();
    let mut n = 0u16;
    for (path, content) in files.iter() {
        let mut z = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(9));
        let packed = z
            .write_all(content)
            .and_then(|()| z.finish())
            .unwrap_or_default();
        let (method, data): (u16, &[u8]) = if packed.is_empty() || packed.len() >= content.len() {
            (0, content)
        } else {
            (8, &packed)
        };
        let mut crc = flate2::Crc::new();
        crc.update(content);
        let at = out.len() as u32;
        // version 2.0, no flags, the method, 1980-01-01, then what the content is
        let mut common = Vec::new();
        for v in [20u16, 0, method, 0, 0x21] {
            common.extend(v.to_le_bytes());
        }
        for v in [crc.sum(), data.len() as u32, content.len() as u32] {
            common.extend(v.to_le_bytes());
        }
        common.extend((path.len() as u16).to_le_bytes());
        common.extend(0u16.to_le_bytes()); // no extra field
        out.extend(LOCAL.to_le_bytes());
        out.extend(&common);
        out.extend(path.as_bytes());
        out.extend(data);
        dir.extend(CENTRAL.to_le_bytes());
        dir.extend(20u16.to_le_bytes());
        dir.extend(&common);
        dir.extend([0u8; 10]); // no comment, disk 0, no attributes
        dir.extend(at.to_le_bytes());
        dir.extend(path.as_bytes());
        n += 1;
    }
    let at = out.len() as u32;
    out.extend(&dir);
    out.extend(END.to_le_bytes());
    out.extend([0u8; 4]);
    out.extend(n.to_le_bytes());
    out.extend(n.to_le_bytes());
    out.extend((dir.len() as u32).to_le_bytes());
    out.extend(at.to_le_bytes());
    out.extend(0u16.to_le_bytes());
    out
}
