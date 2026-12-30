//! The tool `survey`: several questions about a whole scan, answered together where the data is
//! (sk-core, survey.rs). Here the question is checked and put into numbers, and the rows of the
//! answer get their words, a page at a time.

use std::collections::BTreeMap;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sk_core::filter::FilterContext;
use sk_core::insights::Word;
use sk_core::survey::{
    Is, Key, MAX_BYTES, MAX_LISTS, MAX_MEMBERS, MAX_SETS, MAX_VIEWS, Measure, Members, Names, Path,
    Refused, Rows, Set, Sort, Sum, Survey, Table, row_bytes,
};
use sk_protocol::filter::FilterSyntax;
use sk_protocol::filter_expr::Query;
use sk_store::{NodeId, Nodes};

use super::{Tools, insight_json, place, unix_time};
use crate::rpc::{RpcError, RpcResult};
use crate::scans::ScanHandle;

/// Names in all lists together; ways to be of a set, in all sets; filters; tables, measures in one.
const NAMES: usize = 2000;
const ALTERNATIVES: usize = 300;
/// Patterns for paths, in all conditions together; folders in one.
const PATHS: usize = 500;
const DEPTH: usize = 32;
/// Bytes of the name of a set, a measure and the like: each row says them again.
const CALLED: usize = 64;
/// Bytes that answers with more rows may take while they wait, all of a caller's together.
const WAITING_BYTES: usize = 128 << 20;
/// How long they wait.
const WAITS: Duration = Duration::from_secs(300);
const FILTERS: usize = 3;
const TABLES: usize = 16;
const MEASURES: usize = 6;
const FEW: u32 = 20;
/// What `group_by` takes besides the names of sets.
const KEYS: [&str; 4] = ["class", "ext", "year", "month"];
/// Rows kept of a table; in a page of it, by default and at most.
const KEEP: usize = 100_000;
const ROWS: u32 = 200;
const MOST_ROWS: u32 = 5000;
/// Bytes of a page: a plugin's call is answered with 1 MB at most.
const PAGE: usize = 700_000;
/// Names shown of what lies in or next to a row's item.
const NEIGHBOURS: usize = 40;
/// Names to look for in or next to each row's item.
const SHOWN: usize = 100;

// ------------------------------------------------------------------ what is asked

/// Conditions on a file or folder; all that are given have to hold. In names, `*` is any text and
/// `?` a character, and one with a `/` at its end is a folder's only. Case matters where paths start
/// with `/`.
#[derive(Clone, Debug, Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
struct IsArgs {
    /// In `any` only: a name for this way to be one, given with each row as `as`.
    #[serde(rename = "as")]
    label: Option<String>,
    /// It is called one of these.
    name: Vec<String>,
    /// It is called none of these.
    name_none: Vec<String>,
    /// Its path ends with one of these: folders with `/` between them, and its own name last. With a
    /// `/` in front as well: that is all of its path below the drive.
    path: Vec<String>,
    /// Its path ends with none of these.
    path_none: Vec<String>,
    /// One of these lies directly in it (a kind of folder is often told best by a file in it).
    has: Vec<String>,
    /// Each of these lies directly in it.
    has_all: Vec<String>,
    /// None of these lies directly in it.
    has_none: Vec<String>,
    /// A member of one of these sets lies directly in it. Of those sets only the conditions on the
    /// item itself count, not `in`, `not_in`, `directly_in` and `outermost`.
    has_set: Vec<String>,
    /// One of these lies next to it, directly in the same folder.
    beside: Vec<String>,
    /// Each of these lies next to it.
    beside_all: Vec<String>,
    /// None of these lies next to it.
    beside_none: Vec<String>,
    /// A member of one of these sets lies next to it, as for `has_set`.
    beside_set: Vec<String>,
    /// So many levels below the place that is looked at: 1 for what lies directly in it.
    level: Option<u32>,
    /// Bytes on disk at least, of a folder all that is in it.
    min_size: Option<i64>,
    max_size: Option<i64>,
    /// Modified longer ago than so many days (a folder: when itself was, not what is in it).
    older_than_days: Option<f64>,
    newer_than_days: Option<f64>,
    /// A file class: `video`, `image`, `code` …
    class: Option<String>,
    /// Files only: a filter as `find` takes it.
    filter: Option<String>,
    /// The language of `filter`: `skf` (default) or `everything`.
    syntax: Option<String>,
    /// What SpaceKnife's own rules say of the item itself, one of: `clean` (it can be cleaned up),
    /// `clean_by_name` (so, but judged by the name alone, as `build`), `keep`, `left_out` (a rule
    /// knows its name but leaves out this place, such as a part of an installed program).
    rule: Vec<String>,
    /// They say none of these.
    rule_none: Vec<String>,
}

