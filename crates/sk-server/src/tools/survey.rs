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
use sk_core::survey::{
    Is, Key, MAX_LISTS, MAX_SETS, MAX_VIEWS, Measure, Names, Refused, Rows, Set, Sort, Sum, Survey,
    Table,
};
use sk_protocol::filter::FilterSyntax;
use sk_protocol::filter_expr::Query;
use sk_store::{NodeId, Nodes};

use super::{Tools, insight_json, place, unix_time};
use crate::rpc::{RpcError, RpcResult};
use crate::scans::ScanHandle;

/// Names in all lists together; alternatives of a set; filters; tables and measures in one.
const NAMES: usize = 2000;
const ALTERNATIVES: usize = 64;
const FILTERS: usize = 3;
const TABLES: usize = 12;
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

// ------------------------------------------------------------------ what is asked

/// Conditions on a file or folder; all that are given have to hold. Names are compared without
/// regard to the case of ASCII letters, with `*` and `?`.
#[derive(Clone, Debug, Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
struct IsArgs {
    /// It is called one of these: `["node_modules"]`, `["*.sln", "*.csproj"]`.
    name: Vec<String>,
    /// Its path ends with one of these: `["AppData/Local/npm-cache", ".cargo/registry"]`.
    path_end: Vec<String>,
    /// One of these lies directly in it: `["Cargo.toml"]` makes a set of Rust projects.
    has: Vec<String>,
    /// None of these lies directly in it.
    has_none: Vec<String>,
    /// One of these lies next to it, directly in the same folder.
    beside: Vec<String>,
    /// None of these lies next to it.
    beside_none: Vec<String>,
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
}

#[derive(Clone, Debug, Default, JsonSchema)]
#[schemars(deny_unknown_fields)]
struct SetArgs {
    /// What can be in it: `folder` (default), `file` or `any`.
    #[schemars(default)]
    kind: Option<String>,
    #[schemars(flatten)]
    all: IsArgs,
    /// It is one of these as well: alternatives, each with conditions of its own.
    #[schemars(default)]
    any: Vec<IsArgs>,
    /// It lies in a member of one of these sets, at any depth.
    #[schemars(default, rename = "in")]
    within: Vec<String>,
    /// It lies in no member of any of these sets.
    #[schemars(default)]
    not_in: Vec<String>,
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
            outermost: bool,
        }
        let all = Map::deserialize(d)?;
        let own = ["kind", "any", "in", "not_in", "outermost"];
        let (mine, rest): (Map<_, _>, Map<_, _>) = all
            .into_iter()
            .partition(|(k, _)| own.contains(&k.as_str()));
        let o: Own = serde_json::from_value(Value::Object(mine)).map_err(D::Error::custom)?;
        Ok(SetArgs {
            kind: o.kind,
            any: o.any,
            within: o.within,
            not_in: o.not_in,
            outermost: o.outermost,
            all: serde_json::from_value(Value::Object(rest)).map_err(D::Error::custom)?,
        })
    }
}

/// How much is in something: files, bytes, and when the newest and the oldest file changed.
#[derive(Clone, Debug, Default, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields)]
struct MeasureArgs {
    /// Leave out what lies in members of these sets. The table's own set: what lies in another of
    /// its members counts for that one only.
    without: Vec<String>,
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
    /// With `of`: only members that a member of this set belongs to.
    owning: Option<String>,
    /// With `of`: how much is in each, under names of your choice, with different things left out.
    measures: BTreeMap<String, MeasureArgs>,
    /// With `of`: which of these names lie directly in each (`["*"]`: any, 40 at most).
    inside: Vec<String>,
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
    /// The tables to make, by names of your choice (at most 12).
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
        if let Some(bad) = names
            .iter()
            .find(|n| n.len() > 200 || n.chars().all(|c| "*?".contains(c)) || n.contains('/'))
        {
            return Err(format!("{bad:?} is not a name to look for"));
        }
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

    /// One for each end of a path, or the one that it is.
    fn is(&mut self, a: &IsArgs) -> Checked<Vec<Is>> {
        let days = |d: Option<f64>| d.map(|d| self.now - (d * 86_400.0) as i64);
        let class = match &a.class {
            Some(c) => {
                let at = self.class_ids.iter().position(|x| x == c);
                Some(at.ok_or_else(|| format!("there is no file class {c:?}"))? as u8)
            }
            None => None,
        };
        let (before, after) = (days(a.older_than_days), days(a.newer_than_days));
        let one = Is {
            name: self.list(&a.name)?,
            has: self.list(&a.has)?,
            has_none: self.list(&a.has_none)?,
            beside: self.list(&a.beside)?,
            beside_none: self.list(&a.beside_none)?,
            filter: self.filter(a.filter.as_ref(), a.syntax.as_ref())?,
            level: a.level,
            least: a.min_size,
            most: a.max_size,
            before,
            after,
            class,
            below: Vec::new(),
        };
        if a.path_end.is_empty() {
            return Ok(vec![one]);
        }
        if !a.name.is_empty() {
            return Err("give name or path_end, not both".into());
        }
        a.path_end
            .iter()
            .map(|end| {
                let mut parts: Vec<String> = end
                    .split(['/', '\\'])
                    .filter(|p| !p.is_empty())
                    .map(str::to_ascii_lowercase)
                    .collect();
                let last = parts.pop().ok_or("an empty path_end")?;
                Ok(Is {
                    name: self.list(&[last])?,
                    below: parts.into_iter().map(String::into_bytes).collect(),
                    ..one.clone()
                })
            })
            .collect()
    }

