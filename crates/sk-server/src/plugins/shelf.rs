//! Fetches what comes from SpaceKnife itself: its advisories, the catalogs of official and listed
//! plugins, and their packages (docs/plugins.md, section 8.6). What may be
//! taken of it is for `sk_core::plugins::shelf` and `catalog` to say: nothing counts here but
//! signatures.
//!
//! The files are in two places. Both are asked for the lists, so that whoever has one of them can't
//! hide a newer one; a package comes from the first that gives the right one.

use std::sync::Arc;
use std::time::Duration;

use futures_util::future::join_all;
use hyper::header::HeaderMap;
use parking_lot::Mutex;
use sk_core::plugins::Installed;
use sk_core::plugins::address::{Address, Reach};
use sk_core::plugins::catalog::{Listing, Release};
use sk_core::plugins::git::Error;
use sk_core::plugins::manifest::OFFICIAL_PREFIX;
use sk_core::plugins::registry::Source;
use sk_core::plugins::signed::{Keys, MAX_BYTES, Paper};
use sk_core::tr;

use super::net::{self, Target};
use super::repo::{Found, told};
use super::updates::News;
use crate::app::Server;

/// Where the files are, the one to ask first first: SpaceKnife's download host (there is none yet),
/// and a branch of the main repository.
const PLACES: [Option<&str>; 2] = [
    None,
    Some("https://raw.githubusercontent.com/DuskXi/SpaceKnife/plugin-catalog"),
];

/// For a place to begin with its answer, before the other one is asked.
const START: Duration = Duration::from_secs(10);
/// For one of the lists, and for a package.
const LIST: Duration = Duration::from_secs(60);
const PACKAGE: Duration = Duration::from_secs(600);
/// Between two looks by themselves, seconds; and after one that came to nothing.
const EVERY: i64 = 86_400;
const AGAIN: i64 = 600;
/// Advisories older than this may be missing something: the user is told.
const OLD: i64 = 14 * 86_400;

/// Other keys and places, for tests; no command line or setting reaches it.
#[derive(Clone, Debug)]
pub struct LocalCatalog {
    pub keys: Keys,
    pub places: Vec<String>,
    /// in the place of [`START`]
    pub start: Duration,
}

#[derive(Default)]
pub struct Fetching {
    under_way: tokio::sync::Mutex<()>,
    /// Unix seconds
    tried_at: Mutex<i64>,
    /// why the last try came to nothing; "" else
    problem: Mutex<String>,
}

impl Fetching {
    pub fn problem(&self) -> String {
        self.problem.lock().clone()
    }
}

fn places(server: &Server) -> Vec<String> {
    match &server.config.local_catalog {
        Some(l) => l.places.clone(),
        None => PLACES.iter().flatten().map(|p| (*p).to_owned()).collect(),
    }
}

fn bad_place() -> Error {
    Error {
        code: "address",
        message: tr!("插件目录的地址不对"),
    }
}

/// One file; None: that place says there is none.
async fn get(
    server: &Arc<Server>,
    place: &str,
    path: &str,
    most: usize,
) -> Result<Option<Vec<u8>>, Error> {
    let address = Address::parse(place).map_err(|_| bad_place())?;
    let reach = match address.ip() {
        Some(ip) if server.config.local_catalog.is_some() && ip.is_loopback() => Reach::Loopback,
        _ if address.https => Reach::Public,
        _ => return Err(bad_place()),
    };
    let path = address.below(path).ok_or_else(bad_place)?;
    let own = super::api::own_ports(server);
    let target = Target { address, reach };
    let local = server.config.local_catalog.as_ref();
    let start = local.map_or(START, |l| l.start);
    let got = net::whole(
        &target,
        path,
        None,
        HeaderMap::new(),
        "SpaceKnife",
        &own,
        most,
        start,
    );
    let got = got.await.map_err(|e| told(&e, &target.address))?;
    match got.status {
        200 => Ok(Some(got.body)),
        404 => Ok(None),
        n => Err(Error {
            code: "net",
            message: tr!(
                "{host} 答的是错误 {status}",
                host = target.address.authority(),
                status = n
            ),
        }),
    }
}