#[derive(Clone, Debug, Default, JsonSchema)]
#[schemars(deny_unknown_fields)]
struct SetArgs {
    /// What can be in it: `folder` (default), `file` or `any`.
    #[schemars(default)]
    kind: Option<String>,
    #[schemars(flatten)]
    all: IsArgs,
    /// It is one of these as well: alternatives, each with conditions of its own. The first that
    /// holds counts, with its `as`.
    #[schemars(default)]
    any: Vec<IsArgs>,
    /// It lies in a member of one of these sets, at any depth.
    #[schemars(default, rename = "in")]
    within: Vec<String>,
    /// It lies in no member of any of these sets.
    #[schemars(default)]
    not_in: Vec<String>,
    /// The folder it lies in is a member of one of these sets.
    #[schemars(default)]
    directly_in: Vec<String>,
    /// Only the outermost: one in another one of them is none.
    #[schemars(default)]
    outermost: bool,
}

// (serde can't both flatten and refuse what it doesn't know)
impl<'de> Deserialize<'de> for SetArgs {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        use serde::de::Error as _;
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Own {
            kind: Option<String>,
            any: Vec<IsArgs>,
            #[serde(rename = "in")]
            within: Vec<String>,
            not_in: Vec<String>,
            directly_in: Vec<String>,
            outermost: bool,
        }
        let all = Map::deserialize(d)?;
        let own = ["kind", "any", "in", "not_in", "directly_in", "outermost"];
        let (mine, rest): (Map<_, _>, Map<_, _>) = all
            .into_iter()
            .partition(|(k, _)| own.contains(&k.as_str()));
        let o: Own = serde_json::from_value(Value::Object(mine)).map_err(D::Error::custom)?;
        Ok(SetArgs {
            kind: o.kind,
            any: o.any,
            within: o.within,
            not_in: o.not_in,
            directly_in: o.directly_in,
            outermost: o.outermost,
            all: serde_json::from_value(Value::Object(rest)).map_err(D::Error::custom)?,
        })
    }
}

/// How much is in something: files, bytes, and when the newest and the oldest file changed.
#[derive(Clone, Debug, Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
struct MeasureArgs {
    /// Leave out what lies in members of these sets, and files that are members themselves. The
    /// table's own set: what lies in another of its members counts for that one only.
    without: Vec<String>,
    /// Only files that lie in members of one of these sets, or are one.
    #[serde(rename = "in")]
    within: Vec<String>,
    /// Only files that this filter matches, as `find` takes it.
    filter: Option<String>,
    syntax: Option<String>,
    /// List so many of the files modified last, and of the largest (at most 20).
    newest: u32,
    largest: u32,
    /// The space by file class as well.
    by_class: bool,
}

/// Either a row for each member of a set (`of`), or a row for each value of something (`group_by`).
#[derive(Clone, Debug, Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
struct TableArgs {
    /// The set whose members are the rows.
    of: Option<String>,
    /// With `of`: the nearest member of each of these sets that a row's item is, or lies in.
    owner: Vec<String>,
    /// With `of`: only members in which a member of this set lies, at any depth.
    owning: Option<String>,
    /// With `of`: only members in which none of this set lies.
    owning_none: Option<String>,
    /// With `of`: how many members of each of these sets lie in each, at any depth, and one of them.
    holding: Vec<String>,
    /// With `of`: how much is in each, under names of your choice, with different things left out.
    measures: BTreeMap<String, MeasureArgs>,
    /// With `of`: which of these names lie directly in each (`*`: any; 40 are shown at most).
    inside: Vec<String>,
    /// With `of`: the names directly in each that are none of these.
    inside_except: Vec<String>,
    /// With `of`: which of these names lie next to each.
    beside: Vec<String>,
    /// With `of`: what SpaceKnife's rules say about each: what it is and how it can be cleaned up.
    cleanup: bool,
    /// With `of`: `size` (largest first; default), `name` or `modified`.
    sort: Option<String>,
    /// One or two of `class`, `ext`, `year`, `month` or the name of a set (the nearest member of it):
    /// every file counts once.
    group_by: Vec<String>,
    /// With `group_by`: only files in members of these sets.
    #[serde(rename = "in")]
    within: Vec<String>,
    /// With `group_by`: what is counted.
    measure: MeasureArgs,
    /// Rows in a page (default 200, at most 5000).
    limit: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct SurveyArgs {
    /// A scan's id.
    scan_id: String,
    /// Only below this absolute path (default: the whole scan).
    #[serde(default)]
    path: Option<String>,
    /// Kinds of folders or files, by names of your choice (at most 32).
    #[serde(default)]
    sets: BTreeMap<String, SetArgs>,
    /// The tables to make, by names of your choice (at most 16).
    #[serde(default)]
    tables: BTreeMap<String, TableArgs>,
    /// Instead of `sets` and `tables`: the `next` of the answer before, for its next rows.
    #[serde(default)]
    next: Option<String>,
}

// ------------------------------------------------------------------ checked, in numbers

/// What is wrong with a question; the text says where.
type Checked<T> = Result<T, String>;

struct Build<'a> {
    names: Vec<&'a str>,
    survey: Survey,
    lists: Vec<Vec<String>>,
    filters: Vec<(String, FilterSyntax)>,
    class_ids: Vec<String>,
    now: i64,
    /// the case of letters matters
    exact: bool,
    paths: usize,
    ways: usize,
}

