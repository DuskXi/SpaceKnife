//! The known places a path leads through (docs/class-tree-and-places.md, section 3): which of its
//! folders together are something somebody knows, such as Steam's library.
//!
//! [`rules`] says what is known and how it is told, [`find`] looks for it in a scan. Here is what
//! the interface gets: the parts of a path with the places they are, and the places of a frame.
//! It says what something is, never whether it may be deleted.

pub mod find;
pub mod rules;

use std::collections::HashMap;

use sk_protocol::known::{KnownPlace, PathMarks, PathSpan, PlaceSure};
use sk_store::{NodeId, Nodes};

use crate::i18n::t;
use crate::tr;
use find::{At, Found, Hit};
use rules::{Rule, Sign, Signs};

pub use find::Places;

/// `place_part`: the outermost folder of a place, and the innermost.
pub const FIRST: u8 = 1;
pub const LAST: u8 = 2;

/// A path in parts, the drive (`C:\`, `\\server\share\`) or "/" first.
pub fn parts(path: &str) -> Vec<String> {
    let unix = path.starts_with('/');
    let split = |c: char| c == '/' || c == '\\' && !unix;
    let (root, rest) = if unix {
        ("/", &path[1..])
    } else if let Some(net) = path.strip_prefix(r"\\") {
        // a server and its share are one place
        let mut ends = net.match_indices(split);
        let end = ends.nth(1).map_or(path.len(), |(i, _)| i + 3);
        path.split_at(end)
    } else if path.as_bytes().get(1) == Some(&b':') {
        path.split_at(path.len().min(3))
    } else {
        ("", path)
    };
    let root = (!root.is_empty()).then(|| root.to_owned());
    root.into_iter()
        .chain(
            rest.split(split)
                .filter(|p| !p.is_empty())
                .map(str::to_owned),
        )
        .collect()
}

/// Some folders of a path that are one place.
#[derive(Clone, Copy, Debug)]
struct Stretch {
    /// parts of the path, both in it
    from: usize,
    to: usize,
    rule: u16,
    sure: bool,
    hit: Option<Hit>,
    node: Option<NodeId>,
}

/// The more telling of two that start at the same folder first.
fn telling(rules: &[Rule], s: &Stretch) -> impl Ord + use<> {
    let r = &rules[s.rule as usize];
    let long = std::cmp::Reverse(s.to);
    (!s.sure, long, r.generic, !r.user, s.rule)
}

/// Of those that say the same folders are something, the one that says most.
fn choose(rules: &[Rule], mut all: Vec<Stretch>) -> Vec<Stretch> {
    all.sort_by_key(|s| (s.from, telling(rules, s)));
    let mut out: Vec<Stretch> = Vec::new();
    for s in all {
        // said already by one that starts there or further out
        let covered = |o: &Stretch| o.from <= s.from && s.to <= o.to;
        let hazy = |o: &Stretch| !s.sure && o.sure && o.to >= s.from;
        let again = |o: &Stretch| again(rules, s.rule, o.rule);
        if !out.iter().any(|o| covered(o) || hazy(o) || again(o)) {
            out.push(s);
        }
    }
    out
}

/// A project in one of the same sort, or that nothing more is known of: it says nothing new.
fn again(rules: &[Rule], inner: u16, outer: u16) -> bool {
    let (i, o) = (&rules[inner as usize], &rules[outer as usize]);
    i.project && o.project && (i.quiet || inner == outer)
}

