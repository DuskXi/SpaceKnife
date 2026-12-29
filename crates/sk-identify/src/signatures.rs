//! Formats told by their signature: fixed bytes at fixed places, checked further where the bytes
//! are few or common words.
//!
//! Everything here reads slices of at most a few KB through `get`: no offset or length found in
//! the file is trusted, and no loop runs longer than the sample. What only looks like a format is
//! left to the model; a wrong answer is worse than none.

use crate::Sample;

/// Bytes at the start: (offset, bytes, kind). The first that fits wins.
const AT_HEAD: &[(usize, &[u8], &str)] = &[
    // disks
    (0, b"vhdxfile", "vhdx"),
    (0, b"conectix", "vhd"),
    (0, b"KDMV", "vmdk"),
    (0, b"COWD", "vmdk"),
    (0x40, &[0x7f, 0x10, 0xda, 0xbe], "vdi"),
    (0, b"QFI\xfb", "qcow2"),
    (0, b"QED\0", "qcow2"),
    (0, b"WithoutFreeSpace", "hdd"),
    (0, b"WithouFreSpacExt", "hdd"),
    (0, b"sprs", "sparseimage"),
    (0, b"MSWIM\0\0\0", "wim"),
    (0, b"WLPWM\0\0\0", "wim"),
    (0, b"hsqs", "squashfs"),
    (0, b"sqsh", "squashfs"),
    (0, b"LUKS\xba\xbe", "luks"),
    (3, b"-FVE-FS-", "bitlocker"),
    (3, b"NTFS    ", "filesystem"),
    (3, b"EXFAT   ", "filesystem"),
    (0, b"XFSB", "filesystem"),
    (0, &[0x3a, 0xff, 0x26, 0xed, 1, 0], "sparse"),
    (0, b"MComprHD", "chd"),
    (0, b"\x7fVirtualBox SavedState V", "vmsav"),
    (0, &[0xd0, 0xbe, 0xd2, 0xbe], "vmsav"),
    (0, &[0xd1, 0xba, 0xd1, 0xba], "vmsav"),
    (0, &[0xd2, 0xbe, 0xd2, 0xbe], "vmsav"),
    (0, &[0xd3, 0xbe, 0xd3, 0xbe], "vmsav"),
    // archives
    (0, b"7z\xbc\xaf\x27\x1c", "sevenzip"),
    (0, b"Rar!\x1a\x07", "rar"),
    (0, b"\xfd7zXZ\0", "xz"),
    (0, &[0x28, 0xb5, 0x2f, 0xfd], "zstd"),
    (0, &[0x04, 0x22, 0x4d, 0x18], "lz4"),
    (0, &[0x02, 0x21, 0x4c, 0x18], "lz4"),
    (0, b"mozLz40\0", "lz4"),
    (0, b"LZIP\x01", "lzip"),
    (0, b"\x89LZO\0\r\n\x1a\n", "lzop"),
    (0, b"MSCF\0\0\0\0", "cab"),
    (0, b"ISc(", "iscab"),
    (0, &[0xed, 0xab, 0xee, 0xdb], "rpm"),
    (0, b"xar!\0", "xar"),
    (0, b"SZDD\x88\xf0\x27\x33", "mscompress"),
    (0, b"KWAJ\x88\xf0\x27\xd1", "mscompress"),
    (0, b"070701", "cpio"),
    (0, b"070702", "cpio"),
    (0, b"070707", "cpio"),
    (7, b"**ACE**", "ace"),
    (0, b"StuffIt (c)1997", "stuffit"),
    (0, b"\xfftOc\0\0\0\x02", "gitindex"),
    (0, b"RIDX\0\0\0\x01", "gitindex"),
    (0, b"MIDX\x01", "gitindex"),
    (0, b"BITM\0\x01", "gitindex"),
    // models, datasets, databases
    (0, b"GGUF", "gguf"),
    (0, b"lmgg", "ggml"),
    (0, b"tjgg", "ggml"),
    (4, b"TFL3", "tflite"),
    (0, b"\x89HDF\r\n\x1a\n", "h5"),
    (0, b"\x93NUMPY", "npy"),
    (
        0,
        &[
            0x80, 0x02, 0x8a, 0x0a, 0x6c, 0xfc, 0x9c, 0x46, 0xf9, 0x20, 0x6a, 0xa8,
        ],
        "pytorch",
    ),
    (0, b"PAR1", "parquet"),
    (0, b"ARROW1\0\0", "arrow"),
    (0, b"FEA1", "arrow"),
    (0, b"Obj\x01", "avro"),
    (0, b"CDF\x01", "netcdf"),
    (0, b"CDF\x02", "netcdf"),
    (0, b"CDF\x05", "netcdf"),
    (0, b"MATLAB 5.0 MAT-file", "mat"),
    (0, b"MATLAB 7.3 MAT-file", "mat"),
    (0, b"SQLite format 3\0", "sqlite"),
    (
        0,
        &[0x37, 0x7f, 0x06, 0x82, 0, 0x2d, 0xe2, 0x18],
        "sqlitewal",
    ),
    (
        0,
        &[0x37, 0x7f, 0x06, 0x83, 0, 0x2d, 0xe2, 0x18],
        "sqlitewal",
    ),
    (
        0,
        &[0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7],
        "sqlitejournal",
    ),
    (8, b"DUCK", "duckdb"),
    (4, b"Standard Jet DB\0", "access"),
    (4, b"Standard ACE DB\0", "access"),
    (4, &[0xef, 0xcd, 0xab, 0x89], "ese"),
    (16, &[0xde, 0xc0, 0xef, 0xbe], "lmdb"),
    (16, b"T-DB", "realm"),
    (0, b"REDIS0", "redis"),
    (
        0,
        &[0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5],
        "keepass",
    ),
    (
        0,
        &[0x03, 0xd9, 0xa2, 0x9a, 0x65, 0xfb, 0x4b, 0xb5],
        "keepass",
    ),
    (0, &[0xd4, 0xc3, 0xb2, 0xa1, 2, 0], "pcap"),
    (0, &[0xa1, 0xb2, 0xc3, 0xd4, 0, 2], "pcap"),
    (0, &[0x4d, 0x3c, 0xb2, 0xa1, 2, 0], "pcap"),
    (
        0,
        &[0x30, 0x5c, 0x72, 0xa7, 0x1b, 0x6d, 0xfb, 0xfc],
        "chromecache",
    ),
    (0, &[0xc3, 0xca, 0x03, 0xc1], "chromecache"),
    (0, &[0xc3, 0xca, 0x04, 0xc1], "chromecache"),
    // programs and system files
    (0, b"dex\n0", "dex"),
    (0, b"\0asm", "wasm"),
    (0, b"BC\xc0\xde", "llvm"),
    (0, &[0xde, 0xc0, 0x17, 0x0b], "llvm"),
    (0, b"\x1bLua", "luac"),
    (0, &[0x03, 0x02, 0x23, 0x07], "spirv"),
    (0, b"DXBC", "dxbc"),
    (0, b"Microsoft C/C++ MSF 7.00\r\n\x1aDS\0\0\0", "pdb"),
    (0, b"Microsoft C/C++ program database 2.00", "pdb"),
    (0, b"MDMP\x93\xa7", "minidump"),
    (0, b"PAGEDU64", "memorydump"),
    (0, b"PAGEDUMP", "memorydump"),
    (0, b"ElfFile\0", "eventlog"),
    (0, b"regf", "registry"),
    (4, b"SCCA", "prefetch"),
    (0, b"MAM\x04", "prefetch"),
    (0, b"LPKSHHRH", "journal"),
    (0, b"Cr24\x02\0\0\0", "crx"),
    (0, b"Cr24\x03\0\0\0", "crx"),
    (0, &[0x4c, 0, 0, 0, 0x01, 0x14, 0x02, 0], "lnk"),
    (0, b"\0\0\0\x01Bud1", "dsstore"),
    (0, b"bplist0", "applebplist"),
    // documents
    (0, b"ITSF\x03\0\0\0", "chm"),
    (60, b"BOOKMOBI", "mobi"),
    (60, b"TEXtREAd", "mobi"),
    (0, b"AT&TFORM", "djvu"),
    (0, b"!BDN", "pst"),
    (0, &[0xe4, 0x52, 0x5c, 0x7b, 0x8c, 0xd8, 0xa7, 0x4d], "one"),
    (0, &[0xa1, 0x2f, 0xff, 0x43, 0xd9, 0xef, 0x76, 0x4c], "one"),
    (0, b"%!PS", "postscript"),
    (0, &[0xc5, 0xd0, 0xd3, 0xc6], "postscript"),
    (0, &[0x3f, 0x5f, 0x03, 0], "hlp"),
    // images and design
    (0, b"\x89PNG\r\n\x1a\n", "png"),
    (0, &[0xff, 0xd8, 0xff], "jpeg"),
    (0, b"GIF87a", "gif"),
    (0, b"GIF89a", "gif"),
    (0, b"8BPS\0\x01", "psd"),
    (0, b"8BPS\0\x02", "psd"),
    (0, b"\0\0\0\x0cjP  \r\n\x87\n", "jp2"),
    (0, &[0xff, 0x4f, 0xff, 0x51], "jp2"),
    (0, b"\0\0\0\x0cJXL \r\n\x87\n", "jxl"),
    (0, b"II\xbc\x01", "jxr"),
    (0, b"IIU\0", "raw"),
    (0, b"IIRO", "raw"),
    (0, b"IIRS", "raw"),
    (0, b"MMOR", "raw"),
    (0, b"FUJIFILMCCD-RAW", "raw"),
    (0, b"FOVb", "raw"),
    (0, b"\0MRM", "raw"),
    (6, b"HEAPCCDR", "raw"),
    (0, &[0x76, 0x2f, 0x31, 0x01], "exr"),
    (0, b"#?RADIANCE", "hdr"),
    (0, b"#?RGBE", "hdr"),
    (0, b"DDS |\0\0\0", "dds"),
    (0, b"\xabKTX 11\xbb\r\n\x1a\n", "ktx"),
    (0, b"\xabKTX 20\xbb\r\n\x1a\n", "ktx"),
    (0, b"qoif", "qoi"),
    (0, b"gimp xcf ", "xcf"),
    (0, b"CSFCHUNK", "clip"),
    (0, b"\0\xffKA", "affinity"),
    (0, b"fig-kiwi", "figma"),
    (0, b"BLENDER", "blend"),
    (0, b"Kaydara FBX Binary  \0", "fbx"),
    (0, b"glTF\x02\0\0\0", "gltf"),
    (0, b"PXR-USDC", "usd"),
    (0, b"icns", "icns"),
    (0, &[0xd7, 0xcd, 0xc6, 0x9a], "wmf"),
    (128, b"DICM", "dicom"),
    // sound and video
    (0, b"fLaC", "flac"),
    (0, b"MThd\0\0\0\x06", "midi"),
    (0, b".snd", "au"),
    (0, b"MAC ", "ape"),
    (0, b"wvpk", "wavpack"),
    (0, b"TTA1", "tta"),
    (0, b"TTA2", "tta"),
    (0, b"DSD \x1c", "dsd"),
    (0, b"FRM8", "dsd"),
    (0, b"#!AMR", "amr"),
    (0, b"caff\0\x01", "caf"),
    (0, b"MPCK", "musepack"),
    (0, b"MP+", "musepack"),
    (0, b"CTENFDAM", "ncm"),
    (0, b"FLV\x01", "flv"),
    (0, &[0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11], "wmv"),
    (0, b".RMF", "rm"),
    (0, &[0, 0, 1, 0xba], "mpegps"),
    (0, &[0, 0, 1, 0xb3], "mpegps"),
    (0, &[0x06, 0x0e, 0x2b, 0x34, 0x02, 0x05, 0x01, 0x01], "mxf"),
    (0, b"YUV4MPEG2 ", "y4m"),
    (0, b"DKIF\0\0\x20\0", "ivf"),
    (0, b"CRID", "usm"),
    // game resources
    (0, b"UnityFS\0", "unity"),
    (0, b"UnityWeb\0", "unity"),
    (0, b"UnityRaw\0", "unity"),
    (0, b"-==--==--==--==-", "unreal"),
    (0, b"GDPC", "godot"),
    (0, b"AKPK", "wwise"),
    (0, b"BKHD", "wwise"),
    (0, b"FSB5", "fmod"),
    (0, b"CPK \xff\0\0\0", "cri"),
    (0, b"@UTF", "cri"),
    (0, b"AFS2", "cri"),
    (0, &[0x34, 0x12, 0xaa, 0x55], "vpk"),
    (0, b"BSA\0", "bethesda"),
    (0, b"BTDX", "bethesda"),
    (0, b"MPQ\x1a", "mpq"),
    (0, b"MPQ\x1b", "mpq"),
    // backups, updates, other disks
    (0, b"TAPE\0\0", "mtf"),
    (0, b"VMA\0\0\0\0\x01", "vma"),
    (0, b"CrAU\0\0\0\0\0\0\0", "androidupdate"),
    (0, &[0xce, 0x24, 0xb9, 0xa2, 0x20, 0, 0, 0], "acronis"),
    (0, b"PA30", "msdelta"),
    (0, b"PA31", "msdelta"),
    (0, b"PA19", "msdelta"),
    // as the component store keeps them: behind a checksum
    (4, b"PA30", "msdelta"),
    (4, b"PA31", "msdelta"),
    (0, b"DCM\x01", "msdelta"),
    (0, b"DCN\x01", "msdelta"),
    (0, b"DCS\x01", "msdelta"),
    (0, b"DCH\x01", "msdelta"),
    (0, b"DCD\x01", "msdelta"),
    (0, b"DCX\x01", "msdelta"),
    (3, b"ReFS\0\0\0\0", "filesystem"),
    (32, b"NXSB", "filesystem"),
    (1024, b"H+\0\x04", "filesystem"),
    (1024, b"HX\0\x05", "filesystem"),
    (1024, &[0x10, 0x20, 0xf5, 0xf2], "filesystem"),
    (1024, &[0xe2, 0xe1, 0xf5, 0xe0], "filesystem"),
    (4086, b"SWAPSPACE2", "swap"),
    (4086, b"SWAP-SPACE", "swap"),
    // what compilers and runtimes keep
    (0, b"rust\0\0\0", "rmeta"),
    (0, b"VCPCH0", "pch"),
    (0, b"CPCH\x01", "pch"),
    (0, b"gpch", "pch"),
    (0, &[0xda, 0xda, 0xfe, 0xca], "jimage"),
    (0, &[0xca, 0xfe, 0xda, 0xda], "jimage"),
    (0, b"JAVA PROFILE 1.0.", "hprof"),
    (0, b"PERFILE2", "perfdata"),
    (0, b"# v2 git bundle\n", "gitpack"),
    (0, b"# v3 git bundle\n", "gitpack"),
    (0, b"ftrt", "tensorrt"),
    (0, &[0xfe, 0xfe, 0x07, 0x01], "myisam"),
    // film and sound without a container
    (4, b"RED1", "r3d"),
    (4, b"RED2", "r3d"),
    (0, b"SDPX\0\0", "dpx"),
    (0, b"XPDS", "dpx"),
    (
        0,
        &[0xb7, 0xd8, 0, 0x20, 0x37, 0x49, 0xda, 0x11, 0xa6, 0x4e],
        "wtv",
    ),
    (
        0,
        &[0x72, 0x69, 0x66, 0x66, 0x2e, 0x91, 0xcf, 0x11, 0xa5, 0xd6],
        "wav",
    ),
    // more games
    (0, b"FSB4", "fmod"),
    (0, b"FSB3", "fmod"),
    (0, b"WBND", "wavebank"),
    (0, b"DNBW", "wavebank"),
    (0, b"KPKA", "gamepack"),
    (0, b"7FPR", "gamepack"),
    (0, b"8FPR", "gamepack"),
    (0, b"PSAR\0", "gamepack"),
    (0, b"BIGF", "gamepack"),
    (0, b"BIG4", "gamepack"),
    // science, maps, more databases
    (344, b"n+1\0", "nifti"),
    (344, b"ni1\0", "nifti"),
    (4, b"n+2\0\r\n\x1a\n", "nifti"),
    (0, b"NRRD000", "nrrd"),
    (0, b"XISF0100", "xisf"),
    (0, b"LUCAM-RECORDER", "ser"),
    (0, &[0x0e, 0x03, 0x13, 0x01], "hdf4"),
    (0, &[0xc3, 0x40, 0xf1, 0x40], "segy"),
    (0, b"LASF\0\0", "las"),
    (0, &[0, 0, 0x27, 0x0a, 0, 0, 0, 0, 0, 0], "shapefile"),
    (4, b"\x0a\x09OSMHeader", "osm"),
    (0, b"PMTiles\x03", "pmtiles"),
    (0, b"fgb\x03fgb", "flatgeobuf"),
    (0, b"EHFA_HEADER_TAG\0", "erdas"),
    (0, b"BAM\x01", "bam"),
    (0, b"CRAM\x02", "cram"),
    (0, b"CRAM\x03", "cram"),
    (0, b"@HD\tVN:", "sam"),
    (0, b"##fileformat=VCF", "vcf_genomics"),
    (0, b"RDX2\n", "rdata"),
    (0, b"RDX3\n", "rdata"),
    (0, b"$FL2@(#)", "spss"),
    (0, b"$FL3@(#)", "spss"),
    (12, &[0xc2, 0xea, 0x81, 0x60, 0xb3, 0x14, 0x11, 0xcf], "sas"),
    (0, b"<stata_dta><header>", "stata"),
    (0, &[0x41, 0xd8, 1, 0, 1, 0, 0, 0], "wiredtiger"),
    (0, b"PGDMP\x01", "postgres_dump"),
    (0, b"H:2,block:", "h2"),
    (0, b"CBM1", "catboost"),
    (0, &[0xd9, 0xd9, 0xf7], "cbor"),
    (0, b"Ogawa\xff", "alembic"),
    (0, b"3D Geometry File Format ", "rhinoceros"),
    (0, b"\xff\xfe\xff\x0eS\0k\0e\0t\0c\0h\0U\0p\0", "sketchup"),
    (0, b"QC4DC4D6", "cinema4d"),
    (0, b"ZBrush File.", "zbrush"),
    (0, b"ISO-10303-21;", "step"),
    (0, b"ANDROID!", "androidboot"),
    (0, b"ANDROID BACKUP\n", "androidbackup"),
    (0, b"BZ3v1", "bzip3"),
    (0, b"LRZI\0\x06", "lrz"),
    (0, &[0, 5, 0x16, 7, 0, 2, 0, 0], "appledouble"),
    (36, b"acsp", "icc"),
    (0, b"BPG\xfb", "bpg"),
    (0, b"\x1bLJ", "luac"),
    (0, b"#usda 1.", "usd"),
    // text that says what it is in its first line
    (0, b"#EXTM3U", "m3u"),
    (0, b"WEBVTT", "vtt"),
    (0, b"REGEDIT4\r\n", "winregistry"),
    (0, b"Windows Registry Editor Version 5.00", "winregistry"),
    (
        0,
        b"\xff\xfeW\0i\0n\0d\0o\0w\0s\0 \0R\0e\0g\0i\0s\0t\0r\0y\0",
        "winregistry",
    ),
    (0, b"BEGIN:VCALENDAR", "ics"),
    (0, b"BEGIN:VCARD", "vcard"),
    (0, b"-----BEGIN PGP ", "pgp"),
    (0, b"-----BEGIN ", "pem"),
    (0, b"<?php", "php"),
    (0, b"@echo off", "batch"),
    (0, b"@ECHO OFF", "batch"),
    // other
    (0, b"wOFF", "woff"),
    (0, b"wOF2", "woff2"),
    (0, b"age-encryption.org/v1", "encrypted"),
    (0, b"Salted__", "encrypted"),
    (0, b"-----BEGIN PGP MESSAGE-----", "encrypted"),
];

