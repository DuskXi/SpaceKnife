//! The second filter language: compatible with the search syntax of voidtools' Everything.
//!
//! Specified in `docs/filter-syntax-everything.md`. [`CompiledVocab::parse_everything`] is total
//! like the SKF 1 parser: every string gives a [`FilterParse`] with tokens, diagnostics, completion
//! and — without errors — a [`Query`] whose condition tree ([`Expr`]) is in normal form.
//!
//! * [`words`]: the names before a `:`; [`dates`]: dates and their spelling.
//! * [`normal`]: the normal form and the condition chips; [`spell`]: its one spelling.

mod dates;
mod normal;
mod spell;
mod words;

use dates::{BadDate, Span};
use words::{Function, Mark, Modifier, Name};

use crate::filter::*;
use crate::filter_expr::{
    Expr, NumField, Query, REGEX_SIZE_LIMIT, Side, Text, TextKind, folder_pattern, is_drive,
    is_literal,
};
use crate::filter_syntax::{
    CompiledVocab, MAX_BYTES, SIZE_UNITS, TAG_WORDS, U16, casefold, is_space,
};

/// Deepest nesting of groups.
const MAX_DEPTH: usize = 64;
/// Most name, path and folder conditions: each costs a pass over every name.
const MAX_TEXTS: usize = 128;
/// Offered where a condition may start.
const STARTERS: &[&str] = &[
    "ext:", "size:>", "dm:", "folder:", "file:", "path:", "class:", "tag:", "!",
];
const SIZE_WORDS: &[(&str, i64, Option<i64>)] = &[
    ("empty", 0, Some(0)),
    ("tiny", 1, Some(10 << 10)),
    ("small", (10 << 10) + 1, Some(100 << 10)),
    ("medium", (100 << 10) + 1, Some(1 << 20)),
    ("large", (1 << 20) + 1, Some(16 << 20)),
    ("huge", (16 << 20) + 1, Some(128 << 20)),
    ("gigantic", (128 << 20) + 1, None),
];
const ENTITIES: &[(&str, char)] = &[
    ("quot", '"'),
    ("apos", '\''),
    ("amp", '&'),
    ("lt", '<'),
    ("gt", '>'),
    ("vert", '|'),
    ("excl", '!'),
    ("sp", ' '),
    ("ast", '*'),
    ("quest", '?'),
];
/// Those Everything 1.4 also takes without the `&`.
const BARE_ENTITIES: usize = 5;

impl CompiledVocab {
    /// Parse `text` in the given syntax.
    pub fn parse_as(&self, syntax: FilterSyntax, text: &str, cursor: Option<u32>) -> FilterParse {
        match syntax {
            FilterSyntax::Skf => self.parse(text, cursor),
            FilterSyntax::Everything => self.parse_everything(text, cursor),
        }
    }

    /// Parse an expression of the Everything-compatible syntax. `cursor` (UTF-16 offset) enables
    /// pending / completion handling.
    pub fn parse_everything(&self, text: &str, cursor: Option<u32>) -> FilterParse {
        let mut p = Parser::new(text, cursor, self);
        let ast = p.expression();
        let expr = p.group(&ast, Scope::Plain);
        p.tokens.sort_by_key(|t| t.start);
        p.diags.sort_by_key(|d| (d.start, d.end));
        let ok = p.diags.iter().all(|d| d.severity != Severity::Error);
        let expr = ok.then(|| normal::normalize(expr, false));
        FilterParse {
            text: text.to_owned(),
            syntax: FilterSyntax::Everything,
            tokens: p.tokens,
            conditions: Vec::new(),
            pending: p.pending,
            diagnostics: p.diags,
            normal: None,
            chips: expr.as_ref().map(normal::chips).unwrap_or_default(),
            completion: p.completion,
            query: expr.map(|expr| Query {
                syntax: FilterSyntax::Everything,
                canonical: spell::spell(&expr),
                expr,
            }),
        }
    }
}

// --------------------------------------------------------------------------- what is written

/// Code points `start..end` of the input.
type At = (usize, usize);

/// An expression as written.
#[derive(Clone, Debug)]
enum Ast {
    /// conditions side by side: one list
    List(Vec<Ast>),
    Or(Vec<Ast>),
    Not(Box<Ast>),
    /// `<…>`
    Group(Box<Ast>),
    /// `file:` / `folder:` alone, or on a condition
    Mark(Mark, At, Option<Box<Ast>>),
    Leaf(Leaf, At),
    /// a condition still being typed, or one with an error (reported)
    Missing,
}

#[derive(Clone, Debug)]
enum Leaf {
    Any(Expr),
    /// a name or path; `own` follows from the list it stands in
    Text(Text),
    /// only a file can meet it
    File(Expr),
    /// only a folder can meet it: it makes its list one about folders
    Folder(Expr),
}

/// What the conditions of a list are about.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    Plain,
    Of(Mark),
}

/// The modifiers (and the function) in effect for a term, or handed down to a group.
#[derive(Clone, Copy, Default)]
struct Mods {
    case: bool,
    path: bool,
    whole: bool,
    start: bool,
    end: bool,
    word: bool,
    literal: bool,
    regex: bool,
    function: Option<Function>,
}

/// One character of a term's text.
#[derive(Clone, Copy)]
struct Ch {
    c: char,
    /// where it stands in the input
    at: usize,
    /// from an entity: no wildcard, no separator
    literal: bool,
    quoted: bool,
}

/// Internal: the term is given up (its diagnostic or pending state is recorded).
struct Fail;
type R<T> = Result<T, Fail>;

struct Parser<'v> {
    t: Vec<char>,
    u16: U16,
    cursor: Option<usize>,
    vocab: &'v CompiledVocab,
    p: usize,
    depth: usize,
    texts: usize,
    too_deep: bool,
    /// the term being read starts here
    term: usize,
    tokens: Vec<FilterToken>,
    diags: Vec<FilterDiagnostic>,
    pending: Option<PendingCond>,
    completion: Option<Completion>,
}

impl<'v> Parser<'v> {
    fn new(text: &str, cursor: Option<u32>, vocab: &'v CompiledVocab) -> Self {
        let t: Vec<char> = text.chars().collect();
        let u16 = U16::new(&t);
        let cursor = cursor.map(|c| u16.from16(c).min(t.len()));
        Self {
            t,
            u16,
            cursor,
            vocab,
            p: 0,
            depth: 0,
            texts: 0,
            too_deep: false,
            term: 0,
            tokens: Vec::new(),
            diags: Vec::new(),
            pending: None,
            completion: None,
        }
    }

    // ------------------------------------------------------------- helpers

    fn peek(&self) -> Option<char> {
        self.t.get(self.p).copied()
    }

    fn skip_space(&mut self) {
        while self.peek().is_some_and(is_space) {
            self.p += 1;
        }
    }

    fn sub(&self, (s, e): At) -> String {
        self.t[s..e].iter().collect()
    }

    fn token(&mut self, kind: TokenKind, (s, e): At) {
        if e > s {
            self.tokens.push(FilterToken {
                kind,
                start: self.u16.to16(s),
                end: self.u16.to16(e),
            });
        }
    }

    fn cursor_in(&self, (s, e): At) -> bool {
        self.cursor.is_some_and(|c| s <= c && c <= e)
    }

    fn report(
        &mut self,
        severity: Severity,
        code: FilterErrorCode,
        at: At,
        cond: At,
        expected: Vec<String>,
    ) {
        self.diags.push(FilterDiagnostic {
            code,
            severity,
            start: self.u16.to16(at.0),
            end: self.u16.to16(at.1),
            cond_start: self.u16.to16(cond.0),
            cond_end: self.u16.to16(cond.1),
            text: self.sub(at),
            expected,
        });
    }

