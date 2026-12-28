//! What the program asks the user before a plugin may do it (docs/plugins.md, sections 5.1 and
//! 5.4): one question at a time, answered by nobody but the user, gone when nobody waits for it.
//! What a model says it wants, or was tricked into, only gets as far as here.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use sk_core::plugins::manifest::Permission;
use sk_protocol::plugins::{PluginAskEvent, PluginAskWhat};
use tokio::sync::oneshot;

use super::api::{self, CallError, error};
use super::{Answer, View};
use crate::app::Server;

/// How long a "no" is remembered: the same isn't asked again, and something else quietly.
pub const NO_FOR: Duration = Duration::from_secs(300);
/// Dialogs one plugin gets in a minute; what it asks more often is a line in its panel, or the user
/// would answer without reading.
const DIALOGS: usize = 3;
const LOOK_EVERY: Duration = Duration::from_millis(200);

/// How the plugins' questions went lately.
#[derive(Default)]
pub struct Lately {
    asked: Mutex<HashMap<String, Vec<Instant>>>,
    no: Mutex<HashMap<String, Instant>>,
}

impl Lately {
    /// Whether the next question of the plugin's should not open a dialog.
    pub fn quiet(&self, plugin: &str) -> bool {
        let said_no = self
            .no
            .lock()
            .get(plugin)
            .is_some_and(|t| t.elapsed() < NO_FOR);
        let mut asked = self.asked.lock();
        let times = asked.entry(plugin.to_owned()).or_default();
        times.retain(|t| t.elapsed() < Duration::from_secs(60));
        said_no || times.len() >= DIALOGS
    }

    fn answered(&self, plugin: &str, yes: bool) {
        let mut no = self.no.lock();
        match yes {
            true => no.remove(plugin),
            false => no.insert(plugin.to_owned(), Instant::now()),
        };
    }
}

/// The question goes when nobody waits for its answer any more.
struct Question<'a> {
    server: &'a Server,
    view: &'a View,
    request: u64,
}

impl Drop for Question<'_> {
    fn drop(&mut self) {
        if self.view.answers.lock().remove(&self.request).is_some() {
            let id = self.request;
            api::ask(self.server, self.view, PluginAskWhat::Gone, |e| {
                e.request = id;
            });
        }
    }
}

/// Asks, and waits: whether the plugin may, and whether for good. None: there is nobody to answer
/// any more (the page is gone, or may not do it at all now). Not answered for long: no.
/// `meanwhile` looks every moment whether it has been decided another way.
pub async fn may(
    server: &Arc<Server>,
    view: &View,
    need: Permission,
    what: PluginAskWhat,
    fill: impl FnOnce(&mut PluginAskEvent),
    mut meanwhile: impl FnMut() -> Option<bool>,
) -> Result<Option<(bool, bool)>, CallError> {
    let lately = &server.plugin_host.lately;
    let (tx, mut rx) = oneshot::channel();
    let request = {
        let mut answers = view.answers.lock();
        if !answers.is_empty() {
            return error("BUSY", "the user is still being asked something else");
        }
        let request = api::ask(server, view, what, fill);
        answers.insert(request, tx);
        request
    };
    {
        let mut asked = lately.asked.lock();
        let times = asked.entry(view.plugin.clone()).or_default();
        times.push(Instant::now());
    }
    let _question = Question {
        server,
        view,
        request,
    };
    let until = tokio::time::Instant::now() + api::ANSWER_WAIT;
    let said = loop {
        tokio::select! {
            a = &mut rx => match a {
                Ok(Answer::May { allow, remember }) => break (allow, remember),
                _ => return Ok(None),
            },
            () = tokio::time::sleep_until(until) => break (false, false),
            () = tokio::time::sleep(LOOK_EVERY) => {
                if !still(server, view, need) {
                    return Ok(None);
                }
                if let Some(allow) = meanwhile() {
                    break (allow, false);
                }
            }
        }
    };
    lately.answered(&view.plugin, said.0);
    Ok(Some(said))
}

/// The page is there, and the plugin still has the permission.
pub fn still(server: &Server, view: &View, need: Permission) -> bool {
    !view.ended.load(Ordering::Acquire)
        && api::plugin_of(server, view).is_ok_and(|p| api::allows(&p, need))
}
