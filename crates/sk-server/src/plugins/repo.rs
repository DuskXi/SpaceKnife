//! A plugin from a repository's address (docs/plugins.md, section 8.4): which versions there are,
//! and the files of one, over git's own protocol. What comes is read by `sk_core::plugins::git`;
//! connections are made as for plugins' requests ([`super::net`]): only to public addresses, looked
//! at before they are connected to. Nothing is written to the disk here.

use std::sync::Arc;
use std::time::Duration;

use hyper::header::{HeaderMap, HeaderName, HeaderValue};
use sk_core::plugins::address::{Address, Reach};
use sk_core::plugins::git::repository::{Moved, Repository, may_ask, moved_text};
use sk_core::plugins::git::{Error, Oid, pack, tree, wire};
use sk_core::plugins::manifest::{Manifest, parse_version, visible};
use sk_core::plugins::package::Files;
use sk_core::plugins::registry::Source;
use sk_core::tr;

use super::net::{self, NetError, Target};
use crate::app::Server;

/// All of it, however slowly a server answers.
const WHOLE: Duration = Duration::from_secs(600);
/// Versions looked into for one that runs here, and what may be fetched for that.
const LOOKED_INTO: usize = 10;
const FETCHED: usize = 100 << 20;
/// Versions offered to choose from.
const OFFERED: usize = 200;
const REDIRECTS: usize = 3;

/// A version of a plugin in a repository.
#[derive(Debug)]
pub struct Found {
    pub files: Files,
    pub source: Source,
    /// the versions there are, newest first
    pub versions: Vec<String>,
    /// why newer ones were passed over, a line each
    pub skipped: Vec<String>,
}

fn fail<T>(code: &'static str, message: String) -> Result<T, Error> {
    Err(Error { code, message })
}

/// Finds `version` ("": the newest that runs here). The errors are for the user.
pub async fn find(
    server: &Arc<Server>,
    repository: &Repository,
    version: &str,
) -> Result<Found, Error> {
    match tokio::time::timeout(WHOLE, look(server, repository, version)).await {
        Ok(r) => r,
        Err(_) => fail("timeout", tr!("十分钟还没有取完，停下来了：仓库的主机太慢")),
    }
}

/// A tag that names a version.
struct Release {
    version: semver::Version,
    tag: String,
    commit: Oid,
}

