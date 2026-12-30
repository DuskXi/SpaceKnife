//! The one spelling of a normal form of the Everything-compatible syntax
//! (docs/filter-syntax-everything.md, section 7).

use super::dates;
use super::words::{Mark, macro_of};
use crate::filter::{AgeField, AttrName, Bound, BoundOp, TagColor};
use crate::filter_expr::{
    Expr, Moment, NumField, Side, Text, TextKind, folder_pattern, is_drive, is_literal,
};
use crate::filter_syntax::{SIZE_CANON, format_lower, format_upper, is_space};

/// What the surrounding list is about.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Scope {
    Plain,
    Of(Mark),
}

/// Where a condition stands.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum At {
    /// it is the whole expression
    Alone,
    /// beside a `|` or after a `!`
    Operand,
    /// in a list with others, which must not take over what it says about files or folders
    Among,
}

/// The spelling of a normal form; "" for one that selects everything.
pub(super) fn spell(e: &Expr) -> String {
    match e {
        Expr::All => String::new(),
        e => member(e, Scope::Plain, At::Alone),
    }
}

// --------------------------------------------------------------------------- the tree

/// `*.ext` on the item's own name: written `ext:`.
pub(super) fn ext_of(e: &Expr) -> Option<(&str, bool)> {
    match e {
        Expr::Text(t) if t.own && !t.path && t.kind == TextKind::Glob => t
            .pattern
            .strip_prefix("*.")
            // `ext:` drops a leading `.` or `*.`; and `*.foo*` is just a name with `.foo` in it
            .filter(|x| !x.is_empty() && !x.starts_with('.') && !x.starts_with("*."))
            .filter(|x| !x.strip_suffix('*').is_some_and(is_literal))
            .map(|x| (x, t.case)),
        _ => None,
    }
}

/// (some text of the item itself, some text that folders lend to what is in them).
fn texts(e: &Expr) -> (bool, bool) {
    match e {
        Expr::Text(t) if ext_of(e).is_none() => (t.own, !t.own),
        Expr::Not(x) => texts(x),
        Expr::And(l) | Expr::Or(l) => l
            .iter()
            .map(texts)
            .fold((false, false), |a, b| (a.0 | b.0, a.1 | b.1)),
        _ => (false, false),
    }
}

/// Conditions only a folder can meet; they make their list one about folders.
fn folders_only(e: &Expr) -> bool {
    matches!(
        e,
        Expr::Child(_)
            | Expr::Num {
                field: NumField::Children | NumField::ChildFiles | NumField::ChildFolders,
                ..
            }
    )
}

/// The members of an "and", one after the other, and whether they came down to one term.
fn list(l: &[Expr], scope: Scope) -> (String, bool) {
    let (own, lent) = l
        .iter()
        .map(texts)
        .fold((false, false), |a, b| (a.0 | b.0, a.1 | b.1));
    if scope == Scope::Plain && own && !lent {
        let p = pieces(l, Scope::Of(Mark::File));
        return (format!("file: {}", p.join(" ")), false);
    }
    let p = pieces(l, scope);
    (p.join(" "), p.len() == 1)
}

