//! Interface languages (M7.5): Simplified Chinese (the source text) and English.
//!
//! The Chinese text in the code is the message id, gettext style: [`t`]`("开始扫描")` returns it as
//! is in Chinese and looks it up in the English catalog otherwise. The catalog is the JSON files
//! under `crates/sk-core/locales/en/` (one per area, merged; embedded in the binary):
//! `{"中文原文": "English"}`. Placeholders are `{name}` fields (with an optional Python-style format
//! spec, `{n:.1f}`, `{code:#x}`) and stay the same in both languages: `tr!("已导出 {n} 项", n = 3)`.
//!
//! Translate when the text is *shown*, never at start-up: the language can change while the backend
//! runs (setting 「界面语言」).
//!
//! The language: setting `general.language` = `system` | `zh-CN` | `en`; `system` resolves with
//! [`system_language`] — `SPACEKNIFE_LANGUAGE` (tests, forced), then `SPACEKNIFE_SYSTEM_LOCALE` (the
//! environment a launcher gave the process), then the OS locale the launcher read and passed as
//! an argument ([`set_system_locale`]), then the platform: Windows `GetUserDefaultUILanguage`,
//! macOS `AppleLanguages`, then `LANGUAGE` / `LC_ALL` / `LC_MESSAGES` / `LANG`. Any Chinese locale
//! gives Simplified Chinese, everything else English. Nothing here changes the environment.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU8, Ordering};

use parking_lot::Mutex;
pub use sk_protocol::settings::Language;

pub const SOURCE: Language = Language::ZhCn;
pub const LANGUAGES: [Language; 2] = [Language::ZhCn, Language::En];

/// The English catalog files, embedded (merged in this order: later files win).
const EN_FILES: &[(&str, &str)] = &[
    ("cli.json", include_str!("../locales/en/cli.json")),
    (
        "composition.json",
        include_str!("../locales/en/composition.json"),
    ),
    ("core.json", include_str!("../locales/en/core.json")),
    ("known.json", include_str!("../locales/en/known.json")),
    ("plugins.json", include_str!("../locales/en/plugins.json")),
    ("settings.json", include_str!("../locales/en/settings.json")),
    ("update.json", include_str!("../locales/en/update.json")),
];

static LANGUAGE: AtomicU8 = AtomicU8::new(0); // 0 zh-CN, 1 en
static SYSTEM: Mutex<Option<Language>> = Mutex::new(None);
static LAUNCHER_LOCALE: Mutex<Option<String>> = Mutex::new(None);
static MISSING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

fn lang_code(l: Language) -> u8 {
    match l {
        Language::ZhCn => 0,
        Language::En => 1,
    }
}

/// A locale tag (`zh_CN.UTF-8`, `zh-Hans`, `en-US`, `C`) -> a supported language.
pub fn normalize(tag: Option<&str>) -> Option<Language> {
    let tag = tag?;
    let t = tag.trim().replace('_', "-");
    let t = t.split('.').next().unwrap_or("");
    let t = t.split('@').next().unwrap_or("").to_lowercase();
    if t.is_empty() || t == "c" || t == "posix" {
        return None;
    }
    Some(if t.starts_with("zh") {
        Language::ZhCn
    } else {
        Language::En
    })
}

#[cfg(windows)]
fn windows_ui_language() -> Option<Language> {
    // SAFETY: no arguments, no failure mode.
    let langid = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    Some(if (langid & 0x3FF) == 0x04 {
        Language::ZhCn
    } else {
        Language::En
    }) // LANG_CHINESE
}

#[cfg(not(windows))]
fn windows_ui_language() -> Option<Language> {
    None
}

#[cfg(target_os = "macos")]
fn mac_language() -> Option<Language> {
    let out = std::process::Command::new("defaults")
        .args(["read", "-g", "AppleLanguages"])
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).replace(['(', ')', ','], " ");
    text.split_whitespace()
        .find_map(|tok| normalize(Some(tok.trim_matches('"'))))
}