/// The releases among the tags, newest first. `v1.2.0` counts before `1.2.0`, where both are there.
fn releases(tags: Vec<(String, Oid)>) -> Vec<Release> {
    let mut out: Vec<Release> = tags
        .into_iter()
        .filter_map(|(tag, commit)| {
            let version = parse_version(tag.strip_prefix('v').unwrap_or(&tag))?;
            Some(Release {
                version,
                tag,
                commit,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        b.version
            .cmp(&a.version)
            .then_with(|| b.tag.starts_with('v').cmp(&a.tag.starts_with('v')))
    });
    out.dedup_by(|b, a| a.version == b.version);
    out
}

async fn look(server: &Arc<Server>, r: &Repository, version: &str) -> Result<Found, Error> {
    let mut host = Host::new(server, r)?;
    host.advertised().await?;
    let refs = wire::read_refs(&host.ask(wire::refs_request(), wire::MAX_REFS_BYTES).await?)?;
    let releases = releases(refs.tags);
    let versions: Vec<String> = releases
        .iter()
        .take(OFFERED)
        .map(|r| r.version.to_string())
        .collect();
    let source = |tag: &str, commit: Oid| Source::Repository {
        url: r.url.clone(),
        path: r.folder.clone(),
        tag: tag.to_owned(),
        commit: commit.to_string(),
        // asked the repository's own host, just now
        verified: !tag.is_empty(),
    };

    if releases.is_empty() && version.is_empty() {
        let Some((_, commit)) = refs.head else {
            return fail("empty", tr!("这个仓库是空的"));
        };
        let files = host.files(commit, &mut { FETCHED }).await?;
        return Ok(Found {
            files,
            source: source("", commit),
            versions,
            skipped: Vec::new(),
        });
    }
    if !version.is_empty() {
        let Some(it) = releases.iter().find(|r| r.version.to_string() == version) else {
            return fail(
                "no-version",
                tr!("仓库里没有 {version} 这个版本", version = visible(version)),
            );
        };
        let files = host.files(it.commit, &mut { FETCHED }).await?;
        says_the_same(&files, it, server)?;
        return Ok(Found {
            files,
            source: source(&it.tag, it.commit),
            versions,
            skipped: Vec::new(),
        });
    }

    let mut skipped = Vec::new();
    let mut room = FETCHED;
    let released = releases.iter().filter(|r| r.version.pre.is_empty());
    for it in released.take(LOOKED_INTO) {
        let why = match host.files(it.commit, &mut room).await {
            // the connection, not this version
            Err(e) if ["net", "refused"].contains(&e.code) => return Err(e),
            Err(e) => e.message,
            Ok(files) => match says_the_same(&files, it, server) {
                Err(e) => e.message,
                Ok(m) => match m.unfit(&server.plugins.host) {
                    Some(why) => why,
                    None => {
                        return Ok(Found {
                            files,
                            source: source(&it.tag, it.commit),
                            versions,
                            skipped,
                        });
                    }
                },
            },
        };
        skipped.push(format!("{}：{why}", it.version));
        if room == 0 {
            break;
        }
    }
    if skipped.is_empty() {
        return fail(
            "no-version",
            tr!(
                "只有预发布的版本：要用就自己选一个（最新的是 {version}）",
                version = versions[0].as_str()
            ),
        );
    }
    fail(
        "no-version",
        format!("{}\n{}", tr!("没有能在这里用的版本："), skipped.join("\n")),
    )
}

/// The manifest of a release, when it is of the version the tag names.
fn says_the_same(files: &Files, it: &Release, server: &Server) -> Result<Manifest, Error> {
    let m = Manifest::read_for(files, &server.plugins.host).map_err(|r| Error {
        code: "manifest",
        message: visible(&r.problems.join(sk_core::i18n::t("；"))),
    })?;
    if m.version != it.version {
        return fail(
            "tag",
            tr!(
                "标签 {tag} 和清单里的版本 {version} 对不上",
                tag = visible(&it.tag),
                version = m.version.to_string()
            ),
        );
    }
    Ok(m)
}

/// The host of a repository, asked over connections of one request each.
struct Host<'a> {
    server: &'a Arc<Server>,
    repository: &'a Repository,
    /// where it answers: the address as typed, or where that was sent on to
    at: Address,
}

fn address(text: &str) -> Result<Address, Error> {
    Address::parse(text).map_err(|message| Error {
        code: "address",
        message,
    })
}

impl<'a> Host<'a> {
    fn new(server: &'a Arc<Server>, repository: &'a Repository) -> Result<Host<'a>, Error> {
        Ok(Host {
            server,
            repository,
            at: address(&repository.url)?,
        })
    }

    /// Finds the place that speaks git for this repository, and what it speaks.
    async fn advertised(&mut self) -> Result<(), Error> {
        for _ in 0..=REDIRECTS {
            let path = format!("{}?service=git-upload-pack", &wire::ADVERTISE[1..]);
            let got = self.request(&path, None, wire::MAX_ADVERT).await?;
            if let 301 | 302 | 303 | 307 | 308 = got.status {
                let to = got.header("location").unwrap_or_default();
                match self.repository.moved_to(&to, wire::ADVERTISE) {
                    Moved::Same(there) => self.at = address(&there)?,
                    Moved::Renamed(there) => {
                        return fail("moved", moved_text(&visible(&there)));
                    }
                    Moved::Elsewhere(there) => {
                        return fail("elsewhere", moved_text(&visible(&there)));
                    }
                }
                continue;
            }
            let kind = got.header("content-type").unwrap_or_default();
            if kind != "application/x-git-upload-pack-advertisement" {
                return fail("not-git", tr!("这个地址不是 git 仓库"));
            }
            return wire::read_advert(&got.body);
        }
        fail("elsewhere", moved_text(""))
    }

    /// One command of the protocol, and its whole answer.
    async fn ask(&self, body: Vec<u8>, most: usize) -> Result<Vec<u8>, Error> {
        let got = self.request(&wire::SERVICE[1..], Some(body), most).await?;
        if got.header("content-type").as_deref() != Some("application/x-git-upload-pack-result") {
            return fail("not-git", tr!("这个地址不是 git 仓库"));
        }
        Ok(got.body)
    }

    /// The files of the plugin's folder at a commit; `room`: bytes that may still be fetched.
    async fn files(&self, commit: Oid, room: &mut usize) -> Result<Files, Error> {
        // (the sideband adds five bytes to every 64 KB, a packet's header)
        let most = (wire::MAX_PACK + (wire::MAX_PACK >> 10)).min(*room);
        let answer = match self.ask(wire::fetch_request(commit), most).await {
            Ok(a) => a,
            Err(e) => {
                if e.code == "too-big" {
                    *room -= most;
                }
                return Err(e);
            }
        };
        *room -= answer.len();
        let folder = self.repository.folder.clone();
        let work = move || {
            let pack = wire::read_fetch(&answer)?;
            drop(answer);
            let objects = pack::read(&pack)?;
            drop(pack);
            tree::files(&objects, commit, &folder)
        };
        match crate::compute::blocking(work).await {
            Ok(r) => r,
            Err(e) => fail("internal", e.message),
        }
    }

    async fn request(
        &self,
        path: &str,
        body: Option<Vec<u8>>,
        most: usize,
    ) -> Result<net::Whole, Error> {
        let local = self.server.config.local_repositories;
        let reach = match self.at.ip() {
            Some(ip) if local && ip.is_loopback() => Reach::Loopback,
            _ => Reach::Public,
        };
        if !may_ask(&self.at, reach, local) {
            return fail("address", tr!("仓库地址要以 https:// 开头"));
        }
        let mut headers = HeaderMap::new();
        let mut set = |n: &'static str, v: &'static str| {
            headers.insert(HeaderName::from_static(n), HeaderValue::from_static(v));
        };
        set("git-protocol", "version=2");
        set("accept", "*/*");
        if body.is_some() {
            set("content-type", "application/x-git-upload-pack-request");
        }
        let target = Target {
            address: self.at.clone(),
            reach,
        };
        let own = super::api::own_ports(self.server);
        // some hosts give a web page to whoever isn't git
        let got = net::whole(
            &target,
            path,
            body,
            headers,
            "git/2.0 (SpaceKnife)",
            &own,
            most,
        );
        let got = got.await.map_err(|e| told(&e, &self.at))?;
        match got.status {
            200 | 301 | 302 | 303 | 307 | 308 => Ok(got),
            401 | 403 | 404 => fail(
                "net",
                tr!(
                    "没有这个仓库，或者要登录才能看（{status}）",
                    status = got.status
                ),
            ),
            status => fail("net", tr!("仓库的主机答的是错误 {status}", status = status)),
        }
    }
}