/// A name the signature gives, or a set of names it leaves open.
pub(crate) enum Found {
    Kind(&'static str),
    /// A container whose contents the sample does not show: the first is its own name, the others
    /// are what the file may be, for the extension (or the model) to choose from.
    OneOf(&'static str, &'static [&'static str]),
    /// As `OneOf`, but all there is to see has been seen: only the extension may choose.
    Named(&'static str, &'static [&'static str]),
    /// Too short a mark to go by alone: it counts only when the extension says the same.
    Weak(&'static str),
}

use Found::{Kind, Named, OneOf, Weak};

fn le16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        b.get(at..at.checked_add(2)?)?.try_into().ok()?,
    ))
}

fn be16(b: &[u8], at: usize) -> Option<u16> {
    le16(b, at).map(u16::swap_bytes)
}

fn le32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        b.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    le32(b, at).map(u32::swap_bytes)
}

fn le64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_le_bytes(
        b.get(at..at.checked_add(8)?)?.try_into().ok()?,
    ))
}

fn has(b: &[u8], at: usize, what: &[u8]) -> bool {
    at.checked_add(what.len()).and_then(|end| b.get(at..end)) == Some(what)
}

fn contains(b: &[u8], what: &[u8]) -> bool {
    b.windows(what.len()).any(|w| w == what)
}

