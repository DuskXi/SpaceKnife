//! What a plugin's files tell of the computer they were made on (docs/plugins.md, section 5.10).
//! Bundlers, image editors and source maps write whole paths, with the author's user name in them, and
//! whoever installs the plugin can read that. `plugin check` and `plugin pack` stop at it. Only the
//! author can tell whether it was meant: then they say so (`--allow`).

use std::collections::BTreeSet;
use std::ops::Range;
use std::path::Path;
use std::sync::LazyLock;

use base64::Engine as _;
use regex::Regex;

use super::manifest::Manifest;
use super::package::Files;

/// A path's separator, whichever way it is written: `\`, `\\` in a string, `/`, `%5C`.
const SEP: &str = r"(?:[\\/]|%5c|%2f)+";
/// Names in examples, SpaceKnife's own among them, and folders that are nobody's.
const NOBODY: &[&str] = &[
    "all", "alice", "bob", "default", "example", "lenny", "me", "name", "public", "shared",
    "someone", "user", "username", "you", "yourname",
];
/// User names that any program has as words (`Math.max`, `<mark>`, the months, "don't"), or that are nobody's.
/// Stopping at those would only teach people to allow whatever is shown. The folder of a user who is
/// called so is still found.
const WORDS: &str = "admin administrator app apr april art aug august build chase code data \
    default demo dev docker don drew evan faith frank grace grant guest guy home hope jan joy \
    jun june lane len link local mac mark max may miles node owner page pat public ray rich rob \
    root rose runner runneradmin skip system tab test ubuntu user vagrant val van ward web will \
    work";
/// A user's name in a path; in an address `%E5%BC%A0` is a character. (Not `%2F` and `%5C`.)
const NAME: &str =
    r#"(?:[^\\/:*?"'<>|\s`%$(){}\[\],;]|%(?:[013-46-9a-f][0-9a-f]|2[0-9a-e]|5[0-9abd-f]))+"#;

/// `C:\Users\somebody`: a drive makes it a path for certain. (The first group: what is before it.)
static DRIVE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!("(?i)(^|[^a-z0-9])([a-z]:{SEP}users{SEP}({NAME}))")).unwrap()
});
/// `/home/somebody/`, `/Users/somebody/`, `/mnt/c/Users/somebody/`: only as it is spelled, at the
/// start of a path and with something after it, because addresses on the web look alike.
static ROOTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"(^|[\s"'`(=,\[]|file://)((?:(?:/mnt)?/[a-z])?/(?:Users|home)/((?i:{NAME})))/"#
    ))
    .unwrap()
});
/// A source map within the file it belongs to.
static MAP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"sourceMappingURL=data:[^,\s]*;base64,([A-Za-z0-9+/=]+)").unwrap()
});

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// The home folder of whoever checks.
    Home,
    /// Their user name.
    Name,
    /// A user's folder on some computer.
    Folder,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Trace {
    pub kind: Kind,
    pub file: String,
    /// Both from 1, the column in characters; 0: it is in the file's own name.
    pub line: usize,
    pub column: usize,
    /// As it is there, but with `/`: what `--allow` takes.
    pub text: String,
}

/// Whose traces are looked for.
pub struct Who {
    home: Option<Regex>,
    names: Vec<(String, Regex)>,
}

impl Who {
    /// The user of this process.
    pub fn here() -> Who {
        let names = ["USERNAME", "USER", "LOGNAME"].map(|v| std::env::var(v).unwrap_or_default());
        Who::new(&crate::paths::home_dir(), &names)
    }

    pub fn new(home: &Path, names: &[String]) -> Who {
        let home = home.to_string_lossy();
        let path = match home.as_bytes() {
            [_, b':', ..] => &home[2..],
            _ => &home[..],
        };
        let parts: Vec<&str> = path.split(['\\', '/']).filter(|p| !p.is_empty()).collect();
        // (one part, `/root`, says nothing of anybody)
        let whole = (parts.len() > 1).then(|| {
            let parts: Vec<String> = parts.iter().map(|p| spelled(p)).collect();
            Regex::new(&format!("(?i)(?:[a-z]:)?{SEP}{}", parts.join(SEP))).ok()
        });
        let own = parts
            .last()
            .filter(|_| parts.len() > 1)
            .map(|p| p.to_string());
        let names: BTreeSet<String> = own
            .into_iter()
            .chain(names.iter().cloned())
            .map(|n| n.to_lowercase())
            // (two letters are in every program; two Chinese characters are a whole name)
            .filter(|n| n.chars().count() > if n.is_ascii() { 2 } else { 1 })
            .filter(|n| !WORDS.split_whitespace().any(|w| w == n))
            .collect();
        Who {
            home: whole.flatten(),
            names: names
                .into_iter()
                .filter_map(|n| Some((Regex::new(&format!("(?i){}", spelled(&n))).ok()?, n)))
                .map(|(r, n)| (n, r))
                .collect(),
        }
    }
}

