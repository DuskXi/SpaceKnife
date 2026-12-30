//! Which folders a plugin is looking at now (docs/plugins.md, section 5.8), for the window to show in
//! the picture and in its status bar. The page doesn't say it: it is what it asks the tools for, so
//! it is where it really looks, and every plugin has it. What the window hears is the place as the
//! scan has it, once it was found there: of a path that isn't, nothing, whatever words are in it.
//!
//! While a tool works, its place. Between two of them the last ones, for as long as the page says
//! that it is at work (`sk.busy`): a model thinks about what it has just seen. Nothing changes more
//! than twice or so a second, whatever a page does.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use sk_protocol::methods::PluginView;
use sk_protocol::plugins::{PluginLook, PluginViewEvent, PluginViewNews};

use super::View;
use crate::app::Server;

/// Between two things said.
const EVERY: Duration = Duration::from_millis(400);
/// What is over stays for this: the next question often comes right behind.
const STAYS: Duration = Duration::from_millis(700);
/// Not longer after the last question, whatever a page says it is at.
const LONGEST: Duration = Duration::from_secs(120);
const PLACES: usize = 8;

#[derive(Default)]
pub struct Looks {
    /// under way, by a number of its own; None: not found yet
    running: Vec<(u64, Option<Vec<PluginLook>>)>,
    count: u64,
    /// of the last one that ended, and when that was
    last: Vec<PluginLook>,
    at: Option<Instant>,
    /// what the window knows
    told: Vec<PluginLook>,
    told_at: Option<Instant>,
    due: bool,
}

impl Looks {
    fn now(&self, busy: bool) -> Vec<PluginLook> {
        if self.running.iter().any(|r| r.1.is_some()) {
            let mut all: Vec<PluginLook> = Vec::new();
            for l in self.running.iter().filter_map(|r| r.1.as_ref()).flatten() {
                if all.len() < PLACES && !all.contains(l) {
                    all.push(l.clone());
                }
            }
            return all;
        }
        match self.at {
            Some(t) if t.elapsed() < STAYS || busy && t.elapsed() < LONGEST => self.last.clone(),
            _ => Vec::new(),
        }
    }
}

/// The places a call of a tool is about; none: it looks at no scan.
fn places(tool: &str, a: &Value) -> Vec<PluginLook> {
    let text = |k: &str| a[k].as_str().unwrap_or_default().to_owned();
    let look = |scan: &str, path: &str| PluginLook {
        scan_id: text(scan),
        path: text(path),
    };
    let all = match tool {
        "describe" | "list_children" | "find" | "cleanup_candidates" | "survey" => {
            vec![look("scan_id", "path")]
        }
        "compare_folders" => {
            let mut right = look("right_scan_id", "right_path");
            if right.scan_id.is_empty() {
                right.scan_id = text("left_scan_id");
            }
            vec![look("left_scan_id", "left_path"), right]
        }
        _ => Vec::new(),
    };
    all.into_iter().filter(|l| !l.scan_id.is_empty()).collect()
}

/// The page looks there until this is dropped.
pub struct Looking(Arc<Server>, Arc<View>, u64);

pub fn begin(server: &Arc<Server>, view: &Arc<View>, tool: &str, args: &Value) -> Option<Looking> {
    let at = places(tool, args);
    if at.is_empty() {
        return None;
    }
    let id = {
        let mut l = view.looks.lock();
        l.count += 1;
        let id = l.count;
        l.running.push((id, None));
        id
    };
    let (s, v) = (server.clone(), view.clone());
    server.rt.spawn(async move {
        let s2 = s.clone();
        let there = tokio::task::spawn_blocking(move || {
            let there = at.into_iter().filter_map(|l| found(&s2, l));
            there.collect::<Vec<_>>()
        });
        let there = there.await.unwrap_or_default();
        if there.is_empty() {
            return;
        }
        {
            let mut l = v.looks.lock();
            match l.running.iter_mut().find(|r| r.0 == id) {
                Some(r) => r.1 = Some(there),
                None => (l.last, l.at) = (there, Some(Instant::now())), // over already
            }
        }
        tell(&s, &v, Duration::ZERO);
    });
    Some(Looking(server.clone(), view.clone(), id))
}