/// A name that the question gives to something.
fn called(name: &str) -> Checked<()> {
    if name.is_empty() || name.len() > CALLED {
        return Err(format!(
            "names of sets, tables and measures have 1 to {CALLED} bytes"
        ));
    }
    Ok(())
}

impl<'a> Build<'a> {
    fn set(&self, name: &str) -> Checked<usize> {
        let at = self.names.iter().position(|n| *n == name);
        at.ok_or_else(|| format!("there is no set {name:?}"))
    }

    fn bits(&self, names: &[String]) -> Checked<u32> {
        names.iter().try_fold(0, |b, n| Ok(b | 1 << self.set(n)?))
    }

    fn list(&mut self, names: &[String]) -> Checked<Option<usize>> {
        if names.is_empty() {
            return Ok(None);
        }
        names.iter().try_for_each(|n| check_name(n))?;
        if let Some(i) = self.lists.iter().position(|l| l == names) {
            return Ok(Some(i));
        }
        self.lists.push(names.to_vec());
        let all: usize = self.lists.iter().map(Vec::len).sum();
        if self.lists.len() > MAX_LISTS || all > NAMES {
            return Err(format!(
                "at most {MAX_LISTS} lists of names with {NAMES} names in all"
            ));
        }
        Ok(Some(self.lists.len() - 1))
    }

    fn filter(&mut self, text: Option<&String>, syntax: Option<&String>) -> Checked<Option<usize>> {
        let Some(text) = text else { return Ok(None) };
        let syntax = match syntax.map(String::as_str) {
            None | Some("skf") => FilterSyntax::Skf,
            Some("everything") => FilterSyntax::Everything,
            Some(s) => return Err(format!("syntax {s:?}: use \"skf\" or \"everything\"")),
        };
        let f = (text.clone(), syntax);
        if let Some(i) = self.filters.iter().position(|x| *x == f) {
            return Ok(Some(i));
        }
        if self.filters.len() >= FILTERS {
            return Err(format!("at most {FILTERS} different filters"));
        }
        let query: Query =
            crate::lit::condition(Some((text, syntax)), [])?.expect("there is a text");
        self.survey.filters.push(query);
        self.filters.push(f);
        Ok(Some(self.filters.len() - 1))
    }

    /// Each name in a list of its own.
    fn each(&mut self, names: &[String]) -> Checked<Vec<usize>> {
        let one = |n: &String| self.list(std::slice::from_ref(n));
        let all: Checked<Vec<Option<usize>>> = names.iter().map(one).collect();
        let mut all: Vec<usize> = all?.into_iter().flatten().collect();
        all.sort_unstable();
        all.dedup();
        Ok(all)
    }

    /// These sets, each once.
    fn once(&self, names: &[String], what: &str) -> Checked<Vec<usize>> {
        let mut out = Vec::new();
        for n in names {
            let set = self.set(n)?;
            if out.contains(&set) {
                return Err(format!("{what}: {n:?} is there twice"));
            }
            out.push(set);
        }
        Ok(out)
    }

