//! One compiled name or path condition.

use sk_protocol::filter_expr::{Text, TextKind};

use super::names::{Glob, Word};

/// A [`Text`] ready to be matched against name or path bytes.
pub enum Matcher {
    Glob(Glob),
    Word(Word),
    /// None: an expression that cannot be compiled (the parser reports those) matches nothing
    Regex(Option<regex::bytes::Regex>),
}

impl Matcher {
    pub fn new(t: &Text) -> Matcher {
        match t.kind {
            TextKind::Glob if t.path => Matcher::Glob(Glob::path(&t.pattern, t.case)),
            TextKind::Glob => Matcher::Glob(Glob::name(&t.pattern, t.case)),
            TextKind::Word => Matcher::Word(Word::new(&t.pattern, t.case)),
            TextKind::Regex => Matcher::Regex(
                regex::bytes::RegexBuilder::new(&t.pattern)
                    .case_insensitive(!t.case)
                    .size_limit(sk_protocol::filter_expr::REGEX_SIZE_LIMIT)
                    .build()
                    .ok(),
            ),
        }
    }

    /// The folder with this full path (`/` separators, no trailing one; `C:` is the drive).
    pub fn folder(path: &str) -> Matcher {
        let mut p = String::with_capacity(path.len() + 4);
        for c in path.chars() {
            if matches!(c, '*' | '?' | '\\') {
                p.push('\\');
            }
            p.push(c);
        }
        // a drive and `/` are stored with their separator
        if p.is_empty() || p.ends_with(':') {
            p.push('/');
        }
        Matcher::Glob(Glob::path(&p, false))
    }

    pub fn matches(&self, text: &[u8]) -> bool {
        match self {
            Matcher::Glob(g) => g.matches(text),
            Matcher::Word(w) => w.matches(text),
            Matcher::Regex(r) => r.as_ref().is_some_and(|r| r.is_match(text)),
        }
    }
}
