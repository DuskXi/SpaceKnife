//! Virtual disks, disc images, partitions and filesystems.

use super::{Details, find, moment};
use crate::source::Source;

/// A GUID as it stands in a file: the first three parts little endian.
const fn guid(a: u32, b: u16, c: u16, d: [u8; 8]) -> [u8; 16] {
    let (a, b, c) = (a.to_le_bytes(), b.to_le_bytes(), c.to_le_bytes());
    [
        a[0], a[1], a[2], a[3], b[0], b[1], c[0], c[1], d[0], d[1], d[2], d[3], d[4], d[5], d[6],
        d[7],
    ]
}

const SECTOR: u64 = 512;
/// No disk is larger; a number beyond it is a mistake.
const LARGEST: u64 = 1 << 60;

fn size(d: &mut Details, bytes: Option<u64>) {
    d.number("disk.size", bytes.filter(|n| *n > 0 && *n <= LARGEST));
}

pub(super) fn vhd(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    // the footer; a copy of it stands at the start of a disk that grows
    let end = s.size().checked_sub(512)?;
    let mut footer = s.exactly::<512>(end)?;
    if !footer.starts_with(b"conectix") {
        footer = s.exactly::<512>(0)?;
    }
    let told = u32::from_be_bytes(footer[64..68].try_into().ok()?);
    let sum = footer
        .iter()
        .enumerate()
        .filter(|(i, _)| !(64..68).contains(i))
        .fold(0u32, |a, (_, b)| a.wrapping_add(u32::from(*b)));
    if !footer.starts_with(b"conectix") || told != !sum {
        return None;
    }
    size(d, Some(u64::from_be_bytes(footer[48..56].try_into().ok()?)));
    let kind = u32::from_be_bytes(footer[60..64].try_into().ok()?);
    d.word(
        "disk.layout",
        match kind {
            2 => Some("fixed"),
            3 => Some("dynamic"),
            4 => Some("differencing"),
            _ => None,
        },
    );
    d.flag("disk.parent", kind == 4);
    if kind == 4 {
        // the dynamic header behind the footer's copy has the parent's name, in UTF-16
        let at = u64::from_be_bytes(footer[16..24].try_into().ok()?);
        let header = s.exactly::<576>(at)?;
        if header.starts_with(b"cxsparse") {
            let name: Vec<u16> = header[64..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| u16::from_be_bytes(*b))
                .take_while(|c| *c != 0)
                .collect();
            d.text(
                "disk.parent_name",
                String::from_utf16_lossy(&name).as_bytes(),
            );
        }
    }
    Some(())
}

pub(super) fn vhdx(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    const METADATA: [u8; 16] = guid(
        0x8b7c_a206,
        0x4790,
        0x4b9a,
        [0xb8, 0xfe, 0x57, 0x5f, 0x05, 0x0f, 0x88, 0x6e],
    );
    const PARAMETERS: [u8; 16] = guid(
        0xcaa1_6737,
        0xfa36,
        0x4d43,
        [0xb3, 0xb6, 0x33, 0xf0, 0xaa, 0x44, 0xe7, 0x6b],
    );
    const DISK_SIZE: [u8; 16] = guid(
        0x2fa5_4224,
        0xcd1b,
        0x4876,
        [0xb2, 0x11, 0x5d, 0xbe, 0xd8, 0x3b, 0xf4, 0xb8],
    );
    // the table of regions, or its copy
    let table = [192 << 10, 256 << 10]
        .into_iter()
        .find(|at| s.exactly::<4>(*at) == Some(*b"regi"))?;
    let regions = u64::from(s.le32(table + 8)?.min(64));
    let at = (0..regions)
        .map(|i| table + 16 + 32 * i)
        .find(|at| s.exactly::<16>(*at) == Some(METADATA))?;
    let metadata = s.le64(at + 16)?;
    if s.exactly::<8>(metadata)? != *b"metadata" {
        return None;
    }
    let items = u64::from(s.le16(metadata.checked_add(10)?)?.min(64));
    for i in 0..items {
        let entry = metadata + 32 + 32 * i;
        let place = metadata + u64::from(s.le32(entry + 16)?);
        match s.exactly::<16>(entry)? {
            PARAMETERS => {
                let flags = s.le32(place + 4)?;
                let parent = flags & 2 != 0;
                d.word(
                    "disk.layout",
                    match (parent, flags & 1 != 0) {
                        (true, _) => "differencing",
                        (_, true) => "fixed",
                        _ => "dynamic",
                    },
                );
                d.flag("disk.parent", parent);
            }
            DISK_SIZE => size(d, s.le64(place)),
            _ => {}
        }
    }
    Some(())
}