/// A name of a rule (`Editor`, `*.csproj`, `wxid_*`) in words. A rule's own signs are never shown:
/// nobody has to know what a `*` is. Nor is the name that was found, which may be somebody's number.
fn name_text(name: &str, dir: bool) -> String {
    let wild = |c: char| matches!(c, '*' | '?');
    if !name.contains(wild) {
        return match (dir, name.contains('.')) {
            (true, _) => tr!("{name} 文件夹", name = name),
            (false, true) => name.to_owned(),
            (false, false) => tr!("{name} 文件", name = name),
        };
    }
    let ends: Vec<&str> = name.split(wild).filter(|p| !p.is_empty()).collect();
    let (start, end) = (!name.starts_with(wild), !name.ends_with(wild));
    match (&*ends, start, end) {
        ([], ..) if dir => t("随便一个文件夹").into(),
        ([], ..) => t("随便一个文件").into(),
        ([a], true, false) if dir => tr!("名字以 {a} 开头的文件夹", a = *a),
        ([a], true, false) => tr!("名字以 {a} 开头的文件", a = *a),
        ([b], false, true) if dir => tr!("名字以 {b} 结尾的文件夹", b = *b),
        ([b], false, true) if b.starts_with('.') => tr!("{ext} 文件", ext = *b),
        ([b], false, true) => tr!("名字以 {b} 结尾的文件", b = *b),
        ([a, b], true, true) if !dir && b.starts_with('.') => {
            tr!("名字以 {a} 开头的 {ext} 文件", a = *a, ext = *b)
        }
        _ if dir => tr!("名字像 {a} 的文件夹", a = ends.join("…")),
        _ => tr!("名字像 {a} 的文件", a = ends.join("…")),
    }
}

/// What a sign looks for, as a person would.
fn sign_text(s: &Sign) -> String {
    let wild = |p: &&str| p.contains(['*', '?']);
    let all: Vec<&str> = s.text.split('/').filter(|p| !p.is_empty()).collect();
    let (last, way) = all.split_last().unwrap_or((&"", &[]));
    // folders of any name on the way say nothing; the others are said
    let known = way.len() - way.iter().rev().take_while(|p| !wild(p)).count();
    let way = way[known..].join("/");
    let what = match (way.is_empty(), wild(last)) {
        (true, _) => name_text(last, s.dir),
        (false, false) => name_text(&format!("{way}/{last}"), s.dir),
        (false, true) => tr!(
            "{what}，在 {outer} 文件夹里",
            what = name_text(last, s.dir),
            outer = way
        ),
    };
    // (Chinese has no space before Chinese)
    let what = match what.starts_with(|c: char| c.is_ascii()) {
        true => format!(" {what}"),
        false => what,
    };
    match s.up {
        0 => tr!("里面有{what}", what = what),
        1 => tr!("旁边有{what}", what = what),
        _ => tr!("上一级旁边有{what}", what = what),
    }
}

fn why(rules: &[Rule], rule: &Rule, sure: bool, sign: usize) -> Vec<String> {
    if !sure {
        return vec![tr!("只有名字对得上")];
    }
    if let Some(w) = rule.within {
        let outer = rules[w as usize].name();
        return vec![tr!("在「{place}」里面", place = outer)];
    }
    match rule.sign(sign) {
        Some(Signs::All(list)) => {
            let there = list.iter().filter(|s| !s.not);
            there.map(sign_text).collect()
        }
        Some(Signs::Same([(a, x), (b, y)])) => {
            let end = |e: &str, dir: bool| match dir {
                true => tr!("{name} 文件夹", name = e),
                false => tr!("{ext} 文件", ext = e),
            };
            vec![tr!(
                "里面有名字一样的 {a}和 {b}",
                a = end(a, *x),
                b = end(b, *y)
            )]
        }
        Some(Signs::Place) | None => vec![tr!("它就在该在的位置")],
    }
}

/// How many places there are in a place ("4 个游戏").
fn note(nodes: &Nodes, found: &Found, last: NodeId) -> String {
    let Some(r) = found.room(last) else {
        return String::new();
    };
    let n = nodes.children(last).filter(|&c| live_dir(nodes, c)).count();
    let many = found.lib.rules[r as usize].many(n);
    many.filter(|_| n > 0).unwrap_or_default()
}

fn live_dir(nodes: &Nodes, id: NodeId) -> bool {
    nodes.is_dir(id) && !nodes.flags(id).intersects(sk_store::Flags::GONE)
}