#[cfg(not(target_os = "macos"))]
fn mac_language() -> Option<Language> {
    None
}

fn env_language(var: &str) -> Option<Language> {
    normalize(std::env::var(var).ok().as_deref())
}

/// The operating system's interface language, reduced to a supported one (cached; see
/// [`clear_system_language_cache`]).
pub fn system_language() -> Language {
    if let Some(l) = *SYSTEM.lock() {
        return l;
    }
    let l = detect_system_language();
    *SYSTEM.lock() = Some(l);
    l
}

/// Forget the cached [`system_language`] (tests, or after the launcher changed the environment).
pub fn clear_system_language_cache() {
    *SYSTEM.lock() = None;
}

/// The OS locale as the launcher read it (`ServeOptions::system_locale`, the helper's
/// `--system-locale`); None or empty forgets it. [`system_language`] uses it after the
/// `SPACEKNIFE_LANGUAGE` / `SPACEKNIFE_SYSTEM_LOCALE` variables: it is passed as a value, never put
/// into the environment of a process whose other threads (a GUI toolkit's) may read it.
pub fn set_system_locale(locale: Option<&str>) {
    *LAUNCHER_LOCALE.lock() = locale.filter(|l| !l.is_empty()).map(str::to_owned);
    clear_system_language_cache();
}

/// What [`set_system_locale`] was given (to pass it on to a helper process).
pub fn system_locale() -> Option<String> {
    LAUNCHER_LOCALE.lock().clone()
}

fn detect_system_language() -> Language {
    for var in ["SPACEKNIFE_LANGUAGE", "SPACEKNIFE_SYSTEM_LOCALE"] {
        if let Some(l) = env_language(var) {
            return l;
        }
    }
    if let Some(l) = normalize(LAUNCHER_LOCALE.lock().as_deref()) {
        return l;
    }
    if let Some(l) = windows_ui_language().or_else(mac_language) {
        return l;
    }
    for var in ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(value) = std::env::var(var)
            && !value.is_empty()
            && let Some(l) = normalize(value.split(':').next())
        {
            return l;
        }
    }
    Language::En
}

/// The value of `general.language` -> the language to use.
pub fn resolve(setting: Option<&str>) -> Language {
    if std::env::var("SPACEKNIFE_LANGUAGE").is_ok_and(|v| !v.is_empty()) {
        return system_language(); // forced (tests, diagnostics)
    }
    match setting {
        Some(s) if !s.is_empty() && s != "system" => normalize(Some(s)).unwrap_or(Language::En),
        _ => system_language(),
    }
}

/// The current interface language.
pub fn language() -> Language {
    #[cfg(test)]
    if let Some(l) = SPOKEN.get() {
        return l;
    }
    if LANGUAGE.load(Ordering::Relaxed) == 1 {
        Language::En
    } else {
        Language::ZhCn
    }
}

pub fn set_language(lang: Language) {
    LANGUAGE.store(lang_code(lang), Ordering::Relaxed);
}

static EN_CATALOG: LazyLock<HashMap<&'static str, &'static str>> = LazyLock::new(|| {
    let mut out = HashMap::new();
    for (name, text) in EN_FILES {
        // parsed once and kept for the life of the process (about 100 KB)
        match serde_json::from_str::<HashMap<String, String>>(text) {
            Ok(map) => {
                for (k, v) in map {
                    if !v.is_empty() {
                        out.insert(
                            &*Box::leak(k.into_boxed_str()),
                            &*Box::leak(v.into_boxed_str()),
                        );
                    }
                }
            }
            Err(e) => tracing::warn!("translation catalog {name} is unreadable: {e}"),
        }
    }
    out
});

static EMPTY: LazyLock<HashMap<&'static str, &'static str>> = LazyLock::new(HashMap::new);

/// All entries of a language (the source language has none).
pub fn catalog(lang: Language) -> &'static HashMap<&'static str, &'static str> {
    match lang {
        Language::En => &EN_CATALOG,
        Language::ZhCn => &EMPTY,
    }
}