/// ASCII text as UTF-16LE, the way compound files spell their entries.
fn contains_wide(b: &[u8], what: &str) -> bool {
    let wide: Vec<u8> = what.bytes().flat_map(|c| [c, 0]).collect();
    contains(b, &wide)
}

/// Binary formats of which some files are text from one end to the other.
const PLAIN_TEXT: &str = "pdf postscript vmdk fits ply usd staticlib gitpack";

/// What the signatures say; none when they say nothing.
pub(crate) fn find(s: &Sample) -> Option<Found> {
    // What stands in the last 512 bytes of a disk image tells more than its start, which is the
    // disk's own: a boot sector, a filesystem, compressed data.
    let found = trailer(s)
        // the few whose first bytes several formats share come before the plain table
        .or_else(|| special(s))
        .or_else(|| {
            AT_HEAD
                .iter()
                .find(|(at, magic, _)| has(s.head, *at, magic))
                .map(|(_, _, kind)| Kind(kind))
        })
        .or_else(|| structural(s))
        .or_else(|| at_tail(s))?;
    let (Kind(id) | OneOf(id, _) | Named(id, _) | Weak(id)) = &found;
    // A few letters at the start of a note are not a mark: what is text throughout is no binary
    // format.
    let chance = crate::kinds::by_id(id).is_some_and(|k| !k.text)
        && !crate::listed(PLAIN_TEXT, id)
        && text_like(s.head)
        && text_like(s.tail);
    (!chance).then_some(found)
}

/// Formats that need a look beyond a few fixed bytes, by their first bytes.
fn special(s: &Sample) -> Option<Found> {
    let h = s.head;
    match h.get(..4)? {
        b"PK\x03\x04" | b"PK\x05\x06" | b"PK\x07\x08" => Some(zip(s)),
        b"RIFF" | b"RIFX" | b"RF64" | b"BW64" => riff(h),
        b"FORM" => match h.get(8..12)? {
            b"AIFF" | b"AIFC" => Some(Kind("aiff")),
            b"LWOB" | b"LWO2" | b"LWO3" => Some(Kind("lightwave")),
            _ => has(h, 8, b"C4D").then_some(Kind("cinema4d")),
        },
        b"FOR1" => has(h, 8, b"BEAM").then_some(Kind("beam")),
        b"FOR4" | b"FOR8" => (has(h, 8, b"Maya") || has(h, 16, b"Maya")).then_some(Kind("maya")),
        [b'F' | b'C' | b'Z', b'W', b'S', version @ 1..=60] => {
            // the length of the movie when it is not compressed
            let length = u64::from(le32(h, 4)?);
            let _ = version;
            (if h[0] == b'F' {
                length == s.size
            } else {
                (9..1 << 28).contains(&length)
            })
            .then_some(Kind("swf"))
        }
        // the release in digits, then binary data
        b"AC10" => (h.get(4..6)?.iter().all(u8::is_ascii_digit) && h.get(6) == Some(&0))
            .then_some(Kind("dwg")),
        b"SIT!" => {
            (u64::from(be32(h, 6)?) <= s.size && has(h, 10, b"rLau")).then_some(Kind("stuffit"))
        }
        b"OggS" if h.get(4) == Some(&0) && matches!(h.get(5), Some(0..=7)) => Some(Kind(
            if contains(h, b"\x80theora") || contains(h, b"OVP80") {
                "ogv"
            } else {
                "ogg"
            },
        )),
        [0x1a, 0x45, 0xdf, 0xa3] => Some(Kind(if contains(&h[..h.len().min(128)], b"webm") {
            "webm"
        } else {
            "mkv"
        })),
        [0x7f, b'E', b'L', b'F'] => elf(h),
        [b'M', b'Z', ..] => mz(s),
        [0xd0, 0xcf, 0x11, 0xe0] => has(h, 4, &[0xa1, 0xb1, 0x1a, 0xe1]).then(|| compound(s)),
        b"!<ar" => has(h, 4, b"ch>\n").then(|| {
            Kind(if has(h, 8, b"debian-binary") {
                "deb"
            } else {
                "staticlib"
            })
        }),
        // git's version 2 or 3, big endian; Quake's directory offset is a little endian number
        b"PACK" if matches!(be32(h, 4), Some(2 | 3)) => Some(Kind("gitpack")),
        b"PACK" => {
            let (at, length) = (u64::from(le32(h, 4)?), u64::from(le32(h, 8)?));
            (length > 0 && length % 64 == 0 && at >= 12 && at + length <= s.size)
                .then_some(Kind("gamepack"))
        }
        b"WAD2" | b"WAD3" => {
            (u64::from(le32(h, 8)?) < s.size && le32(h, 4)? < 1 << 20).then_some(Kind("gamepack"))
        }
        b"IWAD" | b"PWAD" => {
            (u64::from(le32(h, 8)?) <= s.size && le32(h, 4)? < 1 << 20).then_some(Kind("wad"))
        }
        // a gzip block with BGZF's own field in its header: BAM, or a compressed table of genomics
        [0x1f, 0x8b, 8, 4] if has(h, 12, b"BC\x02\0") => Some(OneOf("gzip", &["bam"])),
        [0x1f, 0x8b, 8, flags] => (flags & 0xe0 == 0).then_some(Kind("gzip")),
        // GRIB: its edition stands behind the length
        b"GRIB" => matches!(h.get(7), Some(1 | 2)).then_some(Kind("grib")),
        // Firebird: a header page of a sane size, "9" "0" for its release
        [1, 0, b'9', b'0'] => Some(Kind("firebird")),
        [b'B', b'Z', b'h', b'1'..=b'9'] => (has(h, 4, b"1AY&SY")
            || has(h, 4, &[0x17, 0x72, 0x45, 0x38, 0x50, 0x90]))
        .then_some(Kind("bzip")),
        [0x1f, 0x9d, 0x89..=0x90, _] => Some(Kind("compress")),
        [b'I', b'I', 0x2a | 0x2b, 0] | [b'M', b'M', 0, 0x2a | 0x2b] => {
            Some(if has(h, 8, b"CR\x02") {
                Kind("raw")
            } else {
                OneOf("tiff", &["raw"])
            })
        }
        // Mach-O; the one for several processors shares its number with Java's classes, where a
        // version (45 and up) stands in place of the few processors
        [0xfe, 0xed, 0xfa, 0xce | 0xcf] | [0xce | 0xcf, 0xfa, 0xed, 0xfe] => Some(Kind("macho")),
        [0xca, 0xfe, 0xba, 0xbe] => match be32(h, 4)? {
            1..=20 => Some(Kind("macho")),
            _ => (45..=120)
                .contains(&be16(h, 6)?)
                .then_some(Kind("javabytecode")),
        },
        [b'B', b'M', ..] => bmp(s),
        [0, 0, 1 | 2, 0] => icon(s),
        [0, 1, 0, 0] | b"true" | b"OTTO" | b"typ1" => sfnt(h),
        b"ttcf" => matches!(be32(h, 4), Some(0x1_0000 | 0x2_0000)).then_some(Kind("ttf")),
        [0x50..=0x5f, 0x2a, 0x4d, 0x18] => Some(OneOf("zstd", &["lz4"])),
        [b'B', b'I', b'K', b'b'..=b'k'] | [b'K', b'B', b'2', b'a'..=b'z'] => Some(Kind("bink")),
        [0x47, ..] if transport_stream(h, 188, 0) => Some(Kind("mpegts")),
        [_, _, _, _] if has(h, 4, b"ftyp") => Some(iso_media(h)),
        // a piece of a film that is sent in pieces
        [0, 0, 0, _] if has(h, 4, b"styp") => Some(Kind("mp4")),
        _ => None,
    }
}