    /// The end of the term under way: up to an unquoted space, `|`, `<` or `>`.
    fn term_end(&self) -> usize {
        let (mut i, mut quoted) = (self.p, false);
        while let Some(&c) = self.t.get(i) {
            match c {
                '"' => quoted = !quoted,
                c if !quoted && (is_space(c) || "|<>".contains(c)) => break,
                _ => {}
            }
            i += 1;
        }
        i
    }

    /// Give the term up with an error, or as unfinished when it may be (`unfinished`) and the
    /// caret is in it.
    fn fail(
        &mut self,
        code: FilterErrorCode,
        at: At,
        expected: Vec<String>,
        unfinished: Option<Category>,
    ) -> Fail {
        self.p = self.p.max(self.term_end());
        let cond = (self.term, self.p.max(at.1));
        if unfinished.is_some() && self.cursor_in(cond) {
            self.pending = Some(PendingCond {
                category: unfinished,
                start: self.u16.to16(cond.0),
                end: self.u16.to16(cond.1),
            });
        } else {
            self.report(Severity::Error, code, at, cond, expected);
        }
        Fail
    }

    /// Offer `candidates` that start with what stands before the caret in `at`, for all of `at`.
    fn complete(&mut self, context: CompletionContext, at: At, candidates: Vec<String>) {
        if !self.cursor_in(at) || candidates.is_empty() {
            return;
        }
        self.completion = Some(Completion {
            context,
            start: self.u16.to16(at.0),
            end: self.u16.to16(at.1),
            typed: self.sub(at),
            candidates,
        });
    }

    fn starters(&mut self) {
        if let Some(c) = self.cursor {
            let list = STARTERS.iter().map(|s| (*s).to_owned()).collect();
            self.complete(CompletionContext::Prefix, (c, c), list);
        }
    }

    // ------------------------------------------------------------- structure

    fn expression(&mut self) -> Ast {
        let mut parts = vec![self.list(Mods::default())];
        while self.p < self.t.len() {
            // only a `>` too many ends the list before the text does
            let at = (self.p, self.p + 1);
            let n = self.t[self.p + 1..]
                .iter()
                .take_while(|c| !is_space(**c))
                .count();
            let rest = self.sub((self.p, self.p + 1 + n));
            let hint = if rest[1..].starts_with(|c: char| c.is_ascii_digit()) {
                vec![format!("size:{rest}")]
            } else {
                Vec::new()
            };
            self.token(TokenKind::Separator, at);
            self.report(
                Severity::Error,
                FilterErrorCode::UnmatchedClose,
                at,
                at,
                hint,
            );
            self.p += 1;
            parts.push(self.list(Mods::default()));
        }
        if parts.len() == 1 {
            parts.remove(0)
        } else {
            Ast::List(parts)
        }
    }

    /// Conditions side by side, up to a `>` or the end.
    fn list(&mut self, mods: Mods) -> Ast {
        let mut out = Vec::new();
        loop {
            let from = self.p;
            self.skip_space();
            if from < self.p || from == 0 {
                // the caret in the gap, touching no condition
                let next = matches!(self.peek(), None | Some('>'));
                if self.cursor.is_some_and(|c| {
                    (from == 0 || c > from) && (c < self.p || (c == self.p && next))
                }) {
                    self.starters();
                }
            }
            match self.peek() {
                None | Some('>') => break,
                _ => out.push(self.alternatives(mods)),
            }
        }
        Ast::List(out)
    }

    /// `a|b|c`
    fn alternatives(&mut self, mods: Mods) -> Ast {
        let mut out = vec![self.operand(mods)];
        loop {
            let back = self.p;
            self.skip_space();
            if self.peek() != Some('|') {
                self.p = back;
                break;
            }
            self.token(TokenKind::Separator, (self.p, self.p + 1));
            self.p += 1;
            self.skip_space();
            out.push(self.operand(mods));
        }
        if out.len() == 1 {
            return out.remove(0);
        }
        out.retain(|a| !matches!(a, Ast::Missing));
        if out.is_empty() {
            Ast::Missing
        } else {
            Ast::Or(out)
        }
    }

    /// `!a`, `<…>` or a term; an operand that is not there is an error.
    fn operand(&mut self, mods: Mods) -> Ast {
        self.term = self.p;
        let mut negate = false;
        while self.peek() == Some('!') {
            self.token(TokenKind::Negate, (self.p, self.p + 1));
            negate = !negate;
            self.p += 1;
            self.skip_space();
        }
        let from = self.term;
        if matches!(self.peek(), None | Some('|' | '>')) {
            // nothing between two `|`, or after a `!`: point at the one before
            let s = from.saturating_sub(usize::from(from == self.p && from > 0));
            let end = self.p.max((s + 1).min(self.t.len()));
            self.term = s;
            let unfinished = Some(Category::Name);
            if self.cursor_in((from, self.p)) {
                self.starters();
            }
            self.fail(
                FilterErrorCode::Incomplete,
                (s, end),
                Vec::new(),
                unfinished,
            );
            return Ast::Missing;
        }
        let a = if self.peek() == Some('<') {
            self.brackets(mods)
        } else {
            self.term(mods).unwrap_or(Ast::Missing)
        };
        match a {
            Ast::Missing => Ast::Missing,
            a if !negate => a,
            // "not only files" is "only folders"
            Ast::Mark(m, at, None) => Ast::Mark(m.other(), at, None),
            a => Ast::Not(Box::new(a)),
        }
    }

    /// One level deeper. False when there are too many: that is reported, and the rest skipped.
    fn enter(&mut self) -> bool {
        if self.depth < MAX_DEPTH {
            self.depth += 1;
            return true;
        }
        if !self.too_deep {
            let at = (self.p, self.p + 1);
            let code = FilterErrorCode::TooComplex;
            self.report(Severity::Error, code, at, at, Vec::new());
            self.too_deep = true;
        }
        self.p = self.t.len();
        false
    }

    /// What follows a prefix in its term, a `!` or a group too: `zip:live`, `ww:!a`.
    fn nested(&mut self, mods: Mods) -> R<Ast> {
        if !self.enter() {
            return Err(Fail);
        }
        let term = self.term;
        let a = self.operand(mods);
        self.term = term;
        self.depth -= 1;
        match a {
            Ast::Missing => Err(Fail),
            a => Ok(a),
        }
    }

    fn brackets(&mut self, mods: Mods) -> Ast {
        let (from, term) = (self.p, self.term);
        self.token(TokenKind::Separator, (from, from + 1));
        if !self.enter() {
            return Ast::Missing;
        }
        self.p += 1;
        let inner = self.list(mods);
        self.depth -= 1;
        let closed = self.peek() == Some('>');
        if closed {
            self.token(TokenKind::Separator, (self.p, self.p + 1));
            self.p += 1;
        } else if !self.too_deep && !self.cursor_in((from, self.p)) {
            let at = (from, from + 1);
            let cond = (from, self.p);
            self.report(
                Severity::Error,
                FilterErrorCode::UnclosedGroup,
                at,
                cond,
                Vec::new(),
            );
        }
        // with nothing in it yet, or only what is unfinished itself, the group is unfinished too
        let typing = self.cursor.is_some_and(|c| {
            if closed {
                from < c && c < self.p
            } else {
                from <= c
            }
        });
        match &inner {
            Ast::List(l) if l.is_empty() && typing => {
                self.pending = Some(PendingCond {
                    category: Some(Category::Name),
                    start: self.u16.to16(term),
                    end: self.u16.to16(self.p),
                });
                Ast::Missing
            }
            Ast::List(l) if !l.is_empty() && l.iter().all(|a| matches!(a, Ast::Missing)) => {
                Ast::Missing
            }
            _ => Ast::Group(Box::new(inner)),
        }
    }

