//! The rules for known places: SpaceKnife's (`builtin.toml`, which says what the fields mean) and
//! the user's (`places/*.toml` in the settings folder; the same id replaces a rule, `enabled =
//! false` takes it out).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};

use parking_lot::Mutex;
use serde::Deserialize;
use sk_protocol::known::KnownKind;
use sk_protocol::settings::Language;

use crate::composition::Material;
use crate::i18n;
use crate::tr;

/// Rules in use, their patterns once the braces are expanded, folders in one pattern and in one
/// sign, characters of a text: at most.
const MOST_RULES: usize = 1000;
const MOST_PATTERNS: usize = 64;
const MOST_FOLDERS: usize = 8;
pub const SIGN_DEPTH: usize = 4;
const MOST_CHARS: usize = 200;

/// Any of the words below "code" that a place may give to what is in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Leaf {
    Installed = 1,
    BuildFolder = 2,
    Vcs = 3,
    DevCache = 4,
}

impl Leaf {
    pub const ALL: [(&str, Leaf); 4] = [
        ("installed", Leaf::Installed),
        ("build-folder", Leaf::BuildFolder),
        ("vcs", Leaf::Vcs),
        ("dev-cache", Leaf::DevCache),
    ];
}

/// What isn't looked for inside a place.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Closed {
    #[default]
    No,
    /// projects
    Projects,
    /// nor what they build and download
    All,
}

/// Where a pattern has to start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Top {
    Anywhere,
    /// right below the top of a drive
    Drive,
    /// right below "/"
    Unix,
    Home,
}

/// One folder of a pattern: lower case, `*` and `?` as usual.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seg {
    pub text: Box<[u8]>,
    /// has a `*` or a `?`
    pub wild: bool,
}

impl Seg {
    fn new(s: &str) -> Seg {
        Seg {
            text: s.to_lowercase().into_bytes().into(),
            wild: s.contains(['*', '?']),
        }
    }

    /// `*` alone
    pub fn any(&self) -> bool {
        &*self.text == b"*"
    }

    pub fn matches(&self, name: &[u8]) -> bool {
        if self.wild {
            glob(&self.text, name)
        } else {
            self.text.eq_ignore_ascii_case(name)
        }
    }
}

/// `*` any characters, `?` one byte; the case of ASCII letters doesn't matter (`p` is lower case).
pub fn glob(p: &[u8], s: &[u8]) -> bool {
    let (mut i, mut j) = (0, 0);
    let mut star = None;
    while j < s.len() {
        if i < p.len() && p[i] == b'*' {
            star = Some((i, j));
            i += 1;
        } else if i < p.len() && (p[i] == b'?' || p[i] == s[j].to_ascii_lowercase()) {
            i += 1;
            j += 1;
        } else if let Some((a, b)) = star {
            i = a + 1;
            j = b + 1;
            star = Some((a, b + 1));
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == b'*')
}

/// Folders one in the other.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pattern {
    pub top: Top,
    pub segs: Vec<Seg>,
    /// how many of them, from the end, are the place
    pub own: u8,
}

/// Something that speaks for a place.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sign {
    /// it must not be there
    pub not: bool,
    /// `../`, so often
    pub up: u8,
    pub segs: Vec<Seg>,
    pub dir: bool,
    /// as the rule has it, without `../`
    pub text: Box<str>,
}

/// Things that together speak for a place.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Signs {
    All(Vec<Sign>),
    /// two entries called the same but for their ends: (end, is a folder)
    Same([(Box<str>, bool); 2]),
    /// that it is where it is
    Place,
}

#[derive(Clone, Debug)]
pub struct Rule {
    pub id: String,
    name: Text,
    many: Option<Text>,
    pub kind: KnownKind,
    pub patterns: Vec<Pattern>,
    /// what else speaks for a folder that one of `patterns` fits
    pub signs: Vec<Signs>,
    /// what makes a folder of any name the place
    pub holds: Vec<Signs>,
    /// (the rule, by its place in the library)
    pub within: Option<u16>,
    pub quiet: bool,
    pub generic: bool,
    pub closed: Closed,
    pub takes: Option<String>,
    pub rest: Option<String>,
    pub project: bool,
    pub leaf: Option<Leaf>,
    /// what files in it are that nothing else is known of
    pub unknown: Option<Material>,
    pub user: bool,
}

