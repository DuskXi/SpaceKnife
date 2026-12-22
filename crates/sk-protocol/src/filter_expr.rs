//! What a filter means, whichever syntax it was written in: a condition tree over files.
//!
//! Both filter languages compile to [`Expr`]: SKF 1 ([`crate::filter_syntax`]) through
//! [`Expr::from_normal`], the Everything-compatible one ([`crate::everything_syntax`]) directly.
//! The engine (`sk_core::filter`) evaluates nothing else.
//!
//! An expression holds or does not hold for a **file** (any entry that is not a folder); `And`,
//! `Or` and `Not` are the intersection, union and complement of sets of files. A condition about
//! folders sits inside [`Expr::InFolder`]: there the same tree is read for one folder.

use crate::filter::{AgeField, AttrName, AttrSet, FilterNormal, FilterSyntax, TagColor};

/// Compiled size a regular expression may reach (the parser and the engine agree on it).
pub const REGEX_SIZE_LIMIT: usize = 2 << 20;

/// How a [`Text`] pattern is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum TextKind {
    /// a normalised glob for the whole name or path: `*` `?`, `\` escapes; lower case unless
    /// `case`. In a path pattern `/` is the separator, `*` and `?` stop at one, `**` does not.
    Glob,
    /// a literal text that stands as a word of its own
    Word,
    /// a regular expression that matches anywhere
    Regex,
}

/// A condition on a name or a full path.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Text {
    pub kind: TextKind,
    pub pattern: String,
    /// the full path instead of the name
    pub path: bool,
    /// case-sensitive
    pub case: bool,
    /// only the item itself; else a file also matches through any folder it is in (from the scan
    /// root down)
    pub own: bool,
}

impl Text {
    /// The item's own name against a normalised glob.
    pub fn own_glob(pattern: impl Into<String>) -> Text {
        Text {
            kind: TextKind::Glob,
            pattern: pattern.into(),
            path: false,
            case: false,
            own: true,
        }
    }

    /// One name or path, written in full.
    pub fn is_exact(&self) -> bool {
        self.kind == TextKind::Glob && is_literal(&self.pattern)
    }
}

/// A glob without wildcards, not empty.
pub fn is_literal(p: &str) -> bool {
    let mut chars = p.chars();
    while let Some(c) = chars.next() {
        match c {
            // what looked like a wildcard before a cut is an escaped one
            '\\' if chars.next().is_none() => return false,
            '*' | '?' => return false,
            _ => {}
        }
    }
    !p.is_empty()
}

/// The path pattern of exactly this folder (`/` separators, none at the end; "" is `/`, `c:` the
/// drive).
pub fn folder_pattern(path: &str) -> String {
    let mut p = String::with_capacity(path.len() + 4);
    for c in path.chars() {
        if matches!(c, '*' | '?' | '\\') {
            p.push('\\');
        }
        p.push(c);
    }
    // a drive and `/` are stored with their separator
    if p.is_empty() || is_drive(&p) {
        p.push('/');
    }
    p
}

/// `C:`
pub fn is_drive(p: &str) -> bool {
    matches!(p.as_bytes(), [letter, b':'] if letter.is_ascii_alphabetic())
}

/// Integer properties.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum NumField {
    /// logical bytes; of a folder: everything in it
    Size,
    /// allocated bytes; of a folder: everything in it
    Disk,
    /// UTF-16 units of the name
    Len,
    /// folders above it, the drive (or `/`) included
    Depth,
    /// folders only: entries directly in it
    Children,
    ChildFiles,
    ChildFolders,
}

/// A point in time, resolved when the filter is evaluated. The calendar is the local one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Moment {
    /// a date and time as written: seconds since 1970-01-01T00:00:00 of the same calendar
    Civil(i64),
    /// the start of today + n days
    Day(i32),
    /// the start (Monday) of this week + n weeks
    Week(i32),
    Month(i32),
    Year(i32),
    /// the start of the latest such day that is not after today (0 = Monday), or the end of it
    Weekday(u8, bool),
    /// the start of the latest such month that is not after this one (1–12), or the end of it
    MonthOf(u8, bool),
    /// now − (months, seconds); negative: ahead
    Ago(i32, i64),
}

/// Which side of a [`Moment`] a time lies on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Side {
    /// at or after
    From,
    /// before
    Before,
}

/// A condition tree.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Expr {
    /// every file
    All,
    /// no file
    None,
    And(Vec<Expr>),
    Or(Vec<Expr>),
    Not(Box<Expr>),
    Text(Text),
    /// a file class (`:class:`); folders have none
    Class(String),
    /// tagged so, itself or by a folder it is in
    Tag(TagColor),
    Attr(AttrName),
    /// a reparse point (symbolic link, junction, cloud placeholder)
    Reparse,
    /// inclusive bounds
    Num {
        field: NumField,
        lo: Option<i64>,
        hi: Option<i64>,
    },
    /// never holds when the time is not known
    Time {
        field: AgeField,
        side: Side,
        at: Moment,
    },
    /// the time is not known
    NoTime(AgeField),
    /// directly in the folder with this full path (`/` separators, no trailing one)
    Parent(String),
    /// folders only: holds an entry whose name matches
    Child(Text),
    /// in a folder (at any level, from the scan root down) for which the inner condition holds
    InFolder(Box<Expr>),
}