/// Whether it is time to look by itself: the program's own check for updates is on, and the last
/// good look was a day ago.
pub fn due(server: &Server) -> bool {
    let now = chrono::Utc::now().timestamp();
    let (advisories_at, _) = server.plugins.shelf.fetched_at();
    let tried = *server.plugin_host.fetching.tried_at.lock();
    server.plugins.shelf.on()
        && server.settings.get_bool("general.update_check")
        && now - advisories_at > EVERY
        && now - tried > AGAIN
}

/// Whether the advisories are so old that something may be missing.
pub fn old(server: &Server) -> bool {
    let (advisories_at, _) = server.plugins.shelf.fetched_at();
    chrono::Utc::now().timestamp() - advisories_at > OLD
}

/// Fetches the lists: first the advisories, which also say which keys still count, then the
/// catalogs. Without good advisories the others are not looked at.
pub async fn refresh(server: &Arc<Server>) {
    if !server.plugins.shelf.on() {
        return;
    }
    let f = &server.plugin_host.fetching;
    let Ok(_under_way) = f.under_way.try_lock() else {
        drop(f.under_way.lock().await);
        return;
    };
    *f.tried_at.lock() = chrono::Utc::now().timestamp();
    let mut problem = String::new();
    for paper in [Paper::Advisories, Paper::Official, Paper::Listed] {
        if server.plugins.shelf.keys.of(paper).is_none() {
            continue;
        }
        if let Err(e) = one(server, paper).await {
            tracing::warn!("plugin catalog: {}: {e}", paper.name());
            problem = e;
            if paper == Paper::Advisories {
                break;
            }
        }
    }
    *f.problem.lock() = problem;
    let s = server.clone();
    let loaded = crate::compute::blocking(move || s.plugins.load(s.plugins.on()));
    loaded.await.ok();
    crate::handlers::plugins::changed(server);
}

async fn one(server: &Arc<Server>, paper: Paper) -> Result<(), String> {
    let places = places(server);
    let all = join_all(places.iter().map(|p| async move {
        let got = get(server, p, paper.path(), MAX_BYTES);
        match tokio::time::timeout(LIST, got).await {
            Ok(got) => got.map_err(|e| e.message),
            Err(_) => Err(tr!("{host} 没有回应", host = p.as_str())),
        }
    }));
    let (mut got, mut why) = (Vec::new(), String::new());
    for one in all.await {
        match one {
            Ok(Some(bytes)) => got.push(bytes),
            Ok(None) => {}
            Err(e) => why = e,
        }
    }
    if got.is_empty() {
        // there need not be one of these
        return match paper {
            Paper::Listed => Ok(()),
            _ if why.is_empty() => Err(tr!("一处都没有取到")),
            _ => Err(why),
        };
    }
    let s = server.clone();
    let taken = crate::compute::blocking(move || s.plugins.shelf.take(paper, &got));
    taken.await.unwrap_or_else(|e| Err(e.message))
}

/// Which catalog an id is in.
fn paper_of(id: &str) -> (Paper, Source) {
    match id.starts_with(OFFICIAL_PREFIX) {
        true => (Paper::Official, Source::Official),
        false => (Paper::Listed, Source::Listed),
    }
}

/// The newest version of it that runs here, and why the newer ones are passed over.
pub fn newest<'a>(server: &Server, of: &'a Listing) -> (Option<&'a Release>, Vec<String>) {
    let mut skipped = Vec::new();
    for r in of.releases.iter().filter(|r| r.version.pre.is_empty()) {
        match r.unfit(&server.plugins.host) {
            None => return (Some(r), skipped),
            Some(why) => skipped.push(tr!(
                "{version}：{why}",
                version = r.version.to_string(),
                why = why
            )),
        }
    }
    (None, skipped)
}

/// What the catalog has newer than an installed official or listed plugin.
pub fn news(server: &Server, p: &Installed) -> Option<News> {
    let (paper, source) = paper_of(&p.id);
    if p.record.source != source {
        return None;
    }
    let catalog = server.plugins.shelf.catalog(paper)?;
    let here = semver::Version::parse(&p.record.version).ok()?;
    let listing = catalog.get(&p.id)?;
    let newer = newest(server, listing).0.filter(|r| r.version > here);
    Some(News {
        version: newer.map_or_else(String::new, |r| r.version.to_string()),
        ..News::default()
    })
}