    // ------------------------------------------------------------- terms

    /// A name and its colon at `i`: (lower case without hyphens, where the colon is).
    fn name_at(&self, i: usize) -> Option<(String, usize)> {
        let first = self.t.get(i)?;
        if !first.is_ascii_alphabetic() {
            return None;
        }
        let len = self.t[i..]
            .iter()
            .take_while(|c| c.is_ascii_alphanumeric() || **c == '-')
            .count();
        let name: String = self.t[i..i + len]
            .iter()
            .filter(|c| **c != '-')
            .map(char::to_ascii_lowercase)
            .collect();
        (self.t.get(i + len) == Some(&':') && len > 1).then_some((name, i + len))
    }

    /// Nothing more of this term here.
    fn at_end_of_term(&self) -> bool {
        self.peek()
            .is_none_or(|c| is_space(c) || c == '|' || c == '>')
    }

    fn term(&mut self, mut mods: Mods) -> R<Ast> {
        loop {
            let from = self.p;
            let Some((name, colon)) = self.name_at(from) else {
                break;
            };
            let after = colon + 1;
            let at = (from, after);
            let Some(what) = words::find(&name) else {
                if BARE_ENTITY_NAMES.iter().any(|n| name.ends_with(n)) {
                    break; // `xamp:y` is `x&y`
                }
                self.token(TokenKind::Keyword, at);
                let near = words::nearest(&name);
                return Err(self.fail(FilterErrorCode::UnknownFunction, at, near, None));
            };
            self.token(TokenKind::Keyword, at);
            self.p = after;
            match what {
                Name::Unsupported(instead) => {
                    let use_ = if instead.is_empty() {
                        Vec::new()
                    } else {
                        vec![instead.to_owned()]
                    };
                    return Err(self.fail(FilterErrorCode::UnsupportedFunction, at, use_, None));
                }
                Name::Mark(m) => {
                    if self.at_end_of_term() {
                        return Ok(Ast::Mark(m, at, None));
                    }
                    let a = self.nested(mods)?;
                    return Ok(Ast::Mark(m, at, Some(Box::new(a))));
                }
                Name::Modifier(m) => {
                    match m {
                        Modifier::Case(on) => mods.case = on,
                        Modifier::Path(on) => mods.path = on,
                        Modifier::Whole => mods.whole = true,
                        Modifier::Start => mods.start = true,
                        Modifier::End => mods.end = true,
                        Modifier::Word => mods.word = true,
                        Modifier::Wild(on) => mods.literal = !on,
                        Modifier::Regex => mods.regex = true,
                        Modifier::Nothing => {}
                    }
                    if self.at_end_of_term() {
                        let unfinished = Some(Category::Name);
                        return Err(self.fail(
                            FilterErrorCode::Incomplete,
                            at,
                            Vec::new(),
                            unfinished,
                        ));
                    }
                }
                Name::Function(f) => {
                    if mods.function.is_some() {
                        return Err(self.fail(
                            FilterErrorCode::BadCombination,
                            at,
                            Vec::new(),
                            None,
                        ));
                    }
                    mods.function = Some(f);
                    if f != Function::Child {
                        break;
                    }
                    if self.at_end_of_term() {
                        let unfinished = Some(Category::Folder);
                        return Err(self.fail(
                            FilterErrorCode::Incomplete,
                            at,
                            Vec::new(),
                            unfinished,
                        ));
                    }
                }
                Name::Empty | Name::Macro(_) => {
                    if mods.function.is_some() {
                        return Err(self.fail(
                            FilterErrorCode::BadCombination,
                            at,
                            Vec::new(),
                            None,
                        ));
                    }
                    let leaf = match what {
                        Name::Macro(exts) => Leaf::File(Expr::or(
                            exts.iter()
                                .map(|x| Expr::Text(Text::own_glob(format!("*.{x}")))),
                        )),
                        _ => Leaf::Folder(Expr::Num {
                            field: NumField::Children,
                            lo: None,
                            hi: Some(0),
                        }),
                    };
                    let leaf = Ast::Leaf(leaf, at);
                    if self.at_end_of_term() {
                        return Ok(leaf);
                    }
                    // `audio:live` is `<audio: live>`
                    let rest = self.nested(mods)?;
                    return Ok(Ast::Group(Box::new(Ast::List(vec![leaf, rest]))));
                }
            }
            if self.peek() == Some('!') {
                // `case:!Foo`: not a name that starts with `!`
                return self.nested(mods);
            }
        }
        // a function or modifiers on a group: on each condition in it
        let numeric = matches!(mods.function, Some(Function::Num(_) | Function::Date(_)));
        if self.peek() == Some('<') && !numeric {
            return Ok(self.brackets(mods));
        }
        if mods.function.is_some_and(|f| f != Function::Child) {
            // what a group hands down applies to its terms, not to other names
            if let Some((name, colon)) = self.name_at(self.p)
                && words::find(&name).is_some()
                && !matches!(mods.function, Some(Function::Parent | Function::Ancestor))
            {
                let at = (self.p, colon + 1);
                return Err(self.fail(FilterErrorCode::BadCombination, at, Vec::new(), None));
            }
        }
        let from = self.p;
        let leaf = match mods.function {
            None | Some(Function::Child) => self.text(mods)?,
            Some(Function::Ext) => self.ext(mods)?,
            Some(Function::Class) => self.class()?,
            Some(Function::Tag) => self.tag()?,
            Some(Function::Attr) => self.attributes()?,
            Some(f @ (Function::Parent | Function::Ancestor)) => self.folder(f)?,
            Some(Function::Num(field)) => self.numbers(field)?,
            Some(Function::Date(field)) => self.dates(field)?,
        };
        let at = (from, self.p);
        Ok(match leaf {
            // `attrib:d` is `folder:`
            Leaf::Folder(Expr::All) => Ast::Mark(Mark::Folder, at, None),
            leaf => Ast::Leaf(leaf, at),
        })
    }

    /// The characters of a term's text, quotes and entities resolved; `stop` ends it as well.
    fn chars(&mut self, stop: &str, category: Category) -> R<Vec<Ch>> {
        let mut out: Vec<Ch> = Vec::new();
        let mut open: Option<usize> = None;
        while let Some(c) = self.peek() {
            let at = self.p;
            if c == '"' {
                open = if open.is_some() { None } else { Some(at) };
                self.p += 1;
                continue;
            }
            if open.is_none() {
                if is_space(c) || "|<>".contains(c) || stop.contains(c) {
                    break;
                }
                if let Some((c, next)) = self.entity(at) {
                    out.push(Ch {
                        c,
                        at,
                        literal: true,
                        quoted: false,
                    });
                    self.p = next;
                    continue;
                }
                if c == ':' && self.bare_entity(&mut out) {
                    self.p += 1;
                    continue;
                }
            }
            out.push(Ch {
                c,
                at,
                literal: false,
                quoted: open.is_some(),
            });
            self.p += 1;
        }
        if let Some(q) = open {
            let at = (q, self.p);
            return Err(self.fail(
                FilterErrorCode::UnterminatedQuote,
                at,
                Vec::new(),
                Some(category),
            ));
        }
        Ok(out)
    }

    /// `&lt:`, `&#38:`, `&#x26:`, `#38:`, `#x26:` at `i`: the character and what follows.
    fn entity(&self, i: usize) -> Option<(char, usize)> {
        let named = self.t[i] == '&';
        let j = i + usize::from(named);
        let end = (j..self.t.len().min(j + 12)).find(|&k| self.t[k] == ':')?;
        let body: String = self.t[j..end]
            .iter()
            .collect::<String>()
            .to_ascii_lowercase();
        let c = if let Some(code) = body.strip_prefix('#') {
            let n = match code.strip_prefix('x') {
                Some(hex) if hex.bytes().all(|b| b.is_ascii_hexdigit()) => {
                    u32::from_str_radix(hex, 16).ok()?
                }
                None if code.bytes().all(|b| b.is_ascii_digit()) => code.parse().ok()?,
                _ => return None,
            };
            char::from_u32(n).filter(|&c| c != '\0')?
        } else if named {
            ENTITIES.iter().find(|(n, _)| *n == body)?.1
        } else {
            return None;
        };
        Some((c, end + 1))
    }