fn place(nodes: &Nodes, found: &Found, rule: u16, hit: Option<&Hit>, last: NodeId) -> KnownPlace {
    let rules = &found.lib.rules;
    let r = &rules[rule as usize];
    let sure = hit.is_none_or(|h| h.sure);
    let mut first = last;
    for _ in 1..hit.map_or(1, |h| h.len) {
        let up = nodes.parent(first);
        if up <= 0 {
            break;
        }
        first = up as NodeId;
    }
    KnownPlace {
        id: r.id.clone(),
        name: r.name().to_owned(),
        kind: r.kind,
        sure: if sure {
            PlaceSure::Known
        } else {
            PlaceSure::NameOnly
        },
        note: note(nodes, found, last),
        why: why(rules, r, sure, hit.map_or(0, |h| h.sign as usize)),
        first: Some(first),
        last: Some(last),
        pack: None,
    }
}

impl Found {
    /// The places a path leads through, from the outside in, with what `Stretch` counts.
    fn stretches(&self, nodes: &Nodes, node: NodeId) -> Vec<Stretch> {
        let mut line = vec![node];
        while let Some(&at) = line.last()
            && nodes.parent(at) > 0
            && line.len() <= nodes.len()
        {
            line.push(nodes.parent(at) as NodeId);
        }
        line.reverse();
        let above = self.parts_above(line[0]);
        let mut all = Vec::new();
        for (i, &id) in line.iter().enumerate() {
            let to = above + i;
            for h in self.ending(id) {
                all.push(Stretch {
                    from: (to + 1).saturating_sub(h.len as usize),
                    to,
                    rule: h.rule,
                    sure: h.sure,
                    hit: Some(*h),
                    node: Some(id),
                });
            }
            if i > 0
                && let Some(r) = self.room(line[i - 1])
                && nodes.is_dir(id)
            {
                all.push(Stretch {
                    from: to,
                    to,
                    rule: r,
                    sure: true,
                    hit: None,
                    node: Some(id),
                });
            }
        }
        choose(&self.lib.rules, all)
    }

    /// What is known of an item's path.
    pub fn marks(&self, nodes: &Nodes, node: NodeId) -> PathMarks {
        let path = nodes.path_printable(node);
        let spans = self.stretches(nodes, node).into_iter().enumerate();
        PathMarks {
            node: Some(node),
            spans: spans
                .map(|(i, s)| PathSpan {
                    from: s.from as u32,
                    to: s.to as u32,
                    within: i.checked_sub(1).map(|w| w as u32),
                    place: place(nodes, self, s.rule, s.hit.as_ref(), s.node.unwrap_or(node)),
                })
                .collect(),
            parts: parts(&path),
            path,
        }
    }

    /// The place that a folder is of, its part in it ([`FIRST`], [`LAST`]) and the place's last
    /// folder: what speaks for it, and only as it is drawn.
    fn drawn(&self, nodes: &Nodes, id: NodeId) -> Option<(u16, Option<Hit>, NodeId, u8)> {
        let rules = &self.lib.rules;
        let around = |at: NodeId, h: &Hit| {
            let mut above = nodes.ancestors(at).flat_map(|a| self.ending(a));
            rules[h.rule as usize].project && above.any(|o| o.sure && again(rules, h.rule, o.rule))
        };
        let best = |at: NodeId| {
            let sure = self.ending(at).filter(|h| h.sure && !around(at, h));
            sure.min_by_key(|h| {
                let r = &rules[h.rule as usize];
                (std::cmp::Reverse(h.len), r.generic, !r.user, h.rule)
            })
            .copied()
        };
        if let Some(end) = self.chain(id)
            && let Some(h) = best(end)
        {
            let mut at = end;
            let mut step = 1;
            while at != id && step <= h.len {
                at = nodes.parent(at).max(0) as NodeId;
                step += 1;
            }
            if step <= h.len {
                let first = step == h.len || nodes.parent(id) <= 0;
                return Some((h.rule, Some(h), end, if first { FIRST } else { 0 }));
            }
        }
        let up = nodes.parent(id);
        let room = self.room(up.max(0) as NodeId).filter(|_| up > 0);
        let room = room.filter(|_| nodes.is_dir(id));
        // (a game of a library is that, before it is something made with Unity)
        let own = best(id).filter(|h| room.is_none() || !rules[h.rule as usize].generic);
        if let Some(h) = own {
            let whole = h.len == 1 || nodes.parent(id) <= 0;
            return Some((h.rule, Some(h), id, if whole { FIRST | LAST } else { LAST }));
        }
        Some((room?, None, id, FIRST | LAST))
    }

