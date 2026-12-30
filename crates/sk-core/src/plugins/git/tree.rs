//! The files of a folder of a commit, from its objects.
//!
//! Trees may name one subtree many times: nothing of a repository's size says how much there is to
//! walk, so every entry looked at is counted, folders too.

use super::pack::{Kind, Objects};
use super::{Error, Oid, fail, garbled, too_much};
use crate::plugins::package::{self, Collector, Files};
use crate::tr;

/// Entries looked at.
const MAX_ENTRIES: usize = 10_000;

struct Entry<'a> {
    mode: &'a [u8],
    name: &'a [u8],
    id: Oid,
}

/// The entries of a tree object: `<mode> <name>\0<20 bytes of id>`, one after the other.
fn entries<'a>(mut tree: &'a [u8], left: &mut usize) -> Result<Vec<Entry<'a>>, Error> {
    let mut out = Vec::new();
    while !tree.is_empty() {
        let space = tree.iter().take(8).position(|b| *b == b' ');
        let end = tree.iter().position(|b| *b == 0);
        let (Some(space), Some(end)) = (space, end) else {
            return garbled("tree");
        };
        let id = tree.get(end + 1..end + 21).and_then(Oid::from_bytes);
        let (Some(name), Some(id)) = (tree.get(space + 1..end), id) else {
            return garbled("tree");
        };
        if *left == 0 {
            return too_much(&tr!(
                "插件的文件夹里东西太多，最多看 {n} 项",
                n = MAX_ENTRIES
            ));
        }
        *left -= 1;
        out.push(Entry {
            mode: &tree[..space],
            name,
            id,
        });
        tree = &tree[end + 21..];
    }
    Ok(out)
}

/// The files under `folder` ("": all) as `commit` has them, by the rules of every plugin's files.
pub fn files(objects: &Objects, commit: Oid, folder: &str) -> Result<Files, Error> {
    let text = objects.get(commit, Kind::Commit)?;
    let first = text.split(|b| *b == b'\n').next().unwrap_or_default();
    let Some(mut tree) = first.strip_prefix(b"tree ").and_then(Oid::parse) else {
        return garbled("commit");
    };
    let mut left = MAX_ENTRIES;
    for part in folder.split('/').filter(|p| !p.is_empty()) {
        let all = entries(objects.get(tree, Kind::Tree)?, &mut left)?;
        let mut named = all.iter().filter(|e| e.name == part.as_bytes());
        match (named.next(), named.next()) {
            (Some(e), None) if e.mode == b"40000" => tree = e.id,
            (Some(_), _) => return garbled("tree"),
            (None, _) => {
                return fail(
                    "no-folder",
                    tr!("仓库里没有 {folder} 这个文件夹", folder = folder),
                );
            }
        }
    }

    let mut out = Collector::default();
    let mut queue = vec![(tree, String::new())];
    while let Some((id, at)) = queue.pop() {
        for e in entries(objects.get(id, Kind::Tree)?, &mut left)? {
            // (a slash would make another path of it; git itself never writes one)
            let name = std::str::from_utf8(e.name)
                .ok()
                .filter(|n| !n.contains('/') && !n.is_empty());
            let Some(name) = name else {
                return fail(
                    "path",
                    tr!(
                        "{path}：文件名读不懂",
                        path = package::shown(&String::from_utf8_lossy(
                            &e.name[..e.name.len().min(400)]
                        ))
                    ),
                );
            };
            let path = format!("{at}{name}");
            match e.mode {
                b"40000" => {
                    if out.wants_folder(&path)? {
                        queue.push((e.id, format!("{path}/")));
                    }
                }
                b"100644" | b"100755" | b"100664" => {
                    if !out.wants(&path)? {
                        continue;
                    }
                    let content = objects.get(e.id, Kind::Blob)?;
                    if content.len() < 1024
                        && content.starts_with(b"version https://git-lfs.github.com/spec/")
                    {
                        return fail(
                            "lfs",
                            tr!(
                                "{path} 存在 Git LFS 里，仓库里只有一个指针：不支持，请作者直接放进仓库",
                                path = path
                            ),
                        );
                    }
                    if content.len() as u64 > out.room() {
                        return package::too_big();
                    }
                    out.add(&path, content.to_vec())?;
                }
                b"120000" => {
                    return fail(
                        "link",
                        tr!(
                            "{path} 是符号链接，插件里不能有",
                            path = package::shown(&path)
                        ),
                    );
                }
                b"160000" => {
                    return fail(
                        "submodule",
                        tr!("{path} 是子模块，不支持", path = package::shown(&path)),
                    );
                }
                _ => return garbled("tree mode"),
            }
        }
    }
    Ok(out.done())
}