/// Formats with weak or displaced signatures, told by several things that must agree.
fn structural(s: &Sample) -> Option<Found> {
    let h = s.head;
    if h.is_empty() {
        return None;
    }
    if has(h, 257, b"ustar") || tar_checksum(h) {
        return Some(Kind("tar"));
    }
    if transport_stream(h, 192, 4) || transport_stream(h, 188, 0) {
        return Some(Kind("mpegts"));
    }
    if has(h, 0, b"%PDF-") && h.get(5).is_some_and(u8::is_ascii_digit) {
        return Some(OneOf("pdf", &["ai"]));
    }
    if let Some(k) = markup(h) {
        return Some(k);
    }
    if let Some(k) = quicktime(s) {
        return Some(k);
    }
    // a length, then a JSON object of tensors
    if let (Some(n), Some(b"{\"")) = (le64(h, 0), h.get(8..10))
        && (2..=s.size.saturating_sub(8)).contains(&n)
    {
        return Some(Kind("safetensors"));
    }
    if tfrecord(s) {
        return Some(Kind("tfrecord"));
    }
    if pickle(s) {
        return Some(OneOf("pickle", &["pytorch"]));
    }
    if let Some(k) = tagged(h) {
        return Some(k);
    }
    if mpeg_audio(h) {
        return Some(Kind("mp3"));
    }
    if dolby(h) {
        return Some(Kind("ac3"));
    }
    if dts(h) {
        return Some(Kind("dts"));
    }
    if let Some(k) = bare_video(h) {
        return Some(k);
    }
    if adts(h) {
        return Some(Kind("aac"));
    }
    if stl(s) {
        return Some(Kind("stlbinary"));
    }
    if has(h, 40, b" EMF") && le32(h, 0) == Some(1) {
        return Some(Kind("emf"));
    }
    // a metafile without the header for its place: in memory or on a disk, its version
    if matches!(h, [1 | 2, 0, 9, 0, 0, 1 | 3, ..])
        && le32(h, 6).map(|n| u64::from(n) * 2) == Some(s.size)
    {
        return Some(Kind("wmf"));
    }
    if has(h, 2, b"-lh") && has(h, 6, b"-") || has(h, 2, b"-lz") && has(h, 6, b"-") {
        return Some(Kind("lha"));
    }
    if lzma(h) {
        return Some(Kind("lzma"));
    }
    if pyc(h) {
        return Some(Kind("pythonbytecode"));
    }
    if coff(h) {
        return Some(Kind("coff"));
    }
    if pnm(h) {
        return Some(Kind("pnm"));
    }
    if [&b"HIBR"[..], b"hibr", b"RSTR", b"rstr", b"WAKE", b"wake"]
        .iter()
        .any(|m| has(h, 0, m))
        && s.size >= 1 << 28
    {
        return Some(Kind("hibernation"));
    }
    if has(h, 0, &[0x0a, 0x0d, 0x0d, 0x0a]) && matches!(le32(h, 8), Some(0x1a2b_3c4d | 0x4d3c_2b1a))
    {
        return Some(Kind("pcapng"));
    }
    // ORC says so at both ends
    if has(h, 0, b"ORC") && s.tail.len() > 4 && has(s.tail, s.tail.len() - 4, b"ORC") {
        return Some(Kind("orc"));
    }
    // Electron's archive: two lengths, then the list of its files
    if has(h, 0, &[4, 0, 0, 0]) && has(h, 16, b"{\"files\":") {
        return Some(Kind("asar"));
    }
    if innodb(h) {
        return Some(Kind("innodb"));
    }
    if dbase(s) {
        return Some(Kind("dbase"));
    }
    if has(h, 0, &[0x60, 0xea]) && matches!(le16(h, 2), Some(30..=2600)) && h.get(10) == Some(&2) {
        return Some(Kind("arj"));
    }
    if torrent(h) {
        return Some(Kind("torrent"));
    }
    if onnx(s) {
        return Some(Kind("onnx"));
    }
    if let Some(k) = sequences(h).or_else(|| json(h)) {
        return Some(k);
    }
    if has(h, 0, &[0xff, 0x0a]) {
        return Some(Weak("jxl"));
    }
    if has(h, 0, &[0xfe, 0xef, 1]) {
        return Some(Weak("ghost"));
    }
    if let Some(k) = with_more_than_letters(s) {
        return Some(k);
    }
    if let Some(k) = certificate(s) {
        return Some(k);
    }
    // a PDF behind other bytes, as some mail programs leave it; not a text that speaks of one
    if let Some(at) = h[..h.len().min(1024)]
        .windows(5)
        .position(|w| w == b"%PDF-")
        && (h[..at].trim_ascii().is_empty() || !text_like(&h[..at]))
    {
        return Some(Kind("pdf"));
    }
    disk(s)
}

/// Partition tables and filesystems, whose signs lie behind an empty or executable first part.
fn disk(s: &Sample) -> Option<Found> {
    let h = s.head;
    if has(h, 512, b"EFI PART") {
        return Some(Kind("disk"));
    }
    if (0..4).any(|i| has(h, 512 * i, b"LABELONE") && has(h, 512 * i + 24, b"LVM2 001")) {
        return Some(Kind("lvm"));
    }
    if has(h, 1080, &[0x53, 0xef]) && matches!(le32(h, 1048), Some(0..=6)) {
        return Some(Kind("filesystem")); // ext2, 3, 4: the magic and a sane block size
    }
    if !has(h, 510, &[0x55, 0xaa]) {
        return None;
    }
    let sector = le16(h, 11)?;
    if (has(h, 54, b"FAT1") || has(h, 82, b"FAT32")) && matches!(sector, 512 | 1024 | 2048 | 4096) {
        return Some(Kind("filesystem"));
    }
    // four entries: each marked bootable or not, at least one in use, all inside the file
    let mut used = 0;
    for i in 0..4 {
        let at = 446 + 16 * i;
        if !matches!(h.get(at)?, 0 | 0x80) {
            return None;
        }
        let (kind, first, count) = (*h.get(at + 4)?, le32(h, at + 8)?, le32(h, at + 12)?);
        if kind != 0 && count != 0 && first != 0 {
            used += 1;
        }
    }
    (used > 0).then_some(Kind("disk"))
}

/// The footers of a VHD of a fixed size and of a DMG.
fn trailer(s: &Sample) -> Option<Found> {
    let at = s.tail.len().checked_sub(512)?;
    if has(s.tail, at, b"conectix") {
        return Some(Kind("vhd"));
    }
    has(s.tail, at, b"koly\0\0\0\x04\0\0\x02\0").then_some(Kind("dmg"))
}

/// What stands at the end of the file.
fn at_tail(s: &Sample) -> Option<Found> {
    let t = s.tail;
    if t.ends_with(b"TRUEVISION-XFILE.\0") {
        return Some(Kind("tga"));
    }
    if t.ends_with(&[0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]) {
        return Some(Kind("leveldb"));
    }
    if t.ends_with(&[0xf7, 0xcf, 0xf4, 0x85, 0xb7, 0x41, 0xe2, 0x88]) {
        return Some(Kind("rocksdb"));
    }
    // Unreal's footer: the magic, a version, then the place of the index inside the file
    let last = &t[t.len().saturating_sub(256)..];
    for at in 0..last.len().saturating_sub(16) {
        if le32(last, at) == Some(0x5a6f_12e1)
            && matches!(le32(last, at + 4), Some(1..=20))
            && le64(last, at + 8).is_some_and(|v| v < s.size)
        {
            return Some(Kind("unreal"));
        }
    }
    None
}

// --------------------------------------------------------------------------- containers