    fn paths(&mut self, all: &[String]) -> Checked<Vec<Path>> {
        self.paths += all.len();
        if self.paths > PATHS {
            return Err(format!("at most {PATHS} paths"));
        }
        let path = |text: &String| {
            let parts: Vec<&str> = text.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
            if parts.is_empty() || parts.len() > DEPTH || text.len() > 1000 {
                return Err(format!("{text:?} is not a path to look for"));
            }
            Ok(Path {
                whole: text.starts_with(['/', '\\']),
                parts: parts.iter().map(|p| Names::new(&[p], self.exact)).collect(),
            })
        };
        all.iter().map(path).collect()
    }

    fn is(&mut self, a: &IsArgs) -> Checked<Is> {
        let days = |d: Option<f64>| d.map(|d| self.now.saturating_sub((d * 86_400.0) as i64));
        a.label.as_deref().map_or(Ok(()), called)?;
        let class = match &a.class {
            Some(c) => {
                let at = self.class_ids.iter().position(|x| x == c);
                Some(at.ok_or_else(|| format!("there is no file class {c:?}"))? as u8)
            }
            None => None,
        };
        let words = |all: &[String]| {
            all.iter().try_fold(0u8, |b, w| {
                Ok(b | match w.as_str() {
                    "clean" => Word::Clean,
                    "clean_by_name" => Word::CleanByName,
                    "keep" => Word::Keep,
                    "left_out" => Word::LeftOut,
                    _ => {
                        return Err(format!(
                            "rule {w:?}: use \"clean\", \"clean_by_name\", \"keep\" or \"left_out\""
                        ));
                    }
                } as u8)
            })
        };
        let (before, after) = (days(a.older_than_days), days(a.newer_than_days));
        let mut name = self.list(&a.name)?;
        if name.is_none() && !a.path.is_empty() {
            // (the last names of the paths lead to them, so that not everything is looked at)
            let last = |p: &String| {
                p.split(['/', '\\'])
                    .rfind(|x| !x.is_empty())
                    .map(str::to_owned)
            };
            let last: Vec<String> = a.path.iter().filter_map(last).collect();
            if last.iter().all(|n| check_name(n).is_ok()) {
                name = self.list(&last)?;
            }
        }
        Ok(Is {
            name,
            name_none: self.list(&a.name_none)?,
            path: self.paths(&a.path)?,
            path_none: self.paths(&a.path_none)?,
            has: self.list(&a.has)?,
            has_all: self.each(&a.has_all)?,
            has_none: self.list(&a.has_none)?,
            has_set: self.bits(&a.has_set)?,
            beside: self.list(&a.beside)?,
            beside_all: self.each(&a.beside_all)?,
            beside_none: self.list(&a.beside_none)?,
            beside_set: self.bits(&a.beside_set)?,
            filter: self.filter(a.filter.as_ref(), a.syntax.as_ref())?,
            level: a.level,
            least: a.min_size,
            most: a.max_size,
            before,
            after,
            class,
            rule: words(&a.rule)?,
            rule_none: words(&a.rule_none)?,
        })
    }

    fn put_set(&mut self, at: usize, a: &SetArgs) -> Checked<()> {
        let (folders, files) = match a.kind.as_deref().unwrap_or("folder") {
            "folder" => (true, false),
            "file" => (false, true),
            "any" => (true, true),
            k => return Err(format!("kind {k:?}: use \"folder\", \"file\" or \"any\"")),
        };
        if a.all.label.is_some() {
            return Err("`as` goes into one of `any`".into());
        }
        self.ways += a.any.len();
        if self.ways > ALTERNATIVES {
            return Err(format!("at most {ALTERNATIVES} alternatives in all sets"));
        }
        let all = self.is(&a.all)?;
        let any: Checked<Vec<Is>> = a.any.iter().map(|x| self.is(x)).collect();
        let mut not_in = self.bits(&a.not_in)?;
        if a.outermost {
            not_in |= 1 << at;
        }
        self.survey.sets.push(Set {
            folders,
            files,
            all,
            any: any?,
            within: self.bits(&a.within)?,
            not_in,
            directly_in: self.bits(&a.directly_in)?,
        });
        Ok(())
    }

    fn measure(&mut self, a: &MeasureArgs) -> Checked<Measure> {
        Ok(Measure {
            without: self.bits(&a.without)?,
            within: self.bits(&a.within)?,
            filter: self.filter(a.filter.as_ref(), a.syntax.as_ref())?,
            newest: a.newest.min(FEW) as usize,
            largest: a.largest.min(FEW) as usize,
            by_class: a.by_class,
        })
    }

