//! The names that may stand before a `:`.

use crate::filter::AgeField;
use crate::filter_expr::NumField;

/// What conditions of one list are about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Mark {
    File,
    Folder,
}

impl Mark {
    pub(super) fn other(self) -> Mark {
        match self {
            Mark::File => Mark::Folder,
            Mark::Folder => Mark::File,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Modifier {
    Case(bool),
    Path(bool),
    Whole,
    Start,
    End,
    Word,
    Wild(bool),
    Regex,
    /// accepted, changes nothing
    Nothing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Function {
    Ext,
    Child,
    Class,
    Tag,
    Attr,
    Parent,
    Ancestor,
    Num(NumField),
    Date(AgeField),
}

/// What a name means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Name {
    Mark(Mark),
    Modifier(Modifier),
    Function(Function),
    /// `empty:`
    Empty,
    /// a list of extensions
    Macro(&'static [&'static str]),
    /// known to Everything, not recorded by SpaceKnife; what to use instead, if anything
    Unsupported(&'static str),
}

use Function as F;
use Modifier as M;

/// Every accepted name, without hyphens.
pub(super) const NAMES: &[(&str, Name)] = &[
    ("file", Name::Mark(Mark::File)),
    ("files", Name::Mark(Mark::File)),
    ("nofolders", Name::Mark(Mark::File)),
    ("folder", Name::Mark(Mark::Folder)),
    ("folders", Name::Mark(Mark::Folder)),
    ("nofiles", Name::Mark(Mark::Folder)),
    ("case", Name::Modifier(M::Case(true))),
    ("nocase", Name::Modifier(M::Case(false))),
    ("path", Name::Modifier(M::Path(true))),
    ("nopath", Name::Modifier(M::Path(false))),
    ("wholefilename", Name::Modifier(M::Whole)),
    ("wfn", Name::Modifier(M::Whole)),
    ("exact", Name::Modifier(M::Whole)),
    ("whole", Name::Modifier(M::Whole)),
    ("startwith", Name::Modifier(M::Start)),
    ("endwith", Name::Modifier(M::End)),
    ("wholeword", Name::Modifier(M::Word)),
    ("wholewords", Name::Modifier(M::Word)),
    ("ww", Name::Modifier(M::Word)),
    ("wildcards", Name::Modifier(M::Wild(true))),
    ("nowildcards", Name::Modifier(M::Wild(false))),
    ("regex", Name::Modifier(M::Regex)),
    ("ascii", Name::Modifier(M::Nothing)),
    ("noascii", Name::Modifier(M::Nothing)),
    ("utf8", Name::Modifier(M::Nothing)),
    ("diacritics", Name::Modifier(M::Nothing)),
    ("ext", Name::Function(F::Ext)),
    ("size", Name::Function(F::Num(NumField::Size))),
    ("sizeondisk", Name::Function(F::Num(NumField::Disk))),
    ("len", Name::Function(F::Num(NumField::Len))),
    ("depth", Name::Function(F::Num(NumField::Depth))),
    ("parents", Name::Function(F::Num(NumField::Depth))),
    ("parentcount", Name::Function(F::Num(NumField::Depth))),
    ("childcount", Name::Function(F::Num(NumField::Children))),
    (
        "childfilecount",
        Name::Function(F::Num(NumField::ChildFiles)),
    ),
    (
        "childfoldercount",
        Name::Function(F::Num(NumField::ChildFolders)),
    ),
    ("dm", Name::Function(F::Date(AgeField::Modify))),
    ("datemodified", Name::Function(F::Date(AgeField::Modify))),
    ("dc", Name::Function(F::Date(AgeField::Create))),
    ("datecreated", Name::Function(F::Date(AgeField::Create))),
    ("da", Name::Function(F::Date(AgeField::Access))),
    ("dateaccessed", Name::Function(F::Date(AgeField::Access))),
    ("attrib", Name::Function(F::Attr)),
    ("attributes", Name::Function(F::Attr)),
    ("attribute", Name::Function(F::Attr)),
    ("attr", Name::Function(F::Attr)),
    ("parent", Name::Function(F::Parent)),
    ("infolder", Name::Function(F::Parent)),
    ("nosubfolders", Name::Function(F::Parent)),
    ("ancestor", Name::Function(F::Ancestor)),
    ("child", Name::Function(F::Child)),
    ("class", Name::Function(F::Class)),
    ("tag", Name::Function(F::Tag)),
    ("empty", Name::Empty),
    ("audio", Name::Macro(AUDIO)),
    ("zip", Name::Macro(ZIP)),
    ("doc", Name::Macro(DOC)),
    ("exe", Name::Macro(EXE)),
    ("pic", Name::Macro(PIC)),
    ("image", Name::Macro(PIC)),
    ("video", Name::Macro(VIDEO)),
];

/// Names offered while one is typed: one spelling of each.
pub(super) const OFFERED: &[&str] = &[
    "file:",
    "folder:",
    "ext:",
    "size:",
    "size-on-disk:",
    "dm:",
    "dc:",
    "da:",
    "path:",
    "parent:",
    "ancestor:",
    "class:",
    "tag:",
    "attrib:",
    "empty:",
    "child:",
    "childcount:",
    "childfilecount:",
    "childfoldercount:",
    "case:",
    "regex:",
    "wholeword:",
    "wfn:",
    "startwith:",
    "endwith:",
    "nowildcards:",
    "len:",
    "depth:",
    "audio:",
    "video:",
    "pic:",
    "doc:",
    "exe:",
    "zip:",
    "datemodified:",
    "datecreated:",
    "dateaccessed:",
];

/// Names of Everything 1.4 (and the common ones of 1.5) for things SpaceKnife does not record or
/// do, with what to use instead where there is something.
const UNSUPPORTED: &[(&str, &str)] = &[
    ("type", "class:"),
    ("root", ""),
    ("shell", "ancestor:"),
    ("count", ""),
    ("nodiacritics", ""),
    ("filelist", "|"),
    ("filelistfilename", ""),
    ("fsi", ""),
    ("frn", ""),
    ("runcount", ""),
    ("daterun", ""),
    ("dr", ""),
    ("recentchange", "dm:"),
    ("daterecentlychanged", "dm:"),
    ("rc", "dm:"),
    ("drc", "dm:"),
    ("dupe", ""),
    ("namepartdupe", ""),
    ("sizedupe", ""),
    ("attribdupe", ""),
    ("dmdupe", ""),
    ("dcdupe", ""),
    ("dadupe", ""),
    ("distinct", ""),
    ("unique", ""),
    ("content", ""),
    ("ansicontent", ""),
    ("utf8content", ""),
    ("utf16content", ""),
    ("utf16becontent", ""),
    ("crc32", ""),
    ("md5", ""),
    ("sha1", ""),
    ("sha256", ""),
    ("album", ""),
    ("artist", ""),
    ("genre", ""),
    ("title", ""),
    ("track", ""),
    ("comment", ""),
    ("year", ""),
    ("length", "len:"),
    ("width", ""),
    ("height", ""),
    ("dimensions", ""),
    ("dimension", ""),
    ("orientation", ""),
    ("bitdepth", ""),
    ("sort", ""),
    ("prefix", ""),
    ("suffix", ""),
    ("stem", ""),
    ("location", "path:"),
    ("sibling", ""),
    ("descendant", ""),
];

/// The meaning of a name (lower case, hyphens left out).
pub(super) fn find(name: &str) -> Option<Name> {
    NAMES
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, m)| *m)
        .or_else(|| {
            UNSUPPORTED
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, use_)| Name::Unsupported(use_))
        })
}