/// A name in a regular expression; what is no ASCII letter can be written as in addresses, `%20`.
fn spelled(name: &str) -> String {
    let one = |c: char| {
        let c = c.to_string();
        if c.is_ascii() && c != " " {
            return regex::escape(&c);
        }
        let coded: String = c.bytes().map(|b| format!("%{b:02x}")).collect();
        format!("(?:{}|{coded})", regex::escape(&c))
    };
    name.chars().map(one).collect()
}

/// How texts are compared: one kind of separator, one case.
fn plain(text: &str) -> String {
    static SEPS: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!("(?i){SEP}")).unwrap());
    SEPS.replace_all(text, "/").replace("%20", " ")
}

/// Whether the two belong to one word. Chinese and the like have no spaces between theirs.
fn joined(a: Option<char>, b: Option<char>) -> bool {
    let letter = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() && c < '\u{2e80}');
    letter(a) && letter(b)
}

/// Where a name stands by itself.
fn alone(name: &Regex, text: &str) -> Vec<Range<usize>> {
    let cut = |at: usize| !joined(text[..at].chars().next_back(), text[at..].chars().next());
    let all = name.find_iter(text).map(|f| f.range());
    all.filter(|r| cut(r.start) && cut(r.end)).collect()
}

/// Everything in the files that tells of `who`, or of a user's folder, but what is in `allowed`.
pub fn traces(m: &Manifest, files: &Files, who: &Who, allowed: &[String]) -> Vec<Trace> {
    let allowed: Vec<String> = allowed
        .iter()
        .map(|a| plain(a).trim_end_matches('/').to_lowercase())
        .collect();
    let public = format!("{} {} {}", m.id, m.author, m.homepage);
    let meant = |text: &str| allowed.contains(&text.to_lowercase());
    let mut all = Vec::new();
    for (path, bytes) in files.iter() {
        for (kind, _, text) in found_in(path, who, &public) {
            if !meant(&text) {
                let (file, line, column) = (path.to_owned(), 0, 0);
                all.push(Trace {
                    kind,
                    file,
                    line,
                    column,
                    text,
                });
            }
        }
        let text = String::from_utf8_lossy(bytes);
        let mut found = found_in(&text, who, &public);
        for c in MAP.captures_iter(&text) {
            let map = base64::engine::general_purpose::STANDARD.decode(&c[1]);
            let map = map.map(|m| String::from_utf8_lossy(&m).into_owned());
            let inside = map.map(|m| found_in(&m, who, &public)).unwrap_or_default();
            found.extend(
                inside
                    .into_iter()
                    .map(|(kind, _, t)| (kind, c.get(0).unwrap().start(), t)),
            );
        }
        found.retain(|(_, _, t)| !meant(t));
        found.sort_by_key(|&(_, at, _)| at);
        let (mut line, mut start, mut seen) = (1, 0, 0);
        for (kind, at, said) in found {
            let passed = &text[seen..at];
            line += passed.matches('\n').count();
            start = passed.rfind('\n').map_or(start, |n| seen + n + 1);
            seen = at;
            all.push(Trace {
                kind,
                file: path.to_owned(),
                line,
                column: text[start..at].chars().count() + 1,
                text: said,
            });
        }
    }
    all
}