/// A text of a rule, with its translations.
#[derive(Clone, Debug)]
struct Text {
    plain: String,
    other: BTreeMap<String, String>,
}

impl Text {
    fn shown(&self) -> &str {
        // rules are written in Chinese, or in one language only
        let en = i18n::language() == Language::En;
        let en = en.then(|| self.other.get("en")).flatten();
        en.unwrap_or(&self.plain)
    }
}

impl Rule {
    /// The signs by one number: `signs`, then `holds`.
    pub fn sign(&self, n: usize) -> Option<&Signs> {
        self.signs.iter().chain(&self.holds).nth(n)
    }

    /// What the place is called, in the interface language.
    pub fn name(&self) -> &str {
        self.name.shown()
    }

    /// "4 个游戏"
    pub fn many(&self, n: usize) -> Option<String> {
        let t = self.many.as_ref()?;
        Some(i18n::format(t.shown(), &[("n", n.into())]))
    }

    /// Of a project: not looked for in a place closed to those.
    pub fn of_project(&self) -> Closed {
        match (self.project, self.leaf) {
            (true, _) => Closed::Projects,
            (_, Some(_)) => Closed::All,
            _ => Closed::No,
        }
    }

    /// Each folder in another place.
    pub fn each(&self) -> bool {
        self.within.is_some() && self.patterns[0].segs.last().is_some_and(Seg::any)
    }
}

