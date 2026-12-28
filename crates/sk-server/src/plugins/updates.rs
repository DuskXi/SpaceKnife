//! Newer versions of installed plugins (docs/plugins.md, section 8.5): only looked for, never
//! fetched or installed by themselves. And what came through a proxy is checked with the
//! repository's own host once that can be reached (section 8.7).
//!
//! Asked with the program's own check for updates, once a day at most, or when the user says so.
//! Without an installed plugin nothing is asked at all.

use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::Mutex;
use sk_core::plugins::git::repository::Repository;
use sk_core::plugins::registry::{Record, Source};

use super::repo;
use crate::app::Server;

/// What a plugin's repository said last.
#[derive(Debug, Default)]
struct Seen {
    url: String,
    path: String,
    /// the newest released version
    newest: Option<semver::Version>,
    head: String,
    /// the tag of the version that was installed then, and the commit it is on: only when the
    /// repository's own host said so
    tag: Option<(String, String)>,
    /// why nothing is known
    problem: String,
}

/// What that means for the version that is installed now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct News {
    /// a newer version there is; "" for none
    pub version: String,
    /// installed without a release: there is another commit by now
    pub commits: bool,
    /// the author put the tag of the installed version on another commit
    pub retagged: bool,
    /// why nothing is known
    pub problem: String,
}

#[derive(Default)]
pub struct Updates {
    seen: Mutex<HashMap<String, Seen>>,
    /// Unix seconds; 0: not since the start
    at: Mutex<i64>,
    under_way: tokio::sync::Mutex<()>,
}

impl Updates {
    /// None: nothing was asked about it.
    pub fn of(&self, id: &str, now: &Record) -> Option<News> {
        let Source::Repository {
            url,
            path,
            tag,
            commit,
            ..
        } = &now.source
        else {
            return None;
        };
        let seen = self.seen.lock();
        let s = seen.get(id).filter(|s| s.url == *url && s.path == *path)?;
        let here = semver::Version::parse(&now.version).ok();
        let newer = s.newest.as_ref();
        let newer = newer.filter(|n| tag.is_empty() || here.is_some_and(|h| **n > h));
        let on = s.tag.as_ref().filter(|t| t.0 == *tag);
        Some(News {
            version: newer.map_or_else(String::new, ToString::to_string),
            commits: tag.is_empty() && !s.head.is_empty() && s.head != *commit,
            retagged: on.is_some_and(|t| t.1 != *commit),
            problem: s.problem.clone(),
        })
    }

    pub fn checked_at(&self) -> i64 {
        *self.at.lock()
    }
}

/// Fetches the catalogs and advisories ([`super::shelf`]), then looks at the repositories of
/// the installed plugins, one after the other. When that is under way
/// already, waits for it instead.
pub async fn check(server: &Arc<Server>) {
    super::shelf::refresh(server).await;
    let updates = &server.plugin_host.updates;
    let Ok(_under_way) = updates.under_way.try_lock() else {
        drop(updates.under_way.lock().await);
        return;
    };
    let mut all = HashMap::new();
    for p in server.plugins.list().0 {
        let Source::Repository {
            url,
            path,
            tag,
            commit,
            via,
            ..
        } = &p.record.source
        else {
            continue;
        };
        let Ok(r) = Repository::parse(&format!("{url}#{path}"), server.config.local_repositories)
        else {
            continue;
        };
        let mut seen = Seen {
            url: url.clone(),
            path: path.clone(),
            ..Seen::default()
        };
        match repo::tags(server, &r).await {
            Err(e) => seen.problem = e.message,
            Ok((refs, itself)) => {
                let mut on = refs.tags.iter().filter(|t| t.0 == *tag);
                let on = on.next().map(|t| t.1.to_string());
                if itself && !via.is_empty() && !tag.is_empty() {
                    let (s, id) = (server.clone(), p.id.clone());
                    let (commit, on) = (commit.clone(), on.clone());
                    let done = crate::compute::blocking(move || {
                        let said = s.plugins.shelf.tag_is_on(&id, &commit, on.as_deref());
                        s.plugins.load(s.plugins.on());
                        said
                    });
                    if let Ok(Err(e)) = done.await {
                        tracing::warn!("plugin {}: {e}", p.id);
                    }
                }
                seen.newest = repo::newest(&refs);
                seen.head = refs.head.map_or_else(String::new, |h| h.1.to_string());
                seen.tag = on.filter(|_| itself).map(|c| (tag.clone(), c));
            }
        }
        all.insert(p.id, seen);
    }
    if !all.is_empty() {
        *updates.seen.lock() = all;
        *updates.at.lock() = chrono::Utc::now().timestamp();
        crate::handlers::plugins::changed(server);
    }
}

/// The same with the program's own check: not while all plugins are switched off, or without one.
pub async fn check_by_itself(server: &Arc<Server>) {
    if server.plugins.on() && !server.plugins.list().0.is_empty() {
        check(server).await;
    }
}
