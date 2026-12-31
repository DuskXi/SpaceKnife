//! Which blocks of a view's picture are something named elsewhere: files and folders, a class, what a
//! filter holds for, the free space. For the window's own lists and legends (`view.lit`), and for a
//! plugin's page ([`crate::plugins::hover`]). Nothing of the view changes.

use std::collections::VecDeque;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use sk_core::composition::{self, Purpose};
use sk_core::filter::moment::resolve;
use sk_core::filter::{FilterResult, of_files};
use sk_core::layout::DrawList;
use sk_core::layout::rows::kind;
use sk_core::view::ViewContext;
use sk_core::view::lit::{self, Lit};
use sk_protocol::filter::FilterSyntax;
use sk_protocol::filter_expr::{Expr, Moment, Query};
use sk_protocol::view::LitPart;
use sk_store::{Flags, NodeId, Nodes};

use crate::app::Server;
use crate::compute;
use crate::tools::plain_path;
use crate::views::ViewHost;

/// Conditions looked up lately, for a picture as it is.
const KEPT: usize = 32;
/// Bytes of a filter, as in the filter box.
const LONGEST: usize = 8192;
/// Longer than this and somebody may want to say that it is being looked up.
const AT_ONCE: Duration = Duration::from_millis(150);
/// For a picture of the tree as it is now to be drawn, and so many of them: where files change all the
/// time the next one may be old again, and then what is found in it has to do.
const DRAWN_WITHIN: Duration = Duration::from_secs(8);
const PICTURES: usize = 3;

/// Files and folders of the scan.
#[derive(Clone, Debug, PartialEq)]
pub enum Places {
    Paths(Vec<String>),
    /// as they are numbered in this generation of the tree
    Nodes(Vec<NodeId>, u64),
}

/// What is looked for: these places; what holds for a condition, anywhere or in these places; or
/// the block of the free or the unknown space.
#[derive(Clone, Debug, Default)]
pub struct Ask {
    pub places: Option<Places>,
    pub query: Option<Query>,
    /// what the files are for, as [`composition::groups`] sorts them
    pub purpose: Option<Purpose>,
    pub special: Special,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Special {
    #[default]
    None,
    Free,
    Unknown,
}

impl Special {
    pub fn parse(s: &str) -> Option<Special> {
        Some(match s {
            "" => Special::None,
            "free" => Special::Free,
            "unknown" => Special::Unknown,
            _ => return None,
        })
    }
}

pub struct Found {
    pub generation: u64,
    pub lit: Lit,
    pub inside: Vec<LitPart>,
    /// how many levels the picture shows
    pub levels: u32,
}

/// What came of looking at the picture that there is.
enum Look {
    /// `old`: rows of the picture are gone, so there may be more of it than was found
    Found { found: Found, old: bool },
    /// there is none of the tree as it is now: its rows have other numbers, and it was dropped for that
    /// ([`sk_core::view::View::remap`]), or it is of another numbering
    Old,
}

/// What a condition means: where it looks and what holds there, its times as points in time.
/// (A page that counts them back from now writes others every minute.)
#[derive(Clone)]
pub struct Meaning {
    places: Option<Places>,
    purpose: Option<Purpose>,
    expr: Expr,
    at: i64,
}

/// The files in some folders by what they are for.
struct Sorted {
    of: Vec<NodeId>,
    generation: u64,
    version: u64,
    made: Instant,
    /// see [`composition::purposes`]
    purposes: Arc<Vec<u8>>,
}

/// Files change all the time where somebody works; sorting a drive takes most of a second. What
/// came since is dark so long.
const SORTED_FOR: Duration = Duration::from_secs(10);

struct Known {
    of: Meaning,
    /// the frame's
    serial: u64,
    lit: Lit,
}

/// What was looked up in a view.
#[derive(Default)]
pub struct Lights {
    known: Mutex<VecDeque<Known>>,
    sorted: Mutex<Option<Sorted>>,
    /// the number of the last question of the window's
    pub newest: tokio::sync::watch::Sender<u64>,
}

impl Meaning {
    pub fn of(ask: &Ask) -> Option<Meaning> {
        let now = chrono::Utc::now().timestamp();
        let mut m = match (&ask.query, ask.purpose) {
            (Some(q), _) => Meaning::seen(q, ask.places.clone(), now),
            (None, Some(_)) => Meaning {
                places: ask.places.clone(),
                purpose: None,
                expr: Expr::All,
                at: now,
            },
            (None, None) => return None,
        };
        m.purpose = ask.purpose;
        Some(m)
    }