/// The members of an "and", those that share a spelling joined, in order.
pub(super) fn pieces(l: &[Expr], scope: Scope) -> Vec<String> {
    // the two bounds of a number or date stay side by side
    let mut out: Vec<Vec<String>> = Vec::new();
    let mut attrs: Vec<AttrName> = Vec::new();
    let mut without: Vec<&Expr> = Vec::new();
    let mut bounds: Vec<(AgeField, Vec<Moment>, Vec<Moment>)> = Vec::new();
    for e in l {
        match e {
            Expr::Attr(a) if attr_letter(*a).is_some() => attrs.push(*a),
            Expr::Not(x) => without.push(x),
            Expr::Time { field, side, at } => {
                if !bounds.iter().any(|(f, ..)| f == field) {
                    bounds.push((*field, Vec::new(), Vec::new()));
                }
                for (f, from, before) in &mut bounds {
                    if f == field {
                        match side {
                            Side::From => from.push(*at),
                            Side::Before => before.push(*at),
                        }
                    }
                }
            }
            Expr::Num { field, lo, hi } => out.push(number(*field, *lo, *hi)),
            e => out.push(vec![member(e, scope, At::Among)]),
        }
    }
    if !attrs.is_empty() {
        let letters: String = LETTERS
            .iter()
            .filter(|(a, _)| attrs.contains(a))
            .map(|(_, c)| *c)
            .collect();
        out.push(vec![format!("attrib:{letters}")]);
    }
    out.extend(
        alternatives(without, scope)
            .into_iter()
            .map(|s| vec![format!("!{s}")]),
    );
    for (field, from, before) in bounds {
        let name = date_name(field);
        if let ([a], [b]) = (from.as_slice(), before.as_slice())
            && let Some(s) = dates::name_of(*a, *b)
        {
            out.push(vec![format!("{name}{s}")]);
            continue;
        }
        let from = from.into_iter().map(|at| (Side::From, at));
        let before = before.into_iter().map(|at| (Side::Before, at));
        let mut both: Vec<String> = (from.chain(before))
            .map(|(side, at)| format!("{name}{}", bound(side, at)))
            .collect();
        if both.len() > 2 {
            both.sort();
        }
        out.push(both);
    }
    out.sort();
    out.concat()
}

/// The members of an "or" (or the conditions of `!a !b`), those that share a spelling joined, in
/// order.
pub(super) fn alternatives<'e>(l: impl IntoIterator<Item = &'e Expr>, scope: Scope) -> Vec<String> {
    let mut out = Vec::new();
    let (mut exts, mut cased): (Vec<&str>, Vec<&str>) = Default::default();
    let mut classes: Vec<String> = Vec::new();
    let mut tags: Vec<TagColor> = Vec::new();
    for e in l {
        match e {
            // (a class inside a class has a slash, which is no path here)
            Expr::Class(c) => classes.push(match c.split_once('/') {
                Some((a, b)) => format!("{}/{}", plain(a, false), plain(b, false)),
                None => plain(c, false),
            }),
            Expr::Tag(c) => tags.push(*c),
            e => match ext_of(e) {
                Some((x, case)) if scope != Scope::Of(Mark::Folder) => {
                    if case { &mut cased } else { &mut exts }.push(x);
                }
                _ => out.push(member(e, scope, At::Operand)),
            },
        }
    }
    if let Some(m) = macro_of(&exts) {
        out.push(m.to_owned());
    } else if !exts.is_empty() {
        out.push(format!("ext:{}", ext_list(&mut exts)));
    }
    if !cased.is_empty() {
        out.push(format!("case:ext:{}", ext_list(&mut cased)));
    }
    if !classes.is_empty() {
        classes.sort();
        out.push(format!("class:{}", classes.join(";")));
    }
    if !tags.is_empty() {
        tags.sort();
        let names: Vec<&str> = tags.iter().map(|t| t.as_str()).collect();
        out.push(format!("tag:{}", names.join(";")));
    }
    out.sort();
    out
}

fn ext_list(exts: &mut [&str]) -> String {
    exts.sort_unstable();
    exts.iter()
        .map(|x| glob_text(x, false))
        .collect::<Vec<_>>()
        .join(";")
}