/// `text` in the current language (the Chinese source text when there is no translation).
pub fn t(text: &str) -> &str {
    t_in(language(), text)
}

/// `text` in `lang`.
pub fn t_in(lang: Language, text: &str) -> &str {
    if lang == SOURCE {
        return text;
    }
    match catalog(lang).get(text) {
        Some(found) => found,
        None => {
            let mut missing = MISSING.lock();
            if !missing.contains(text) {
                missing.insert(text.to_owned());
                drop(missing);
                tracing::debug!("no {} translation for {:?}", lang.as_str(), text);
            }
            text
        }
    }
}

/// A language tag as [`pick`] looks for it: `en-us`, `zh-hans`.
pub fn tag(lang: &str) -> String {
    lang.trim().replace('_', "-").to_lowercase()
}

/// Which of an author's translations (of a plugin, a rule; by [`tag`]) is for `lang`: that very
/// tag, the bare language, else another one of the same language; of several always the same one
/// (the usual forms first, then by the alphabet). None: `own`, the text as the author wrote it,
/// whose language nobody says. Traditional characters are not put in place of one that is in
/// Chinese already.
pub fn pick<'a, V>(all: &'a BTreeMap<String, V>, lang: &str, own: &str) -> Option<&'a V> {
    /// The usual forms of the two interface languages.
    const FIRST: [&str; 4] = ["zh-hans", "zh-sg", "en-us", "en-gb"];
    let lang = tag(lang);
    let bare = lang.split('-').next().unwrap_or("");
    if let Some(v) = all.get(&lang).or_else(|| all.get(bare)) {
        return Some(v);
    }
    let rank = |t: &str| {
        let mut first = FIRST.iter();
        let is = |f: &&str| {
            t.strip_prefix(*f)
                .is_some_and(|r| r.is_empty() || r.starts_with('-'))
        };
        first.position(is).unwrap_or(FIRST.len())
    };
    let same = all
        .iter()
        .filter(|(t, _)| t.split('-').next() == Some(bare));
    let (t, v) = same.min_by_key(|(t, _)| (rank(t), *t))?;
    let traditional = bare == "zh" && rank(t) == FIRST.len();
    (!traditional || !in_chinese(own)).then_some(v)
}

/// Han characters, and none of the letters that Japanese and Korean have beside them.
fn in_chinese(text: &str) -> bool {
    let has = |of: fn(char) -> bool| text.chars().any(of);
    has(|c| matches!(c, '\u{3400}'..='\u{9fff}'))
        && !has(|c| matches!(c, '\u{3041}'..='\u{30ff}' | '\u{ac00}'..='\u{d7a3}'))
}

/// A value for a `{name}` placeholder.
#[derive(Clone, Debug, PartialEq)]
pub enum Arg {
    Int(i128),
    Float(f64),
    Str(String),
}

macro_rules! arg_int {
    ($($t:ty),*) => {$(impl From<$t> for Arg { fn from(v: $t) -> Self { Arg::Int(v as i128) } })*};
}
arg_int!(i8, i16, i32, i64, i128, u8, u16, u32, u64, usize, isize);

impl From<f64> for Arg {
    fn from(v: f64) -> Self {
        Arg::Float(v)
    }
}
impl From<f32> for Arg {
    fn from(v: f32) -> Self {
        Arg::Float(v as f64)
    }
}
impl From<&str> for Arg {
    fn from(v: &str) -> Self {
        Arg::Str(v.to_owned())
    }
}
impl From<String> for Arg {
    fn from(v: String) -> Self {
        Arg::Str(v)
    }
}
impl From<&String> for Arg {
    fn from(v: &String) -> Self {
        Arg::Str(v.clone())
    }
}
impl From<std::borrow::Cow<'_, str>> for Arg {
    fn from(v: std::borrow::Cow<'_, str>) -> Self {
        Arg::Str(v.into_owned())
    }
}
impl From<&std::path::Path> for Arg {
    fn from(v: &std::path::Path) -> Self {
        Arg::Str(v.display().to_string())
    }
}
impl From<&std::path::PathBuf> for Arg {
    fn from(v: &std::path::PathBuf) -> Self {
        Arg::Str(v.display().to_string())
    }
}