    /// At a `:`: turns `…lt` into `…<`, the way Everything 1.4 writes it.
    fn bare_entity(&self, out: &mut Vec<Ch>) -> bool {
        let plain = out
            .iter()
            .rev()
            .take_while(|c| !c.quoted && !c.literal && c.c.is_ascii_alphabetic())
            .count();
        for (name, c) in &ENTITIES[..BARE_ENTITIES] {
            let from = out.len() - plain.min(out.len());
            let word: String = out[from..]
                .iter()
                .map(|c| c.c.to_ascii_lowercase())
                .collect();
            if word.ends_with(name) {
                let cut = out.len() - name.len();
                let at = out[cut].at;
                out.truncate(cut);
                out.push(Ch {
                    c: *c,
                    at,
                    literal: true,
                    quoted: false,
                });
                return true;
            }
        }
        false
    }

    // ------------------------------------------------------------- texts

    /// Count a condition that every name or path has to be read for.
    fn count_text(&mut self, at: At) -> R<()> {
        self.texts += 1;
        if self.texts > MAX_TEXTS {
            return Err(self.fail(FilterErrorCode::TooComplex, at, Vec::new(), None));
        }
        Ok(())
    }

    fn text(&mut self, mods: Mods) -> R<Leaf> {
        let from = self.p;
        self.count_text((from, self.term_end()))?;
        let child = mods.function == Some(Function::Child);
        let category = if child {
            Category::Folder
        } else {
            Category::Name
        };
        let text = if mods.regex {
            self.regex(mods, category)?
        } else {
            let chars = self.chars("", category)?;
            let at = (from, self.p);
            if chars.is_empty() {
                self.token(TokenKind::Mask, at);
                return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), Some(category)));
            }
            if !child && !mods.any() {
                self.offer_names(&chars, at);
            }
            if chars.len() > 1
                && chars[0].c == ':'
                && !chars[0].quoted
                && !chars[0].literal
                && chars[1].c.is_ascii_alphabetic()
            {
                // SpaceKnife's other syntax: `:class:…`
                self.token(TokenKind::Keyword, at);
                let known = ["class", "tag", "attr"]
                    .iter()
                    .zip(["class:", "tag:", "attrib:"])
                    .filter(|(w, _)| self.sub(at)[1..].to_lowercase().starts_with(*w))
                    .map(|(_, s)| s.to_owned())
                    .collect();
                return Err(self.fail(FilterErrorCode::UnknownFunction, at, known, None));
            }
            if let Some(semi) = chars.iter().find(|c| c.c == ';' && !c.quoted && !c.literal) {
                let at = (semi.at, semi.at + 1);
                let cond = (self.term, self.p);
                self.report(
                    Severity::Warning,
                    FilterErrorCode::OtherSyntax,
                    at,
                    cond,
                    vec!["|".to_owned()],
                );
            }
            let t = self.pattern(&chars, mods, child, at)?;
            let kind = if t.path && !child {
                TokenKind::Folder
            } else {
                TokenKind::Mask
            };
            self.token(kind, at);
            t
        };
        Ok(if child {
            Leaf::Folder(Expr::Child(Text { own: true, ..text }))
        } else {
            Leaf::Text(text)
        })
    }

    /// Offer the names a word being typed may become.
    fn offer_names(&mut self, chars: &[Ch], at: At) {
        let word: String = chars.iter().map(|c| c.c.to_ascii_lowercase()).collect();
        let plain = chars
            .iter()
            .all(|c| !c.quoted && !c.literal && (c.c.is_ascii_alphabetic() || c.c == '-'));
        if self.cursor == Some(at.1) && plain && word.len() >= 2 {
            let list = words::OFFERED
                .iter()
                .filter(|n| n.starts_with(&word))
                .map(|n| (*n).to_owned())
                .collect();
            self.complete(CompletionContext::Keyword, at, list);
        }
    }

    /// The condition a text stands for.
    fn pattern(&mut self, chars: &[Ch], mods: Mods, child: bool, at: At) -> R<Text> {
        let sep = |c: &Ch| (c.c == '\\' || c.c == '/') && !c.literal;
        let drive = chars.len() >= 2
            && chars[0].c.is_ascii_alphabetic()
            && chars[1].c == ':'
            && !chars[1].literal;
        let path = !child && (mods.path || drive || chars.iter().any(sep));
        let wild = |c: &Ch| (c.c == '*' || c.c == '?') && !c.literal && !mods.literal;
        if child && chars.iter().any(sep) {
            return Err(self.fail(FilterErrorCode::BadCombination, at, Vec::new(), None));
        }
        if mods.word {
            // one word, as it is
            if mods.whole || mods.start || mods.end || chars.iter().any(wild) {
                return Err(self.fail(FilterErrorCode::BadCombination, at, Vec::new(), None));
            }
            let raw: String = chars
                .iter()
                .map(|c| if sep(c) { '/' } else { c.c })
                .collect();
            return Ok(Text {
                kind: TextKind::Word,
                pattern: if mods.case { raw } else { lower(&raw) },
                path,
                case: mods.case,
                own: false,
            });
        }
        let mut p = String::new();
        let mut i = 0;
        while i < chars.len() {
            let c = &chars[i];
            if wild(c) {
                // a run of wildcards has one order: `?` first; `**` only means something in paths
                let run = chars[i..].iter().take_while(|c| wild(c)).count();
                let run = &chars[i..i + run];
                let stars = run.iter().filter(|c| c.c == '*').count();
                p.extend(run.iter().filter(|c| c.c == '?').map(|_| '?'));
                p.push_str(match (stars, path) {
                    (0, _) => "",
                    (2.., true) => "**",
                    _ => "*",
                });
                i += run.len();
                continue;
            }
            if sep(c) {
                p.push('/');
            } else {
                if matches!(c.c, '*' | '?' | '\\' | '/') {
                    p.push('\\');
                }
                if mods.case {
                    p.push(c.c);
                } else {
                    p.extend(c.c.to_lowercase());
                }
            }
            i += 1;
        }
        let any = if path { "**" } else { "*" };
        let tidy = |p: String| tidy(p, path);
        let anchored = mods.whole || (mods.start && mods.end);
        let literal = is_literal(&p);
        if path && anchored && literal {
            // the folder itself
            let ends = chars.iter().rev().take_while(|c| sep(c)).count();
            for _ in 0..ends {
                if p.len() > 1 && !is_drive(&p[..p.len() - 1]) {
                    p.pop();
                }
            }
        }
        let pattern = if anchored {
            p
        } else if mods.start {
            tidy(format!("{p}{any}"))
        } else if mods.end {
            tidy(format!("{any}{p}"))
        } else if literal {
            format!("{any}{p}{any}")
        } else if path {
            spell::from_any_folder(&p)
        } else {
            p
        };
        Ok(Text {
            kind: TextKind::Glob,
            pattern,
            path,
            case: mods.case,
            own: false,
        })
    }

    /// A regular expression. In quotes: what they hold. Else up to the next space, with everything
    /// in it (`"` only keeps spaces in) but the `>` at its end that close the groups it is in.
    fn regex(&mut self, mods: Mods, category: Category) -> R<Text> {
        let from = self.p;
        let (mut pattern, mut places) = (String::new(), Vec::new());
        let mut open: Option<usize> = None;
        while let Some(c) = self.peek() {
            if c == '"' {
                open = if open.is_some() { None } else { Some(self.p) };
                let next = self.t.get(self.p + 1);
                if open.is_none() && self.t[from] == '"' && next.is_some_and(|c| "|<>".contains(*c))
                {
                    self.p += 1;
                    break;
                }
            } else if is_space(c) && open.is_none() {
                break;
            } else {
                pattern.push(c);
                places.push(self.p);
            }
            self.p += 1;
        }
        for _ in 0..self.depth {
            if open.is_none() && self.t[from..self.p].len() > 1 && self.t[self.p - 1] == '>' {
                self.p -= 1;
                pattern.pop();
                places.pop();
            }
        }
        let at = (from, self.p);
        self.token(TokenKind::Mask, at);
        if let Some(q) = open {
            let code = FilterErrorCode::UnterminatedQuote;
            return Err(self.fail(code, (q, self.p), Vec::new(), Some(category)));
        }
        if mods.whole || mods.start || mods.end || mods.word {
            return Err(self.fail(FilterErrorCode::BadCombination, at, Vec::new(), None));
        }
        if pattern.is_empty() {
            return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), Some(category)));
        }
        if let Err((s, e)) = check_regex(&pattern, !mods.case) {
            // code point offsets of the pattern → places in the input
            let place = |i: usize| places.get(i).copied().unwrap_or(self.p);
            let start = place(s).min(self.p.saturating_sub(1)).max(from);
            let end = place(e).max(start + 1).min(self.p);
            return Err(self.fail(
                FilterErrorCode::BadRegex,
                (start, end),
                Vec::new(),
                Some(category),
            ));
        }
        Ok(Text {
            path: mods.function != Some(Function::Child)
                && (mods.path || spell::regex_is_path(&pattern)),
            kind: TextKind::Regex,
            pattern,
            case: mods.case,
            own: false,
        })
    }

    // ------------------------------------------------------------- functions

    /// The items of a `;` list with their places; the caret's item is offered `candidates`.
    fn items(&mut self, category: Category) -> R<Vec<(Vec<Ch>, At)>> {
        let mut out = Vec::new();
        loop {
            let from = self.p;
            let chars = self.chars(";", category)?;
            out.push((chars, (from, self.p)));
            if self.peek() != Some(';') {
                return Ok(out);
            }
            self.p += 1;
        }
    }

    fn ext(&mut self, mods: Mods) -> R<Leaf> {
        let from = self.p;
        let list = self.items(Category::Name)?;
        self.token(TokenKind::Value, (from, self.p));
        if mods.regex || mods.word || mods.path {
            let at = (from, self.p);
            return Err(self.fail(FilterErrorCode::BadCombination, at, Vec::new(), None));
        }
        let mut out = Vec::new();
        for (chars, at) in &list {
            // `.jpg` and `*.jpg` are `jpg`
            let mut chars = chars.as_slice();
            if chars.len() > 1 && chars[0].c == '*' && chars[1].c == '.' {
                chars = &chars[2..];
            } else if chars.first().is_some_and(|c| c.c == '.') {
                chars = &chars[1..];
            }
            if chars.is_empty() {
                if list.len() > 1 || at.1 > at.0 {
                    continue; // `jpg;` and a lone dot
                }
                // no extension
                return Ok(Leaf::File(Expr::negate(Expr::Text(Text::own_glob("*.?*")))));
            }
            if let Some(c) = chars
                .iter()
                .find(|c| matches!(c.c, '\\' | '/') && !c.literal)
            {
                let at = (c.at, c.at + 1);
                return Err(self.fail(FilterErrorCode::BadChar, at, Vec::new(), None));
            }
            let t = self.pattern(
                chars,
                Mods {
                    whole: true,
                    ..mods
                },
                false,
                *at,
            )?;
            // the others are looked up by extension, all in one go
            if t.case || !is_literal(&t.pattern) {
                self.count_text(*at)?;
            }
            out.push(Expr::Text(Text {
                pattern: format!("*.{}", t.pattern),
                own: true,
                ..t
            }));
        }
        if out.is_empty() {
            let at = (from, self.p);
            let unfinished = Some(Category::Name);
            return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), unfinished));
        }
        Ok(Leaf::File(Expr::or(out)))
    }

    fn class(&mut self) -> R<Leaf> {
        let from = self.p;
        let list = self.items(Category::Class)?;
        self.token(TokenKind::Value, (from, self.p));
        let names: Vec<(String, String)> = (self.vocab.vocab().classes.iter())
            .flat_map(|c| {
                std::iter::once(&c.name)
                    .chain(&c.aliases)
                    .chain(std::iter::once(&c.id))
                    .map(|n| (casefold(n), c.name.clone()))
            })
            .collect();
        let mut out = Vec::new();
        for (chars, at) in list {
            let word: String = chars.iter().map(|c| c.c).collect();
            let key = casefold(word.trim());
            let mut near: Vec<String> = Vec::new();
            for (n, shown) in &names {
                if n.starts_with(&key) && !near.contains(shown) {
                    near.push(shown.clone());
                }
            }
            let near: Vec<String> = near.iter().map(|n| quoted(n)).collect();
            self.complete(CompletionContext::Class, at, near.clone());
            match self.vocab.class_id(word.trim()) {
                Some(id) => out.push(Expr::Class(id.to_owned())),
                None => {
                    let all = self.vocab.vocab().classes.iter();
                    let all = all.map(|c| quoted(&c.name)).collect();
                    let (code, unfinished) = if key.is_empty() {
                        (FilterErrorCode::Incomplete, true)
                    } else {
                        (FilterErrorCode::UnknownClass, !near.is_empty())
                    };
                    let unfinished = unfinished.then_some(Category::Class);
                    return Err(self.fail(code, at, all, unfinished));
                }
            }
        }
        Ok(Leaf::File(Expr::or(out)))
    }

    fn tag(&mut self) -> R<Leaf> {
        let from = self.p;
        let list = self.items(Category::Tag)?;
        self.token(TokenKind::Value, (from, self.p));
        let words = || TAG_COLORS.iter().map(|c| c.as_str()).chain(["all"]);
        let mut out = Vec::new();
        for (chars, at) in list {
            let word: String = chars.iter().map(|c| c.c).collect::<String>().to_lowercase();
            let near: Vec<String> = words()
                .filter(|w| w.starts_with(&word))
                .map(str::to_owned)
                .collect();
            let open = !near.is_empty();
            self.complete(CompletionContext::Tag, at, near);
            if word == "all" {
                out.extend(TAG_COLORS.map(Expr::Tag));
            } else if let Some((_, c)) = TAG_WORDS.iter().find(|(w, _)| *w == word) {
                out.push(Expr::Tag(*c));
            } else {
                let code = if word.is_empty() {
                    FilterErrorCode::Incomplete
                } else {
                    FilterErrorCode::UnknownTag
                };
                let all = words().map(str::to_owned).collect();
                return Err(self.fail(code, at, all, open.then_some(Category::Tag)));
            }
        }
        Ok(Leaf::Any(Expr::or(out)))
    }

    fn attributes(&mut self) -> R<Leaf> {
        let from = self.p;
        let chars = self.chars("", Category::Attr)?;
        let at = (from, self.p);
        self.token(TokenKind::Value, at);
        let mut all: Vec<Expr> = Vec::new();
        let mut folder = false;
        for c in &chars {
            match c.c.to_ascii_lowercase() {
                'd' => folder = true,
                'l' => all.push(Expr::Reparse),
                // no attribute at all
                'n' => all.extend(spell::attributes().map(|(a, _)| Expr::negate(Expr::Attr(a)))),
                x => match spell::attributes().find(|(_, l)| *l == x) {
                    Some((a, _)) => all.push(Expr::Attr(a)),
                    None => {
                        let known = "acdehilnoprst".chars().map(String::from).collect();
                        let at = (c.at, c.at + 1);
                        return Err(self.fail(FilterErrorCode::UnknownAttr, at, known, None));
                    }
                },
            }
        }
        if self.cursor == Some(self.p) {
            let list = spell::attributes()
                .map(|(_, l)| l)
                .chain(['d', 'l'])
                .filter(|l| !chars.iter().any(|c| c.c.eq_ignore_ascii_case(l)))
                .map(String::from)
                .collect();
            self.complete(CompletionContext::Attr, (self.p, self.p), list);
        }
        if chars.is_empty() {
            let unfinished = Some(Category::Attr);
            return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), unfinished));
        }
        self.warn_unsupported(&all, at);
        Ok(if folder {
            Leaf::Folder(Expr::and(all))
        } else {
            Leaf::Any(Expr::and(all))
        })
    }

    /// A warning for attributes this platform does not record.
    fn warn_unsupported(&mut self, list: &[Expr], at: At) {
        let missing = &self.vocab.vocab().unsupported_attrs;
        let hit: Vec<String> = list
            .iter()
            .filter_map(|e| match e {
                Expr::Attr(a) if missing.contains(a) => Some(a.as_str().to_owned()),
                _ => None,
            })
            .collect();
        if !hit.is_empty() {
            let cond = (self.term, self.p);
            self.report(
                Severity::Warning,
                FilterErrorCode::Unsupported,
                at,
                cond,
                hit,
            );
        }
    }

    /// `parent:` and `ancestor:`: a folder's full path.
    fn folder(&mut self, f: Function) -> R<Leaf> {
        let from = self.p;
        let chars = self.chars("", Category::Path)?;
        let at = (from, self.p);
        self.token(TokenKind::Folder, at);
        let mut p = String::new();
        for c in &chars {
            match c.c {
                '\\' | '/' if !c.literal => p.push('/'),
                c => p.extend(c.to_lowercase()),
            }
        }
        if p.is_empty() {
            let unfinished = Some(Category::Path);
            return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), unfinished));
        }
        let wild = chars.iter().any(|c| "*?".contains(c.c) && !c.literal);
        if !spell::is_full_path(&p) || wild {
            let unfinished = (p.len() < 3).then_some(Category::Path);
            return Err(self.fail(FilterErrorCode::NeedFullPath, at, Vec::new(), unfinished));
        }
        self.count_text(at)?;
        let p = p.trim_end_matches('/').to_owned();
        if f == Function::Parent {
            return Ok(Leaf::Any(Expr::Parent(p)));
        }
        Ok(Leaf::Any(Expr::in_folder(Expr::Text(Text {
            kind: TextKind::Glob,
            pattern: folder_pattern(&p),
            path: true,
            case: false,
            own: true,
        }))))
    }

    // ------------------------------------------------------------- numbers

    /// `<`, `<=`, `>`, `>=`, `=`, `==`, `!`, `!=` before a value.
    fn operator(&mut self) -> &'static str {
        let two = [">=", "<=", "==", "!="];
        let here: String = self.t[self.p..].iter().take(2).collect();
        for op in two {
            if here == op {
                self.p += 2;
                return if op == "==" { "=" } else { op };
            }
        }
        for op in [">", "<", "=", "!"] {
            if here.starts_with(op) {
                self.p += 1;
                return op;
            }
        }
        ""
    }

    fn numbers(&mut self, field: NumField) -> R<Leaf> {
        let size = matches!(field, NumField::Size | NumField::Disk);
        let category = if size {
            Category::Size
        } else {
            Category::Number
        };
        let mut out = Vec::new();
        loop {
            let from = self.p;
            let op = self.operator();
            let value = self.p;
            let chars = self.chars(";", category)?;
            self.token(TokenKind::Compare, (from, self.p));
            let s: String = chars.iter().map(|c| c.c.to_ascii_lowercase()).collect();
            let at = (value, self.p);
            if size {
                self.offer_sizes(&s, at);
            }
            if s.is_empty() || s == ".." {
                let at = (from, self.p);
                return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), Some(category)));
            }
            out.push(self.number(field, category, op, &s, at)?);
            if self.peek() != Some(';') {
                break;
            }
            self.p += 1;
        }
        let e = Expr::or(out);
        Ok(match field {
            NumField::Children | NumField::ChildFiles | NumField::ChildFolders => Leaf::Folder(e),
            _ => Leaf::Any(e),
        })
    }

    fn offer_sizes(&mut self, s: &str, at: At) {
        // a unit after the digits, or a word
        let n = s.rfind("..").map_or(0, |i| i + 2);
        let digits = s[n..]
            .bytes()
            .take_while(|b| b.is_ascii_digit() || *b == b'.')
            .count();
        let typed = &s[n + digits..];
        if !s.is_ascii() || self.cursor != Some(at.1) {
            return;
        }
        let at = (at.1 - typed.len(), at.1);
        if self.t[at.0..at.1].contains(&'"') {
            return;
        }
        if digits > 0 {
            let units = ["kb", "mb", "gb", "tb"]
                .iter()
                .filter(|u| u.starts_with(typed));
            let units = units.map(|u| (*u).to_owned()).collect();
            self.complete(CompletionContext::Unit, at, units);
        } else {
            let words = SIZE_WORDS.iter().filter(|(w, ..)| w.starts_with(typed));
            let words = words.map(|(w, ..)| (*w).to_owned()).collect();
            self.complete(CompletionContext::Size, at, words);
        }
    }

    /// One comparison or range.
    fn number(
        &mut self,
        field: NumField,
        category: Category,
        op: &str,
        s: &str,
        at: At,
    ) -> R<Expr> {
        let size = category == Category::Size;
        let num = |lo: Option<i64>, hi: Option<i64>| Expr::Num { field, lo, hi };
        let range = match s.split_once("..") {
            Some(r) => Some(r),
            // `1mb-2mb`
            None => (s.get(1..))
                .and_then(|r| r.split_once('-'))
                .map(|(_, b)| (&s[..s.len() - b.len() - 1], b)),
        };
        if s.ends_with('-') {
            return Err(self.fail(FilterErrorCode::BadNumber, at, Vec::new(), Some(category)));
        }
        if let Some((a, b)) = range {
            if !op.is_empty() && op != "!" {
                return Err(self.fail(FilterErrorCode::BadNumber, at, Vec::new(), None));
            }
            let lo = if a.is_empty() {
                None
            } else {
                Some(self.amount(a, size, category, at)?.at_least())
            };
            let hi = if b.is_empty() {
                None
            } else {
                self.amount(b, size, category, at)?.at_most()
            };
            if lo.zip(hi).is_some_and(|(lo, hi)| lo > hi) {
                return Err(self.fail(FilterErrorCode::EmptyRange, at, Vec::new(), None));
            }
            let e = num(lo, hi);
            return Ok(if op == "!" { Expr::negate(e) } else { e });
        }
        let v = self.amount(s, size, category, at)?;
        let e = match op {
            ">" => match v.above() {
                Some(lo) => num(Some(lo), None),
                None => return Err(self.fail(FilterErrorCode::EmptyRange, at, Vec::new(), None)),
            },
            ">=" => num(Some(v.at_least()), None),
            "<" if v.below() < 0 => {
                return Err(self.fail(FilterErrorCode::EmptyRange, at, Vec::new(), None));
            }
            "<" => num(None, Some(v.below())),
            "<=" => num(None, v.at_most()),
            "=" | "!=" => v.exactly(num),
            _ => v.about(num),
        };
        Ok(if op.starts_with('!') {
            Expr::negate(e)
        } else {
            e
        })
    }

    /// A number with its unit, or a size word.
    fn amount(&mut self, s: &str, size: bool, category: Category, at: At) -> R<Amount> {
        if size && let Some(&(_, lo, hi)) = SIZE_WORDS.iter().find(|(w, ..)| *w == s) {
            return Ok(Amount::Word(lo, hi));
        }
        let len = s
            .bytes()
            .take_while(|b| b.is_ascii_digit() || *b == b'.')
            .count();
        let (number, unit) = s.split_at(len);
        let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
        let digits = |x: &str| x.bytes().all(|b| b.is_ascii_digit());
        let open = Some(category);
        if whole.is_empty() || !digits(fraction) || (number.contains('.') && fraction.is_empty()) {
            let word = size && SIZE_WORDS.iter().any(|(w, ..)| w.starts_with(s));
            let unfinished = if word || number.ends_with('.') {
                open
            } else {
                None
            };
            return Err(self.fail(FilterErrorCode::BadNumber, at, Vec::new(), unfinished));
        }
        let units: Vec<String> = ["b", "kb", "mb", "gb", "tb", "pb"]
            .map(String::from)
            .to_vec();
        let factor = if unit.is_empty() {
            1
        } else if !size {
            return Err(self.fail(FilterErrorCode::BadNumber, at, Vec::new(), None));
        } else if let Some((_, f)) = SIZE_UNITS.iter().find(|(u, _)| *u == unit) {
            *f
        } else {
            let start = SIZE_UNITS.iter().any(|(u, _)| u.starts_with(unit));
            return Err(self.fail(
                FilterErrorCode::UnknownUnit,
                at,
                units,
                if start { open } else { None },
            ));
        };
        if factor == 1 && !fraction.is_empty() {
            return Err(self.fail(FilterErrorCode::BadNumber, at, Vec::new(), None));
        }
        let all = format!("{whole}{fraction}");
        let all = all.trim_start_matches('0');
        let value = if all.len() > 20 || fraction.len() > 18 {
            None
        } else {
            let scale = 10i128.pow(fraction.len() as u32);
            let digits: i128 = if all.is_empty() {
                0
            } else {
                all.parse().unwrap_or(0)
            };
            let amount = Amount::Number {
                value: digits * i128::from(factor),
                step: i128::from(factor),
                scale,
            };
            (digits * i128::from(factor) <= i128::from(MAX_BYTES) * scale).then_some(amount)
        };
        value.ok_or_else(|| self.fail(FilterErrorCode::OutOfRange, at, Vec::new(), None))
    }

    // ------------------------------------------------------------- dates

    fn dates(&mut self, field: AgeField) -> R<Leaf> {
        let start = self.p;
        let mut out = Vec::new();
        loop {
            let from = self.p;
            let op = self.operator();
            let value = self.p;
            let chars = self.chars(";", Category::Age)?;
            self.token(TokenKind::Compare, (from, self.p));
            let s: String = chars.iter().map(|c| c.c).collect();
            let at = (value, self.p);
            self.offer_dates(&s, at);
            if s.is_empty() || s == ".." {
                let at = (from, self.p);
                let unfinished = Some(Category::Age);
                return Err(self.fail(FilterErrorCode::Incomplete, at, Vec::new(), unfinished));
            }
            out.push(self.date(field, op, &s, at)?);
            if self.peek() != Some(';') {
                break;
            }
            self.p += 1;
        }
        if self.vocab.vocab().unsupported_ages.contains(&field) {
            let (at, cond) = ((start, self.p), (self.term, self.p));
            let what = vec![field.as_str().to_owned()];
            self.report(
                Severity::Warning,
                FilterErrorCode::Unsupported,
                at,
                cond,
                what,
            );
        }
        Ok(Leaf::Any(Expr::or(out)))
    }

    fn offer_dates(&mut self, s: &str, at: At) {
        if self.cursor != Some(at.1) || at.1 - at.0 != s.chars().count() {
            return;
        }
        let from = s.rfind("..").map_or(0, |i| i + 2);
        let typed = &s[from..];
        if typed.starts_with(|c: char| c.is_ascii_digit()) {
            return;
        }
        let at = (at.1 - typed.chars().count(), at.1);
        let typed = typed.to_lowercase();
        let list = dates::OFFERED
            .iter()
            .filter(|w| w.starts_with(&typed))
            .map(|w| (*w).to_owned())
            .collect();
        self.complete(CompletionContext::Date, at, list);
    }

    fn date(&mut self, field: AgeField, op: &str, s: &str, at: At) -> R<Expr> {
        let time = |side, at: Option<_>| match at {
            Some(at) => Expr::Time { field, side, at },
            None => Expr::negate(Expr::NoTime(field)),
        };
        let between = |span: Span| match (span.from, span.before) {
            (None, None) => time(Side::From, None),
            (from, before) => Expr::and(
                from.map(|m| time(Side::From, Some(m)))
                    .into_iter()
                    .chain(before.map(|m| time(Side::Before, Some(m)))),
            ),
        };
        let not = |e: Expr| {
            if op.starts_with('!') {
                Expr::negate(e)
            } else {
                e
            }
        };
        if s.eq_ignore_ascii_case("unknown") {
            if !matches!(op, "" | "=" | "!" | "!=") {
                return Err(self.fail(FilterErrorCode::BadDate, at, Vec::new(), None));
            }
            return Ok(not(Expr::NoTime(field)));
        }
        // two years with a hyphen: no other date looks like that
        let years = s.len() == 9
            && s.is_ascii()
            && s.as_bytes()[4] == b'-'
            && s.bytes().filter(u8::is_ascii_digit).count() == 8;
        let range = if years {
            Some((&s[..4], &s[5..]))
        } else {
            s.split_once("..")
        };
        if let Some((a, b)) = range {
            if !op.is_empty() && op != "!" {
                return Err(self.fail(FilterErrorCode::BadDate, at, Vec::new(), None));
            }
            let from = if a.is_empty() {
                None
            } else {
                self.span(a, at)?.from
            };
            let before = if b.is_empty() {
                None
            } else {
                self.span(b, at)?.before
            };
            let span = Span { from, before };
            if self.never(span) {
                return Err(self.fail(FilterErrorCode::EmptyRange, at, Vec::new(), None));
            }
            return Ok(not(between(span)));
        }
        let v = self.span(s, at)?;
        let e = match op {
            ">" | "<" => {
                let m = if op == ">" { v.before } else { v.from };
                let side = if op == ">" { Side::From } else { Side::Before };
                if m.is_none() {
                    // after what lasts until now, before what has no beginning
                    return Err(self.fail(FilterErrorCode::EmptyRange, at, Vec::new(), None));
                }
                time(side, m)
            }
            ">=" => time(Side::From, v.from),
            "<=" => time(Side::Before, v.before),
            _ => between(v),
        };
        Ok(not(e))
    }

    fn never(&self, span: Span) -> bool {
        let (Some(a), Some(b)) = (span.from, span.before) else {
            return false;
        };
        dates::compare(a, b).is_some_and(|o| o != std::cmp::Ordering::Less)
    }

    fn span(&mut self, s: &str, at: At) -> R<Span> {
        dates::parse(s).map_err(|e| match e {
            BadDate::No(more) => {
                let unfinished = more.then_some(Category::Age);
                self.fail(FilterErrorCode::BadDate, at, Vec::new(), unfinished)
            }
            BadDate::Ambiguous(list) => self.fail(FilterErrorCode::AmbiguousDate, at, list, None),
            BadDate::Relative(use_) => self.fail(FilterErrorCode::BadDate, at, vec![use_], None),
        })
    }

    // ------------------------------------------------------------- meaning

    /// What a parsed expression means in a list about `scope`.
    fn group(&mut self, a: &Ast, scope: Scope) -> Expr {
        match a {
            Ast::List(l) => self.meaning(l, scope),
            a => self.meaning(std::slice::from_ref(a), scope),
        }
    }

    /// The conditions of one list. A `file:` or `folder:` in it, or a condition only folders can
    /// meet, is about all of them; a group in brackets is a list of its own.
    fn meaning(&mut self, l: &[Ast], scope: Scope) -> Expr {
        let mut marks: Vec<(Mark, At)> = Vec::new();
        for a in l {
            collect_marks(a, &mut marks);
        }
        let inner = marks.first().map_or(scope, |(m, _)| Scope::Of(*m));
        let clash = marks.iter().find(|(m, _)| {
            Scope::Of(*m) != inner || (scope == Scope::Of(Mark::Folder) && *m == Mark::File)
        });
        if let Some(&(_, at)) = clash {
            self.report(
                Severity::Error,
                FilterErrorCode::BadCombination,
                at,
                at,
                Vec::new(),
            );
            return Expr::None;
        }
        // a group about files stays about files; one about folders does too
        let inner = if scope == Scope::Of(Mark::Folder) {
            scope
        } else {
            inner
        };
        let all: Vec<Expr> = l
            .iter()
            .filter(|a| !matches!(a, Ast::Missing))
            .map(|a| self.member(a, inner))
            .collect();
        let e = Expr::and(all);
        if inner == Scope::Of(Mark::Folder) && scope != inner {
            Expr::in_folder(e)
        } else {
            e
        }
    }

    fn member(&mut self, a: &Ast, scope: Scope) -> Expr {
        match a {
            Ast::Missing | Ast::Mark(_, _, None) => Expr::All,
            Ast::Mark(_, _, Some(a)) => self.member(a, scope),
            Ast::Group(a) => self.group(a, scope),
            Ast::List(l) => self.meaning(l, scope),
            Ast::Or(l) => {
                let any: Vec<Expr> = l.iter().map(|a| self.group(a, scope)).collect();
                Expr::or(any)
            }
            Ast::Not(a) => {
                let e = self.group(a, scope);
                Expr::negate(e)
            }
            Ast::Leaf(leaf, at) => match leaf {
                Leaf::Any(e) | Leaf::Folder(e) => e.clone(),
                Leaf::Text(t) if matches!(t.kind, TextKind::Glob) && t.pattern == "*" => Expr::All,
                Leaf::Text(t) if t.path && t.kind == TextKind::Glob && t.pattern == "**" => {
                    Expr::All
                }
                Leaf::Text(t) => Expr::Text(Text {
                    own: scope != Scope::Plain,
                    ..t.clone()
                }),
                Leaf::File(e) => {
                    if scope == Scope::Of(Mark::Folder) {
                        let code = FilterErrorCode::BadCombination;
                        self.report(Severity::Error, code, *at, *at, Vec::new());
                    }
                    e.clone()
                }
            },
        }
    }
}