    fn put_table(&mut self, a: &TableArgs) -> Checked<()> {
        for names in [&a.inside, &a.inside_except, &a.beside] {
            if names.len() > SHOWN || names.iter().any(|n| n.len() > 200) {
                return Err(format!("at most {SHOWN} names to show, each of 200 bytes"));
            }
        }
        let t = match (&a.of, a.group_by.is_empty()) {
            (Some(of), true) => {
                if a.measures.len() > MEASURES {
                    return Err(format!("at most {MEASURES} measures"));
                }
                a.measures.keys().try_for_each(|n| called(n))?;
                let one = |name: &Option<String>| name.as_ref().map(|o| self.set(o)).transpose();
                let mut t = Members {
                    of: self.set(of)?,
                    owners: self.once(&a.owner, "owner")?,
                    holding: self.once(&a.holding, "holding")?,
                    owning: one(&a.owning)?,
                    owning_none: one(&a.owning_none)?,
                    measures: Vec::new(),
                    sort: match a.sort.as_deref().unwrap_or("size") {
                        "size" => Sort::Alloc,
                        "name" => Sort::Name,
                        "modified" => Sort::Modified,
                        s => {
                            return Err(format!(
                                "sort {s:?}: use \"size\", \"name\" or \"modified\""
                            ));
                        }
                    },
                };
                let all: Checked<_> = a.measures.values().map(|m| self.measure(m)).collect();
                t.measures = all?;
                Rows::Members(t)
            }
            (None, false) if a.group_by.len() <= 2 => Rows::Groups {
                by: a
                    .group_by
                    .iter()
                    .map(|k| {
                        Ok(match k.as_str() {
                            "class" => Key::Class,
                            "ext" => Key::Ext,
                            "year" => Key::Year,
                            "month" => Key::Month,
                            set => Key::Member(self.set(set)?),
                        })
                    })
                    .collect::<Checked<_>>()?,
                within: self.bits(&a.within)?,
                measure: self.measure(&a.measure)?,
            },
            _ => return Err("give `of`, or one or two values for `group_by`".into()),
        };
        self.survey.tables.push(t);
        Ok(())
    }
}

fn check_name(n: &str) -> Checked<()> {
    let bare = n.strip_suffix('/').unwrap_or(n);
    if n.len() > 200 || bare.contains('/') || bare.chars().all(|c| "*?".contains(c)) {
        return Err(format!("{n:?} is not a name to look for"));
    }
    Ok(())
}

fn build(a: &SurveyArgs, class_ids: Vec<String>, exact: bool) -> Checked<Survey> {
    if let Some(k) = KEYS.iter().find(|k| a.sets.contains_key(**k)) {
        return Err(format!(
            "a set can't be called {k:?}: `group_by` means something else by it"
        ));
    }
    if a.tables.is_empty() || a.tables.len() > TABLES || a.sets.len() > MAX_SETS {
        return Err(format!(
            "give 1 to {TABLES} tables, and at most {MAX_SETS} sets"
        ));
    }
    a.sets
        .keys()
        .chain(a.tables.keys())
        .try_for_each(|n| called(n))?;
    let mut b = Build {
        names: a.sets.keys().map(String::as_str).collect(),
        survey: Survey {
            keep: KEEP,
            ..Survey::default()
        },
        lists: Vec::new(),
        filters: Vec::new(),
        class_ids,
        now: chrono::Utc::now().timestamp(),
        exact,
        paths: 0,
        ways: 0,
    };
    for (i, (name, s)) in a.sets.iter().enumerate() {
        b.put_set(i, s).map_err(|e| format!("set {name:?}: {e}"))?;
    }
    for (name, t) in &a.tables {
        b.put_table(t).map_err(|e| format!("table {name:?}: {e}"))?;
    }
    if b.survey.views() > MAX_VIEWS {
        return Err(format!(
            "too many different `owner` and `without` in one question (at most {MAX_VIEWS}): ask in two"
        ));
    }
    if b.survey.rounds().is_none() {
        return Err("sets need each other in a circle (`has_set`, `beside_set`)".into());
    }
    b.survey.lists = b.lists.iter().map(|l| Names::new(l, exact)).collect();
    Ok(b.survey)
}

// ------------------------------------------------------------------ the answer