fn group_thousands(digits: &str) -> String {
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    let n = digits.len();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (n - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// Format one value with a Python format spec subset: `[0][width][,][.prec][d|x|X|f|s]`, `#x`.
fn format_arg(arg: &Arg, spec: &str) -> String {
    if spec.is_empty() {
        return match arg {
            Arg::Int(i) => i.to_string(),
            Arg::Float(f) => python_float(*f),
            Arg::Str(s) => s.clone(),
        };
    }
    let mut rest = spec;
    let alt = rest.starts_with('#');
    if alt {
        rest = &rest[1..];
    }
    let zero = rest.starts_with('0');
    let wend = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let width: usize = rest[..wend].parse().unwrap_or(0);
    rest = &rest[wend..];
    let comma = rest.starts_with(',');
    if comma {
        rest = &rest[1..];
    }
    let mut prec = None;
    if let Some(r) = rest.strip_prefix('.') {
        let pend = r.find(|c: char| !c.is_ascii_digit()).unwrap_or(r.len());
        prec = r[..pend].parse::<usize>().ok();
        rest = &r[pend..];
    }
    let body = match (arg, rest) {
        (Arg::Int(i), "x") => format!("{}{:x}", if alt { "0x" } else { "" }, i),
        (Arg::Int(i), "X") => format!("{}{:X}", if alt { "0X" } else { "" }, i),
        (Arg::Int(i), _) if prec.is_none() && rest != "f" => {
            let s = i.unsigned_abs().to_string();
            let s = if comma { group_thousands(&s) } else { s };
            if *i < 0 { format!("-{s}") } else { s }
        }
        (Arg::Int(i), _) => format_float(*i as f64, prec.unwrap_or(6), comma),
        (Arg::Float(f), _) => format_float(*f, prec.unwrap_or(6), comma),
        (Arg::Str(s), _) => match prec {
            Some(p) => s.chars().take(p).collect(),
            None => s.clone(),
        },
    };
    let len = body.chars().count();
    if len >= width {
        return body;
    }
    let pad = width - len;
    match arg {
        Arg::Str(_) => format!("{body}{}", " ".repeat(pad)),
        _ if zero => {
            let (sign, digits) = body
                .strip_prefix('-')
                .map_or(("", body.as_str()), |d| ("-", d));
            format!("{sign}{}{digits}", "0".repeat(pad))
        }
        _ => format!("{}{body}", " ".repeat(pad)),
    }
}

fn format_float(f: f64, prec: usize, comma: bool) -> String {
    let s = format!("{:.*}", prec, f.abs());
    let s = if comma {
        let (int, frac) = s
            .split_once('.')
            .map_or((s.as_str(), None), |(a, b)| (a, Some(b)));
        let g = group_thousands(int);
        frac.map_or(g.clone(), |fr| format!("{g}.{fr}"))
    } else {
        s
    };
    if f.is_sign_negative() && f != 0.0 {
        format!("-{s}")
    } else {
        s
    }
}

/// `str(float)` as Python writes it (`1.0`, `2.5`).
fn python_float(f: f64) -> String {
    if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e16 {
        format!("{f:.1}")
    } else {
        f.to_string()
    }
}

/// `str.format(**fields)` for `{name}` / `{name:spec}` placeholders (`{}`: the next field in order); `{{` and `}}` are braces. An
/// unknown field is left as it is.
///
/// `{name|one|more}` is the first text when the field is 1 (or reads "1"), else the second, `#` in
/// them standing for the field: English entries say `{n|# item|# items}`, Chinese has one form.
pub fn format(template: &str, fields: &[(&str, Arg)]) -> String {
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;
    let mut auto = 0;
    while let Some(pos) = rest.find(['{', '}']) {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        if tail.starts_with("{{") || tail.starts_with("}}") {
            out.push_str(&tail[..1]);
            rest = &tail[2..];
            continue;
        }
        if let Some(after) = tail.strip_prefix('}') {
            out.push('}');
            rest = after;
            continue;
        }
        let Some(end) = tail.find('}') else {
            out.push_str(tail);
            return out;
        };
        let inner = &tail[1..end];
        if let Some((name, forms)) = inner.split_once('|') {
            let field = fields.iter().find(|(k, _)| *k == name);
            match (field, forms.split_once('|')) {
                (Some((_, v)), Some((one, more))) => {
                    let value = format_arg(v, "");
                    let form = if value == "1" { one } else { more };
                    out.push_str(&form.replace('#', &value));
                }
                _ => out.push_str(&tail[..=end]),
            }
            rest = &tail[end + 1..];
            continue;
        }
        let (name, spec) = inner.split_once(':').unwrap_or((inner, ""));
        let found = if name.is_empty() {
            auto += 1;
            fields.get(auto - 1)
        } else {
            fields.iter().find(|(k, _)| *k == name)
        };
        match found {
            Some((_, v)) => {
                let _ = write!(out, "{}", format_arg(v, spec));
            }
            None => out.push_str(&tail[..=end]),
        }
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

/// `format(t(text), fields)` (no fields: just the translation).
pub fn tr_with(text: &str, fields: &[(&str, Arg)]) -> String {
    let out = t(text);
    if fields.is_empty() {
        out.to_owned()
    } else {
        format(out, fields)
    }
}

/// `tr!("已导出 {n} 项", n = 3)`: the text in the current language with its fields filled in.
#[macro_export]
macro_rules! tr {
    ($text:expr $(,)?) => { $crate::i18n::t($text).to_owned() };
    ($text:expr, $($k:ident = $v:expr),+ $(,)?) => {
        $crate::i18n::tr_with($text, &[$((stringify!($k), $crate::i18n::Arg::from($v))),+])
    };
}

/// For the tests that switch the process-wide language, and for those beside them in the same
/// binary that go by it. This crate's unit tests never switch it: they have [`speaking`].
#[doc(hidden)]
pub static TEST_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
thread_local! {
    static SPOKEN: std::cell::Cell<Option<Language>> = const { std::cell::Cell::new(None) };
}

/// Another language for a unit test, on its own thread and while it holds this: the tests that
/// run at the same time go on in theirs.
#[cfg(test)]
#[must_use]
pub(crate) fn speaking(lang: Language) -> impl Drop {
    struct Before(Option<Language>);
    impl Drop for Before {
        fn drop(&mut self) {
            SPOKEN.set(self.0);
        }
    }
    Before(SPOKEN.replace(Some(lang)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_tags() {
        for (tag, want) in [
            (Some("zh_CN.UTF-8"), Some(Language::ZhCn)),
            (Some("zh-Hans-CN"), Some(Language::ZhCn)),
            (Some("zh-TW"), Some(Language::ZhCn)),
            (Some("en_US.UTF-8"), Some(Language::En)),
            (Some("de-DE"), Some(Language::En)),
            (Some("C"), None),
            (Some("POSIX"), None),
            (Some(""), None),
            (None, None),
        ] {
            assert_eq!(normalize(tag), want, "{tag:?}");
        }
    }

    #[test]
    fn formatting() {
        assert_eq!(format("没有这个词{n}", &[("n", 3.into())]), "没有这个词3");
        assert_eq!(
            format(
                "{a:.1f} {b:,} {c:#x} {d:02x} {{x}} {e}",
                &[
                    ("a", 2.25f64.into()),
                    ("b", 1234567.into()),
                    ("c", 255.into()),
                    ("d", 5.into()),
                ]
            ),
            "2.2 1,234,567 0xff 05 {x} {e}"
        );
        assert_eq!(format("{f}", &[("f", 1.0f64.into())]), "1.0");
    }

    #[test]
    fn one_or_more() {
        let text = |files: Arg, dirs: Arg| {
            format(
                "{files|# file|# files} in {dirs|a folder|# folders}, {{{x|a|b}}} {files|a}",
                &[("files", files), ("dirs", dirs)],
            )
        };
        // numbers and numbers already written out; what cannot be filled in stays as it is
        assert_eq!(
            text(1.into(), "1".into()),
            "1 file in a folder, {{x|a|b}} {files|a}"
        );
        assert_eq!(
            text("1,001".into(), 0.into()),
            "1,001 files in 0 folders, {{x|a|b}} {files|a}"
        );
    }

    #[test]
    fn translation_helpers() {
        assert_eq!(t("未知空间"), "未知空间");
        let english = speaking(Language::En);
        assert!(
            !catalog(Language::En).is_empty(),
            "the English catalog is empty"
        );
        if let Some(english) = catalog(Language::En).get("未知空间") {
            assert_eq!(t("未知空间"), *english);
        }
        assert_eq!(t("没有这个词{n}"), "没有这个词{n}"); // no translation: the source text
        assert_eq!(tr!("没有这个词{n}", n = 3), "没有这个词3");
        assert_eq!(tr!("{count} 个快照", count = 1), "1 snapshot");
        assert_eq!(tr!("{count} 个快照", count = 0), "0 snapshots");
        assert_eq!(tr!("{count} 个快照", count = "1,204"), "1,204 snapshots");
        drop(english);
        assert_eq!(tr!("{count} 个快照", count = 1), "1 个快照");
    }

    /// An author writes any tag there is: which one is for each of the two languages.
    #[test]
    fn the_translation_for_a_language() {
        let chosen = |lang: &str, own: &str, tags: &[&str]| {
            let all = tags.iter().map(|t| (tag(t), (*t).to_owned())).collect();
            pick(&all, lang, own).cloned().unwrap_or_default()
        };
        for (lang, own, tags, want) in [
            // as before: that very tag, then the bare language
            ("en", "空间", &["en", "en-US"][..], "en"),
            ("zh-CN", "Space", &["zh", "zh-CN", "zh-Hans"], "zh-CN"),
            ("zh-CN", "Space", &["zh", "zh-Hans", "zh-TW"], "zh"),
            // only another one of the same language
            ("en", "空间", &["en-US"], "en-US"),
            ("en", "空间", &["en_GB", "de"], "en_GB"),
            ("zh-CN", "Space", &["zh-Hans"], "zh-Hans"),
            ("zh-CN", "Space", &["zh-TW"], "zh-TW"),
            ("zh-CN", "Speicher", &["ja", "zh-Hant-HK"], "zh-Hant-HK"),
            // of several always the same one, in whatever order they are written
            ("en", "空间", &["en-AU", "en-GB", "en-US"], "en-US"),
            ("en", "空间", &["en-GB", "en-AU"], "en-GB"),
            ("en", "空间", &["en-NZ", "en-AU"], "en-AU"),
            (
                "zh-CN",
                "Space",
                &["zh-HK", "zh-Hans-CN", "zh-SG"],
                "zh-Hans-CN",
            ),
            ("zh-CN", "Space", &["zh-Hant", "zh-SG"], "zh-SG"),
            ("zh-CN", "Space", &["zh-TW", "zh-HK"], "zh-HK"),
            // the author's own is in Chinese already: not in traditional characters instead
            ("zh-CN", "空间报告", &["zh-TW", "en"], ""),
            ("zh-CN", "空间报告", &["zh-TW", "zh-Hans"], "zh-Hans"),
            ("zh-CN", "容量の報告", &["zh-TW"], "zh-TW"),
            // one language only, or others: the author's own
            ("en", "空间", &[], ""),
            ("en", "空间", &["de", "fr-CA"], ""),
            ("en", "空间", &["eng", "enm-x"], ""),
            ("zh-CN", "Space", &["en"], ""),
        ] {
            assert_eq!(
                chosen(lang, own, tags),
                want,
                "{lang} of {tags:?} for {own}"
            );
        }
    }
}