/// The place as its scan has it; None: there is no such place.
fn found(server: &Server, l: PluginLook) -> Option<PluginLook> {
    let scan = server.scans.lookup(&l.scan_id)?;
    if l.path.trim().is_empty() {
        return Some(PluginLook {
            path: String::new(),
            ..l
        });
    }
    let nodes = scan.store.read();
    let path = crate::tools::plain_path(&l.path);
    let node = nodes.find_shown(std::path::Path::new(&path))?;
    Some(PluginLook {
        path: nodes.path_printable(node),
        ..l
    })
}

impl Drop for Looking {
    fn drop(&mut self) {
        {
            let mut l = self.1.looks.lock();
            let mine = l.running.iter().position(|r| r.0 == self.2);
            if let Some(there) = mine.and_then(|i| l.running.remove(i).1) {
                (l.last, l.at) = (there, Some(Instant::now()));
            }
        }
        // (now for what else is under way; later for the end of this one, and of its longest)
        tell(&self.0, &self.1, STAYS);
        let (server, view) = (self.0.clone(), self.1.clone());
        self.0.rt.spawn(async move {
            tokio::time::sleep(LONGEST).await;
            tell(&server, &view, Duration::ZERO);
        });
    }
}

/// The window hears what is looked at `after` some time, when that is not what it knows.
pub fn tell(server: &Arc<Server>, view: &Arc<View>, after: Duration) {
    let wait = {
        let mut l = view.looks.lock();
        if l.due {
            return;
        }
        l.due = true;
        let since = l.told_at.map_or(EVERY, |t| t.elapsed());
        after.max(EVERY.saturating_sub(since))
    };
    let (server, view, rt) = (server.clone(), view.clone(), server.rt.clone());
    rt.spawn(async move {
        tokio::time::sleep(wait).await;
        let busy = view.at_work();
        let mut l = view.looks.lock();
        l.due = false;
        let now = l.now(busy);
        if !now.is_empty() && !busy && l.running.is_empty() {
            // over already: this is for a moment only
            let (server, view) = (server.clone(), view.clone());
            let later = async move {
                tokio::time::sleep(STAYS).await;
                tell(&server, &view, Duration::ZERO);
            };
            tokio::spawn(later);
        }
        if view.has_ended() || now == l.told {
            return;
        }
        l.told.clone_from(&now);
        l.told_at = Some(Instant::now());
        let event = PluginViewEvent {
            view: view.id.clone(),
            plugin: view.plugin.clone(),
            news: PluginViewNews::Looks,
            detail: String::new(),
            busy: None,
            looks: now,
        };
        server.broadcast::<PluginView>(&event, None);
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn where_a_call_looks() {
        let of = |tool: &str, a: Value| -> Vec<(String, String)> {
            let all = places(tool, &a).into_iter();
            all.map(|l| (l.scan_id, l.path)).collect()
        };
        let at = |s: &str, p: &str| (s.to_owned(), p.to_owned());
        assert_eq!(
            of("find", json!({"scan_id": "s", "path": "/a", "query": "*"})),
            [at("s", "/a")]
        );
        assert_eq!(of("describe", json!({"scan_id": "s"})), [at("s", "")]);
        assert_eq!(
            of(
                "compare_folders",
                json!({"left_scan_id": "s", "left_path": "/a", "right_path": "/b"})
            ),
            [at("s", "/a"), at("s", "/b")]
        );
        assert_eq!(of("list_scans", json!({})), []);
        assert_eq!(of("find", json!({"path": 3})), []);
    }

    #[test]
    fn what_is_looked_at_between_two_questions() {
        let l = |p: &str| PluginLook {
            scan_id: "s".into(),
            path: p.into(),
        };
        let mut s = Looks::default();
        assert!(s.now(true).is_empty());
        s.running = vec![
            (1, Some(vec![l("/a")])),
            (2, Some(vec![l("/a"), l("/b")])),
            (3, None),
        ];
        assert_eq!(s.now(false), [l("/a"), l("/b")]);
        s.running.clear();
        s.last = vec![l("/b")];
        s.at = Some(Instant::now());
        assert_eq!(s.now(false), [l("/b")]);
        s.at = Instant::now().checked_sub(Duration::from_secs(5));
        assert!(s.now(false).is_empty());
        assert_eq!(s.now(true), [l("/b")]);
        s.at = Instant::now().checked_sub(LONGEST);
        assert!(s.now(true).is_empty());
    }
}