pub(super) fn vmdk(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let mut descriptor = s.upto(0, 4096);
    if descriptor.starts_with(b"KDMV") {
        size(d, s.le64(12)?.checked_mul(SECTOR));
        let (at, length) = (s.le64(28)?.checked_mul(SECTOR)?, s.le64(36)?);
        // none in the middle one of several pieces
        descriptor = if at == 0 {
            Vec::new()
        } else {
            s.upto(at, length.min(8) as usize * 512)
        };
    } else if !descriptor.starts_with(b"#") {
        return None;
    }
    // `key="value"`, or without the quotes
    let value = |key: &[u8]| -> Option<&[u8]> {
        let line = descriptor
            .split(|c| *c == b'\n')
            .find(|l| l.trim_ascii_start().starts_with(key))?;
        let v = line[line.iter().position(|c| *c == b'=')? + 1..].trim_ascii();
        Some(
            v.strip_prefix(b"\"")
                .and_then(|v| v.strip_suffix(b"\""))
                .unwrap_or(v),
        )
    };
    let kind = value(b"createType").unwrap_or(b"");
    // what the parts of a disk in several files add up to
    let mut sectors = 0u64;
    for line in descriptor.split(|c| *c == b'\n') {
        let mut words = line.trim_ascii().split(|c| *c == b' ');
        if matches!(words.next(), Some(b"RW" | b"RDONLY" | b"NOACCESS")) {
            let n: u64 = std::str::from_utf8(words.next()?).ok()?.parse().ok()?;
            sectors = sectors.checked_add(n)?;
        }
    }
    size(d, sectors.checked_mul(SECTOR));
    let parent = value(b"parentCID").is_some_and(|v| !v.eq_ignore_ascii_case(b"ffffffff"));
    d.word(
        "disk.layout",
        match kind {
            _ if parent => Some("differencing"),
            b"monolithicFlat" | b"twoGbMaxExtentFlat" | b"vmfs" | b"vmfsRaw" | b"fullDevice" => {
                Some("fixed")
            }
            b"monolithicSparse"
            | b"twoGbMaxExtentSparse"
            | b"vmfsSparse"
            | b"vmfsThin"
            | b"streamOptimized"
            | b"seSparse" => Some("dynamic"),
            _ => None,
        },
    );
    if !descriptor.is_empty() {
        d.flag("disk.parent", parent);
    }
    if parent && let Some(name) = value(b"parentFileNameHint") {
        d.text("disk.parent_name", name);
    }
    Some(())
}

pub(super) fn vdi(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    // version 1.1, the only one since 2007
    if s.le32(0x44)? >> 16 != 1 {
        return None;
    }
    let kind = s.le32(0x4c)?;
    d.word(
        "disk.layout",
        match kind {
            1 => Some("dynamic"),
            2 => Some("fixed"),
            4 => Some("differencing"),
            _ => None,
        },
    );
    d.flag("disk.parent", kind == 4);
    size(d, s.le64(0x170));
    let comment = s.exactly::<256>(0x54)?;
    d.text("disk.comment", comment.split(|c| *c == 0).next()?);
    Some(())
}