    fn seen(q: &Query, places: Option<Places>, at: i64) -> Meaning {
        let expr = settled(&q.expr, at);
        Meaning {
            places,
            purpose: None,
            expr,
            at,
        }
    }

    pub fn same(&self, o: &Meaning) -> bool {
        self.places == o.places
            && self.purpose == o.purpose
            && same(&self.expr, &o.expr, self.at.max(o.at))
    }
}

/// `e` with every time as it is now, in unix seconds.
fn settled(e: &Expr, now: i64) -> Expr {
    let list = |l: &[Expr]| l.iter().map(|e| settled(e, now)).collect();
    match e {
        Expr::And(l) => Expr::And(list(l)),
        Expr::Or(l) => Expr::Or(list(l)),
        Expr::Not(e) => Expr::Not(Box::new(settled(e, now))),
        Expr::InFolder(e) => Expr::InFolder(Box::new(settled(e, now))),
        Expr::Time { field, side, at } => Expr::Time {
            field: *field,
            side: *side,
            at: Moment::Civil(resolve(*at, now)),
        },
        e => e.clone(),
    }
}

/// Whether two settled conditions hold for the same, but for what is on the edge of a time: a
/// hundredth of how long ago that is, two minutes at most.
fn same(a: &Expr, b: &Expr, now: i64) -> bool {
    match (a, b) {
        (Expr::And(a), Expr::And(b)) | (Expr::Or(a), Expr::Or(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b, now))
        }
        (Expr::Not(a), Expr::Not(b)) | (Expr::InFolder(a), Expr::InFolder(b)) => same(a, b, now),
        (
            Expr::Time {
                field: f1,
                side: s1,
                at: Moment::Civil(a),
            },
            Expr::Time {
                field: f2,
                side: s2,
                at: Moment::Civil(b),
            },
        ) => f1 == f2 && s1 == s2 && (a - b).abs() <= ((now - a.max(b)).abs() / 100).min(120),
        (a, b) => a == b,
    }
}

/// The condition of a text, with the class and the tag that have to hold as well; None: there is none.
pub fn condition(
    filter: Option<(&str, FilterSyntax)>,
    and: impl IntoIterator<Item = Expr>,
) -> Result<Option<Query>, String> {
    let mut and = and.into_iter().peekable();
    let mut query = match filter {
        Some((text, _)) if text.len() > LONGEST => {
            return Err(format!("the filter is longer than {LONGEST} bytes"));
        }
        Some((text, syntax)) => {
            let r = crate::views::current_vocab().parse_as(syntax, text, None);
            let why = r.diagnostics.first();
            let why =
                why.map(|d| format!("the filter does not parse: {:?} at {}", d.code, d.start));
            let query = r.query.filter(|q| !q.is_empty());
            query.ok_or_else(|| why.unwrap_or_else(|| "the filter is empty".into()))?
        }
        None if and.peek().is_none() => return Ok(None),
        None => Query {
            syntax: FilterSyntax::Skf,
            canonical: String::new(),
            expr: Expr::All,
        },
    };
    query.expr = Expr::and([query.expr].into_iter().chain(and));
    Ok(Some(query))
}

impl Places {
    fn ids(&self, nodes: &Nodes) -> Vec<Option<NodeId>> {
        match self {
            Places::Nodes(n, _) => n.iter().copied().map(Some).collect(),
            Places::Paths(p) => {
                let at = |p: &String| nodes.find_shown(Path::new(&plain_path(p)));
                p.iter().map(at).collect()
            }
        }
    }
}