const BARE_ENTITY_NAMES: [&str; BARE_ENTITIES] = ["quot", "apos", "amp", "lt", "gt"];

impl Mods {
    fn any(&self) -> bool {
        self.case
            || self.path
            || self.whole
            || self.start
            || self.end
            || self.word
            || self.literal
            || self.regex
            || self.function.is_some()
    }
}

/// What the members of a list say it is about; groups and alternatives keep that to themselves.
fn collect_marks(a: &Ast, out: &mut Vec<(Mark, At)>) {
    match a {
        Ast::Mark(m, at, inner) => {
            out.push((*m, *at));
            if let Some(a) = inner {
                collect_marks(a, out);
            }
        }
        Ast::Leaf(Leaf::Folder(_), at) => out.push((Mark::Folder, *at)),
        _ => {}
    }
}

/// A number as written: `value / scale`, the last digit worth `step / scale`.
#[derive(Clone, Copy, Debug)]
enum Amount {
    Number {
        value: i128,
        step: i128,
        scale: i128,
    },
    Word(i64, Option<i64>),
}

impl Amount {
    /// The least integer not below it.
    fn at_least(self) -> i64 {
        match self {
            Amount::Number { value, scale, .. } => ((value + scale - 1) / scale) as i64,
            Amount::Word(lo, _) => lo,
        }
    }