impl Expr {
    /// Every one of `list`.
    pub fn and(list: impl IntoIterator<Item = Expr>) -> Expr {
        let mut out = Vec::new();
        for e in list {
            match e {
                Expr::All => {}
                Expr::None => return Expr::None,
                Expr::And(l) => out.extend(l),
                e => out.push(e),
            }
        }
        match out.len() {
            0 => Expr::All,
            1 => out.pop().expect("one"),
            _ => Expr::And(out),
        }
    }

    /// Any one of `list`.
    pub fn or(list: impl IntoIterator<Item = Expr>) -> Expr {
        let mut out = Vec::new();
        for e in list {
            match e {
                Expr::None => {}
                Expr::All => return Expr::All,
                Expr::Or(l) => out.extend(l),
                e => out.push(e),
            }
        }
        match out.len() {
            0 => Expr::None,
            1 => out.pop().expect("one"),
            _ => Expr::Or(out),
        }
    }

    /// The complement.
    pub fn negate(e: Expr) -> Expr {
        match e {
            Expr::All => Expr::None,
            Expr::None => Expr::All,
            Expr::Not(e) => *e,
            e => Expr::Not(Box::new(e)),
        }
    }

    /// `e` read for the folders a file is in.
    pub fn in_folder(e: Expr) -> Expr {
        match e {
            Expr::All => Expr::All, // every file is in the scan root
            Expr::None => Expr::None,
            e => Expr::InFolder(Box::new(e)),
        }
    }

    /// The meaning of an SKF 1 normal form (docs/filter-syntax.md, section 5).
    pub fn from_normal(nf: &FilterNormal) -> Expr {
        let name = |p: &String| Expr::Text(Text::own_glob(p.as_str()));
        let class = |c: &String| Expr::Class(c.clone());
        let attrs = |s: &AttrSet| {
            Expr::and(
                (s.required.iter().map(|&a| Expr::Attr(a)))
                    .chain(s.forbidden.iter().map(|&a| Expr::negate(Expr::Attr(a)))),
            )
        };
        let folders = |l: &[String]| Expr::in_folder(Expr::or(l.iter().map(name)));
        let what = |masks: &[String], classes: &[String]| {
            Expr::or((masks.iter().map(name)).chain(classes.iter().map(class)))
        };
        let mut all = Vec::new();
        if !nf.masks.is_empty() || !nf.classes.is_empty() {
            all.push(what(&nf.masks, &nf.classes));
        }
        if !nf.folders.is_empty() {
            all.push(folders(&nf.folders));
        }
        if let Some(t) = &nf.tags {
            all.push(Expr::or(t.iter().map(|&c| Expr::Tag(c))));
        }
        for r in &nf.sizes {
            all.push(Expr::Num {
                field: if r.field == "disk" {
                    NumField::Disk
                } else {
                    NumField::Size
                },
                lo: r.lo,
                hi: r.hi,
            });
        }
        for r in &nf.ages {
            let field = AgeField::from_str(&r.field).unwrap_or(AgeField::Modify);
            // age = now − time: at most hi → from (now − hi); at least lo → before (now − lo + 1)
            if let Some(hi) = r.hi {
                all.push(Expr::Time {
                    field,
                    side: Side::From,
                    at: Moment::Ago(0, hi),
                });
            }
            if let Some(lo) = r.lo {
                all.push(Expr::Time {
                    field,
                    side: Side::Before,
                    at: Moment::Ago(0, lo - 1),
                });
            }
            if r.lo.is_none() && r.hi.is_none() {
                all.push(Expr::negate(Expr::NoTime(field)));
            }
        }
        if let Some(a) = &nf.attrs {
            all.push(attrs(a));
        }
        if !nf.not_masks.is_empty() || !nf.not_classes.is_empty() {
            all.push(Expr::negate(what(&nf.not_masks, &nf.not_classes)));
        }
        if !nf.not_folders.is_empty() {
            all.push(Expr::negate(folders(&nf.not_folders)));
        }
        if !nf.not_tags.is_empty() {
            all.push(Expr::negate(Expr::or(
                nf.not_tags.iter().map(|&c| Expr::Tag(c)),
            )));
        }
        for s in &nf.not_attrs {
            all.push(Expr::negate(attrs(s)));
        }
        Expr::and(all)
    }

    /// Whether `pred` holds for any condition of the tree.
    pub fn any(&self, pred: &impl Fn(&Expr) -> bool) -> bool {
        pred(self)
            || match self {
                Expr::And(l) | Expr::Or(l) => l.iter().any(|e| e.any(pred)),
                Expr::Not(e) | Expr::InFolder(e) => e.any(pred),
                _ => false,
            }
    }
}

/// A filter ready to be evaluated.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Query {
    pub syntax: FilterSyntax,
    /// The unique spelling of what it means, in its own syntax; "" selects everything
    pub canonical: String,
    pub expr: Expr,
}

impl Query {
    pub fn from_normal(nf: &FilterNormal) -> Query {
        Query {
            syntax: FilterSyntax::Skf,
            canonical: nf.canonical.clone(),
            expr: Expr::from_normal(nf),
        }
    }

    /// It selects everything (no conditions).
    pub fn is_empty(&self) -> bool {
        self.canonical.is_empty()
    }

    /// The result changes when tags do.
    pub fn uses_tags(&self) -> bool {
        self.expr.any(&|e| matches!(e, Expr::Tag(_)))
    }

    /// The result changes as time passes.
    pub fn uses_clock(&self) -> bool {
        self.expr
            .any(&|e| matches!(e, Expr::Time { at, .. } if !matches!(at, Moment::Civil(_))))
    }
}