/// An answer whose rows aren't all fetched yet.
pub(super) struct Answer {
    token: String,
    /// (rows that nobody fetches must not keep a closed scan in memory)
    scan: Weak<ScanHandle>,
    generation: u64,
    tables: Vec<(String, TableArgs, Table)>,
    /// the names of each set's alternatives
    labels: BTreeMap<String, Vec<Option<String>>>,
    exact: bool,
    class_ids: Vec<String>,
    /// rows given of each
    given: Vec<usize>,
    scan_id: String,
    items: usize,
    /// what its rows take
    bytes: usize,
    at: Instant,
}

impl Answer {
    /// The next rows of every table that has more.
    fn page(&mut self) -> Result<Value, String> {
        let scan = self.scan.upgrade().ok_or("the scan is closed")?;
        let nodes = scan.store.read();
        if scan.store.generation() != self.generation {
            return Err("the scan's files were numbered anew meanwhile: ask again".into());
        }
        let stop = sk_core::aside::here();
        let (mut out, mut room, mut more) = (Map::new(), PAGE, false);
        for ((name, args, table), given) in self.tables.iter().zip(&mut self.given) {
            let names = |n: &[String]| Names::new(n, self.exact);
            let look = Look {
                stop: &stop,
                scan: &scan,
                nodes: &nodes,
                args,
                labels: args.of.as_ref().and_then(|of| self.labels.get(of)),
                inside: names(&args.inside),
                except: names(&args.inside_except),
                beside: names(&args.beside),
                class_ids: &self.class_ids,
            };
            let limit = args.limit.unwrap_or(ROWS).clamp(1, MOST_ROWS) as usize;
            let mut rows = Vec::new();
            for r in table.rows.iter().skip(*given).take(limit) {
                stop.check();
                let mut row = look.row(r);
                let mut size = row.to_string().len();
                if size > PAGE {
                    // (would never fit)
                    row = json!({"path": row["path"], "by": row["by"], "too_long": true});
                    size = row.to_string().len();
                }
                if size > room {
                    room = 0;
                    break;
                }
                room -= size;
                rows.push(row);
            }
            *given += rows.len();
            let left = *given < table.rows.len();
            more |= left;
            out.insert(
                name.clone(),
                json!({"total": table.total, "rows": rows, "more": left,
                       "cut": table.total > table.rows.len()}),
            );
        }
        let next = if more { json!(self.token) } else { Value::Null };
        Ok(json!({"tables": out, "items": self.items, "next": next}))
    }
}

struct Look<'a> {
    stop: &'a sk_core::aside::Stop,
    scan: &'a ScanHandle,
    nodes: &'a Nodes,
    args: &'a TableArgs,
    labels: Option<&'a Vec<Option<String>>>,
    inside: Names,
    except: Names,
    beside: Names,
    class_ids: &'a [String],
}

