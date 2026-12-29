//! Databases, programs, dumps.

use super::{Details, find};
use crate::source::{PAGE, Source};

// --------------------------------------------------------------------------- SQLite

/// Numbers programs give their databases (`PRAGMA application_id`).
const APPLICATIONS: &[(u32, &str)] = &[
    (0x4750_4b47, "geopackage"),
    (0x4750_3130, "geopackage"),
    (0x4750_3131, "geopackage"),
    (0x4d50_4258, "mbtiles"),
    (0x0f05_5111, "fossil"),
    (0x0f05_5112, "fossil"),
    (0x0f05_5113, "fossil"),
    (0x4573_7269, "esri"),
    (0x4265_4462, "bentley"),
    (0x5f4d_544e, "monotone"),
];

/// Programs by the tables only they have: all of them must be there.
const PROGRAMS: &[(&[&str], &str)] = &[
    (&["moz_places"], "firefox"),
    (&["moz_cookies"], "firefox"),
    (&["moz_formhistory"], "firefox"),
    (&["webappsstore2"], "firefox"),
    (&["urls", "visits"], "chromium"),
    (&["cookies", "meta"], "chromium"),
    (&["logins", "meta"], "chromium"),
    (&["autofill", "meta"], "chromium"),
    (&["ItemTable"], "vscode"),
    (&["chat_message_join"], "imessage"),
    (&["ZGENERICASSET"], "apple_photos"),
    (&["ZASSET"], "apple_photos"),
    (&["ZWAMESSAGE"], "whatsapp"),
    (&["Adobe_images"], "lightroom"),
    (&["AgLibraryFile"], "lightroom"),
    (&["media_parts", "metadata_items"], "plex"),
    (&["TypedBaseItems"], "jellyfin"),
    (&["itemAttachments", "itemData"], "zotero"),
    (&["cards", "revlog"], "anki"),
    (&["books", "books_authors_link"], "calibre"),
    (&["ImageInformation", "Albums"], "digikam"),
    (&["gpkg_contents"], "geopackage"),
    (&["NameTable", "DirIndex"], "tar_index"),
    (&["SystemIndex_1_Properties"], "windows_search"),
];

pub(super) fn sqlite(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let page = match s.be16(16)? {
        1 => 65_536,
        n if n >= 512 && n.is_power_of_two() => u64::from(n),
        _ => return None,
    };
    let (pages, free) = (u64::from(s.be32(28)?), u64::from(s.be32(36)?));
    // pages without anything in them: what VACUUM would give back
    if free > 0 && free < pages {
        d.number("database.free", free * page);
    }
    let id = s.be32(68)?;
    let known = APPLICATIONS.iter().find(|(n, _)| *n == id).map(|(_, w)| *w);
    d.word("database.program", known);
    if known.is_none() && id != 0 {
        d.number("database.application", u64::from(id));
    }
    // the list of tables: in the first page, or in the pages it points to
    let mut schema = s.upto(0, (page as usize).min(8 * PAGE));
    if schema.get(100) == Some(&5) {
        let cells = u16::from_be_bytes(schema.get(103..105)?.try_into().ok()?);
        let mut children = vec![s.be32(108)?];
        for i in 0..usize::from(cells.min(4)) {
            let at = u16::from_be_bytes(schema.get(112 + 2 * i..114 + 2 * i)?.try_into().ok()?);
            children.push(s.be32(u64::from(at))?);
        }
        for c in children {
            let at = u64::from(c.checked_sub(1)?).checked_mul(page)?;
            schema.extend(s.upto(at, (page as usize).min(PAGE)));
        }
    }
    let tables = tables(&schema);
    let found = PROGRAMS
        .iter()
        .find(|(names, _)| names.iter().all(|n| tables.contains(&n.as_bytes())));
    d.word("database.program", found.map(|(_, w)| *w));
    Some(())
}