/// The closest accepted names, for an unknown one.
pub(super) fn nearest(name: &str) -> Vec<String> {
    let mut found: Vec<(usize, &str)> = NAMES
        .iter()
        .map(|(n, _)| (distance(name, n), *n))
        .filter(|&(d, _)| d <= (name.len() / 3).clamp(1, 2))
        .collect();
    found.sort();
    let best = found.first().map_or(0, |(d, _)| *d);
    found
        .into_iter()
        .filter(|(d, _)| *d == best)
        .take(3)
        .map(|(_, n)| format!("{n}:"))
        .collect()
}

fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.chars().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (diagonal + usize::from(x != *y))
                .min(above + 1)
                .min(row[j] + 1);
            diagonal = above;
        }
    }
    row[b.len()]
}

// The default filters of Everything 1.4.1 (Copyright voidtools, MIT license).
const AUDIO: &[&str] = &[
    "aac", "ac3", "aif", "aifc", "aiff", "au", "cda", "dts", "fla", "flac", "it", "m1a", "m2a",
    "m3u", "m4a", "m4b", "m4p", "mid", "midi", "mka", "mod", "mp2", "mp3", "mpa", "ogg", "ra",
    "rmi", "snd", "spc", "umx", "voc", "wav", "wma", "xm",
];
const ZIP: &[&str] = &[
    "7z", "ace", "arj", "bz2", "cab", "gz", "gzip", "jar", "r00", "r01", "r02", "r03", "r04",
    "r05", "r06", "r07", "r08", "r09", "r10", "r11", "r12", "r13", "r14", "r15", "r16", "r17",
    "r18", "r19", "r20", "r21", "r22", "r23", "r24", "r25", "r26", "r27", "r28", "r29", "rar",
    "tar", "tgz", "z", "zip",
];
const DOC: &[&str] = &[
    "c", "chm", "cpp", "csv", "cxx", "doc", "docm", "docx", "dot", "dotm", "dotx", "h", "hpp",
    "htm", "html", "hxx", "ini", "java", "lua", "mht", "mhtml", "odt", "pdf", "potx", "potm",
    "ppam", "ppsm", "ppsx", "pps", "ppt", "pptm", "pptx", "rtf", "sldm", "sldx", "thmx", "txt",
    "vsd", "wpd", "wps", "wri", "xlam", "xls", "xlsb", "xlsm", "xlsx", "xltm", "xltx", "xml",
];
const EXE: &[&str] = &["bat", "cmd", "exe", "msi", "msp", "scr"];
const PIC: &[&str] = &[
    "ani", "bmp", "gif", "ico", "jpe", "jpeg", "jpg", "pcx", "png", "psd", "tga", "tif", "tiff",
    "webp", "wmf",
];
const VIDEO: &[&str] = &[
    "3g2", "3gp", "3gp2", "3gpp", "amr", "amv", "asf", "avi", "bdmv", "bik", "d2v", "divx", "drc",
    "dsa", "dsm", "dss", "dsv", "evo", "f4v", "flc", "fli", "flic", "flv", "hdmov", "ifo", "ivf",
    "m1v", "m2p", "m2t", "m2ts", "m2v", "m4v", "mkv", "mp2v", "mp4", "mp4v", "mpe", "mpeg", "mpg",
    "mpls", "mpv2", "mpv4", "mov", "mts", "ogm", "ogv", "pss", "pva", "qt", "ram", "ratdvd", "rm",
    "rmm", "rmvb", "roq", "rpm", "smil", "smk", "swf", "tp", "tpr", "ts", "vob", "vp6", "webm",
    "wm", "wmp", "wmv",
];

/// The macro a sorted list of extensions is, for the canonical text.
pub(super) fn macro_of(exts: &[&str]) -> Option<&'static str> {
    [
        ("audio:", AUDIO),
        ("doc:", DOC),
        ("exe:", EXE),
        ("pic:", PIC),
        ("video:", VIDEO),
        ("zip:", ZIP),
    ]
    .into_iter()
    .find(|(_, list)| list.len() == exts.len() && list.iter().all(|e| exts.contains(e)))
    .map(|(name, _)| name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_unique_and_plain() {
        for (i, (n, _)) in NAMES.iter().enumerate() {
            assert!(
                n.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            );
            assert!(NAMES[i + 1..].iter().all(|(m, _)| m != n), "{n}");
            assert!(UNSUPPORTED.iter().all(|(m, _)| m != n), "{n}");
        }
        for n in OFFERED {
            let plain = n.trim_end_matches(':').replace('-', "");
            assert!(NAMES.iter().any(|(m, _)| *m == plain), "{n}");
        }
        assert_eq!(nearest("exts"), ["ext:"]);
        assert!(nearest("zzzzzz").is_empty());
    }
}