// --------------------------------------------------------------------------- reading

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFile {
    #[serde(default)]
    place: Vec<toml::Value>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawClosed {
    Flag(bool),
    Word(String),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Raw {
    id: String,
    #[serde(default = "yes")]
    enabled: bool,
    #[serde(default)]
    name: String,
    #[serde(default)]
    i18n: BTreeMap<String, BTreeMap<String, String>>,
    kind: Option<String>,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    holds: Vec<String>,
    #[serde(default)]
    signs: Vec<String>,
    within: Option<String>,
    #[serde(default)]
    quiet: bool,
    #[serde(default)]
    generic: bool,
    closed: Option<RawClosed>,
    many: Option<String>,
    takes: Option<String>,
    rest: Option<String>,
    #[serde(default)]
    project: bool,
    leaf: Option<String>,
    unknown: Option<String>,
}

fn yes() -> bool {
    true
}

fn expand(s: &str, out: &mut Vec<String>) -> Result<(), String> {
    let Some(a) = s.find('{') else {
        out.push(s.to_owned());
        return Ok(());
    };
    let b = s[a..].find('}').map(|i| a + i);
    let b = b.ok_or_else(|| tr!("{text} 里的花括号没有配对", text = s))?;
    for x in s[a + 1..b].split(',') {
        if out.len() > MOST_PATTERNS {
            return Err(tr!("写法太多了：最多 {n} 种", n = MOST_PATTERNS));
        }
        expand(&format!("{}{x}{}", &s[..a], &s[b + 1..]), out)?;
    }
    Ok(())
}

fn expanded(list: &[String]) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for s in list {
        if s.chars().count() > MOST_CHARS {
            return Err(tr!("有一条太长了：最多 {n} 个字", n = MOST_CHARS));
        }
        expand(s, &mut out)?;
    }
    if out.len() > MOST_PATTERNS {
        return Err(tr!("写法太多了：最多 {n} 种", n = MOST_PATTERNS));
    }
    Ok(out)
}

fn segs(s: &str) -> Vec<Seg> {
    s.split('/')
        .filter(|x| !x.is_empty())
        .map(Seg::new)
        .collect()
}

fn pattern(s: &str, within: bool) -> Result<Pattern, String> {
    let bad = || tr!("看不懂这个路径：{text}", text = s);
    let (above, own) = match s.strip_prefix('(') {
        Some(r) => r.split_once(")/").ok_or_else(bad)?,
        None => ("", s),
    };
    let head = if above.is_empty() { own } else { above };
    let (top, cut) = match head.split('/').next() {
        Some("^") => (Top::Drive, 1),
        Some("~") => (Top::Home, 1),
        Some("") => (Top::Unix, 0),
        _ => (Top::Anywhere, 0),
    };
    let mut all = segs(above);
    all.extend(segs(own));
    all.drain(..cut);
    let own = (segs(own).len() - if above.is_empty() { cut } else { 0 }) as u8;
    let last_any = all.last().is_some_and(Seg::any);
    if own == 0 || all.len() > MOST_FOLDERS || !within && all.iter().all(Seg::any) {
        return Err(bad());
    }
    // in another place, `*` is each folder there
    let own = if within && last_any { 1 } else { own };
    if last_any && own > 1 {
        return Err(bad());
    }
    Ok(Pattern {
        top,
        segs: all,
        own,
    })
}

fn sign(s: &str) -> Result<Sign, String> {
    let bad = || tr!("看不懂这条旁证：{text}", text = s);
    let (mut rest, not) = match s.strip_prefix('!') {
        Some(r) => (r, true),
        None => (s, false),
    };
    let mut up = 0;
    while let Some(r) = rest.strip_prefix("../") {
        rest = r;
        up += 1;
    }
    let list = segs(rest);
    if list.is_empty() || list.len() > SIGN_DEPTH || up > 2 || rest.starts_with(['/', '^', '~']) {
        return Err(bad());
    }
    Ok(Sign {
        not,
        up,
        segs: list,
        dir: rest.ends_with('/'),
        text: rest.trim_end_matches('/').into(),
    })
}

fn signs(s: &str) -> Result<Signs, String> {
    if s == "place" {
        return Ok(Signs::Place);
    }
    let parts: Vec<&str> = s.split(" + ").map(str::trim).collect();
    if let [a, b] = parts[..]
        && let (Some(a), Some(b)) = (a.strip_prefix('%'), b.strip_prefix('%'))
    {
        let end = |x: &str| (x.trim_end_matches('/').into(), x.ends_with('/'));
        return Ok(Signs::Same([end(a), end(b)]));
    }
    let all: Vec<Sign> = parts.into_iter().map(sign).collect::<Result<_, _>>()?;
    // (what isn't there alone says nothing)
    if all.len() > 6 || all[0].not {
        return Err(tr!("看不懂这条旁证：{text}", text = s));
    }
    Ok(Signs::All(all))
}

fn text(raw: &Raw, field: &str, plain: String) -> Text {
    let other = raw.i18n.iter();
    let other = other.filter_map(|(l, t)| Some((l.to_lowercase(), t.get(field)?.clone())));
    Text {
        plain,
        other: other.collect(),
    }
}

/// A rule, and the id of the one whose places it is looked for in.
type Named = (Rule, Option<String>);

/// A rule by its id; None: the user took it out.
fn rule(v: &toml::Value, user: bool) -> Result<(String, Option<Named>), String> {
    let raw: Raw = v
        .clone()
        .try_into()
        .map_err(|e: toml::de::Error| e.message().to_owned())?;
    let id_char = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if raw.id.is_empty() || raw.id.len() > 64 || !raw.id.chars().all(id_char) {
        return Err(tr!("编号只能用小写字母、数字和 -"));
    }
    if !raw.enabled {
        return Ok((raw.id, None));
    }
    if raw.name.trim().is_empty() || raw.name.chars().count() > MOST_CHARS {
        return Err(tr!("没有名字，或者名字太长"));
    }
    let kind = raw.kind.as_deref().unwrap_or("");
    let kind = KnownKind::from_str(kind).ok_or_else(|| tr!("没有「{kind}」这一类", kind = kind))?;
    if raw.holds.is_empty() && raw.paths.is_empty() {
        return Err(tr!("paths 和 holds 至少要写一个"));
    }
    if raw.paths.is_empty() && !raw.signs.is_empty() {
        return Err(tr!("signs 是给 paths 的，要和它一起写"));
    }
    let patterns = expanded(&raw.paths)?;
    let patterns: Vec<Pattern> = patterns
        .iter()
        .map(|s| pattern(s, raw.within.is_some()))
        .collect::<Result<_, _>>()?;
    let read = |list: &[String]| -> Result<Vec<Signs>, String> {
        expanded(list)?.iter().map(|s| signs(s)).collect()
    };
    let (marks, holds) = (read(&raw.signs)?, read(&raw.holds)?);
    if raw.within.is_some() {
        let each = |p: &Pattern| p.segs.last().is_some_and(Seg::any);
        if !holds.is_empty() || !marks.is_empty() || patterns.iter().any(|p| p.top != Top::Anywhere)
        {
            return Err(tr!("写了 within 就不能写 holds、signs，路径从里面算起"));
        }
        if patterns.iter().any(each) && patterns.len() > 1 {
            return Err(tr!("* 只能单独写一条"));
        }
    }
    let found_by = |s: &Signs| match s {
        Signs::All(l) => l[0].up == 0 && !l[0].segs[0].any(),
        Signs::Same(_) => true,
        Signs::Place => false,
    };
    if !holds.iter().all(found_by) {
        return Err(tr!("holds 的第一样要说得出名字"));
    }
    let class = |c: &Option<String>| c.clone().filter(|c| !c.is_empty());
    let leaf = match &raw.leaf {
        None => None,
        Some(l) => Some(
            Leaf::ALL
                .iter()
                .find(|x| x.0 == l)
                .map(|x| x.1)
                .ok_or_else(|| tr!("leaf 没有「{leaf}」这一项", leaf = l))?,
        ),
    };
    let closed = match &raw.closed {
        None | Some(RawClosed::Flag(false)) => Closed::No,
        Some(RawClosed::Flag(true)) => Closed::All,
        Some(RawClosed::Word(w)) if w == "projects" => Closed::Projects,
        Some(RawClosed::Word(w)) => {
            return Err(tr!("closed 没有「{word}」这一项", word = w));
        }
    };
    let unknown = match &raw.unknown {
        None => None,
        Some(u) => Some(
            Material::ALL
                .iter()
                .copied()
                .find(|m| m.as_str() == u)
                .ok_or_else(|| tr!("unknown 没有「{word}」这一项", word = u))?,
        ),
    };
    let made = Rule {
        name: text(&raw, "name", raw.name.trim().to_owned()),
        many: raw.many.clone().map(|m| text(&raw, "many", m)),
        kind,
        patterns,
        signs: marks,
        holds,
        within: None,
        quiet: raw.quiet,
        generic: raw.generic,
        closed,
        takes: class(&raw.takes),
        rest: class(&raw.rest),
        project: raw.project,
        leaf,
        unknown,
        user,
        id: raw.id.clone(),
    };
    Ok((raw.id, Some((made, raw.within))))
}

// --------------------------------------------------------------------------- finding them by name

/// Things to try for a name.
#[derive(Default)]
pub struct Names<T> {
    whole: HashMap<Box<[u8]>, Vec<T>>,
    /// lengths and first letters of those, to be done with nearly every name at once
    likely: Vec<bool>,
    /// `abc*`, by the first letter
    starts: Vec<Vec<(Seg, T)>>,
    /// `*abc`, by the last one
    ends: Vec<Vec<(Seg, T)>>,
}

const LENGTHS: usize = 64;

fn slot(name: &[u8]) -> usize {
    name.len().min(LENGTHS - 1) << 8 | name[0].to_ascii_lowercase() as usize
}

impl<T: Copy + PartialEq> Names<T> {
    fn new() -> Names<T> {
        Names {
            whole: HashMap::new(),
            likely: vec![false; LENGTHS << 8],
            starts: std::iter::repeat_with(Vec::new).take(256).collect(),
            ends: std::iter::repeat_with(Vec::new).take(256).collect(),
        }
    }

    fn add(&mut self, seg: &Seg, to: T) {
        let t = &seg.text;
        if !seg.wild {
            self.likely[slot(t)] = true;
            let list = self.whole.entry(t.clone()).or_default();
            if !list.contains(&to) {
                list.push(to);
            }
        } else if !matches!(t[0], b'*' | b'?') {
            self.starts[t[0] as usize].push((seg.clone(), to));
        } else {
            let last = t[t.len() - 1];
            self.ends[last as usize].push((seg.clone(), to));
        }
    }

    /// Calls `each` for what goes with a name. `buf` is scratch.
    #[inline]
    pub fn look(&self, name: &[u8], buf: &mut Vec<u8>, mut each: impl FnMut(T)) {
        if name.is_empty() {
            return;
        }
        if self.likely[slot(name)] {
            buf.clear();
            buf.extend(name.iter().map(u8::to_ascii_lowercase));
            if let Some(v) = self.whole.get(buf.as_slice()) {
                v.iter().for_each(|t| each(*t));
            }
        }
        for (map, c) in [
            (&self.starts, name[0]),
            (&self.ends, name[name.len() - 1]),
            (&self.ends, b'*'),
        ] {
            for (s, t) in &map[c.to_ascii_lowercase() as usize] {
                if s.matches(name) {
                    each(*t);
                }
            }
        }
    }
}

/// The rules in use, ready to be looked up.
pub struct Library {
    pub rules: Vec<Rule>,
    /// (rule, pattern) by the last folder of the pattern
    pub last: Names<(u16, u8)>,
    /// for patterns ending in `*`: by the folder above
    pub above_last: Names<(u16, u8)>,
    /// (rule, is a folder) by the first thing a folder has to hold
    pub holds: Names<(u16, bool)>,
    /// rules that are only looked for inside others
    pub inside: Vec<u16>,
    /// the rule for somebody's home
    pub home: Option<u16>,
}

impl Library {
    fn new(list: Vec<Named>) -> (Library, Vec<String>) {
        let ids: HashMap<String, u16> = list
            .iter()
            .enumerate()
            .map(|(i, (r, _))| (r.id.clone(), i as u16))
            .collect();
        let mut wrong = Vec::new();
        let mut rules = Vec::with_capacity(list.len());
        for (mut r, within) in list {
            if let Some(w) = within {
                r.within = ids.get(&w).copied();
                if r.within.is_none() || w == r.id {
                    wrong.push(tr!(
                        "{id}：没有「{other}」这个地方",
                        id = r.id.clone(),
                        other = w
                    ));
                    r.within = None;
                    r.patterns.clear(); // keeps its place, finds nothing
                }
            }
            rules.push(r);
        }
        let mut lib = Library {
            rules,
            last: Names::new(),
            above_last: Names::new(),
            holds: Names::new(),
            inside: Vec::new(),
            home: None,
        };
        lib.home = lib.find("home");
        for (i, r) in lib.rules.iter().enumerate() {
            let i = i as u16;
            if r.within.is_some() {
                lib.inside.push(i);
                continue;
            }
            for (k, p) in r.patterns.iter().enumerate() {
                let k = k as u8;
                match p.segs.as_slice() {
                    [.., up, last] if last.any() => lib.above_last.add(up, (i, k)),
                    [.., last] => lib.last.add(last, (i, k)),
                    [] => {}
                }
            }
            for s in &r.holds {
                match s {
                    Signs::All(l) => {
                        let first = &l[0];
                        let dir = first.dir || first.segs.len() > 1;
                        lib.holds.add(&first.segs[0], (i, dir));
                    }
                    // the rarer of the two
                    Signs::Same([_, (end, dir)]) => {
                        lib.holds.add(&Seg::new(&format!("*{end}")), (i, *dir));
                    }
                    Signs::Place => {}
                }
            }
        }
        (lib, wrong)
    }

    pub fn find(&self, id: &str) -> Option<u16> {
        let at = self.rules.iter().position(|r| r.id == id)?;
        Some(at as u16)
    }
}

/// The rules of a file's text, in its order (None: taken out), and what is wrong with it.
type Read = (Vec<(String, Option<Named>)>, Vec<String>);

fn read(text: &str, user: bool) -> Read {
    let file: RawFile = match toml::from_str(text) {
        Ok(f) => f,
        Err(e) => return (Vec::new(), vec![e.message().to_owned()]),
    };
    let (mut list, mut wrong) = (Vec::new(), Vec::new());
    for (i, v) in file.place.iter().enumerate() {
        match rule(v, user) {
            Ok(r) => list.push(r),
            Err(e) => {
                let id = v.get("id").and_then(|i| i.as_str());
                let id = id.map_or(format!("#{}", i + 1), str::to_owned);
                wrong.push(format!("{id}: {e}"));
            }
        }
    }
    (list, wrong)
}

pub const BUILTIN: &str = include_str!("builtin.toml");

/// SpaceKnife's rules with the user's files on top; what is wrong with the files is left out and
/// said.
pub fn library(files: &[(String, String)]) -> (Library, Vec<String>) {
    let (list, mut wrong) = read(BUILTIN, false);
    let mut all: Vec<Named> = list.into_iter().filter_map(|r| r.1).collect();
    for (name, text) in files {
        let (list, bad) = read(text, true);
        wrong.extend(bad.into_iter().map(|b| format!("{name}: {b}")));
        for (id, new) in list {
            let at = all.iter().position(|(r, _)| r.id == id);
            match (at, new) {
                (Some(i), Some(r)) => all[i] = r,
                (Some(i), None) => {
                    all.remove(i);
                }
                (None, Some(r)) if all.len() < MOST_RULES => all.push(r),
                (None, Some(_)) => wrong.push(tr!("{id}：规则太多了", id = id)),
                (None, None) => {}
            }
        }
    }
    // what was only looked for inside a place the user took out goes with it
    loop {
        let ids: Vec<String> = all.iter().map(|(r, _)| r.id.clone()).collect();
        let before = all.len();
        all.retain(|(r, w)| r.user || w.as_ref().is_none_or(|w| ids.contains(w)));
        if all.len() == before {
            break;
        }
    }
    let (lib, bad) = Library::new(all);
    wrong.extend(bad);
    (lib, wrong)
}

/// Where the user's own rules are.
pub fn user_dir() -> PathBuf {
    crate::paths::config_dir().join("places")
}

fn user_files(dir: &Path) -> Vec<(String, String)> {
    let Ok(list) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = list.flatten().map(|e| e.path()).collect();
    paths.retain(|p| {
        p.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("toml"))
    });
    paths.sort();
    let read = |p: &PathBuf| {
        let name = p.file_name()?.to_string_lossy().into_owned();
        match std::fs::read_to_string(p) {
            Ok(t) => Some((name, t)),
            Err(e) => {
                tracing::warn!("{name}: {e}");
                None
            }
        }
    };
    paths.iter().filter_map(read).collect()
}

static ACTIVE: LazyLock<Mutex<Option<Arc<Library>>>> = LazyLock::new(|| Mutex::new(None));

/// The rules in use; the user's files are read once.
pub fn active() -> Arc<Library> {
    let mut a = ACTIVE.lock();
    a.get_or_insert_with(|| {
        let (lib, wrong) = library(&user_files(&user_dir()));
        for w in wrong {
            tracing::warn!("{}", tr!("认得的地方，规则没有用上：{error}", error = w));
        }
        Arc::new(lib)
    })
    .clone()
}

/// SpaceKnife's own rules.
pub fn builtin() -> Arc<Library> {
    static LIB: LazyLock<Arc<Library>> = LazyLock::new(|| {
        let (lib, wrong) = library(&[]);
        debug_assert!(wrong.is_empty(), "{wrong:?}");
        Arc::new(lib)
    });
    LIB.clone()
}