    /// The place and the part of each folder in a picture (0: none), and the places by those
    /// numbers less one.
    pub fn picture(
        &self,
        nodes: &Nodes,
        rows: impl Iterator<Item = Option<NodeId>>,
    ) -> (Vec<(u16, u8)>, Vec<KnownPlace>) {
        let mut places: Vec<KnownPlace> = Vec::new();
        let mut seen: HashMap<(u16, NodeId), u16> = HashMap::new();
        let rows = rows.map(|id| {
            let Some((rule, hit, last, part)) = id.and_then(|id| self.drawn(nodes, id)) else {
                return (0, 0);
            };
            let next = places.len() as u16 + 1;
            if next == u16::MAX && !seen.contains_key(&(rule, last)) {
                return (0, 0);
            }
            let at = *seen.entry((rule, last)).or_insert(next);
            if at == next {
                places.push(place(nodes, self, rule, hit.as_ref(), last));
            }
            (at, part)
        });
        let rows = rows.collect();
        (rows, places)
    }
}

/// What is known of a path by its names alone: nothing is looked up, on the disk or in a scan.
pub fn marks_of_text(path: &str) -> PathMarks {
    let lib = rules::active();
    let parts = parts(path);
    let mut all = Vec::new();
    for i in 1..parts.len() {
        let at = At::text(&parts[..=i]);
        for (r, rule) in lib.rules.iter().enumerate() {
            if rule.quiet || rule.generic || rule.within.is_some() {
                continue;
            }
            let fits = rule.patterns.iter().filter(|p| at.fits(p));
            if let Some(own) = fits.map(|p| p.own).max() {
                all.push(Stretch {
                    from: (i + 1).saturating_sub(own as usize),
                    to: i,
                    rule: r as u16,
                    sure: false,
                    hit: None,
                    node: None,
                });
            }
        }
    }
    let spans = choose(&lib.rules, all).into_iter().enumerate();
    let spans = spans.map(|(i, s)| {
        let r = &lib.rules[s.rule as usize];
        PathSpan {
            from: s.from as u32,
            to: s.to as u32,
            within: i.checked_sub(1).map(|w| w as u32),
            place: KnownPlace {
                id: r.id.clone(),
                name: r.name().to_owned(),
                kind: r.kind,
                sure: PlaceSure::NameOnly,
                note: String::new(),
                why: why(&lib.rules, r, false, 0),
                first: None,
                last: None,
                pack: None,
            },
        }
    });
    PathMarks {
        node: None,
        spans: spans.collect(),
        parts,
        path: path.to_owned(),
    }
}

#[cfg(test)]
mod parts_tests {
    use super::parts;

    #[test]
    fn a_path_in_parts() {
        let is = |path: &str, want: &[&str]| assert_eq!(parts(path), want, "{path}");
        is(r"C:\Users\lenny\a b", &[r"C:\", "Users", "lenny", "a b"]);
        is(r"C:\", &[r"C:\"]);
        is("C:/Games/x/", &["C:/", "Games", "x"]);
        is(
            "/home/lenny/odd\\name",
            &["/", "home", "lenny", "odd\\name"],
        );
        is("/", &["/"]);
        is(r"\\nas\media\films\a", &[r"\\nas\media\", "films", "a"]);
        is(r"\\nas\media", &[r"\\nas\media"]);
        is("", &[]);
    }
}

#[cfg(test)]
mod tests;