pub(super) fn qcow(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    if s.exactly::<4>(0)? == *b"QED\0" {
        size(d, s.le64(48));
        d.word("disk.layout", "dynamic");
        return Some(());
    }
    let version = s.be32(4)?;
    if !(1..=3).contains(&version) {
        return None;
    }
    size(d, s.be64(24));
    let (at, length) = (s.be64(8)?, s.be32(16)?);
    let parent = at != 0;
    d.word(
        "disk.layout",
        if parent { "differencing" } else { "dynamic" },
    );
    d.flag("disk.parent", parent);
    if parent && (1..=1023).contains(&length) {
        let name = s.upto(at, length as usize);
        d.text("disk.parent_name", &name);
    }
    if version >= 2 {
        if s.be32(32)? != 0 {
            d.flag("disk.encrypted", true);
        }
        d.number(
            "disk.snapshots",
            Some(u64::from(s.be32(60)?)).filter(|n| (1..1 << 16).contains(n)),
        );
    }
    Some(())
}

pub(super) fn parallels(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    size(d, s.le64(36)?.checked_mul(SECTOR));
    d.word("disk.layout", "dynamic");
    Some(())
}

pub(super) fn wim(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let flags = s.le32(16)?;
    d.word(
        "archive.compression",
        match flags {
            f if f & 0x2_0000 != 0 => Some("xpress"),
            f if f & 0x4_0000 != 0 => Some("lzx"),
            f if f & 0x8_0000 != 0 => Some("lzms"),
            f if f & 2 == 0 => Some("none"),
            _ => None,
        },
    );
    d.number(
        "disk.images",
        Some(u64::from(s.le32(44)?)).filter(|n| (1..1 << 12).contains(n)),
    );
    Some(())
}

/// Where the first descriptor of a disc stands.
pub(crate) const DISC: u64 = 32 << 10;

/// Whether a disc image's descriptor stands where it has to: ISO 9660, or UDF alone.
pub(crate) fn is_disc(s: &mut Source<'_>) -> bool {
    matches!(
        s.exactly::<6>(DISC),
        Some([_, b'C', b'D', b'0', b'0', b'1'] | [_, b'B', b'E', b'A', b'0', b'1'])
    )
}

pub(super) fn iso(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let first = s.exactly::<2048>(DISC)?;
    if first[1..6] != *b"CD001" || first[0] != 1 {
        return None;
    }
    let blocks = u32::from_le_bytes(first[80..84].try_into().ok()?);
    let block = u16::from_le_bytes(first[128..130].try_into().ok()?);
    size(d, u64::from(blocks).checked_mul(u64::from(block)));
    d.text("disk.label", &first[40..72]);
    d.time("disk.created", moment(&first[813..829]));
    // the next one is the boot record, if there is one
    let next = s.exactly::<64>(DISC + 2048)?;
    d.flag(
        "disk.bootable",
        next[0] == 0 && find(&next, b"EL TORITO").is_some(),
    );
    Some(())
}

pub(super) fn partitions(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    if s.exactly::<8>(512)? == *b"EFI PART" {
        d.word("disk.table", "gpt");
        let table = s.le64(512 + 72)?.checked_mul(SECTOR)?;
        let (entries, each) = (s.le32(512 + 80)?.min(128), u64::from(s.le32(512 + 84)?));
        if !(128..=4096).contains(&each) {
            return None;
        }
        let mut used = 0;
        for i in 0..u64::from(entries) {
            used += u64::from(s.exactly::<16>(table.checked_add(each * i)?)? != [0; 16]);
        }
        d.number("disk.partitions", used);
        return Some(());
    }
    let mbr = s.exactly::<512>(0)?;
    d.word("disk.table", "mbr");
    let used = (0..4).filter(|i| mbr[446 + 16 * i + 4] != 0).count();
    d.number("disk.partitions", used as u64);
    Some(())
}