/// Where in the text, and what it is.
fn found_in(text: &str, who: &Who, public: &str) -> Vec<(Kind, usize, String)> {
    let before = |at: usize| text[..at].chars().next_back();
    let after = |at: usize| text[at..].chars().next();
    let mut found: Vec<(Kind, Range<usize>)> = Vec::new();
    // each place once, as the first of the three kinds that it is
    let mut add = |kind, new: Vec<Range<usize>>| {
        let new: Vec<_> = new
            .into_iter()
            .filter(|n| {
                !found
                    .iter()
                    .any(|(_, f)| f.start < n.end && n.start < f.end)
            })
            .map(|n| (kind, n))
            .collect();
        found.extend(new);
    };
    let homes = who.home.iter().flat_map(|r| r.find_iter(text));
    let homes = homes.filter(|f| !joined(before(f.end()), after(f.end())));
    add(Kind::Home, homes.map(|f| f.range()).collect());
    let folders = [&*DRIVE, &*ROOTED].into_iter();
    let folders = folders.flat_map(|r| r.captures_iter(text)).filter(|c| {
        let name = c[3].to_lowercase();
        name.contains(char::is_alphanumeric) && !NOBODY.contains(&name.trim_end_matches('.'))
    });
    add(
        Kind::Folder,
        folders.map(|c| c.get(2).unwrap().range()).collect(),
    );
    // (a name that the plugin is published under is no secret)
    for (_, r) in who
        .names
        .iter()
        .filter(|(_, r)| alone(r, public).is_empty())
    {
        add(Kind::Name, alone(r, text));
    }
    found
        .into_iter()
        .map(|(kind, r)| (kind, r.start, plain(&text[r])))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::Host;
    use crate::plugins::package::Collector;

    /// A plugin with this text in a file, looked at by `jdoe`.
    fn look(text: &str, allowed: &[&str]) -> Vec<Trace> {
        let toml = "manifest = 1\nid = \"me.tiny\"\nversion = \"0.1.0\"\nname = \"Tiny\"\n\n[requires]\napi = 1\nhost = \">=0.1.0\"\n\n[page]\nentry = \"index.html\"\n";
        let mut files = Collector::default();
        for (path, text) in [
            ("plugin.toml", toml),
            ("index.html", "<!doctype html>"),
            ("a.js", text),
        ] {
            files.add(path, text.into()).unwrap();
        }
        let files = files.done();
        let m = Manifest::read_for(&files, &Host::new("9.0.0")).unwrap();
        let who = Who::new(Path::new(r"C:\Users\jdoe"), &["jdoe".into()]);
        let allowed: Vec<String> = allowed.iter().map(|a| a.to_string()).collect();
        traces(&m, &files, &who, &allowed)
    }
    fn said(text: &str) -> Vec<(Kind, String)> {
        look(text, &[])
            .into_iter()
            .map(|t| (t.kind, t.text))
            .collect()
    }

    #[test]
    fn the_home_folder_however_it_is_written() {
        for (text, shown) in [
            (r"// C:/Users/jdoe/kit/vue.js", "C:/Users/jdoe"),
            (r#"f = "C:\\Users\\jdoe\\kit""#, "C:/Users/jdoe"),
            (r"C:\Users\JDOE\kit", "C:/Users/JDOE"),
            (r"file:///c:/users/jdoe/kit", "c:/users/jdoe"),
            (r"C%3A%5CUsers%5Cjdoe%5Ckit", "/Users/jdoe"),
            (r"// ../../../Users/jdoe/kit", "/Users/jdoe"),
            (r"/mnt/c/Users/jdoe", "/Users/jdoe"),
        ] {
            assert_eq!(said(text), [(Kind::Home, shown.to_owned())], "{text}");
        }
        assert_eq!(
            said(r"C:\Users\jdoes"),
            [(Kind::Folder, "C:/Users/jdoes".into())]
        );
    }

    #[test]
    fn a_name_alone_and_other_peoples_folders() {
        for (text, kind, shown) in [
            ("made by jdoe.", Kind::Name, "jdoe"),
            ("build-JDoe_7", Kind::Name, "JDoe"),
            (r"D:\Users\mary\x", Kind::Folder, "D:/Users/mary"),
            ("\"/home/mary/kit\"", Kind::Folder, "/home/mary"),
            ("// /Users/mary/kit", Kind::Folder, "/Users/mary"),
            ("'/mnt/c/Users/mary/x'", Kind::Folder, "/mnt/c/Users/mary"),
            ("file:///home/mary/x", Kind::Folder, "/home/mary"),
        ] {
            assert_eq!(said(text), [(kind, shown.to_owned())], "{text}");
        }
        for fine in [
            "jdoes and ajdoe",
            r"C:\Users\lenny\Projects, C:\Users\Public, C:\Users\<name>, C:\Users\*",
            "/home/lenny/app",
            "fetch('https://example.org/users/mary/repos')",
            "a.com/home/news/today",
            "path === '/home/settings'",
            "`/home/${name}/x`",
            "https://users/mary",
        ] {
            assert_eq!(said(fine), [], "{fine}");
        }
    }

    /// The same for somebody else, whose plugin is called `id`.
    fn look_as(home: &str, id: &str, path: &str, text: &str) -> Vec<(Kind, usize, String)> {
        let toml = format!(
            "manifest = 1\nid = \"{id}\"\nversion = \"0.1.0\"\nname = \"Tiny\"\n\n[requires]\napi = 1\nhost = \">=0.1.0\"\n\n[page]\nentry = \"index.html\"\n"
        );
        let mut files = Collector::default();
        for (path, text) in [("plugin.toml", &*toml), ("index.html", "<p>"), (path, text)] {
            files.add(path, text.into()).unwrap();
        }
        let files = files.done();
        let m = Manifest::read_for(&files, &Host::new("9.0.0")).unwrap();
        let all = traces(&m, &files, &Who::new(Path::new(home), &[]), &[]);
        all.into_iter().map(|t| (t.kind, t.line, t.text)).collect()
    }

    #[test]
    fn names_that_are_not_ascii_or_in_a_file_name() {
        for (text, kind, shown) in [
            (
                "file:///C:/Users/%E5%BC%A0%E4%BC%9F/kit",
                Kind::Home,
                "C:/Users/%E5%BC%A0%E4%BC%9F",
            ),
            (
                "file:///C:/Users/%e5%bc%a0%e4%bc%9f/kit",
                Kind::Home,
                "C:/Users/%e5%bc%a0%e4%bc%9f",
            ),
            ("作者张伟写的", Kind::Name, "张伟"),
            (
                "file:///D:/Users/%E6%9D%8E%E5%9B%9B/kit",
                Kind::Folder,
                "D:/Users/%E6%9D%8E%E5%9B%9B",
            ),
            (
                "file:///home/%E6%9D%8E%E5%9B%9B/kit",
                Kind::Folder,
                "/home/%E6%9D%8E%E5%9B%9B",
            ),
        ] {
            let found = look_as(r"C:\Users\张伟", "me.tiny", "a.js", text);
            assert_eq!(found, [(kind, 1, shown.to_owned())], "{text}");
        }
        let named = look_as(
            "/home/mariahop",
            "me.tiny",
            "assets/mariahop-notes.txt",
            "-",
        );
        assert_eq!(named, [(Kind::Name, 0, "mariahop".into())]);
    }

    #[test]
    fn a_name_is_public_as_a_whole_word_only() {
        assert_eq!(
            look_as("/home/dan", "jordan.tool", "a.js", "made by dan").len(),
            1
        );
        assert_eq!(look_as("/home/dan", "dan.tool", "a.js", "made by dan"), []);
    }

    #[test]
    fn words_of_every_program_are_no_names() {
        for name in ["max", "mark", "jan"] {
            let home = format!("/home/{name}");
            let text = format!("Math.max <mark> Jan\n{home}/kit");
            assert_eq!(
                look_as(&home, "me.tiny", "a.js", &text),
                [(Kind::Home, 2, home)]
            );
        }
    }

    #[test]
    fn says_where_and_takes_what_was_meant() {
        let text = "let a;\n\u{fc} = 'C:/Users/jdoe/x'; b = \"D:/Users/mary\";\njdoe";
        let all = look(text, &[]);
        let at: Vec<_> = all
            .iter()
            .map(|t| (t.file.as_str(), t.line, t.column))
            .collect();
        assert_eq!(at, [("a.js", 2, 6), ("a.js", 2, 29), ("a.js", 3, 1)]);
        // each by itself: the name alone doesn't let the folder through
        assert_eq!(look(text, &["jdoe"]).len(), 2);
        assert_eq!(
            look(text, &["jdoe", r"c:\users\jdoe\", "D:/Users/mary"]),
            []
        );
    }

    #[test]
    fn a_source_map_in_the_file_is_read_as_well() {
        let map = r#"{"sources":["../../../../Users/jdoe/kit/a.ts"]}"#;
        let map = base64::engine::general_purpose::STANDARD.encode(map);
        let text = format!(
            "let a;\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,{map}"
        );
        let all = look(&text, &[]);
        assert_eq!((all.len(), all[0].kind, all[0].line), (1, Kind::Home, 2));
    }

    #[test]
    fn some_names_say_nothing() {
        let names = |home: &str, user: &str| {
            let who = Who::new(Path::new(home), &[user.into()]);
            (
                who.home.is_some(),
                who.names.into_iter().map(|n| n.0).collect::<Vec<_>>(),
            )
        };
        assert_eq!(names("/root", "root"), (false, vec![]));
        assert_eq!(names("/home/runner", "runner"), (true, vec![]));
        assert_eq!(names(r"C:\Users\Jo", "Jo"), (true, vec![]));
        assert_eq!(
            names("/home/Mary Ann", "mary"),
            (true, vec!["mary".into(), "mary ann".into()])
        );
    }
}