    fn put_set(&mut self, at: usize, a: &SetArgs) -> Checked<()> {
        let (folders, files) = match a.kind.as_deref().unwrap_or("folder") {
            "folder" => (true, false),
            "file" => (false, true),
            "any" => (true, true),
            k => return Err(format!("kind {k:?}: use \"folder\", \"file\" or \"any\"")),
        };
        let mut all = self.is(&a.all)?;
        let mut any = Vec::new();
        for x in &a.any {
            any.extend(self.is(x)?);
        }
        if all.len() > 1 {
            if !any.is_empty() {
                return Err("path_end goes into each of `any`".into());
            }
            any = std::mem::replace(&mut all, vec![Is::default()]);
        }
        if any.len() > ALTERNATIVES {
            return Err(format!("at most {ALTERNATIVES} alternatives"));
        }
        let mut not_in = self.bits(&a.not_in)?;
        if a.outermost {
            not_in |= 1 << at;
        }
        self.survey.sets.push(Set {
            folders,
            files,
            all: all.pop().unwrap_or_default(),
            any,
            within: self.bits(&a.within)?,
            not_in,
        });
        Ok(())
    }

    fn measure(&mut self, a: &MeasureArgs) -> Checked<Measure> {
        Ok(Measure {
            without: self.bits(&a.without)?,
            filter: self.filter(a.filter.as_ref(), a.syntax.as_ref())?,
            newest: a.newest.min(FEW) as usize,
            largest: a.largest.min(FEW) as usize,
            by_class: a.by_class,
        })
    }

    fn put_table(&mut self, a: &TableArgs) -> Checked<()> {
        let t = match (&a.of, a.group_by.is_empty()) {
            (Some(of), true) => {
                if a.measures.len() > MEASURES {
                    return Err(format!("at most {MEASURES} measures"));
                }
                let owners: Checked<Vec<usize>> = a.owner.iter().map(|o| self.set(o)).collect();
                Rows::Members {
                    of: self.set(of)?,
                    owners: owners?,
                    measures: a
                        .measures
                        .values()
                        .map(|m| self.measure(m))
                        .collect::<Checked<_>>()?,
                    owning: a.owning.as_ref().map(|o| self.set(o)).transpose()?,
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
                }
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

fn build(a: &SurveyArgs, class_ids: Vec<String>) -> Checked<Survey> {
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
    b.survey.lists = b.lists.iter().map(|l| Names::new(l)).collect();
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
    class_ids: Vec<String>,
    /// rows given of each
    given: Vec<usize>,
    scan_id: String,
    items: usize,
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
            let look = Look {
                nodes: &nodes,
                args,
                inside: Names::new(&args.inside),
                beside: Names::new(&args.beside),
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
                json!({"total": table.total, "rows": rows, "more": left}),
            );
        }
        let next = if more { json!(self.token) } else { Value::Null };
        Ok(json!({"tables": out, "items": self.items, "next": next}))
    }
}

struct Look<'a> {
    nodes: &'a Nodes,
    args: &'a TableArgs,
    inside: Names,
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

    fn names_in(&self, folder: NodeId, of: &Names, but: NodeId) -> Vec<String> {
        let n = self.nodes;
        n.children(folder)
            .filter(|c| *c != but && of.matches(n.name_bytes(*c)))
            .take(NEIGHBOURS)
            .map(|c| n.name(c).into_owned())
            .collect()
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
        let where_it_is = sk_core::view::places::facts(n, i, None, None);
        if let Some(p) = where_it_is.as_ref().and_then(place::place_json) {
            v["location"] = p;
        }
        for (name, o) in self.args.owner.iter().zip(&r.owners) {
            v["owner"][name.as_str()] = o.map_or(Value::Null, |o| self.path(o));
        }
        for (name, s) in self.args.measures.keys().zip(&r.sums) {
            v["measures"][name.as_str()] = self.sum(s);
        }
        if !self.args.inside.is_empty() && dir {
            v["inside"] = json!(self.names_in(i, &self.inside, i));
        }
        if !self.args.beside.is_empty() && n.parent(i) >= 0 {
            v["beside"] = json!(self.names_in(n.parent(i) as NodeId, &self.beside, i));
        }
        if self.args.cleanup {
            let what = sk_core::insights::match_node(n, i, None);
            v["cleanup"] = what.map_or(Value::Null, |w| insight_json(&w));
        }
        v
    }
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
        let mut survey = build(&a, class_ids.clone()).map_err(RpcError::invalid_params)?;
        survey.scope = scope;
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
            let items = nodes.len();
            drop(classes);
            drop(nodes);
            let named = a.tables.into_iter().zip(tables);
            let mut answer = Answer {
                token,
                scan: Arc::downgrade(&h),
                generation,
                given: vec![0; named.len()],
                tables: named.map(|((name, args), t)| (name, args, t)).collect(),
                class_ids,
                scan_id: a.scan_id,
                items,
                at: Instant::now(),
            };
            let page = answer.page();
            Ok::<_, Refused>((page, answer))
        });
        let (page, answer) = done.await?.map_err(|Refused::TooMany| {
            RpcError::invalid_params(
                "too many items are of these sets: narrow the names, or look below one folder",
            )
        })?;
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
        // (each keeps its scan in memory)
        all.retain(|a| a.at.elapsed() < Duration::from_secs(300));
        if all.len() >= WAITING {
            all.remove(0);
        }
        all.push(answer);
    }
}