/// The files that are for `p`, and hold for the condition as well if there is one.
fn for_purpose(host: &ViewHost, ctx: &ViewContext, ask: &Ask, p: Purpose) -> Option<FilterResult> {
    let nodes = ctx.store.read();
    let of = match &ask.places {
        Some(places) => {
            let there = |n: &NodeId| (*n as usize) < nodes.len();
            lit::outermost(
                &nodes,
                places.ids(&nodes).into_iter().flatten().filter(there),
            )
        }
        None => vec![0],
    };
    let (generation, version) = (ctx.store.generation(), nodes.version());
    let kept = {
        let kept = host.lights.sorted.lock();
        let good = |s: &&Sorted| {
            let recent = s.version == version || s.made.elapsed() < SORTED_FOR;
            s.of == of && s.generation == generation && recent
        };
        kept.as_ref().filter(good).map(|s| s.purposes.clone())
    };
    let purposes = match kept {
        Some(s) => s,
        None => {
            let classes = ctx.basis.classes(&nodes);
            let found = classes.found().map(|f| &**f);
            let mut all = vec![0u8; nodes.len()];
            for &n in &of {
                let one = composition::purposes(&nodes, n, found).ok()?;
                // (they lie apart: a file is in one of them)
                all.iter_mut().zip(one).for_each(|(a, b)| *a = (*a).max(b));
            }
            let purposes = Arc::new(all);
            *host.lights.sorted.lock() = Some(Sorted {
                of,
                generation,
                version,
                made: Instant::now(),
                purposes: purposes.clone(),
            });
            purposes
        }
    };
    let is = p as u8 + 1;
    let gone = |i: usize| nodes.flags(i as NodeId).intersects(Flags::GONE);
    let mut matched = vec![false; nodes.len()];
    for (i, m) in matched.iter_mut().enumerate() {
        *m = purposes.get(i) == Some(&is) && !gone(i);
    }
    if let Some(q) = &ask.query {
        let r = ctx.evaluate(q, None);
        matched
            .iter_mut()
            .zip(&r.matched)
            .for_each(|(a, b)| *a &= b);
    }
    Some(of_files(&nodes, matched))
}

/// Rows of the picture that the tree doesn't have any more: a folder has been listed again since it was
/// drawn, and what is in it has other rows now, in the same numbering.
fn outdated(draw: &DrawList, nodes: &Nodes) -> bool {
    let gone =
        |n: NodeId| n > 0 && (n as usize) < nodes.len() && nodes.flags(n).intersects(Flags::GONE);
    let real = draw.node.iter().zip(&draw.kind);
    real.filter(|(n, k)| **n > 0 && **k <= kind::PENDING)
        .any(|(n, _)| gone(*n as NodeId))
        || draw.members.values().flatten().any(|n| gone(*n))
}

/// Looks for it in the picture, one of the tree as it is now: where files change, there may be none, or
/// one that names rows that are gone, and then the next one is waited for. (After a storm of changes the
/// monitor lists a whole drive again. In 0.3.8 the next picture came when that was over, after minutes;
/// till then there was none to look in, nothing lit up and nobody was told why.) None: no picture came
/// in time, or it is another tree by now. Dropped, it stops. `slow` is called (once) when it takes a
/// moment, with the picture's generation, 0 when that isn't known yet.
pub async fn find(
    server: &Arc<Server>,
    host: Arc<ViewHost>,
    ask: Ask,
    slow: impl FnOnce(u64),
) -> Option<Found> {
    let generation = AtomicU64::new(0);
    let mut all = std::pin::pin!(async {
        let until = tokio::time::Instant::now() + DRAWN_WITHIN;
        let mut redrawn = host.redrawn.subscribe();
        let mut best = None;
        for left in (0..PICTURES).rev() {
            match look(host.clone(), ask.clone(), &generation).await? {
                Look::Found { found, old } if !old || left == 0 => return Some(found),
                Look::Found { found, .. } => best = Some(found),
                Look::Old => (),
            }
            server.views.push_change(server, &host);
            let drawn = tokio::time::timeout_at(until, redrawn.changed()).await;
            if !matches!(drawn, Ok(Ok(()))) {
                break;
            }
        }
        // (what is only "somewhere in the drive" there is no answer, it is why this waited)
        best.filter(|f: &Found| !f.lit.nodes.is_empty())
    });
    tokio::select! {
        r = &mut all => return r,
        () = tokio::time::sleep(AT_ONCE) => slow(generation.load(Relaxed)),
    }
    all.await
}