impl Look<'_> {
    fn path(&self, n: NodeId) -> Value {
        json!(self.nodes.path_printable(n))
    }

    fn sum(&self, s: &Sum) -> Value {
        let at = |x: Option<(u32, NodeId)>| {
            x.map_or(
                Value::Null,
                |(t, n)| json!({"modified": unix_time(t.into()), "path": self.path(n)}),
            )
        };
        let mut v = json!({
            "files": s.files, "size_on_disk": s.alloc, "logical_size": s.size,
            "last_change": at(s.last), "first_change": at(s.first),
        });
        if s.unread > 0 {
            v["unread_folders"] = json!(s.unread);
        }
        let few = |list: &[(i64, NodeId)]| -> Vec<Value> {
            let all = list.iter();
            all.map(|(_, n)| {
                json!({"path": self.path(*n), "size_on_disk": self.nodes.alloc(*n),
                       "modified": unix_time(self.nodes.mtime(*n).into())})
            })
            .collect()
        };
        for (k, list) in [("newest", &s.newest), ("largest", &s.largest)] {
            if !list.is_empty() {
                v[k] = json!(few(list));
            }
        }
        if !s.classes.is_empty() {
            let class = |c: u8| {
                self.class_ids
                    .get(c as usize)
                    .map_or("other", String::as_str)
            };
            let all = s.classes.iter();
            v["by_class"] = all
                .map(|(c, files, b)| json!({"class": class(*c), "files": files, "size_on_disk": b}))
                .collect();
        }
        v
    }

    /// Under `key`: the names in a folder that `is` holds for, as many as are shown, and how many
    /// more there are.
    fn names_in(&self, v: &mut Value, key: &str, folder: NodeId, is: impl Fn(NodeId) -> bool) {
        let n = self.nodes;
        let mut seen = 0;
        let mut all = n.children(folder).filter(|c| {
            seen += 1;
            self.stop.check_at(seen * SHOWN);
            is(*c)
        });
        let first: Vec<_> = all.by_ref().take(NEIGHBOURS).map(|c| n.name(c)).collect();
        v[key] = json!(first);
        let more = all.count();
        if more > 0 {
            v[format!("{key}_more")] = json!(more);
        }
    }

    fn row(&self, r: &sk_core::survey::Row) -> Value {
        let n = self.nodes;
        if !r.keys.is_empty() {
            let mut v = self.sum(&r.sums[0]);
            for (by, k) in self.args.group_by.iter().zip(&r.keys) {
                v["by"][by.as_str()] = match by.as_str() {
                    "class" => json!(self.class_ids.get(*k as usize)),
                    "ext" => json!(&*n.ext_name(*k as u16)),
                    "year" if *k >= 0 => json!(k.to_string()),
                    "month" if *k >= 0 => {
                        json!(format!(
                            "{:04}-{:02}",
                            k.div_euclid(12),
                            k.rem_euclid(12) + 1
                        ))
                    }
                    "year" | "month" => Value::Null,
                    _ if *k >= 0 => self.path(*k as NodeId),
                    _ => Value::Null,
                };
            }
            return v;
        }
        let i = r.node;
        let dir = n.is_dir(i);
        let (size, alloc) = n.effective_size(i);
        let mut v = json!({
            "path": self.path(i), "kind": if dir { "folder" } else { "file" },
            "size_on_disk": alloc, "logical_size": size,
            "modified": unix_time(n.mtime(i).into()),
        });
        if dir {
            v["files"] = json!(n.tot_files(i));
            v["items_in_it"] = json!(n.child_count(i));
        }
        let flags = crate::scans::flag_names(n.flags(i));
        if !flags.is_empty() {
            v["flags"] = json!(flags);
        }
        let where_it_is = self.scan.place_of(n, i, None);
        if let Some(p) = where_it_is.as_ref().and_then(place::place_json) {
            v["location"] = p;
        }
        if let Some(label) = r.alternative.and_then(|k| self.labels?.get(k)?.as_ref()) {
            v["as"] = json!(label);
        }
        for (name, (count, first)) in self.args.holding.iter().zip(&r.holding) {
            let first = first.map_or(Value::Null, |f| self.path(f));
            v["holding"][name.as_str()] = json!({"count": count, "first": first});
        }
        for (name, o) in self.args.owner.iter().zip(&r.owners) {
            v["owner"][name.as_str()] = o.map_or(Value::Null, |o| self.path(o));
        }
        for (name, s) in self.args.measures.keys().zip(&r.sums) {
            v["measures"][name.as_str()] = self.sum(s);
        }
        let is = |names: &Names, c: NodeId| names.matches(n.name_bytes(c), n.is_dir(c));
        if !self.args.inside.is_empty() && dir {
            self.names_in(&mut v, "inside", i, |c| is(&self.inside, c));
        }
        if !self.args.inside_except.is_empty() && dir {
            self.names_in(&mut v, "inside_except", i, |c| !is(&self.except, c));
        }
        if !self.args.beside.is_empty() && n.parent(i) > 0 {
            let up = n.parent(i) as NodeId;
            self.names_in(&mut v, "beside", up, |c| c != i && is(&self.beside, c));
        }
        if self.args.cleanup {
            let what = sk_core::insights::match_node(n, i, None);
            v["cleanup"] = what.map_or(Value::Null, |w| {
                let mut out = insight_json(&w);
                if w.inside {
                    out["at"] = json!(w.path); // it says so of a folder that this is in
                }
                out
            });
        }
        v
    }
}

/// Asked for more than one question may take: a code of its own, for whoever asks to know it by
/// whatever the words are.
pub(crate) fn too_much(e: &Refused, sets: &[String]) -> RpcError {
    let below = "narrow it, or look below one folder with `path`";
    let why = match e {
        Refused::Members(k) => format!(
            "more than {MAX_MEMBERS} files and folders are in these sets, most of them in {:?}: {below}",
            sets.get(*k).map_or("", String::as_str)
        ),
        Refused::Groups => format!("a table of groups has too many of them: {below}"),
        Refused::Room => format!(
            "it takes more than {} MB to find and add up all of this at once: ask for less in one question, or look below one folder with `path`",
            MAX_BYTES >> 20
        ),
    };
    RpcError::invalid_params(why).with_data(json!({"code": "TOO_MANY"}))
}