pub(super) fn filesystem(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let boot = s.exactly::<512>(0)?;
    let le16 = |at: usize| u64::from(u16::from_le_bytes([boot[at], boot[at + 1]]));
    let le32 = |at: usize| {
        u64::from(u32::from_le_bytes([
            boot[at],
            boot[at + 1],
            boot[at + 2],
            boot[at + 3],
        ]))
    };
    let (kind, bytes, label) = if boot[3..11] == *b"NTFS    " {
        (
            "ntfs",
            (le32(40) | le32(44) << 32).checked_mul(le16(11)),
            None,
        )
    } else if boot[3..11] == *b"EXFAT   " {
        let shift = u32::from(boot[108]);
        (
            "exfat",
            (9..=12)
                .contains(&shift)
                .then(|| (le32(72) | le32(76) << 32).checked_shl(shift))
                .flatten(),
            None,
        )
    } else if boot[82..87] == *b"FAT32" {
        (
            "fat32",
            le32(32).checked_mul(le16(11)),
            Some(boot[71..82].to_vec()),
        )
    } else if boot[54..58] == *b"FAT1" {
        let sectors = if le16(19) != 0 { le16(19) } else { le32(32) };
        (
            "fat",
            sectors.checked_mul(le16(11)),
            Some(boot[43..54].to_vec()),
        )
    } else if boot[..4] == *b"XFSB" {
        (
            "xfs",
            s.be64(8)?.checked_mul(u64::from(s.be32(4)?)),
            Some(s.exactly::<12>(108)?.to_vec()),
        )
    } else if boot[3..11] == *b"ReFS\0\0\0\0" {
        (
            "refs",
            s.le64(24)?.checked_mul(u64::from(s.le32(32)?)),
            None,
        )
    } else if boot[32..36] == *b"NXSB" {
        (
            "apfs",
            s.le64(40)?.checked_mul(u64::from(s.le32(36)?)),
            None,
        )
    } else if matches!(&s.exactly::<4>(1024)?, b"H+\0\x04" | b"HX\0\x05") {
        (
            "hfsplus",
            u64::from(s.be32(1064)?).checked_mul(u64::from(s.be32(1068)?)),
            None,
        )
    } else if s.le32(1024)? == 0xf2f5_2010 {
        (
            "f2fs",
            s.le64(1060)?.checked_mul(1 << s.le32(1040)?.min(16)),
            None,
        )
    } else if s.le32(1024)? == 0xe0f5_e1e2 {
        let shift = s.exactly::<1>(1036)?[0].min(16);
        ("erofs", Some(u64::from(s.le32(1060)?) << shift), None)
    } else if s.le16(1080)? == 0xef53 {
        let shift = s.le32(1048)?;
        let blocks = u64::from(s.le32(1028)?);
        // the features: extents make it ext4, a journal ext3
        let (compatible, incompatible) = (s.le32(1116)?, s.le32(1120)?);
        let kind = match (incompatible & 0x40 != 0, compatible & 4 != 0) {
            (true, _) => "ext4",
            (_, true) => "ext3",
            _ => "ext2",
        };
        let label = s.exactly::<16>(1024 + 120)?.to_vec();
        (
            kind,
            (shift <= 6).then(|| blocks << (10 + shift)),
            Some(label),
        )
    } else if s.exactly::<8>(BTRFS)? == *b"_BHRfS_M" {
        let label = s.exactly::<128>((64 << 10) + 0x12b)?.to_vec();
        ("btrfs", s.le64((64 << 10) + 0x70), Some(label))
    } else {
        return None;
    };
    d.word("filesystem.type", kind);
    size(d, bytes);
    if let Some(l) = label.filter(|l| !l.starts_with(b"NO NAME")) {
        d.text("disk.label", l.split(|c| *c == 0).next()?);
    }
    Some(())
}

/// Pages of 4 KB, and the number of the last one.
pub(super) fn swap(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    size(d, (u64::from(s.le32(1028)?) + 1).checked_mul(4096));
    d.text(
        "disk.label",
        s.exactly::<16>(1052)?.split(|c| *c == 0).next()?,
    );
    Some(())
}

/// Btrfs' mark in its first super block, 64 KB into the disk.
pub(crate) const BTRFS: u64 = (64 << 10) + 64;