/// The ZIP family, told by the names of its first and last entries.
fn zip(s: &Sample) -> Found {
    let mut names: Vec<&[u8]> = Vec::new();
    // the first entries, one after another while their sizes are written before them
    let h = s.head;
    let mut at = 0usize;
    while names.len() < 64 && has(h, at, b"PK\x03\x04") {
        let (Some(flags), Some(packed), Some(name), Some(extra)) = (
            le16(h, at + 6),
            le32(h, at + 18),
            le16(h, at + 26),
            le16(h, at + 28),
        ) else {
            break;
        };
        let start = at + 30;
        let end = start + name as usize;
        let Some(n) = h.get(start..end) else { break };
        let data = end + extra as usize;
        if n == b"mimetype" {
            let text = h
                .get(data..(data + packed as usize).min(h.len()))
                .unwrap_or(&[]);
            if let Some(k) = by_mimetype(text) {
                return Kind(k);
            }
        }
        names.push(n);
        if flags & 8 != 0 {
            break;
        }
        at = data.saturating_add(packed as usize);
    }
    // the last entries of the directory at the end
    let t = s.tail;
    let mut listed = 0usize;
    let mut at = 0usize;
    while names.len() < 256 && at + 46 <= t.len() {
        if !has(t, at, b"PK\x01\x02") {
            at += 1;
            continue;
        }
        let len = le16(t, at + 28).unwrap_or(0) as usize;
        if let Some(n) = t.get(at + 46..at + 46 + len) {
            names.push(n);
            listed += 1;
        }
        at += 46 + len;
    }
    // the directory's own count tells whether these are all
    let end = t.windows(4).rposition(|w| w == b"PK\x05\x06");
    let all = end.and_then(|e| le16(t, e + 10)) == u16::try_from(listed).ok();
    let any = |f: &dyn Fn(&[u8]) -> bool| names.iter().any(|n| f(n));
    let is = |what: &str| any(&|n| n == what.as_bytes());
    let under = |what: &str| any(&|n| n.starts_with(what.as_bytes()));
    let ends = |what: &str| any(&|n| n.ends_with(what.as_bytes()));

    if is("BundleConfig.pb") || under("base/manifest/") {
        return Kind("apk");
    }
    // a library for Android apps (AAR) has a manifest too, and a JAR in place of the app's code
    let library = is("classes.jar") || is("R.txt");
    if !library && (is("AndroidManifest.xml") || is("resources.arsc") || is("classes.dex")) {
        return Kind("apk");
    }
    if is("[Content_Types].xml") || under("_rels/") || under("docProps/") {
        return if under("word/") {
            Kind("docx")
        } else if is("xl/workbook.bin") {
            Kind("xlsb")
        } else if under("xl/") {
            Kind("xlsx")
        } else if under("ppt/") {
            Kind("pptx")
        } else if under("visio/") {
            Kind("visio")
        } else if under("3D/") {
            Kind("3mf")
        } else if is("AppxManifest.xml") || is("AppxBlockMap.xml") || under("AppxMetadata/") {
            Kind("appx")
        } else if is("extension.vsixmanifest") {
            Kind("vsix")
        } else if ends(".nuspec") || under("package/services/metadata/") {
            Kind("nupkg")
        } else if ends(".fdseq") || under("Documents/") {
            Kind("xps")
        } else {
            OneOf(
                "ooxml",
                &[
                    "docx", "xlsx", "xlsb", "pptx", "visio", "3mf", "appx", "vsix", "nupkg", "xps",
                ],
            )
        };
    }
    if is("extension.vsixmanifest") {
        return Kind("vsix");
    }
    if ends("/data.pkl") || ends("/.data/serialization_id") || ends("/byteorder") {
        return Kind("pytorch");
    }
    if is("model.weights.h5") {
        return Kind("keras");
    }
    if ends(".dist-info/RECORD") || ends(".dist-info/WHEEL") || ends(".dist-info/METADATA") {
        return Kind("wheel");
    }
    if under("Payload/") && any(&|n| contains(n, b".app/")) {
        return Kind("ipa");
    }
    if is("OFD.xml") {
        return Kind("ofd");
    }
    if is("META-INF/MANIFEST.MF") && ends(".class") {
        return Kind("jar");
    }
    if is("META-INF/container.xml") {
        return Kind("epub");
    }
    if is("META-INF/mozilla.rsa") {
        return Kind("xpi");
    }
    if is("document.json") && is("meta.json") {
        return Kind("sketch");
    }
    if !names.is_empty() && names.iter().all(|n| n.ends_with(b".npy")) {
        return Kind("npz");
    }
    if names
        .first()
        .is_some_and(|n| n.ends_with(b".usdc") || n.ends_with(b".usda"))
    {
        return Kind("usd");
    }
    const INSIDE: &[&str] = &[
        "apk", "jar", "pytorch", "npz", "epub", "odt", "ods", "odp", "krita", "sketch", "keras",
        "wheel", "nupkg", "vsix", "xpi", "ipa", "appx", "3mf", "xps", "ofd", "visio", "docx",
        "xlsx", "pptx", "usd",
    ];
    if all {
        Named("zip", INSIDE)
    } else {
        OneOf("zip", INSIDE)
    }
}

fn by_mimetype(text: &[u8]) -> Option<&'static str> {
    const TYPES: &[(&[u8], &str)] = &[
        (b"application/epub+zip", "epub"),
        (b"application/vnd.oasis.opendocument.text", "odt"),
        (b"application/vnd.oasis.opendocument.spreadsheet", "ods"),
        (b"application/vnd.oasis.opendocument.presentation", "odp"),
        (b"application/vnd.oasis.opendocument.", "odt"),
        (b"application/x-krita", "krita"),
        (b"image/openraster", "krita"),
    ];
    TYPES
        .iter()
        .find(|(m, _)| text.starts_with(m))
        .map(|(_, k)| *k)
}

/// OLE2 compound files. The directory is in the sample only for small files.
fn compound(s: &Sample) -> Found {
    let find = |name| contains_wide(s.head, name) || contains_wide(s.tail, name);
    if find("WordDocument") {
        Kind("doc")
    } else if find("Workbook") {
        Kind("xls")
    } else if find("PowerPoint Document") {
        Kind("ppt")
    } else if find("__nameid_version") || find("__properties_version") {
        Kind("outlook")
    } else {
        OneOf(
            "ole",
            &["doc", "xls", "ppt", "msi", "outlook", "thumbsdb", "visio"],
        )
    }
}

fn riff(h: &[u8]) -> Option<Found> {
    Some(Kind(match h.get(8..12)? {
        b"WAVE" => "wav",
        b"AVI " | b"AVIX" => "avi",
        b"WEBP" => "webp",
        b"RMID" => "midi",
        b"sfbk" | b"DLS " => "soundfont",
        b"FEV " => "fmod",
        b"ACON" => "ani",
        b"CDXA" => "mpegps",
        _ => return None,
    }))
}

/// MP4 and its relatives, by the brand they name first.
fn iso_media(h: &[u8]) -> Found {
    match h.get(8..12) {
        Some(b"qt  ") => Kind("qt"),
        Some(b"M4A " | b"M4B " | b"M4P ") => Kind("m4a"),
        Some(b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx") => Kind("heif"),
        Some(b"mif1" | b"msf1") => {
            let end = be32(h, 0).map_or(0, |n| n as usize).min(h.len());
            Kind(if h.get(16..end).is_some_and(|b| contains(b, b"avif")) {
                "avif"
            } else {
                "heif"
            })
        }
        Some(b"avif" | b"avis") => Kind("avif"),
        Some(b"crx ") => Kind("raw"),
        Some([b'3', b'g', ..]) => Kind("3gp"),
        _ => OneOf("mp4", &["qt", "m4a", "3gp"]),
    }
}

/// Pages and XML files that say so in their first characters.
fn markup(h: &[u8]) -> Option<Found> {
    let h = h.strip_prefix(b"\xef\xbb\xbf").unwrap_or(h);
    let h = h.trim_ascii_start();
    let starts = |what: &[u8]| {
        h.get(..what.len())
            .is_some_and(|b| b.eq_ignore_ascii_case(what))
    };
    if starts(b"<!doctype html") || starts(b"<html") {
        return Some(OneOf("html", &["mht", "jinja", "twig", "vue"]));
    }
    if starts(b"<svg ") {
        return Some(Kind("svg"));
    }
    starts(b"<?xml ").then_some(OneOf(
        "xml",
        &[
            "svg",
            "appleplist",
            "html",
            "rdf",
            "csproj",
            "vcxproj",
            "mum",
        ],
    ))
}

/// QuickTime files from before the brand: a box of a known name with a size that fits.
fn quicktime(s: &Sample) -> Option<Found> {
    let first = |at: usize| -> Option<(u64, bool)> {
        let size = match be32(s.head, at)? {
            1 => u64::from(be32(s.head, at + 8)?) << 32 | u64::from(be32(s.head, at + 12)?),
            n => u64::from(n),
        };
        let known = matches!(
            s.head.get(at + 4..at + 8)?,
            b"moov" | b"mdat" | b"wide" | b"free" | b"skip" | b"pnot"
        );
        Some((size, known))
    };
    let (size, known) = first(0)?;
    (known && size >= 8 && size <= s.size).then_some(OneOf("qt", &["mp4"]))
}

fn elf(h: &[u8]) -> Option<Found> {
    let little = match h.get(5)? {
        1 => true,
        2 => false,
        _ => return None,
    };
    if has(h, 8, b"AI\x01") || has(h, 8, b"AI\x02") {
        return Some(Kind("appimage"));
    }
    Some(Kind(
        match if little { le16(h, 16)? } else { be16(h, 16)? } {
            1 => "elfobject",
            4 => "coredump",
            _ => "elf",
        },
    ))
}

fn mz(s: &Sample) -> Option<Found> {
    let h = s.head;
    // one program for all systems, a shell script as well: a llamafile with its model in it
    if has(h, 0, b"MZqFpD=") {
        return Some(Kind("pebin"));
    }
    let at = le32(h, 0x3c)? as usize;
    if at >= 0x40 && (at as u64) < s.size {
        if has(h, at, b"PE\0\0") {
            let flags = le16(h, at + 22)?;
            // after the 24 bytes of the header, 68 into the optional one
            return Some(Kind(match le16(h, at + 24 + 68) {
                Some(1) => "driver",
                Some(10..=13) => "efi",
                _ if flags & 0x2000 != 0 => "dll",
                _ => "pebin",
            }));
        }
        if has(h, at, b"NE") || has(h, at, b"LE") || has(h, at, b"LX") {
            return Some(Kind("dos"));
        }
        if at + 4 > h.len() && at < 1 << 20 && at.is_multiple_of(4) {
            return Some(OneOf("pebin", &["dll", "driver", "efi", "dos"]));
        }
    }
    // DOS: pages of 512 bytes that fit in the file, a header inside it. A table of relocations
    // from 0x40 on belongs to a Windows program, one whose second header is not where it says.
    if le16(h, 0x18)? >= 0x40 {
        return None;
    }
    let (last, pages, header) = (le16(h, 2)?, le16(h, 4)?, le16(h, 8)?);
    (last < 512
        && pages > 0
        && (u64::from(pages) - 1) * 512 <= s.size
        && (2..4096).contains(&header))
    .then_some(Kind("dos"))
}

// --------------------------------------------------------------------------- checks

fn bmp(s: &Sample) -> Option<Found> {
    let h = s.head;
    let header = le32(h, 14)?;
    let pixels = u64::from(le32(h, 10)?);
    (matches!(header, 12 | 40 | 52 | 56 | 64 | 108 | 124) && pixels >= 26 && pixels < s.size)
        .then_some(Kind("bmp"))
}

fn icon(s: &Sample) -> Option<Found> {
    let h = s.head;
    let count = le16(h, 4)?;
    let (size, at) = (u64::from(le32(h, 14)?), u64::from(le32(h, 18)?));
    (matches!(count, 1..=256)
        && h.get(9) == Some(&0)
        && at >= 6 + 16 * u64::from(count)
        && size > 0
        && at + size <= s.size)
        .then_some(Kind("ico"))
}

/// TrueType and OpenType: the number of tables and the search range made from it agree.
fn sfnt(h: &[u8]) -> Option<Found> {
    let tables = be16(h, 4)?;
    if !(1..=128).contains(&tables) || be16(h, 6)? != 16 << tables.ilog2() {
        return None;
    }
    Some(Kind(if has(h, 0, b"OTTO") { "otf" } else { "ttf" }))
}

fn transport_stream(h: &[u8], packet: usize, first: usize) -> bool {
    h.len() >= first + 8 * packet && (0..8).all(|i| h[first + i * packet] == 0x47)
}

/// The checksum of a tar header without the later "ustar" mark.
fn tar_checksum(h: &[u8]) -> bool {
    let Some(block) = h.get(..512) else {
        return false;
    };
    let field = &block[148..156];
    let mut told = 0u32;
    let mut digits = 0;
    for &c in field {
        match c {
            b'0'..=b'7' => {
                told = told * 8 + u32::from(c - b'0');
                digits += 1;
            }
            b' ' | 0 => {}
            _ => return false,
        }
    }
    let sum: u32 = block
        .iter()
        .enumerate()
        .map(|(i, &c)| {
            if (148..156).contains(&i) {
                32
            } else {
                u32::from(c)
            }
        })
        .sum();
    digits >= 3 && told == sum && block[0] != 0
}

/// One record: its length, and the masked CRC-32C of that length.
fn tfrecord(s: &Sample) -> bool {
    let (Some(length), Some(told)) = (le64(s.head, 0), le32(s.head, 8)) else {
        return false;
    };
    if length == 0 || length > s.size.saturating_sub(16) {
        return false;
    }
    let mut crc = !0u32;
    for &byte in &s.head[..8] {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                crc >> 1 ^ 0x82f6_3b78
            } else {
                crc >> 1
            };
        }
    }
    let crc = !crc;
    told == crc.rotate_right(15).wrapping_add(0xa282_ead8)
}