/// One condition as it is written there.
pub(super) fn member(e: &Expr, scope: Scope, at: At) -> String {
    let shut = |s: String| format!("<{s}>");
    match e {
        Expr::All => "*".to_owned(),
        Expr::None => "!*".to_owned(),
        Expr::And(l) => {
            let (s, one) = list(l, scope);
            if at == At::Alone || one { s } else { shut(s) }
        }
        Expr::Or(l) => alternatives(l, scope).join("|"),
        Expr::Not(x) => format!("!{}", member(x, scope, At::Operand)),
        Expr::Text(t) => {
            if ext_of(e).is_some() && scope != Scope::Of(Mark::Folder) {
                alternatives([e], scope).remove(0)
            } else if !t.own || scope != Scope::Plain {
                text(t)
            } else if at == At::Among {
                shut(format!("file:{}", text(t)))
            } else {
                format!("file:{}", text(t))
            }
        }
        Expr::Class(_) | Expr::Tag(_) => alternatives([e], scope).remove(0),
        Expr::Attr(a) => match attr_letter(*a) {
            Some(c) => format!("attrib:{c}"),
            None => format!("attrib:{}", a.as_str()),
        },
        Expr::Reparse => "attrib:l".to_owned(),
        Expr::Num { field, lo, hi } => {
            let p = number(*field, *lo, *hi);
            if p.len() == 1 || at == At::Alone {
                p.join(" ")
            } else {
                shut(p.join(" "))
            }
        }
        Expr::Time { field, side, at } => format!("{}{}", date_name(*field), bound(*side, *at)),
        Expr::NoTime(field) => format!("{}unknown", date_name(*field)),
        Expr::Parent(p) => format!("parent:{}", folder_text(p)),
        Expr::Child(t) => format!("child:{}", text(t)),
        Expr::InFolder(x) => {
            if let Some(s) = ancestor(x) {
                return s;
            }
            let (s, one) = in_folder(x);
            if at == At::Alone || (one && at == At::Operand) {
                s
            } else {
                shut(s)
            }
        }
    }
}

/// `ancestor:`: in the folder with exactly this path.
pub(super) fn ancestor(e: &Expr) -> Option<String> {
    match e {
        Expr::Text(t) if t.path && !t.case && t.is_exact() => {
            let p = unescape(&t.pattern);
            let folder = p.trim_end_matches('/');
            // only what `ancestor:` reads as this very path
            (is_full_path(&p) && folder_pattern(folder) == t.pattern)
                .then(|| format!("ancestor:{}", folder_text(folder)))
        }
        _ => None,
    }
}

/// What stands for "in a folder that …", and whether it is a single term.
fn in_folder(x: &Expr) -> (String, bool) {
    let scope = Scope::Of(Mark::Folder);
    let list = match x {
        Expr::And(l) => l.as_slice(),
        x => std::slice::from_ref(x),
    };
    let p = pieces(list, scope);
    let marked = list.iter().any(folders_only);
    match (p.as_slice(), marked) {
        ([one], true) => (one.clone(), true),
        ([one], false) if !one.starts_with('!') => (format!("folder:{one}"), true),
        (_, true) => (p.join(" "), false),
        (_, false) => (format!("folder: {}", p.join(" ")), false),
    }
}

// --------------------------------------------------------------------------- texts

/// A name or path condition, without what says whose it is.
pub(super) fn text(t: &Text) -> String {
    let mut out = String::new();
    if t.case {
        out.push_str("case:");
    }
    let p = &t.pattern;
    match t.kind {
        TextKind::Regex => {
            if t.path && !regex_is_path(p) {
                out.push_str("path:");
            }
            out.push_str(&format!("regex:\"{p}\""));
        }
        TextKind::Word => {
            if t.path && !path_like(p) {
                out.push_str("path:");
            }
            out.push_str("ww:");
            out.push_str(&plain(p, t.path));
        }
        TextKind::Glob if !t.path => {
            let inner = p.strip_prefix('*').and_then(|x| x.strip_suffix('*'));
            if let Some(inner) = inner.filter(|x| is_literal(x)) {
                out.push_str(&glob_text(inner, false));
            } else {
                if is_literal(p) {
                    out.push_str("wfn:");
                }
                out.push_str(&glob_text(p, false));
            }
        }
        TextKind::Glob => {
            let implied = |s: &str| if glob_is_path(s) { "" } else { "path:" };
            if let Some(inner) = p.strip_prefix("**").and_then(|x| x.strip_suffix("**"))
                && is_literal(inner)
            {
                out.push_str(implied(inner));
                out.push_str(&glob_text(inner, true));
            } else if let Some(rest) = p.strip_prefix("**/")
                && !is_literal(rest)
                && !rest.is_empty()
                && from_any_folder(rest) == *p
            {
                out.push_str(implied(rest));
                out.push_str(&glob_text(rest, true));
            } else {
                out.push_str("wfn:path:");
                out.push_str(&glob_text(p, true));
            }
        }
    }
    out
}

