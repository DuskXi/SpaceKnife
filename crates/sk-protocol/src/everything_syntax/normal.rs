//! The normal form of the Everything-compatible syntax, its one spelling and its condition chips
//! (docs/filter-syntax-everything.md, section 7).

use std::cmp::Ordering;

use super::dates;
use super::spell::{self, At, Scope};
use super::words::{Mark, macro_of};
use crate::filter::{Category, ChipJoiner, ChipValue, FilterChip, TokenKind};
use crate::filter_expr::{Expr, Moment, NumField, Side};

/// The normal form of `e` (of its complement with `neg`): negations at the conditions, nested
/// lists of one kind merged, bounds of one number or date intersected, each condition once, in
/// the order of their spellings.
pub(super) fn normalize(e: Expr, neg: bool) -> Expr {
    match e {
        Expr::All | Expr::None if neg => Expr::negate(e),
        Expr::All | Expr::None => e,
        Expr::Not(x) => normalize(*x, !neg),
        Expr::And(l) if !neg => all_of(l.into_iter().map(|x| normalize(x, false))),
        Expr::And(l) => any_of(l.into_iter().map(|x| normalize(x, true))),
        Expr::Or(l) if !neg => any_of(l.into_iter().map(|x| normalize(x, false))),
        Expr::Or(l) => all_of(l.into_iter().map(|x| normalize(x, true))),
        Expr::Num { field, lo, hi } => {
            let lo = lo.filter(|&lo| lo > 0); // none is negative
            if !neg {
                return match (lo, hi) {
                    (None, None) => Expr::All,
                    (_, Some(hi)) if hi < 0 => Expr::None,
                    _ => Expr::Num { field, lo, hi },
                };
            }
            let below = lo.map(|lo| Expr::Num {
                field,
                lo: None,
                hi: Some(lo - 1),
            });
            let above = hi.map(|hi| Expr::Num {
                field,
                lo: Some(hi + 1),
                hi: None,
            });
            any_of(below.into_iter().chain(above).map(|x| normalize(x, false)))
        }
        Expr::InFolder(x) => {
            // in a folder that is this or that: in one that is this, or in one that is that
            let list = match normalize(*x, false) {
                Expr::Or(l) => l,
                x => vec![x],
            };
            let list = list.into_iter().map(Expr::in_folder);
            if neg {
                all_of(list.map(Expr::negate))
            } else {
                any_of(list)
            }
        }
        leaf if neg => Expr::negate(leaf),
        leaf => leaf,
    }
}

fn all_of(list: impl Iterator<Item = Expr>) -> Expr {
    let flat = match Expr::and(list) {
        Expr::And(l) => l,
        e => return e,
    };
    let mut out: Vec<Expr> = Vec::new();
    for e in flat {
        match e {
            Expr::Num { field, lo, hi } => {
                let same = out.iter_mut().find_map(|x| match x {
                    Expr::Num {
                        field: f,
                        lo: l,
                        hi: h,
                    } if *f == field => Some((l, h)),
                    _ => None,
                });
                match same {
                    Some((l, h)) => {
                        *l = (*l).max(lo);
                        *h = match (*h, hi) {
                            (Some(a), Some(b)) => Some(a.min(b)),
                            (a, b) => a.or(b),
                        };
                    }
                    None => out.push(Expr::Num { field, lo, hi }),
                }
            }
            Expr::Time { field, side, at } => {
                // only the tighter of two bounds that can be compared
                let covers = |a: Moment, b: Moment| {
                    dates::compare(a, b).is_some_and(|o| {
                        o == Ordering::Equal || (o == Ordering::Greater) == (side == Side::From)
                    })
                };
                let bound = |x: &Expr| match x {
                    Expr::Time {
                        field: f,
                        side: s,
                        at,
                    } if (*f, *s) == (field, side) => Some(*at),
                    _ => None,
                };
                if out.iter().filter_map(bound).any(|b| covers(b, at)) {
                    continue;
                }
                out.retain(|x| !bound(x).is_some_and(|b| covers(at, b)));
                out.push(Expr::Time { field, side, at });
            }
            e => out.push(e),
        }
    }
    Expr::and(ordered(out))
}

fn any_of(list: impl Iterator<Item = Expr>) -> Expr {
    match Expr::or(list) {
        Expr::Or(l) => Expr::or(ordered(l)),
        e => e,
    }
}

/// Sorted by spelling, each once.
fn ordered(list: Vec<Expr>) -> Vec<Expr> {
    let mut keyed: Vec<(String, Expr)> = list
        .into_iter()
        .map(|e| (spell::member(&e, Scope::Plain, At::Operand), e))
        .collect();
    keyed.sort_by(|a, b| a.0.cmp(&b.0));
    keyed.dedup_by(|a, b| a.0 == b.0);
    keyed.into_iter().map(|(_, e)| e).collect()
}

// --------------------------------------------------------------------------- chips