/// Pickle, protocol 2 and later: the mark, a first opcode that can stand there, the final stop.
fn pickle(s: &Sample) -> bool {
    let h = s.head;
    if h.first() != Some(&0x80) || s.tail.last() != Some(&b'.') || s.size < 4 {
        return false;
    }
    match h.get(1) {
        Some(4 | 5) => h.get(2) == Some(&0x95) || s.size < 64,
        Some(2 | 3) => matches!(
            h.get(2),
            Some(b'}' | b']' | b')' | b'(' | b'c' | b'X' | b'K' | b'J' | b'G' | b'M' | b'N' | 0x8a)
        ),
        _ => false,
    }
}

/// Two MPEG audio frames in a row.
fn mpeg_audio(h: &[u8]) -> bool {
    let Some(first) = frame_length(h, 0) else {
        return false;
    };
    let Some(second) = frame_length(h, first) else {
        return false;
    };
    // a third one, where the sample reaches it
    first + second + 4 > h.len() || frame_length(h, first + second).is_some()
}

/// Length of the MPEG audio frame at `at` (layers II and III).
fn frame_length(h: &[u8], at: usize) -> Option<usize> {
    mpeg_frame(h, at).map(|f| f.length)
}

/// An MPEG audio frame as its header has it.
pub(crate) struct MpegFrame {
    pub length: usize,
    /// Bits a second
    pub bits: usize,
    pub hertz: usize,
    /// Samples in it
    pub samples: usize,
    pub layer3: bool,
    pub version1: bool,
}

pub(crate) fn mpeg_frame(h: &[u8], at: usize) -> Option<MpegFrame> {
    let b = h.get(at..at.checked_add(4)?)?;
    if b[0] != 0xff || b[1] & 0xe0 != 0xe0 {
        return None;
    }
    let version = b[1] >> 3 & 3; // 0: 2.5, 2: 2, 3: 1
    let layer = b[1] >> 1 & 3; // 1: III, 2: II
    let (rate, sampling) = ((b[2] >> 4) as usize, (b[2] >> 2 & 3) as usize);
    if version == 1 || !matches!(layer, 1 | 2) || rate == 0 || rate == 15 || sampling == 3 {
        return None;
    }
    const RATES: [[usize; 14]; 3] = [
        [
            32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
        ], // 1, layer III
        [
            32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384,
        ], // 1, layer II
        [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], // 2 and 2.5
    ];
    let hertz = [44_100, 48_000, 32_000][sampling] >> [2, 0, 1, 0][version as usize];
    let table = match (version, layer) {
        (3, 1) => 0,
        (3, _) => 1,
        _ => 2,
    };
    let samples = if version != 3 && layer == 1 {
        576
    } else {
        1152
    };
    let bits = RATES[table][rate - 1] * 1000;
    let padding = usize::from(b[2] >> 1 & 1);
    Some(MpegFrame {
        length: samples / 8 * bits / hertz + padding,
        bits,
        hertz,
        samples,
        layer3: layer == 1,
        version1: version == 3,
    })
}

/// Two AAC frames in a row.
fn adts(h: &[u8]) -> bool {
    let frame = |at: usize| -> Option<usize> {
        let b = h.get(at..at.checked_add(7)?)?;
        if b[0] != 0xff || b[1] & 0xf6 != 0xf0 || b[2] >> 2 & 15 > 12 {
            return None;
        }
        let n = (usize::from(b[3]) & 3) << 11 | usize::from(b[4]) << 3 | usize::from(b[5]) >> 5;
        (n > 7).then_some(n)
    };
    frame(0).is_some_and(|n| frame(n).is_some())
}

/// 80 bytes of anything, a count, and exactly 50 bytes for each triangle.
fn stl(s: &Sample) -> bool {
    le32(s.head, 80).is_some_and(|n| n > 0 && 84 + 50 * u64::from(n) == s.size)
}

/// LZMA alone: the usual properties, a dictionary of a round size, a sane or unknown length.
fn lzma(h: &[u8]) -> bool {
    let (Some(0x5d), Some(dict), Some(size)) = (h.first(), le32(h, 1), le64(h, 5)) else {
        return false;
    };
    let round = dict.is_power_of_two() || (dict % 3 == 0 && (dict / 3).is_power_of_two());
    round
        && dict >= 1 << 12
        && (size == u64::MAX || (1..1 << 40).contains(&size))
        && h.get(13) == Some(&0)
}

/// CPython's number of a version (a little over 3000 since Python 3.0), "\r\n", then flags.
fn pyc(h: &[u8]) -> bool {
    has(h, 2, b"\r\n")
        && match le16(h, 0) {
            Some(3390..=3999) => matches!(le32(h, 4), Some(0..=3)),
            Some(3000..=3389 | 62_000..=62_300) => h
                .get(8..) // the code object follows 8 or 12 bytes
                .is_some_and(|b| b.iter().take(8).any(|c| matches!(c, b'c' | 0xe3))),
            _ => false,
        }
}

/// A COFF object: a processor, a few sections, no optional header, a first section ".text" or so.
fn coff(h: &[u8]) -> bool {
    let machine = |at| matches!(le16(h, at), Some(0x14c | 0x8664 | 0xaa64 | 0x1c4 | 0xa641));
    if machine(0) {
        return matches!(le16(h, 2), Some(1..=0xfeff))
            && le16(h, 16) == Some(0)
            && h.get(20) == Some(&b'.')
            && h.get(21).is_some_and(u8::is_ascii_lowercase);
    }
    // "big" objects and import entries start with an impossible machine and count
    has(h, 0, &[0, 0, 0xff, 0xff]) && matches!(le16(h, 4), Some(0..=2)) && machine(6)
}

/// ONNX, a protocol buffer without a mark: the version of its format first, then the fields it has,
/// up to the graph, whose length fits the file.
fn onnx(s: &Sample) -> bool {
    let h = s.head;
    if !matches!(h, [8, 1..=30, ..]) {
        return false;
    }
    let varint = |mut at: usize| -> Option<(u64, usize)> {
        let mut n = 0u64;
        for shift in (0..63).step_by(7) {
            let b = *h.get(at)?;
            at += 1;
            n |= u64::from(b & 127) << shift;
            if b < 128 {
                return Some((n, at));
            }
        }
        None
    };
    let mut at = 2;
    for _ in 0..32 {
        let Some((tag, next)) = varint(at) else {
            return false;
        };
        let Some((n, from)) = varint(next) else {
            return false;
        };
        match tag {
            // the graph: a node or its name comes first
            0x3a => {
                return n > 2
                    && from as u64 + n <= s.size
                    && matches!(h.get(from), Some(0x0a | 0x12));
            }
            // texts: the program, its version, a domain, a note; the operators' version; metadata
            0x12 | 0x1a | 0x22 | 0x32 | 0x42 | 0x72 if n < 4000 => at = from + n as usize,
            0x28 => at = from, // the model's version
            _ => return false,
        }
    }
    false
}

/// The first page of an InnoDB table: page 0, of the kind that describes the file, with the number
/// of its space twice.
fn innodb(h: &[u8]) -> bool {
    be32(h, 4) == Some(0)
        && be16(h, 24) == Some(8)
        && be32(h, 34).is_some()
        && be32(h, 34) == be32(h, 38)
        && be32(h, 8).is_some_and(|v| v == 0 || v == u32::MAX || v < 1 << 24)
        && h.get(16..24).is_some_and(|b| b.iter().any(|c| *c != 0))
}

