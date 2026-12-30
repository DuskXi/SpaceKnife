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
/// So many times "no" in a row, and for a while nothing is asked at all: something in the files
/// keeps telling a model to try.
const SHUT_AFTER: u32 = 3;
const SHUT_FOR: Duration = Duration::from_secs(600);

/// What came of a question.
pub enum Said {
    Yes {
        remember: bool,
    },
    /// also when nobody answered for long
    No,
    /// there is nobody to answer any more: the page is gone, or may not do it at all now
    Nobody,
    /// it is not a question any more
    Moot,
}

/// Decided another way than in the dialog.
pub enum Meanwhile {
    Yes,
    No,
    Moot,
}

/// How the plugins' questions went lately.
#[derive(Default)]
pub struct Lately {
    asked: Mutex<HashMap<String, Vec<Instant>>>,
    /// the last "no" to a plugin about one kind of thing, and how many there were in a row
    no: Mutex<HashMap<(String, Permission), (Instant, u32)>>,
}

impl Lately {
    /// Whether the next question of the plugin's should not open a dialog.
    pub fn quiet(&self, plugin: &str) -> bool {
        let no = self.no.lock();
        let said_no = no
            .iter()
            .any(|(of, n)| of.0 == plugin && n.0.elapsed() < NO_FOR);
        drop(no);
        let mut asked = self.asked.lock();
        let times = asked.entry(plugin.to_owned()).or_default();
        times.retain(|t| t.elapsed() < Duration::from_secs(60));
        said_no || times.len() >= DIALOGS
    }

    /// The user said no to one thing after the other: they aren't asked about that kind now.
    pub fn shut(&self, plugin: &str, about: Permission) -> bool {
        let no = self.no.lock();
        no.get(&(plugin.to_owned(), about))
            .is_some_and(|(at, n)| *n >= SHUT_AFTER && at.elapsed() < SHUT_FOR)
    }

    fn answered(&self, plugin: &str, about: Permission, yes: bool) {
        let mut no = self.no.lock();
        let of = (plugin.to_owned(), about);
        if yes {
            no.remove(&of);
            return;
        }
        let before = no.get(&of).filter(|n| n.0.elapsed() < SHUT_FOR);
        let n = before.map_or(0, |n| n.1) + 1;
        no.insert(of, (Instant::now(), n));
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

/// Asks, and waits for what the user says. `meanwhile` looks every moment whether it has been
/// decided another way.
pub async fn may(
    server: &Arc<Server>,
    view: &View,
    need: Permission,
    what: PluginAskWhat,
    fill: impl FnOnce(&mut PluginAskEvent),
    mut meanwhile: impl FnMut() -> Option<Meanwhile>,
) -> Result<Said, CallError> {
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
                Ok(Answer::May { allow: true, remember }) => break Said::Yes { remember },
                Ok(Answer::May { .. }) => break Said::No,
                _ => return Ok(Said::Nobody),
            },
            () = tokio::time::sleep_until(until) => break Said::No,
            () = tokio::time::sleep(LOOK_EVERY) => {
                if !still(server, view, need) {
                    return Ok(Said::Nobody);
                }
                match meanwhile() {
                    Some(Meanwhile::Moot) => return Ok(Said::Moot),
                    Some(Meanwhile::Yes) => break Said::Yes { remember: false },
                    Some(Meanwhile::No) => break Said::No,
                    None => {}
                }
            }
        }
    };
    lately.answered(&view.plugin, need, matches!(said, Said::Yes { .. }));
    Ok(said)
}

/// Not asked, and not declined: what the user said was about other things.
pub fn not_now<T>(instead: &str) -> Result<T, CallError> {
    error(
        "NOT_ASKED_NOW",
        format!(
            "The user was NOT asked about this: they said no {SHUT_AFTER} times in a row, so for \
             {} minutes nothing of the kind is asked. {instead}",
            SHUT_FOR.as_secs() / 60
        ),
    )
}

/// The page is there, and the plugin still has the permission.
pub fn still(server: &Server, view: &View, need: Permission) -> bool {
    !view.ended.load(Ordering::Acquire)
        && api::plugin_of(server, view).is_ok_and(|p| api::allows(&p, need))
}