    /// The greatest integer not above it.
    fn at_most(self) -> Option<i64> {
        match self {
            Amount::Number { value, scale, .. } => Some((value / scale) as i64),
            Amount::Word(_, hi) => hi,
        }
    }

    fn above(self) -> Option<i64> {
        self.at_most().map(|v| v + 1)
    }

    fn below(self) -> i64 {
        self.at_least() - 1
    }

    fn exactly(self, num: impl Fn(Option<i64>, Option<i64>) -> Expr) -> Expr {
        match self {
            Amount::Number { value, scale, .. } if value % scale != 0 => Expr::None,
            a => num(Some(a.at_least()), a.at_most()),
        }
    }

    /// From the number as written up to one more in its last digit.
    fn about(self, num: impl Fn(Option<i64>, Option<i64>) -> Expr) -> Expr {
        match self {
            Amount::Number { value, step, scale } => {
                let next = Amount::Number {
                    value: value + step,
                    step,
                    scale,
                };
                // nothing is larger than the largest number that can be written
                let hi = Some(next.below()).filter(|&hi| hi <= MAX_BYTES);
                num(Some(self.at_least()), hi)
            }
            Amount::Word(lo, hi) => num(Some(lo), hi),
        }
    }
}

/// Lower case, character by character as globs are.
fn lower(s: &str) -> String {
    s.chars().flat_map(char::to_lowercase).collect()
}