/// The names in `CREATE TABLE name`.
fn tables(b: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut rest = b;
    while out.len() < 512
        && let Some(at) = find(rest, b"TABLE ")
    {
        rest = &rest[at + 6..];
        let name = rest.strip_prefix(b"IF NOT EXISTS ").unwrap_or(rest);
        let name = match name.first() {
            Some(b'"' | b'\'' | b'`' | b'[') => &name[1..],
            _ => name,
        };
        let end = name
            .iter()
            .take(64)
            .position(|c| !c.is_ascii_alphanumeric() && *c != b'_')
            .unwrap_or(0);
        out.push(&name[..end]);
    }
    out
}

// --------------------------------------------------------------------------- programs

fn machine_of_pe(n: u16) -> Option<&'static str> {
    Some(match n {
        0x14c => "x86",
        0x8664 => "x64",
        0xaa64 | 0xa641 | 0xa64e => "arm64",
        0x1c0 | 0x1c4 => "arm",
        0x200 => "ia64",
        0xebc => "efi_bytecode",
        0x5032 | 0x5064 => "riscv",
        _ => return None,
    })
}

pub(super) fn pe(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let at = u64::from(s.le32(0x3c)?);
    if s.exactly::<4>(at)? != *b"PE\0\0" {
        return None;
    }
    d.word("program.machine", machine_of_pe(s.le16(at + 4)?));
    let options = at + 24;
    let tables = options
        + match s.le16(options)? {
            0x10b => 96,
            0x20b => 112,
            _ => return None,
        };
    let count = s.le32(tables - 4)?;
    // the directories: 4 the signature, 14 the .NET header
    if count > 4 {
        d.flag("program.signature", s.le32(tables + 8 * 4 + 4)? > 0);
    }
    if count > 14 && s.le32(tables + 8 * 14 + 4)? > 0 {
        d.word("program.runtime", "dotnet");
    }
    Some(())
}

pub(super) fn elf(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let little = s.exactly::<1>(5)? == [1];
    let machine = if little { s.le16(18)? } else { s.be16(18)? };
    d.word(
        "program.machine",
        match machine {
            3 => Some("x86"),
            8 => Some("mips"),
            20 | 21 => Some("powerpc"),
            22 => Some("s390x"),
            40 => Some("arm"),
            62 => Some("x64"),
            183 => Some("arm64"),
            190 => Some("nvidia_gpu"),
            224 => Some("amd_gpu"),
            243 => Some("riscv"),
            258 => Some("loongarch"),
            _ => None,
        },
    );
    Some(())
}

pub(super) fn macho(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let first = s.exactly::<4>(0)?;
    if first == [0xca, 0xfe, 0xba, 0xbe] {
        d.word("program.machine", "universal");
        return Some(());
    }
    let kind = if first[0] == 0xfe {
        s.be32(4)?
    } else {
        s.le32(4)?
    };
    d.word(
        "program.machine",
        match kind {
            7 => Some("x86"),
            0x0100_0007 => Some("x64"),
            12 => Some("arm"),
            0x0100_000c => Some("arm64"),
            _ => None,
        },
    );
    Some(())
}

pub(super) fn rpm(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let name = s.exactly::<66>(10)?;
    d.text("package.name", name.split(|c| *c == 0).next()?);
    Some(())
}

// --------------------------------------------------------------------------- dumps

pub(super) fn minidump(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    // with all of the program's memory in it, or only what tells where it stopped
    d.word(
        "dump.content",
        if s.le64(24)? & 2 != 0 {
            "full"
        } else {
            "small"
        },
    );
    d.time("dump.taken", i64::from(s.le32(20)?));
    Some(())
}

pub(super) fn memorydump(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    if s.exactly::<8>(0)? != *b"PAGEDU64" {
        return None;
    }
    d.word(
        "program.machine",
        machine_of_pe(s.le32(0x30)?.try_into().ok()?),
    );
    d.number("dump.bugcheck", u64::from(s.le32(0x38)?));
    d.word(
        "dump.content",
        match s.le32(0xf98)? {
            1 | 5 => Some("full"),
            2 | 6 => Some("kernel"),
            4 => Some("small"),
            7 => Some("automatic"),
            _ => None,
        },
    );
    // units of 100 ns since 1601
    let taken = i64::try_from(s.le64(0xfa8)? / 10_000_000).ok()?;
    d.time("dump.taken", taken.checked_sub(11_644_473_600));
    Some(())
}