/// dBASE: a version, a date, and a header and records that make up the file.
fn dbase(s: &Sample) -> bool {
    let h = s.head;
    let (Some(3 | 0x30 | 0x31 | 0x83 | 0x8b | 0xf5), Some(month), Some(day)) =
        (h.first(), h.get(2), h.get(3))
    else {
        return false;
    };
    let (Some(records), Some(header), Some(record)) = (le32(h, 4), le16(h, 8), le16(h, 10)) else {
        return false;
    };
    let data = u64::from(header) + u64::from(records) * u64::from(record);
    matches!(month, 1..=12)
        && matches!(day, 1..=31)
        && header >= 65
        && record >= 2
        && s.size.abs_diff(data) <= 1
}

/// A dictionary (`d`) whose first key is one a torrent has.
fn torrent(h: &[u8]) -> bool {
    const KEYS: [&[u8]; 6] = [
        b"d8:announce",
        b"d13:announce-list",
        b"d7:comment",
        b"d10:created by",
        b"d13:creation date",
        b"d4:infod",
    ];
    // other first keys there are ("d8:encoding"): any key, if a torrent's own come later
    let any = matches!(h, [b'd', b'1'..=b'9', b':' | b'0'..=b'9', ..]) && contains(h, b"4:infod");
    (any || KEYS.iter().any(|k| has(h, 0, k)))
        && (contains(h, b"4:info") || contains(h, b"8:announce"))
}

/// Sequences of genomics: FASTQ (four lines a read, the quality as long as the bases) and FASTA
/// (a title, then only letters).
fn sequences(h: &[u8]) -> Option<Found> {
    let mut lines = h
        .split(|c| *c == b'\n')
        .map(|l| l.strip_suffix(b"\r").unwrap_or(l));
    let first = lines.next()?;
    let letters = |l: &[u8]| {
        l.len() >= 10
            && l.iter()
                .all(|c| c.is_ascii_alphabetic() || matches!(c, b'*' | b'-' | b'.'))
    };
    match first.first()? {
        b'@' => {
            let (bases, plus, quality) = (lines.next()?, lines.next()?, lines.next()?);
            // the last line may be cut by the end of the sample
            let long = quality.len() == bases.len() || lines.next().is_none();
            (letters(bases) && plus.first() == Some(&b'+') && long).then_some(Kind("fastq"))
        }
        b'>' => {
            let bases = lines.next()?;
            let upper = bases.iter().filter(|c| c.is_ascii_uppercase()).count();
            let next = lines
                .next()
                .is_none_or(|l| l.is_empty() || l[0] == b'>' || letters(l) || l.len() < 10);
            (letters(bases) && next && (upper == bases.len() || upper == 0))
                .then_some(Kind("fasta"))
        }
        _ => None,
    }
}

/// JSON told by its first member: `{"name":`. A second object on the next line makes it JSON Lines.
fn json(h: &[u8]) -> Option<Found> {
    let h = h
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(h)
        .trim_ascii_start();
    let member = h
        .strip_prefix(b"{")?
        .trim_ascii_start()
        .strip_prefix(b"\"")?;
    let end = member.iter().take(200).position(|c| *c == b'"')?;
    member[end + 1..].trim_ascii_start().strip_prefix(b":")?;
    if !text_like(h) {
        return None;
    }
    let mut lines = h.split(|c| *c == b'\n').map(<[u8]>::trim_ascii);
    let (first, second) = (lines.next()?, lines.next());
    if first.ends_with(b"}") && second.is_some_and(|l| l.starts_with(b"{\"")) {
        return Some(Kind("jsonl"));
    }
    if contains(h, b"\"cells\"") && contains(h, b"\"cell_type\"") {
        return Some(Kind("ipynb"));
    }
    Some(OneOf("json", &["ipynb", "jsonl"]))
}

/// Marks that are words: they count with what has to follow them.
fn with_more_than_letters(s: &Sample) -> Option<Found> {
    let h = s.head;
    let line = |at: usize| h.get(at..).and_then(|b| b.split(|c| *c == b'\n').next());
    if has(h, 0, b"ply\n") || has(h, 0, b"ply\r\n") {
        let next = line(if h[3] == b'\r' { 5 } else { 4 })?;
        return next.starts_with(b"format ").then_some(Kind("ply"));
    }
    if has(h, 0, b"SIMPLE  =") {
        // the card says yes, and the next one how large a number is
        return (h.get(29) == Some(&b'T') && has(h, 80, b"BITPIX  =")).then_some(Kind("fits"));
    }
    if has(h, 0, b"# Disk DescriptorFile") {
        return contains(h, b"\nCID=").then_some(Kind("vmdk"));
    }
    if has(h, 0, b"{\\rtf") {
        return h
            .get(5)
            .is_some_and(u8::is_ascii_digit)
            .then_some(Kind("rtf"));
    }
    if unity_asset(s) {
        return Some(Kind("unity"));
    }
    // a trace of Windows: the size of its buffers, first of all and again in the first event
    if le32(h, 0).is_some_and(|n| n >= 1024 && n.is_multiple_of(1024))
        && le32(h, 0) == le32(h, 0x68)
        && matches!(h.get(0x48..0x4c), Some([2, 0, 1 | 2, 0xc0]))
    {
        return Some(Kind("etl"));
    }
    if chromium_pak(s) {
        return Some(Kind("chromiumpak"));
    }
    if sql_server(s) {
        return Some(Kind("mssql"));
    }
    if arrow_stream(h) {
        return Some(Kind("arrow"));
    }
    faiss(h).then_some(Kind("faiss"))
}

/// A file of a Unity game: its own size, and the version of the engine as a text.
fn unity_asset(s: &Sample) -> bool {
    let h = s.head;
    let (size, version) = match be32(h, 8) {
        Some(9..=21) => (be32(h, 4).map(u64::from), 20),
        Some(22..=99) => (
            be32(h, 24)
                .zip(be32(h, 28))
                .map(|(a, b)| u64::from(a) << 32 | u64::from(b)),
            48,
        ),
        _ => return false,
    };
    // "2021.3.1f1"
    let name = h.get(version..).unwrap_or(&[]);
    let end = name.iter().take(24).position(|c| *c == 0).unwrap_or(0);
    size == Some(s.size)
        && end >= 5
        && name[0].is_ascii_digit()
        && name[..end].contains(&b'.')
        && name[..end]
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'.')
}

/// Chromium's resources: the first of them begins right behind the list.
fn chromium_pak(s: &Sample) -> bool {
    let h = s.head;
    let (list, entries, aliases) = match le32(h, 0) {
        Some(5) if matches!(le32(h, 4), Some(0..=2)) => {
            (12, le16(h, 8).map(u64::from), le16(h, 10))
        }
        Some(4) if matches!(h.get(8), Some(0..=2)) => (9, le32(h, 4).map(u64::from), Some(0)),
        _ => return false,
    };
    let (Some(n), Some(aliases)) = (entries, aliases) else {
        return false;
    };
    n > 0
        && le32(h, list + 2).map(u64::from)
            == Some(list as u64 + (n + 1) * 6 + u64::from(aliases) * 4)
}

/// The first page of an SQL Server file: its kind (15), and page number 0.
fn sql_server(s: &Sample) -> bool {
    has(s.head, 0, &[1, 0x0f, 0, 0])
        && le32(s.head, 32) == Some(0)
        && s.size >= 64 << 10
        && s.size.is_multiple_of(8192)
}

/// Arrow as a stream: a marker, the length of the first message, and where its table begins.
fn arrow_stream(h: &[u8]) -> bool {
    has(h, 0, &[0xff; 4])
        && le32(h, 4).is_some_and(|n| n > 0 && n < 1 << 24 && n % 8 == 0)
        && le32(h, 8).is_some_and(|n| (4..=64).contains(&n) && n % 4 == 0)
}

/// An index of FAISS: which kind, how many dimensions, how many vectors.
fn faiss(h: &[u8]) -> bool {
    const KINDS: [&[u8; 4]; 14] = [
        b"IxFI", b"IxF2", b"IxFl", b"IwFl", b"IwPQ", b"IwSq", b"IHNf", b"IHNp", b"IHNs", b"IxPQ",
        b"IxSQ", b"IxPT", b"IxMp", b"IxM2",
    ];
    KINDS.iter().any(|k| has(h, 0, *k))
        && matches!(le32(h, 4), Some(1..=65_536))
        && le64(h, 8).is_some_and(|n| n < 1 << 40)
}

/// Certificates and signed lists in DER: a sequence as long as the file, and what comes first in it.
fn certificate(s: &Sample) -> Option<Found> {
    const SIGNED_DATA: &[u8] = &[6, 9, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 7, 2];
    const TRUST_LIST: &[u8] = &[6, 9, 0x2b, 6, 1, 4, 1, 0x82, 0x37, 0x0a, 1];
    let h = s.head;
    let (first, length) = match h.get(..2)? {
        [0x30, 0x82] => (4, u64::from(be16(h, 2)?)),
        [0x30, 0x83] => (5, u64::from(be32(h, 1)? & 0xff_ffff)),
        [0x30, 0x84] => (6, u64::from(be32(h, 2)?)),
        _ => return None,
    };
    // a few bytes may follow it
    if !(first as u64 + length..=first as u64 + length + 8).contains(&s.size) {
        return None;
    }
    if has(h, first, SIGNED_DATA) {
        return Some(Kind(if contains(&h[..h.len().min(256)], TRUST_LIST) {
            "cat"
        } else {
            "crt"
        }));
    }
    // a certificate: a sequence in it that begins with its version; PKCS 12: version 3
    let inner =
        h.get(first..first + 2)? == [0x30, 0x82] && matches!(h.get(first + 4), Some(0xa0 | 2));
    (inner || has(h, first, &[2, 1, 3, 0x30])).then_some(Kind("crt"))
}