/// Downloads a plugin of the catalogs: `version`, or the newest that runs here.
pub async fn find(server: &Arc<Server>, id: &str, version: &str) -> Result<Found, Error> {
    let (paper, source) = paper_of(id);
    let missing = || Error {
        code: "none",
        message: tr!("插件目录里没有它"),
    };
    let catalog = server.plugins.shelf.catalog(paper).ok_or_else(missing)?;
    let listing = catalog.get(id).ok_or_else(missing)?;
    let mut skipped = Vec::new();
    let release = if version.is_empty() {
        let (release, why) = newest(server, listing);
        skipped = why;
        release.ok_or_else(|| Error {
            code: "none",
            message: tr!("没有能在这里用的版本：\n{why}", why = skipped.join("\n")),
        })?
    } else {
        let mut all = listing.releases.iter();
        all.find(|r| r.version.to_string() == version)
            .ok_or_else(missing)?
    };
    let host = &server.plugins.host;
    if let Some(why) = release.unfit(host) {
        return Err(Error {
            code: "refused",
            message: why,
        });
    }
    let mut last = missing();
    let download = async {
        for place in places(server) {
            let size = usize::try_from(release.size).unwrap_or(0);
            let bytes = match get(server, &place, &release.file, size).await {
                Ok(Some(b)) => b,
                Ok(None) => {
                    last.message = tr!("{host} 没有这个文件", host = place.as_str());
                    continue;
                }
                Err(e) => {
                    last = e;
                    continue;
                }
            };
            let (release, host, id) = (release.clone(), host.clone(), id.to_owned());
            let opened = crate::compute::blocking(move || release.open(&id, &bytes, &host));
            match opened.await {
                Ok(Ok(files)) => return Ok(files),
                Ok(Err(message)) => {
                    tracing::warn!("plugin catalog: {place}: {message}");
                    last = Error {
                        code: "changed",
                        message,
                    };
                }
                Err(e) => last.message = e.message,
            }
        }
        Err(last)
    };
    let files = match tokio::time::timeout(PACKAGE, download).await {
        Ok(files) => files?,
        Err(_) => {
            return Err(Error {
                code: "connect",
                message: tr!("下载超过了 10 分钟，停下了"),
            });
        }
    };
    let runs = |r: &&Release| r.unfit(host).is_none();
    let versions = listing.releases.iter().filter(runs);
    Ok(Found {
        files,
        source,
        versions: versions.map(|r| r.version.to_string()).collect(),
        skipped,
    })
}

#[cfg(test)]
mod tests {
    /// What fetches things may look at the plugins and hand what it got to the shelf, nothing else:
    /// no switch, permission, file, setting or key can be reached from there (docs/plugins.md,
    /// section 15, 18).
    #[test]
    fn what_fetches_can_change_nothing() {
        let may = [
            ("plugins", &["shelf", "host", "list", "load", "on"][..]),
            ("settings", &["get_str", "get_bool"]),
            ("plugin_host", &["updates", "fetching"]),
            ("handlers::plugins", &["changed"]),
        ];
        for (name, text) in [
            ("shelf.rs", include_str!("shelf.rs")),
            ("updates.rs", include_str!("updates.rs")),
            ("repo.rs", include_str!("repo.rs")),
        ] {
            let text = text.split("#[cfg(test)]").next().unwrap();
            let code = text.lines().filter(|l| !l.trim_start().starts_with("//"));
            let code = code.collect::<Vec<_>>().join("\n");
            assert!(code.contains("plugins."), "{name}");
            for (of, may) in may {
                // (not a setting's name, "plugins.github_proxy")
                let of = of.replace("::", r"\s*::\s*");
                let call = format!(r#"(?:^|[^"\w:]|crate::){of}\s*(?:\.|::)\s*([a-z]\w*)\b"#);
                for c in regex::Regex::new(&call).unwrap().captures_iter(&code) {
                    let whole = c[0].trim();
                    let module = whole.contains("::") && of == "plugins"; // sk_core::plugins::…
                    assert!(module || may.contains(&&c[1]), "{name}: {whole}");
                }
            }
        }
    }
}