/// The conditions of a normal form for the "conditions" block: one chip per member of the
/// outermost "and".
pub(super) fn chips(e: &Expr) -> Vec<FilterChip> {
    let whole = std::slice::from_ref(e);
    let l: &[Expr] = match e {
        Expr::All => return Vec::new(),
        Expr::And(l) => l,
        _ => whole,
    };
    let mut out: Vec<FilterChip> = Vec::new();
    for e in l {
        let c = chip(e);
        // `!a !b` and the bounds of one date: one chip
        let same = |x: &&mut FilterChip| {
            (x.category, &x.field, x.negated, x.joiner)
                == (c.category, &c.field, c.negated, c.joiner)
                && if c.negated {
                    c.joiner == ChipJoiner::Or
                } else {
                    matches!(c.category, Category::Age | Category::Attr)
                }
        };
        match out.iter_mut().find(same) {
            Some(x) => x.values.extend(c.values),
            None => out.push(c),
        }
    }
    for c in &mut out {
        if c.category == Category::Name {
            let exts: Vec<&str> = c
                .values
                .iter()
                .filter_map(|v| v.text.strip_prefix("*."))
                .collect();
            if exts.len() == c.values.len()
                && let Some(m) = macro_of(&exts)
            {
                c.values = vec![value(m.to_owned(), TokenKind::Keyword)];
            }
        }
        if c.category == Category::Age && !c.negated {
            // a named stretch of time instead of its two bounds
            let (mut from, mut before) = (Vec::new(), Vec::new());
            for e in l {
                if let Expr::Time { field, side, at } = e
                    && Some(field.as_str()) == c.field.as_deref()
                {
                    match side {
                        Side::From => from.push(*at),
                        Side::Before => before.push(*at),
                    }
                }
            }
            if let ([a], [b]) = (from.as_slice(), before.as_slice())
                && let Some(s) = dates::name_of(*a, *b)
            {
                c.values = vec![value(s, TokenKind::Compare)];
            }
        }
    }
    out.sort_by_key(|c| (c.negated, c.category));
    out
}

fn value(text: String, kind: TokenKind) -> ChipValue {
    ChipValue { text, kind }
}

fn chip(e: &Expr) -> FilterChip {
    let one = |category, field: Option<&str>, joiner, values| FilterChip {
        category,
        field: field.map(str::to_owned),
        negated: false,
        joiner,
        values,
    };
    let (or, and) = (ChipJoiner::Or, ChipJoiner::And);
    let folder = Scope::Of(Mark::Folder);
    match e {
        Expr::Text(t) => {
            let ext = spell::ext_of(e).is_some();
            let s = if ext {
                spell::glob_text(&t.pattern, false)
            } else {
                spell::text(t)
            };
            let (category, kind) = if t.path {
                (Category::Path, TokenKind::Folder)
            } else {
                (Category::Name, TokenKind::Mask)
            };
            let field = (t.own && !ext).then_some("file");
            one(category, field, or, vec![value(s, kind)])
        }
        Expr::Class(c) => one(
            Category::Class,
            None,
            or,
            vec![value(c.clone(), TokenKind::Value)],
        ),
        Expr::Tag(c) => one(
            Category::Tag,
            None,
            or,
            vec![value(c.as_str().to_owned(), TokenKind::Keyword)],
        ),
        Expr::Attr(_) | Expr::Reparse => {
            let name = match e {
                Expr::Attr(a) => a.as_str(),
                _ => "reparse",
            };
            let v = vec![value(name.to_owned(), TokenKind::Value)];
            one(Category::Attr, None, and, v)
        }
        Expr::Num { field, lo, hi } => {
            let (category, name) = match field {
                NumField::Size => (Category::Size, "logical"),
                NumField::Disk => (Category::Size, "disk"),
                f => (
                    Category::Number,
                    spell::number_name(*f).trim_end_matches(':'),
                ),
            };
            let values = spell::number_bounds(*field, *lo, *hi)
                .into_iter()
                .flatten()
                .map(|b| {
                    let s = format!("{} {} {}", b.op.as_str(), b.number, b.unit.to_uppercase());
                    value(s.trim_end().to_owned(), TokenKind::Compare)
                })
                .collect();
            one(category, Some(name), and, values)
        }
        Expr::Time { field, side, at } => {
            let v = vec![value(spell::bound(*side, *at), TokenKind::Compare)];
            one(Category::Age, Some(field.as_str()), and, v)
        }
        Expr::NoTime(field) => {
            let v = vec![value("unknown".to_owned(), TokenKind::Compare)];
            one(Category::Age, Some(field.as_str()), and, v)
        }
        Expr::Parent(p) => {
            let v = vec![value(spell::folder_text(p), TokenKind::Folder)];
            one(Category::Path, Some("parent"), or, v)
        }
        Expr::InFolder(x) => {
            let texts = match &**x {
                Expr::And(l) => spell::pieces(l, folder),
                Expr::Num { .. } => spell::pieces(std::slice::from_ref(x), folder),
                x => vec![
                    spell::ancestor(x).unwrap_or_else(|| spell::member(x, folder, At::Operand)),
                ],
            };
            let joiner = if texts.len() == 1 { or } else { and };
            let values = texts
                .into_iter()
                .map(|s| value(s, TokenKind::Folder))
                .collect();
            one(Category::Folder, None, joiner, values)
        }
        Expr::Not(x) => {
            let mut c = chip(x);
            c.negated = true;
            if c.values.len() == 1 {
                c.joiner = or;
            }
            c
        }
        Expr::Or(l) => {
            let parts: Vec<FilterChip> = l.iter().map(chip).collect();
            let first = &parts[0];
            let alike = parts.iter().all(|c| {
                (c.category, &c.field, c.negated) == (first.category, &first.field, false)
                    && c.values.len() == 1
            });
            if alike {
                let mut c = first.clone();
                c.joiner = or;
                c.values = parts.into_iter().flat_map(|c| c.values).collect();
                return c;
            }
            let values = spell::alternatives(l, Scope::Plain)
                .into_iter()
                .map(|s| value(s, TokenKind::Mask))
                .collect();
            one(Category::Group, None, or, values)
        }
        e => {
            let v = vec![value(
                spell::member(e, Scope::Plain, At::Alone),
                TokenKind::Mask,
            )];
            one(Category::Group, None, and, v)
        }
    }
}