/// Why a request failed, for the user.
fn told(e: &NetError, at: &Address) -> Error {
    let host = at.authority();
    let (code, message) = match e.code {
        "NET_TOO_LARGE" => (
            "too-big",
            tr!(
                "仓库太大：下载超过 {n} MB。作者可以把标签打在只放成品的分支上",
                n = wire::MAX_PACK >> 20
            ),
        ),
        "NET_REFUSED" => (
            "net",
            tr!("{host} 不是公网的地址，不从那里安装", host = host),
        ),
        "NET_TIMEOUT" => ("net", tr!("{host} 没有回应", host = host)),
        _ => (
            "net",
            tr!(
                "连不上 {host}：{reason}",
                host = host,
                reason = visible(&e.message)
            ),
        ),
    };
    Error { code, message }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_first_and_one_of_each() {
        let id = |n: u8| Oid::parse(&[b'0' + n; 40]).unwrap();
        let tags = [
            ("1.2.0", 1),
            ("v1.10.0", 2),
            ("v1.2.0", 3),
            ("v2.0.0-beta.1", 4),
            ("v1.2", 5),
            ("release-3", 6),
            ("v1.2.0+build", 7),
            ("V9.0.0", 8),
        ];
        let all = releases(tags.map(|(t, n)| (t.to_owned(), id(n))).to_vec());
        let all: Vec<_> = all.iter().map(|r| (r.tag.as_str(), r.commit)).collect();
        assert_eq!(
            all,
            [
                ("v2.0.0-beta.1", id(4)),
                ("v1.10.0", id(2)),
                ("v1.2.0", id(3))
            ]
        );
    }
}