/// The pattern of a path with wildcards that says nothing of where it starts: from the start of
/// any folder's name to the end of the path.
pub(super) fn from_any_folder(p: &str) -> String {
    // `**\\` also stands for nothing
    let p = p.trim_start_matches("**/").trim_start_matches("/**/");
    let p = match p.strip_prefix('/') {
        Some(rest) if rest.starts_with("**") => rest,
        _ => p,
    };
    if p.starts_with("**") {
        p.to_owned()
    } else if p.starts_with('/') {
        format!("**{p}")
    } else {
        format!("**/{p}")
    }
}

/// A path from its drive or from `/`.
pub(super) fn is_full_path(p: &str) -> bool {
    p.starts_with('/') || starts_with_drive(p) && (p.len() == 2 || p[2..].starts_with('/'))
}

pub(super) fn unescape(p: &str) -> String {
    let mut out = String::new();
    let mut chars = p.chars();
    while let Some(c) = chars.next() {
        out.push(match c {
            '\\' => chars.next().unwrap_or(c),
            c => c,
        });
    }
    out
}

/// A text that is a path by the look of it: a separator in it, or a drive before it.
pub(super) fn path_like(s: &str) -> bool {
    s.contains('/') || starts_with_drive(s)
}

/// The same for a pattern, where `\\/` is no separator.
fn glob_is_path(p: &str) -> bool {
    let mut chars = p.chars();
    while let Some(c) = chars.next() {
        match c {
            '/' => return true,
            '\\' => _ = chars.next(),
            _ => {}
        }
    }
    starts_with_drive(p)
}