/// One order for a run of wildcards: `?` first, then one star (`**` in a path when more than one).
fn tidy(p: String, path: bool) -> String {
    let mut out = String::with_capacity(p.len());
    let mut chars = p.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                out.push(c);
                out.extend(chars.next());
            }
            '*' | '?' => {
                let (mut stars, mut ones) = (usize::from(c == '*'), usize::from(c == '?'));
                while let Some(&n) = chars.peek().filter(|n| matches!(n, '*' | '?')) {
                    stars += usize::from(n == '*');
                    ones += usize::from(n == '?');
                    chars.next();
                }
                out.extend(std::iter::repeat_n('?', ones));
                out.push_str(match stars {
                    0 => "",
                    2.. if path => "**",
                    _ => "*",
                });
            }
            c => out.push(c),
        }
    }
    out
}

/// A class name as it is typed: in quotes when it holds a space or an operator.
fn quoted(s: &str) -> String {
    if s.chars().any(|c| is_space(c) || "|<>!;\"".contains(c)) {
        format!("\"{s}\"")
    } else {
        s.to_owned()
    }
}

/// Where a regular expression goes wrong, in characters.
fn check_regex(p: &str, any_case: bool) -> Result<(), (usize, usize)> {
    let chars = |byte: usize| p[..byte.min(p.len())].chars().count();
    let span = |s: &regex_syntax::ast::Span| (chars(s.start.offset), chars(s.end.offset));
    let parsed = regex_syntax::ParserBuilder::new()
        .case_insensitive(any_case)
        .utf8(false)
        .build()
        .parse(p);
    if let Err(e) = parsed {
        return Err(match e {
            regex_syntax::Error::Parse(e) => span(e.span()),
            regex_syntax::Error::Translate(e) => span(e.span()),
            _ => (0, p.chars().count()),
        });
    }
    regex::bytes::RegexBuilder::new(p)
        .case_insensitive(any_case)
        .size_limit(REGEX_SIZE_LIMIT)
        .build()
        .map(|_| ())
        .map_err(|_| (0, p.chars().count()))
}