impl Tools {
    pub(super) async fn survey(&self, a: SurveyArgs) -> RpcResult<Value> {
        let kept = &self.toolbox.inner.surveys;
        if let Some(token) = &a.next {
            let taken = {
                let mut all = kept.lock();
                let at = all
                    .iter()
                    .position(|x| x.token == *token && x.scan_id == a.scan_id);
                at.map(|i| all.remove(i))
            };
            let Some(mut answer) = taken else {
                return Err(RpcError::invalid_params(
                    "there are no more rows under that `next`: ask again",
                ));
            };
            let paged = crate::compute::compute(move || {
                let page = answer.page();
                (page, answer)
            });
            let (page, answer) = paged.await?;
            let page = page.map_err(RpcError::invalid_params)?;
            self.keep(answer, &page);
            return Ok(page);
        }
        let h = self.scan_handle(&a.scan_id)?;
        let (node, under) = self.resolve(&a.scan_id, a.path.as_deref(), true).await?;
        let scope = node["id"].as_u64().unwrap_or(0) as NodeId;
        let class_ids = h.ctx.basis.class_ids();
        let exact = sk_core::survey::is_exact(&h.store.read());
        let mut survey = build(&a, class_ids.clone(), exact).map_err(RpcError::invalid_params)?;
        survey.scope = scope;
        let names: Vec<String> = a.sets.keys().cloned().collect();
        let token = crate::util::random_hex(8);
        let t = Instant::now();
        let done = crate::compute::compute(move || {
            let nodes = h.store.read();
            let generation = h.store.generation();
            let classes = h.ctx.basis.classes(&nodes);
            let tags = survey.filters.iter().any(Query::uses_tags);
            let ctx = FilterContext {
                now: chrono::Utc::now().timestamp(),
                classes: h.ctx.basis.class_map(),
                folder_classes: h.ctx.basis.folder_classes(),
                tags: tags.then(|| h.ctx.tags.lock().bits(&nodes)),
                names: Some(h.ctx.names.clone()),
            };
            let tables = sk_core::survey::run(&nodes, &survey, &ctx, Some(&classes))?;
            let kinds = survey.tables.iter().zip(&tables);
            let bytes = kinds.map(|(t, made)| row_bytes(t, class_ids.len()) * made.rows.len());
            let bytes = bytes.sum();
            let items = nodes.len();
            drop(classes);
            drop(nodes);
            let label = |s: &SetArgs| s.any.iter().map(|x| x.label.clone()).collect();
            let labels = a.sets.iter().map(|(name, s)| (name.clone(), label(s)));
            let labels = labels.collect();
            let named = a.tables.into_iter().zip(tables);
            let mut answer = Answer {
                token,
                scan: Arc::downgrade(&h),
                generation,
                given: vec![0; named.len()],
                tables: named.map(|((name, args), t)| (name, args, t)).collect(),
                labels,
                exact,
                class_ids,
                scan_id: a.scan_id,
                items,
                bytes,
                at: Instant::now(),
            };
            let page = answer.page();
            Ok::<_, Refused>((page, answer))
        });
        let (page, answer) = done.await?.map_err(|e| too_much(&e, &names))?;
        let mut page = page.map_err(RpcError::invalid_params)?;
        self.keep(answer, &page);
        page["under"] = json!(under);
        page["took_ms"] = json!(t.elapsed().as_millis() as u64);
        Ok(page)
    }

    fn keep(&self, answer: Answer, page: &Value) {
        /// Answers with more rows that a caller can have waiting.
        const WAITING: usize = 3;
        if page["next"].is_null() {
            return;
        }
        let mut all = self.toolbox.inner.surveys.lock();
        let too_many = |all: &[Answer]| {
            let bytes: usize = all.iter().map(|a| a.bytes).sum();
            all.len() >= WAITING || bytes + answer.bytes > WAITING_BYTES
        };
        while !all.is_empty() && too_many(&all) {
            all.remove(0);
        }
        // (nobody may come for the rest)
        let theirs = Arc::downgrade(&self.toolbox.inner);
        self.server().rt.spawn(async move {
            tokio::time::sleep(WAITS).await;
            if let Some(t) = theirs.upgrade() {
                t.surveys.lock().retain(|a| a.at.elapsed() < WAITS);
            }
        });
        all.push(answer);
    }
}