/// Looks for it in the picture that there is.
async fn look(host: Arc<ViewHost>, ask: Ask, drawn: &AtomicU64) -> Option<Look> {
    // is it known already?
    let (h, of) = (host.clone(), Meaning::of(&ask));
    let of2 = of.clone();
    let look = move || {
        let v = h.view.lock();
        let f = v.last.as_ref()?;
        let found = of2.and_then(|of| {
            let known = h.lights.known.lock();
            let mut there = known.iter().filter(|k| k.serial == f.serial);
            there.find(|k| k.of.same(&of)).map(|k| k.lit.clone())
        });
        Some((v.ctx.clone(), f.generation, found))
    };
    let Some((ctx, generation, known)) = compute::blocking(look).await.ok()? else {
        return Some(Look::Old);
    };
    drawn.store(generation, Relaxed);
    // (these numbers are of one numbering: in another they mean something else)
    let numbers = matches!(&ask.places, Some(Places::Nodes(..)));
    if matches!(&ask.places, Some(Places::Nodes(_, g)) if *g != generation) {
        return None;
    }

    // the condition over the whole scan, as the filter box does it, and not while the view is held
    let asks = known.is_none() && (ask.query.is_some() || ask.purpose.is_some());
    let r = match asks {
        true => {
            let (of, h, ask) = (ctx.clone(), host.clone(), ask.clone());
            let look = move || match ask.purpose {
                Some(p) => for_purpose(&h, &of, &ask, p),
                None => Some(of.evaluate(ask.query.as_ref()?, None)),
            };
            Some(compute::stoppable(look).await.ok()??)
        }
        false => None,
    };

    let find = move || {
        let v = host.view.lock();
        let nodes = ctx.store.read();
        // (drawn again meanwhile: fine, while the numbers mean what they did, there and in the tree)
        let same = |g: u64| g == generation && ctx.store.generation() == generation;
        let frame = match v.last.as_ref() {
            Some(f) if same(f.generation) => f,
            Some(_) if numbers => return None,
            _ => return Some(Look::Old),
        };
        let ids = ask.places.as_ref().map(|p| p.ids(&nodes));
        let wanted = ids.as_ref().map_or(0, |i| i.iter().flatten().count());
        let condition = r.is_some() || known.is_some();
        let kind_of = match ask.special {
            Special::Free => Some(kind::FREE),
            Special::Unknown => Some(kind::UNKNOWN),
            Special::None => None,
        };
        let picture = lit::Picture {
            draw: &frame.draw,
            root: v.zoom.node,
            taken: &frame.taken,
        };
        let lit = if let Some(k) = kind_of {
            let rows = frame.draw.kind.iter().zip(&frame.draw.size);
            let size: i64 = rows.filter(|(x, _)| **x == k).map(|(_, s)| *s).sum();
            Lit {
                missing: usize::from(size == 0),
                total: size,
                seen: size,
                ..Lit::default()
            }
        } else if let Some(r) = r {
            let there = |n: &NodeId| (*n as usize) < nodes.len();
            let within = ids.map(|i| lit::outermost(&nodes, i.into_iter().flatten().filter(there)));
            let lit = lit::of_filter(picture, &nodes, &r, within.as_deref());
            if let Some(of) = of {
                let mut known = host.lights.known.lock();
                if known.len() >= KEPT {
                    known.pop_front();
                }
                known.push_back(Known {
                    of,
                    serial: frame.serial,
                    lit: lit.clone(),
                });
            }
            lit
        } else if let Some(lit) = known {
            lit
        } else {
            lit::of_nodes(picture, &nodes, &ids.unwrap_or_default())
        };
        let part = |i: &lit::Inside| LitPart {
            key: i.key,
            part: i.part,
            level: i.level,
            name: i
                .only
                .map_or_else(String::new, |n| nodes.name(n).into_owned()),
            size: i.only.map_or(0, |n| nodes.effective_size(n).1),
        };
        // (each of them has its own block there: whatever else is old, this isn't)
        let all_there = !condition && lit.nodes.len() == wanted;
        let old = kind_of.is_none() && !all_there && outdated(&frame.draw, &nodes);
        let found = Found {
            generation,
            levels: v.detail,
            inside: lit.inside.iter().map(part).collect(),
            lit,
        };
        Some(Look::Found { found, old })
    };
    compute::blocking(find).await.ok()?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_minutes_later() {
        let of = |text: &str, now: i64| {
            let class = Expr::Class("video".into());
            let q = condition(Some((text, FilterSyntax::Skf)), [class]).unwrap();
            Meaning::seen(&q.unwrap(), Some(Places::Paths(vec!["/a".into()])), now)
        };
        let t = 1_800_000_000;
        let a = of("m>525600min;m<1051200min", t);
        assert!(a.same(&of("m>525600min;m<1051200min", t + 30)));
        assert!(a.same(&of("m>525601min;m<1051201min", t + 60)));
        assert!(!a.same(&of("m>525700min;m<1051200min", t)));
        assert!(!a.same(&of("m<525600min;m>1051200min", t)));
        // what is young has narrower edges
        assert!(!of("m<10min", t).same(&of("m<11min", t)));
        assert!(!a.same(&of(">1gb", t)));
        let mut b = a.clone();
        b.places = None;
        assert!(!a.same(&b));
        assert!(condition(Some((">>>", FilterSyntax::Skf)), []).is_err());
        assert!(condition(None, []).unwrap().is_none());
    }
}