/// Sound behind an ID3 tag: MP3 mostly, but others carry one as well.
fn tagged(h: &[u8]) -> Option<Found> {
    const OTHERS: &[&str] = &["flac", "aac", "ape", "tta", "wavpack"];
    let head = h.get(..10).filter(|b| b.starts_with(b"ID3"))?;
    if !matches!(head[3], 2..=4) || head[6..].iter().any(|b| *b >= 128) {
        return None;
    }
    let length = head[6..]
        .iter()
        .fold(0usize, |n, b| n << 7 | usize::from(*b));
    let behind = h.get(10 + length..).unwrap_or(&[]);
    let from = behind.iter().position(|b| *b != 0);
    let Some(sound) = from.map(|n| &behind[n..]).filter(|b| b.len() >= 8) else {
        // beyond the sample: the extension may say
        return Some(Named("mp3", OTHERS));
    };
    Some(match sound {
        b if b.starts_with(b"fLaC") => Kind("flac"),
        b if b.starts_with(b"MAC ") => Kind("ape"),
        b if b.starts_with(b"TTA1") => Kind("tta"),
        b if b.starts_with(b"wvpk") => Kind("wavpack"),
        b if b[0] == 0xff && b[1] & 0xf6 == 0xf0 => Kind("aac"),
        b if frame_length(b, 0).is_some() => Kind("mp3"),
        _ => Named("mp3", OTHERS),
    })
}

/// AC-3 and E-AC-3: two frames in a row.
fn dolby(h: &[u8]) -> bool {
    let frame = |at: usize| -> Option<usize> {
        let b = h.get(at..at.checked_add(6)?)?;
        if b[0] != 0x0b || b[1] != 0x77 {
            return None;
        }
        if b[5] >> 3 > 10 {
            // the newer kind has its length in it
            return Some(2 * ((usize::from(b[2]) & 7) << 8 | usize::from(b[3])) + 2);
        }
        const RATES: [usize; 19] = [
            32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640,
        ];
        let (sampling, code) = (b[4] >> 6, usize::from(b[4] & 63));
        let rate = *RATES.get(code / 2)?;
        Some(match sampling {
            0 => rate * 4,
            1 => (rate * 96_000 / 44_100 + (code & 1)) * 2,
            2 => rate * 6,
            _ => return None,
        })
    };
    frame(0).is_some_and(|n| frame(n).is_some())
}

/// DTS: two frames in a row.
fn dts(h: &[u8]) -> bool {
    let frame = |at: usize| -> Option<usize> {
        let b = h.get(at..at.checked_add(8)?)?;
        (b[..4] == [0x7f, 0xfe, 0x80, 1]).then(|| {
            ((usize::from(b[5]) & 3) << 12 | usize::from(b[6]) << 4 | usize::from(b[7]) >> 4) + 1
        })
    };
    frame(0).is_some_and(|n| frame(n).is_some())
}

/// H.264 and H.265 without a container, told by the sets of parameters they begin with; DV by its
/// blocks of 80 bytes.
fn bare_video(h: &[u8]) -> Option<Found> {
    if has(h, 0, &[0x1f, 7, 0]) {
        return (h.get(80)? >> 5 == 1 && h.get(240)? >> 5 == 2).then_some(Kind("dv"));
    }
    if !has(h, 0, &[0, 0, 1]) && !has(h, 0, &[0, 0, 0, 1]) {
        return None;
    }
    let units: Vec<(u8, u8)> = h
        .windows(5)
        .filter(|w| w.starts_with(&[0, 0, 1]))
        .take(16)
        .map(|w| (w[3], w[4]))
        .collect();
    let old = |n: u8| units.iter().any(|(a, _)| a & 0x9f == n && a & 0x60 != 0);
    let new = |n: u8| {
        units
            .iter()
            .any(|(a, b)| a >> 1 == n && a & 1 == 0 && (1..=7).contains(b))
    };
    if new(32) && new(33) && new(34) {
        Some(Kind("h265stream"))
    } else if old(7) && old(8) {
        Some(Kind("h264stream"))
    } else {
        None
    }
}

fn pnm(h: &[u8]) -> bool {
    matches!(h, [b'P', b'1'..=b'7', space, next, ..]
        if space.is_ascii_whitespace() && (next.is_ascii_digit() || *next == b'#' || *next == b'W'))
}

// --------------------------------------------------------------------------- text

/// Whether both ends of a file are text.
pub(crate) fn text(sample: &crate::Sample) -> bool {
    let little = match sample.head {
        [0xff, 0xfe, ..] => true,
        [0xfe, 0xff, ..] => false,
        // DOS programs closed a text with Ctrl+Z
        _ => {
            let tail = sample.tail.strip_suffix(b"\x1a").unwrap_or(sample.tail);
            return text_like(sample.head) && (tail.is_empty() || text_like(tail));
        }
    };
    // the mark at the start speaks for the end as well, which by itself is just pairs of bytes
    let end = sample.size.saturating_sub(sample.tail.len() as u64);
    let skip = usize::from(end % 2 == 1);
    utf16(&sample.head[2..], little) && utf16(sample.tail.get(skip..).unwrap_or(&[]), little)
}

/// Whether the bytes, from a character's first on, are UTF-16 as text has it: no control
/// characters, no halves of pairs but where the sample cuts one.
fn utf16(b: &[u8], little: bool) -> bool {
    let units: Vec<u16> = b
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| {
            if little {
                u16::from_le_bytes(*p)
            } else {
                u16::from_be_bytes(*p)
            }
        })
        .collect();
    let mut halves = 0;
    for c in char::decode_utf16(units) {
        match c {
            Ok('\t' | '\n' | '\r' | '\u{c}' | '\u{1b}' | '\u{8}' | '\u{1a}') => {}
            // the last two of each plane are no characters
            Ok(c) if c < ' ' || u32::from(c) & 0xfffe == 0xfffe => return false,
            Ok(_) => {}
            Err(_) => halves += 1,
        }
    }
    halves <= 2
}

/// Whether the bytes are text: UTF-8 or UTF-16, or an older encoding without control characters.
pub(crate) fn text_like(b: &[u8]) -> bool {
    if b.is_empty() {
        return false;
    }
    if b.starts_with(&[0xff, 0xfe]) || b.starts_with(&[0xfe, 0xff]) {
        return true;
    }
    // UTF-16 without the mark: every other byte is 0, the rest are plain characters
    let half = b.len() / 2;
    let plain = |from: usize| {
        b.iter()
            .skip(from)
            .step_by(2)
            .filter(|c| matches!(c, b' '..=b'~' | b'\t' | b'\r' | b'\n'))
            .count()
    };
    let zeros = |from: usize| b.iter().skip(from).step_by(2).filter(|c| **c == 0).count();
    if half >= 16 && (0..2).any(|i| plain(i) * 20 >= half * 19 && zeros(1 - i) * 20 >= half * 19) {
        return true;
    }
    let control = b
        .iter()
        .filter(|&&c| c < 32 && !matches!(c, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b | 0x08))
        .count();
    if control > 0 {
        return false;
    }
    // the sample may cut a character at either end
    let start = b.iter().take(3).take_while(|c| **c & 0xc0 == 0x80).count();
    match std::str::from_utf8(&b[start..]) {
        Ok(_) => true,
        Err(e) if e.error_len().is_none() => true,
        // GBK, Shift-JIS, Latin-1: mostly plain characters, or pairs with a high first byte. A few
        // bytes of anything can look like that.
        Err(_) if b.len() < 64 => false,
        Err(_) => {
            let high = b.iter().filter(|c| **c >= 0x80).count();
            let odd = b.iter().filter(|c| matches!(c, 0x7f | 0x80 | 0xff)).count();
            odd == 0 && (high * 10 < b.len() * 3 || gbk(b))
        }
    }
}

/// Pairs of a GBK text, allowing one broken pair at each end.
fn gbk(b: &[u8]) -> bool {
    let (mut i, mut bad) = (0, 0);
    while i < b.len() {
        if b[i] < 0x80 {
            i += 1;
        } else if matches!(
            (b[i], b.get(i + 1)),
            (0x81..=0xfe, Some(0x40..=0x7e | 0x80..=0xfe))
        ) {
            i += 2;
        } else {
            bad += 1;
            i += 1;
        }
    }
    bad <= 2
}

#[cfg(test)]
mod tests {
    /// Every type named in this file is in the table.
    #[test]
    fn names_are_kinds() {
        let code = include_str!("signatures.rs");
        let code: String = code[..code.find("mod tests").expect("this module")]
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .flat_map(|l| [l, "\n"])
            .collect();
        let mut names = 0;
        for (at, _) in code.match_indices('"') {
            let before = code[..at].chars().next_back();
            let Some(len) = code[at + 1..].find('"') else {
                break;
            };
            let word = &code[at + 1..at + 1 + len];
            let plain = !word.is_empty()
                && word
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
            let after = code[at + 1 + len + 1..].chars().next();
            if plain
                && matches!(before, Some(' ' | '(' | '['))
                && matches!(after, Some(')' | ',' | ']' | ' ' | '\n'))
            {
                names += 1;
                assert!(crate::kinds::by_id(word).is_some(), "{word}");
            }
        }
        assert!(names > 200, "{names}");
    }
}