pub(super) fn starts_with_drive(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// A regular expression about paths by the look of it: names hold no separators.
pub(super) fn regex_is_path(p: &str) -> bool {
    let mut chars = p.chars();
    while let Some(c) = chars.next() {
        match c {
            '/' => return true,
            '\\' if chars.next() == Some('\\') => return true,
            _ => {}
        }
    }
    false
}

/// One character of a text as written.
enum Piece {
    /// itself, in quotes where the text needs them
    Char(char),
    /// something standing for it, outside quotes
    Entity(&'static str),
}

fn piece(c: char, path: bool) -> Piece {
    match c {
        '"' => Piece::Entity("&quot:"),
        '*' => Piece::Entity("&ast:"),
        '?' => Piece::Entity("&quest:"),
        '\\' => Piece::Entity("&#92:"),
        '/' if path => Piece::Char('\\'),
        '/' => Piece::Entity("&#47:"),
        c => Piece::Char(c),
    }
}

/// `drive`: the text is a path that starts with one.
fn write_pieces(mut list: Vec<Piece>, drive: bool) -> String {
    if !drive && let [Piece::Char(a), colon @ Piece::Char(':'), ..] = list.as_mut_slice() {
        // the start of a name that would read as a drive, even in quotes
        if a.is_ascii_alphabetic() {
            *colon = Piece::Entity("&#58:");
        }
    }
    let quoted = list.iter().enumerate().any(|(i, p)| match p {
        Piece::Char(c) => {
            is_space(*c) || "|<>!&#;".contains(*c) || (*c == ':' && !(drive && i == 1))
        }
        Piece::Entity(_) => false,
    });
    let mut out = String::new();
    let mut open = false;
    for p in list {
        let (s, quotes) = match p {
            Piece::Char(c) => (c.to_string(), quoted),
            Piece::Entity(s) => (s.to_owned(), false),
        };
        if open != quotes {
            out.push('"');
            open = quotes;
        }
        out.push_str(&s);
    }
    if open {
        out.push('"');
    }
    out
}

/// A literal text.
fn plain(s: &str, path: bool) -> String {
    write_pieces(
        s.chars().map(|c| piece(c, path)).collect(),
        path && starts_with_drive(s),
    )
}

/// A normalised glob.
pub(super) fn glob_text(p: &str, path: bool) -> String {
    let mut list = Vec::new();
    let mut chars = p.chars();
    while let Some(c) = chars.next() {
        list.push(match c {
            '*' | '?' => Piece::Char(c),
            '\\' => piece(chars.next().unwrap_or(c), false),
            c => piece(c, path),
        });
    }
    write_pieces(list, path && starts_with_drive(p))
}

/// The full path of a folder: a drive and the root with their separator.
pub(super) fn folder_text(p: &str) -> String {
    if p.is_empty() || is_drive(p) {
        plain(&format!("{p}/"), true)
    } else {
        plain(p, true)
    }
}

// --------------------------------------------------------------------------- numbers and dates

const LETTERS: [(AttrName, char); 10] = [
    (AttrName::Archive, 'a'),
    (AttrName::Compressed, 'c'),
    (AttrName::Encrypted, 'e'),
    (AttrName::Hidden, 'h'),
    (AttrName::Notindexed, 'i'),
    (AttrName::Offline, 'o'),
    (AttrName::Sparse, 'p'),
    (AttrName::Readonly, 'r'),
    (AttrName::System, 's'),
    (AttrName::Temporary, 't'),
];

/// Every attribute that has a letter.
pub(super) fn attributes() -> impl Iterator<Item = (AttrName, char)> {
    LETTERS.into_iter()
}

fn attr_letter(a: AttrName) -> Option<char> {
    LETTERS.iter().find(|(x, _)| *x == a).map(|(_, c)| *c)
}

fn date_name(f: AgeField) -> &'static str {
    match f {
        AgeField::Modify => "dm:",
        AgeField::Create => "dc:",
        AgeField::Access => "da:",
    }
}

/// One bound of a date.
pub(super) fn bound(side: Side, at: Moment) -> String {
    let (starts, ends) = (dates::starting(at), dates::ending(at).unwrap_or_default());
    match (side, starts) {
        // "since two weeks ago" is how those are written
        (Side::From, Some(s)) if matches!(at, Moment::Ago(..)) => s,
        (Side::From, Some(s)) => format!(">={s}"),
        (Side::From, None) => format!(">{ends}"),
        (Side::Before, Some(s)) => format!("<{s}"),
        (Side::Before, None) => format!("<={ends}"),
    }
}

pub(super) fn number_name(f: NumField) -> &'static str {
    match f {
        NumField::Size => "size:",
        NumField::Disk => "size-on-disk:",
        NumField::Len => "len:",
        NumField::Depth => "depth:",
        NumField::Children => "childcount:",
        NumField::ChildFiles => "childfilecount:",
        NumField::ChildFolders => "childfoldercount:",
    }
}

pub(super) fn number_bounds(
    field: NumField,
    lo: Option<i64>,
    hi: Option<i64>,
) -> [Option<Bound>; 2] {
    let units: &[(&str, i64)] = match field {
        NumField::Size | NumField::Disk => SIZE_CANON,
        _ => &[("", 1)],
    };
    [
        lo.map(|lo| format_lower(lo, units)),
        hi.map(|hi| format_upper(hi, units)),
    ]
}

fn number(field: NumField, lo: Option<i64>, hi: Option<i64>) -> Vec<String> {
    let name = number_name(field);
    if field == NumField::Children && (lo, hi) == (None, Some(0)) {
        return vec!["empty:".to_owned()];
    }
    if let (Some(a), Some(b)) = (lo, hi)
        && a == b
    {
        // `>=a` names `a` in its coarsest unit; `>a-1` wins only when that is the smallest
        let [lower, _] = number_bounds(field, Some(a), None);
        let s = match lower {
            Some(b) if b.op == BoundOp::Ge => format!("{}{}", b.number, b.unit),
            _ if matches!(field, NumField::Size | NumField::Disk) => format!("{a}b"),
            _ => a.to_string(),
        };
        return vec![format!("{name}={s}")];
    }
    number_bounds(field, lo, hi)
        .into_iter()
        .flatten()
        .map(|b| format!("{name}{}{}{}", b.op.as_str(), b.number, b.unit))
        .collect()
}
