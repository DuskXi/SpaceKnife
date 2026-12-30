//! git's protocol over HTTP, version 2 (gitprotocol-v2, gitprotocol-http): three requests, and
//! what is read from their answers. An answer is taken whole; its length is limited where it is
//! received.

use super::{Error, Oid, fail, garbled, too_much};
use crate::plugins::manifest::visible;
use crate::tr;

/// What each request is sent to, below the repository's address.
pub const ADVERTISE: &str = "/info/refs";
pub const SERVICE: &str = "/git-upload-pack";
/// Longest answers: which protocol, the refs, a pack.
pub const MAX_ADVERT: usize = 64 << 10;
pub const MAX_REFS_BYTES: usize = 4 << 20;
pub const MAX_PACK: usize = 50 << 20;
const MAX_REFS: usize = 10_000;

enum Line<'a> {
    Flush,
    Delimiter,
    End,
    Data(&'a [u8]),
}

/// Reads pkt-lines: four hexadecimal digits of length (these included), then the data.
struct Lines<'a>(&'a [u8]);

impl<'a> Lines<'a> {
    fn next(&mut self) -> Result<Option<Line<'a>>, Error> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let len = self
            .0
            .get(..4)
            .filter(|d| d.iter().all(u8::is_ascii_hexdigit))
            .and_then(|d| usize::from_str_radix(std::str::from_utf8(d).ok()?, 16).ok());
        let Some(len) = len else {
            return garbled("pkt-line");
        };
        let line = match len {
            0 => Line::Flush,
            1 => Line::Delimiter,
            2 => Line::End,
            3 => return garbled("pkt-line"),
            _ => match self.0.get(4..len) {
                Some(d) => Line::Data(d),
                None => return garbled("pkt-line"),
            },
        };
        self.0 = &self.0[len.max(4)..];
        if let Line::Data(d) = line
            && let Some(why) = d.strip_prefix(b"ERR ")
        {
            return refused(why);
        }
        Ok(Some(line))
    }
}

/// The server's own words, for the user: short, and nothing in them that can't be seen.
fn refused<T>(why: &[u8]) -> Result<T, Error> {
    let why: String = String::from_utf8_lossy(why)
        .trim()
        .chars()
        .take(200)
        .collect();
    fail(
        "refused",
        tr!("仓库的主机拒绝了：{why}", why = visible(&why)),
    )
}

fn text(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\n").unwrap_or(line)
}

fn put(out: &mut Vec<u8>, line: &str) {
    out.extend(format!("{:04x}{line}\n", line.len() + 5).as_bytes());
}

/// The answer to `GET /info/refs?service=git-upload-pack`: whether the server speaks version 2 and
/// can give one commit without its history.
pub fn read_advert(answer: &[u8]) -> Result<(), Error> {
    let mut lines = Lines(answer);
    let (mut two, mut refs, mut shallow, mut sha1) = (false, false, false, true);
    let mut any = false;
    while let Some(l) = lines.next()? {
        let Line::Data(d) = l else { continue };
        any = true;
        let d = text(d);
        two |= d == b"version 2";
        refs |= d == b"ls-refs" || d.starts_with(b"ls-refs=");
        if let Some(f) = d.strip_prefix(b"fetch=") {
            shallow |= f.split(|b| *b == b' ').any(|x| x == b"shallow");
        }
        if let Some(f) = d.strip_prefix(b"object-format=") {
            sha1 = f == b"sha1";
        }
    }
    if !any {
        return garbled("info/refs");
    }
    if !sha1 {
        return fail("unsupported", tr!("这个仓库用 SHA-256 编号，还不支持"));
    }
    if !(two && refs && shallow) {
        return fail(
            "unsupported",
            tr!("仓库的主机太旧：要支持 git 协议第 2 版和只取一个提交"),
        );
    }
    Ok(())
}

/// Asks for the tags and the default branch.
pub fn refs_request() -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, "command=ls-refs");
    put(&mut out, "object-format=sha1");
    out.extend(b"0001");
    for l in [
        "peel",
        "symrefs",
        "ref-prefix HEAD",
        "ref-prefix refs/tags/",
    ] {
        put(&mut out, l);
    }
    out.extend(b"0000");
    out
}

/// What a repository has to offer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Refs {
    /// the default branch: its name and commit
    pub head: Option<(String, Oid)>,
    /// tags by name, and the commit each is on
    pub tags: Vec<(String, Oid)>,
}

pub fn read_refs(answer: &[u8]) -> Result<Refs, Error> {
    let mut lines = Lines(answer);
    let mut out = Refs::default();
    let mut n = 0;
    while let Some(l) = lines.next()? {
        let Line::Data(d) = l else { continue };
        n += 1;
        if n > MAX_REFS {
            return too_much(&tr!("标签太多，最多 {n} 个", n = MAX_REFS));
        }
        let mut parts = text(d).split(|b| *b == b' ');
        let id = parts.next().and_then(Oid::parse);
        let (Some(mut id), Some(name)) = (id, parts.next()) else {
            return garbled("ls-refs");
        };
        let mut branch = None;
        for attribute in parts {
            if let Some(p) = attribute.strip_prefix(b"peeled:") {
                // an annotated tag: the commit behind it
                id = match Oid::parse(p) {
                    Some(id) => id,
                    None => return garbled("ls-refs"),
                };
            } else if let Some(b) = attribute.strip_prefix(b"symref-target:refs/heads/") {
                branch = std::str::from_utf8(b).ok();
            }
        }
        // a name that isn't text is no version's
        let Ok(name) = std::str::from_utf8(name) else {
            continue;
        };
        if name == "HEAD" {
            out.head = Some((visible(branch.unwrap_or("HEAD")), id));
        } else if let Some(tag) = name.strip_prefix("refs/tags/") {
            out.tags.push((tag.to_owned(), id));
        }
    }
    Ok(out)
}

/// Asks for one commit with its files and without its history.
pub fn fetch_request(commit: Oid) -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, "command=fetch");
    put(&mut out, "object-format=sha1");
    out.extend(b"0001");
    for l in ["no-progress", "ofs-delta", "deepen 1"] {
        put(&mut out, l);
    }
    put(&mut out, &format!("want {commit}"));
    put(&mut out, "done");
    out.extend(b"0000");
    out
}

/// The pack in the answer to [`fetch_request`].
pub fn read_fetch(answer: &[u8]) -> Result<Vec<u8>, Error> {
    let mut lines = Lines(answer);
    // sections with a name each, a delimiter between them; the pack's is the last
    let mut name: &[u8] = b"";
    let mut starts = true;
    let mut pack = Vec::new();
    while let Some(l) = lines.next()? {
        match l {
            Line::Delimiter => starts = true,
            Line::Flush | Line::End => break,
            Line::Data(d) if starts => (name, starts) = (text(d), false),
            Line::Data(d) if name == b"packfile" => match d.split_first() {
                Some((1, data)) => pack.extend(data),
                Some((2, _)) => {} // what it says about its progress
                Some((3, why)) => return refused(why),
                _ => return garbled("sideband"),
            },
            Line::Data(_) => {}
        }
    }
    if pack.is_empty() {
        return garbled("packfile");
    }
    Ok(pack)
}
