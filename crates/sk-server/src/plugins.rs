//! The open plugin views (docs/plugins.md, section 2): what a shell's view of a plugin talks to.
//!
//! A shell makes the view, serves it the files [`View::page`] answers with, hands over what the
//! page posts ([`PluginHost::receive`]) and what is for the page ([`Opened::inbox`]). It decides
//! nothing: which plugin a message is from is known by the view it came through, never by what it
//! says, and everything a plugin may do is checked here.
//!
//! The Tauri shell is in this process and calls this directly; the Electron shell opens a view with
//! the backend's token over HTTP and gets a token of its own for each view ([`http`]).

pub mod api;
pub mod asking;
pub mod following;
pub mod hover;
pub mod http;
mod look;
mod looking;
pub mod net;
pub mod outside;
pub mod quote;
pub mod repo;
pub mod scans;
pub mod shelf;
pub mod show;
pub mod stage;
pub mod tryout;
pub mod updates;

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use futures_util::FutureExt as _;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use sk_core::plugins::address::Address;
use sk_core::plugins::manifest::{Manifest, Permission};
use sk_core::plugins::page::{Addresses, MAX_MESSAGE, Page};
use sk_core::plugins::storage::Storage;
use sk_core::plugins::{Error, State};
use sk_core::tr;
use sk_protocol::methods::PluginView;
use sk_protocol::plugins::{PluginBusy, PluginViewEvent, PluginViewNews};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot};
use tokio::task::AbortHandle;

use crate::app::Server;
use crate::tools::Toolbox;

/// Messages a page may send at once, and per second after that; more are dropped.
const BURST: f64 = 100.0;
const BYTES_PER_SECOND: f64 = 10_000_000.0;
const PER_SECOND: f64 = 50.0;
/// Messages waiting for a page; one that doesn't take them is closed.
const WAITING: usize = 1024;
/// What may be on its way to a page that has not said that it took it.
const MAX_ON_THE_WAY: usize = 32 << 20;
/// How long the oldest of these may wait when it is as good as that much.
const DEAF: Duration = Duration::from_secs(10);
/// What a page may write into its store in a minute, all writes together.
const WRITES_A_MINUTE: usize = 64 << 20;
/// How often a page is asked whether it still answers, and how long it may take.
const PING_EVERY: Duration = Duration::from_secs(5);
const PING_WAIT: Duration = Duration::from_secs(10);
/// A plugin whose view ended by itself this often in this time is switched off.
const CRASHES: usize = 3;
const CRASH_WINDOW: Duration = Duration::from_secs(300);
/// Lines of a plugin's output kept for the plugins page.
const LOG_LINES: usize = 200;
/// Questions about single places in a minute that are a loop.
const SINGLY: usize = 150;
/// How often the interface hears what a page is at.
const WORK_EVERY: Duration = Duration::from_millis(100);

/// How a view ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum End {
    /// the user closed it, or the program did
    Closed,
    /// its files were built anew while it is written ([`following`]): it is to be opened again
    Changed,
    /// what was built asks for more than the user agreed to: it is not followed any more
    Refused,
    /// its web process ended by itself
    Crashed,
    /// it took too much memory
    Memory,
    /// it sent too much at once
    Flood,
    /// it did not answer, and the user stopped it
    Hung,
    /// the shell could not make the view
    Failed,
    /// the web view here did not keep a page off the network: nothing of the plugin ran
    Exposed,
}

impl End {
    /// The plugin's own fault.
    fn counts(self) -> bool {
        matches!(self, End::Crashed | End::Memory | End::Flood | End::Hung)
    }

    const fn as_str(self) -> &'static str {
        match self {
            End::Closed => "closed",
            End::Changed => "changed",
            End::Refused => "refused",
            End::Crashed => "crashed",
            End::Memory => "memory",
            End::Flood => "flood",
            End::Hung => "hung",
            End::Failed => "failed",
            End::Exposed => "exposed",
        }
    }
}

/// An open view of a plugin.
pub struct View {
    /// names the view; not a secret
    pub id: String,
    /// what the Electron shell's calls for this view carry
    pub token: String,
    pub plugin: String,
    pub manifest: Arc<Manifest>,
    /// of the files it runs
    fingerprint: String,
    pub page: Page,
    /// None once the view ended: the shell sees its inbox close
    out: Mutex<Option<mpsc::Sender<String>>>,
    ended: AtomicBool,
    /// messages the page has not taken yet
    on_the_way: Mutex<OnTheWay>,
    taken: tokio::sync::Notify,
    /// the page's calls: how many more now, as of when (below 0: those that wait for their turn)
    budget: Mutex<(f64, Instant)>,
    /// its other messages: what it is at, what it prints
    signs: Mutex<(f64, Instant)>,
    /// till when the texts it sent keep the channel busy, at [`BYTES_PER_SECOND`]
    sending: Mutex<Instant>,
    /// what it says it is at, and when the interface last heard of that
    work: Mutex<Work>,
    /// and which folders it looks at
    looks: Mutex<looking::Looks>,
    /// its questions about single places in this minute, since when; told of it already
    singly: Mutex<(usize, Option<Instant>, bool)>,
    /// the last question not answered yet, since when
    asked: Mutex<Option<Instant>>,
    hung: AtomicBool,
    /// something went wrong in it, and the interface has heard of the first of it
    troubled: AtomicBool,
    /// the tools, for this view: the scans it opens are its own to close
    toolbox: Toolbox,
    /// calls under way, by the page's number
    calls: Mutex<HashMap<u64, Under>>,
    requests: Arc<Semaphore>,
    /// held while the disk is read or written: only a thread that may wait for that waits for this
    store: Mutex<Option<Storage>>,
    /// one call of the store after the other, as they came ([`View::line_up`])
    line: Arc<Semaphore>,
    /// what was written since when
    written: Mutex<(Instant, usize)>,
    /// the mark of its data folder when it was opened (`Storage`)
    data: String,
    /// scans whose opening was answered last, by the number of the call
    handed: Mutex<VecDeque<(u64, String)>>,
    /// a scan that the window is asked to give a tab, by the number of the question
    tabs: Mutex<HashMap<u64, String>>,
    /// the text of a file it is about to save
    draft: Mutex<String>,
    /// bodies of requests that come in pieces, by the page's number, the oldest first
    bodies: Mutex<Vec<(u64, String)>>,
    toast: Mutex<Option<Instant>>,
    reveal: Mutex<Option<Instant>>,
    show: Mutex<Option<Instant>>,
    hovers: hover::Hovers,
    /// when it changed the picture, in the last minute
    shows: Mutex<Vec<Instant>>,
    fill: Mutex<Option<Instant>>,
    /// numbers for what the interface is asked, and who waits for an answer
    questions: AtomicU64,
    /// the user didn't want to type the passphrase for it: not asked again while it is open
    pub no_passphrase: AtomicBool,
    answers: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    /// how it stands with the scans the user is asked about after they began
    verdicts: Mutex<HashMap<String, scans::Verdict>>,
}

/// What the user answered.
pub enum Answer {
    /// where a file goes; None: nowhere
    Path(Option<String>),
    /// what was changed of the picture
    Shown(sk_protocol::plugins::PluginShown),
    /// whether the plugin may do what it asked for
    May { allow: bool, remember: bool },
}

/// See [`View::numbered`].
#[derive(Default)]
struct OnTheWay {
    sent: HashMap<String, (usize, Instant)>,
    bytes: usize,
}

impl OnTheWay {
    /// Too much waits, and some of it for too long. (Whatever else the page took meanwhile: one that
    /// takes a little now and then would never be done.)
    fn stuck(&self) -> bool {
        self.bytes * 2 > MAX_ON_THE_WAY && self.sent.values().any(|s| s.1.elapsed() > DEAF)
    }
}

/// A scan that was opened for a page, until its answer is on the way there.
struct Unhanded(Arc<View>, Mutex<Option<String>>);

impl Drop for Unhanded {
    fn drop(&mut self) {
        if let Some(scan) = self.1.lock().take() {
            self.0.toolbox.close_own(scan);
        }
    }
}

/// A place in the line for the store.
type Place = std::pin::Pin<Box<dyn Future<Output = Option<OwnedSemaphorePermit>> + Send>>;

/// A call under way.
struct Under {
    stop: AbortHandle,
    /// what it needs
    need: Option<crate::tools::Need>,
    /// where its request goes: an endpoint's id, and the address that had when it was asked for
    to: Option<(String, Option<Address>)>,
}

impl View {
    /// It says that it is at something.
    fn at_work(&self) -> bool {
        self.work.lock().now.is_some()
    }

    /// The plugins are on, and this one is.
    fn is_on(&self, server: &Server) -> bool {
        server.plugins.on() && server.plugins.get(&self.plugin).is_some_and(|p| p.works())
    }

    /// And what was opened is what runs: the installed version, or what its author built last.
    fn may_run(&self, server: &Server) -> bool {
        let p = server.plugins.get(&self.plugin);
        let same = p.is_some_and(|p| server.plugin_host.runs(&p) == self.fingerprint);
        same && self.is_on(server)
    }

    fn has_ended(&self) -> bool {
        self.ended.load(Ordering::Acquire)
    }

    /// Sends the page a message; false when the view is gone or doesn't take any more.
    pub fn send(&self, message: &Value) -> bool {
        // held against the types that plugins are written with, in every test
        if cfg!(debug_assertions)
            && let Err(e) = crate::tools::answers::check_event(message)
        {
            panic!("the event is not what its type says (tools/answers.rs): {e}");
        }
        let out = self.out.lock();
        let Some(place) = out.as_ref().and_then(|o| o.try_reserve().ok()) else {
            return false;
        };
        let text = self.numbered(message, || true);
        text.flatten().map(|t| place.send(t)).is_some()
    }

    /// As [`View::send`], waiting while the page has not taken what came before.
    pub async fn send_wait(&self, message: &Value) -> bool {
        self.send_if(message, || true).await
    }

    /// The same; `still`, asked at the last moment, whether anybody wants it any more.
    async fn send_if(&self, message: &Value, still: impl Fn() -> bool) -> bool {
        loop {
            let taken = self.taken.notified();
            let mut taken = std::pin::pin!(taken);
            taken.as_mut().enable();
            if self.ended.load(Ordering::Acquire) {
                return false;
            }
            let Some(out) = self.out.lock().clone() else {
                return false;
            };
            {
                let Ok(place) = out.reserve().await else {
                    return false;
                };
                // counted and sent, or neither: nothing waits from here on
                match self.numbered(message, &still) {
                    Some(Some(text)) => {
                        place.send(text);
                        return true;
                    }
                    Some(None) => return false,
                    None => {}
                }
            }
            drop(out);
            taken.await;
        }
    }

    /// The message's text, with a number that the page says when it has taken it (bridge.js); None
    /// while it has not taken too much of what came before. The shells hand on what they get: only
    /// this keeps a page that never listens from filling the memory between here and there.
    /// Some(None): `still` says that it isn't wanted.
    #[allow(clippy::option_option)]
    fn numbered(&self, message: &Value, still: impl Fn() -> bool) -> Option<Option<String>> {
        let mut message = message.clone();
        let n = crate::util::random_hex(8); // not to be guessed: a page can't say it for others
        message["n"] = json!(n);
        let text = message.to_string();
        let mut on = self.on_the_way.lock();
        if on.bytes > 0 && on.bytes + text.len() > MAX_ON_THE_WAY {
            return None;
        }
        if !still() {
            return Some(None);
        }
        on.bytes += text.len();
        on.sent.insert(n, (text.len(), Instant::now()));
        Some(Some(text))
    }

    /// The page has taken these.
    fn took(&self, numbers: &[String]) {
        let mut on = self.on_the_way.lock();
        for n in numbers {
            if let Some((bytes, _)) = on.sent.remove(n) {
                on.bytes -= bytes;
            }
        }
        drop(on);
        self.taken.notify_waiters();
    }

    /// Does something with what the plugin keeps, which is read when it is first asked for; nothing
    /// once the view has ended: its folder is gone then, or another plugin's. Never on a thread that
    /// carries the messages: the disk may take its time, and all of the program would wait with it
    /// (review 43-01). `place`: from [`View::line_up`]; it is given up when the work is done, not when
    /// the call is, or a write that was cancelled could come after a later one.
    async fn with_store<T: Send + 'static>(
        self: &Arc<Self>,
        server: &Arc<Server>,
        place: Option<Place>,
        f: impl FnOnce(&mut Storage) -> T + Send + 'static,
    ) -> Result<T, api::CallError> {
        let place = match place {
            Some(p) => p.await,
            None => None,
        };
        let (server, view) = (server.clone(), self.clone());
        let done = crate::compute::blocking(move || {
            let _place = place;
            let mut store = view.store.lock();
            // (under the lock: `PluginHost::settle` waits for what is written now)
            if view.has_ended() {
                return None;
            }
            if let Some(slow) = &server.config.plugin_fault {
                slow("store");
            }
            let store = store.get_or_insert_with(|| {
                Storage::open(server.plugins.dirs.storage(&view.plugin), view.data.clone())
            });
            Some(f(store))
        });
        match done.await? {
            Some(v) => Ok(v),
            None => api::error("CANCELLED", "the page is closed"),
        }
    }

    /// The next place in the line for the store, taken now.
    fn line_up(&self) -> Place {
        let mut place = Box::pin(self.line.clone().acquire_owned());
        // (it stands in the line from the first time it is asked)
        match place.as_mut().now_or_never() {
            Some(first) => Box::pin(std::future::ready(first.ok())),
            None => Box::pin(async move { place.await.ok() }),
        }
    }

    /// One more value to write: so much in a minute.
    fn may_write(&self, bytes: usize) -> Result<(), api::CallError> {
        let mut w = self.written.lock();
        if w.0.elapsed() > Duration::from_secs(60) {
            *w = (Instant::now(), 0);
        }
        if w.1 + bytes > WRITES_A_MINUTE {
            return api::error("BUSY", "too much was written in the last minute");
        }
        w.1 += bytes;
        Ok(())
    }

    /// Refuses what the page did less than `every` ago (`last`: when).
    fn not_again(
        &self,
        last: &Mutex<Option<Instant>>,
        every: Duration,
    ) -> Result<(), api::CallError> {
        let mut last = last.lock();
        if last.is_some_and(|t| t.elapsed() < every) {
            return api::error("BUSY", "too soon after the last one");
        }
        *last = Some(Instant::now());
        Ok(())
    }

    fn verdict(&self, scan: &str) -> Option<scans::Verdict> {
        self.verdicts.lock().get(scan).copied()
    }

    /// How long a call has to wait for its turn; None: there are more than a page may have waiting.
    /// The pace is kept here and not in the page, whose timers hardly run while nobody sees it: it
    /// sends the next call when it has an answer.
    fn turn(&self, bytes: usize) -> Option<Duration> {
        let mut b = self.budget.lock();
        let now = Instant::now();
        b.0 = (b.0 + now.duration_since(b.1).as_secs_f64() * PER_SECOND).min(BURST);
        b.1 = now;
        if b.0 <= -(api::AT_ONCE as f64) {
            return None;
        }
        b.0 -= 1.0;
        let turn = Duration::from_secs_f64((-b.0).max(0.0) / PER_SECOND);
        // a long text goes in pieces, each sent when the one before was answered: slower than the
        // shell takes for a flood
        let mut till = self.sending.lock();
        *till = (*till).max(now) + Duration::from_secs_f64(bytes as f64 / BYTES_PER_SECOND);
        Some(turn.max(till.duration_since(now)))
    }

    /// Whether one more of the page's other messages is looked at.
    fn may_say(&self) -> bool {
        let mut b = self.signs.lock();
        let now = Instant::now();
        b.0 = (b.0 + now.duration_since(b.1).as_secs_f64() * PER_SECOND).min(BURST);
        b.1 = now;
        if b.0 < 1.0 {
            return false;
        }
        b.0 -= 1.0;
        true
    }
}

/// What a shell gets for a view it is about to make.
pub struct Opened {
    pub view: Arc<View>,
    /// messages for the page; closed when the view has to go
    pub inbox: mpsc::Receiver<String>,
}

/// A line a plugin's page printed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogLine {
    pub at: i64,
    pub level: String,
    pub text: String,
}

/// A request that was sent for a plugin, for the user's list (docs/plugins.md, section 7.2): where,
/// how much, how it went; nothing of what was in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetLine {
    pub at: i64,
    pub host: String,
    /// without the query
    pub path: String,
    pub post: bool,
    pub counts: net::Counts,
    pub ms: i64,
    /// "" when it went well
    pub error: String,
    began: Instant,
}

impl NetLine {
    fn start(host: &str, path: &str, post: bool) -> NetLine {
        NetLine {
            at: chrono::Utc::now().timestamp_millis(),
            host: host.to_owned(),
            path: sk_core::plugins::manifest::visible(path)
                .chars()
                .take(200)
                .collect(),
            post,
            counts: Default::default(),
            ms: 0,
            error: String::new(),
            began: Instant::now(),
        }
    }

    fn end(mut self, counts: net::Counts, error: &str) -> NetLine {
        self.counts = counts;
        self.ms = self.began.elapsed().as_millis() as i64;
        self.error = error.chars().take(300).collect();
        self
    }
}

/// Where the user is: the theme, and the scan's view they look at ("" and empty for none).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Whereabouts {
    pub theme: String,
    /// the window's name for the view; not told to plugins
    pub view_id: String,
    pub scan_id: String,
    /// the folder the view is zoomed into, and the selected item: paths
    pub folder: String,
    pub selected: String,
    pub filter: String,
    pub filter_syntax: String,
}

impl Whereabouts {
    /// Of a view of a scan (a comparison's are not told: it is of no one scan).
    pub fn of(
        server: &Server,
        session: &crate::session::Session,
        view: Option<&str>,
        theme: &str,
    ) -> Whereabouts {
        let mut out = Whereabouts {
            theme: if theme == "dark" { "dark" } else { "light" }.to_owned(),
            ..Default::default()
        };
        let Some(host) = view.and_then(|v| server.views.get(session, v).ok()) else {
            return out;
        };
        let Some(scan) = server.scans.lookup(&host.scan_id) else {
            return out;
        };
        // the view before the store, and let go of it: as the palette's lookup
        let (zoom, selected) = {
            let v = host.view.lock();
            out.filter = v.filter.text.clone();
            out.filter_syntax = v.filter.syntax.as_str().to_owned();
            (v.zoom.node, v.selected)
        };
        let nodes = scan.store.read();
        // 0 is above the roots of a scan
        let path = |n: u32| {
            let real = n > 0 && (n as usize) < nodes.len();
            real.then(|| nodes.path_lossy(n).to_string())
        };
        out.folder = path(zoom).unwrap_or_default();
        out.selected = selected.and_then(path).unwrap_or_default();
        out.scan_id = scan.id.clone();
        out.view_id = host.id.clone();
        out
    }
}

/// What a plugin isn't allowed that it needs to put things into the Delete basket now; None: it may.
pub fn may_not_stage(server: &Server, plugin: &str) -> Option<Permission> {
    let p = server.plugins.get(plugin);
    let p = p.filter(|p| server.plugins.on() && p.works());
    let allowed = |x| p.as_ref().is_some_and(|p| api::allows(p, x));
    match crate::tools::need_of("stage_for_deletion") {
        Some(need) => need.missing(allowed),
        None => Some(Permission::BasketStage),
    }
}

#[derive(Default)]
pub struct PluginHost {
    views: Mutex<HashMap<String, Arc<View>>>,
    requests: Mutex<HashMap<String, VecDeque<NetLine>>>,
    /// where the user is, as the interface last said
    context: Mutex<Whereabouts>,
    logs: Mutex<HashMap<String, VecDeque<LogLine>>>,
    crashes: Mutex<HashMap<String, Vec<Instant>>>,
    pub updates: updates::Updates,
    pub fetching: shelf::Fetching,
    /// the shell says whether the system keeps the plugins' pages in as well; None: not yet
    sandbox: Mutex<Option<bool>>,
    /// taken while a view is made or ended: there is one at a time
    opening: Mutex<()>,
    /// plugins whose files are being changed: none of them opens
    held: Mutex<Vec<String>>,
    /// views that have ended while they were writing what their plugin keeps
    writing: Mutex<Vec<Arc<View>>>,
    /// the user typed the passphrase for the keys, or said that they won't
    pub passphrase: tokio::sync::Notify,
    /// what the user said about the plugins' scans
    pub said: scans::Said,
    /// how their questions went, and what was not wanted in the basket
    pub lately: asking::Lately,
    pub unwanted: stage::Refused,
    /// the language the pages were told
    said_in: Mutex<Option<sk_core::i18n::Language>>,
    /// the user's own colours, as the pages were told ([`look`])
    dressed: Mutex<Value>,
    /// the plugin that comes from its author's folder now, and those that did in this run
    following: Mutex<Option<Arc<following::Followed>>>,
    followed: Mutex<Vec<String>>,
}

/// See [`PluginHost::hold`].
pub struct Held(Arc<Server>, String);

impl Drop for Held {
    fn drop(&mut self) {
        let mut held = self.0.plugin_host.held.lock();
        if let Some(i) = held.iter().position(|h| *h == self.1) {
            held.remove(i);
        }
    }
}

/// Answers a call whose message can't be taken: without that the page would wait for ever.
fn refuse(view: &View, text: &str, code: &'static str, why: &str) {
    #[derive(Deserialize)]
    struct Id {
        id: u64,
    }
    if let Ok(m) = serde_json::from_str::<Id>(text) {
        view.send(&answer(m.id, api::error(code, why)));
    }
}

/// What a page may post (bridge.js, v1.js).
#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Message {
    ready: Option<u32>,
    drawn: Option<u32>,
    up: Option<u32>,
    /// what it is at, or that it is done with that
    busy: Option<BusySaid>,
    idle: Option<u32>,
    pong: Option<u64>,
    /// the numbers of the messages it has taken
    got: Option<Vec<String>>,
    key: Option<String>,
    log: Option<Log>,
    /// a call: its number, what, with what
    id: Option<u64>,
    call: Option<String>,
    args: Value,
    /// stop the call of this number
    cancel: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Log {
    level: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BusySaid {
    text: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    done: Option<i64>,
    #[serde(default)]
    total: Option<i64>,
    #[serde(default)]
    stop: bool,
    #[serde(default)]
    bar: bool,
    #[serde(default)]
    typing: bool,
}

#[derive(Default)]
struct Work {
    now: Option<PluginBusy>,
    said: Option<Instant>,
    /// the interface is about to hear of it
    due: bool,
}

/// The page's words as the window shows them: one line each, nothing in them that isn't seen, and
/// no total that can't be one.
fn at_work(b: BusySaid) -> PluginBusy {
    let line = |s: &str, most: usize| {
        let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
        let s = sk_core::plugins::manifest::visible(&s);
        match s.char_indices().nth(most) {
            Some((i, _)) => format!("{}…", &s[..i]),
            None => s,
        }
    };
    let done = b.done.filter(|d| *d >= 0);
    PluginBusy {
        text: line(&b.text, 80),
        detail: line(&b.detail, 300),
        done,
        total: b.total.filter(|t| *t > 0 && done.is_some_and(|d| d <= *t)),
        stop: b.stop,
        bar: b.bar,
        typing: b.typing,
    }
}

static PINGS: AtomicU64 = AtomicU64::new(1);

impl PluginHost {
    /// Opens a plugin: its files are read again and have to be the ones the user agreed to. There
    /// is one view at a time: one that is open is closed.
    pub fn open(
        &self,
        server: &Arc<Server>,
        plugin: &str,
        addresses: Addresses,
    ) -> Result<Opened, Error> {
        let refuse = |message: String| {
            Err(Error {
                code: "refused",
                message,
            })
        };
        let plugins = &server.plugins;
        if let Err(no) = plugins.code {
            return refuse(no.reason().to_owned());
        }
        let Some(p) = plugins.get(plugin) else {
            return refuse(tr!("没有装 {id} 这个插件", id = plugin));
        };
        if !plugins.on() || !p.record.enabled {
            return refuse(tr!("先在设置的「插件」页启用它"));
        }
        let files = match plugins.verified_files(plugin, &p.record) {
            Ok(f) => f,
            Err(state) => {
                plugins.found(plugin, state.clone());
                crate::handlers::plugins::changed(server);
                return refuse(match state {
                    State::Unfit(why) | State::Broken(why) => why,
                    _ => tr!("它的文件和你同意的不一样了：看过再启用"),
                });
            }
        };
        let (State::Good, Some(manifest)) = (&p.state, &p.manifest) else {
            return refuse(tr!("先在设置的「插件」页启用它"));
        };
        let _one = self.opening.lock();
        if self.held.lock().iter().any(|h| h == plugin) {
            return refuse(tr!("正在换它的文件，过一会儿再打开"));
        }
        // while it is written: what its author built last, which asks for nothing else (under `opening`:
        // who changes or stops that closes the views after it)
        let copy = self.copy_of(plugin, &p.record);
        let (files, manifest, fingerprint) = match copy {
            Some(c) => (c.files, c.manifest, c.fingerprint),
            None => (files, manifest.clone(), p.record.fingerprint.clone()),
        };
        let Some(entry) = &manifest.page else {
            return refuse(tr!("它是扩展包，没有自己的页面"));
        };
        for old in self.all() {
            self.end(server, &old.id, End::Closed);
        }
        self.settle(plugin);
        let data = match sk_core::plugins::storage::mark(&plugins.dirs.storage(plugin)) {
            Ok(mark) => mark,
            Err(e) => {
                return refuse(tr!(
                    "它的数据文件夹建不了：{reason}",
                    reason = e.to_string()
                ));
            }
        };
        let (out, inbox) = mpsc::channel(WAITING);
        let view = Arc::new(View {
            id: crate::util::random_hex(16),
            token: crate::util::new_token(),
            plugin: plugin.to_owned(),
            page: Page::new(plugin, &entry.entry, files, addresses),
            manifest: manifest.clone(),
            fingerprint,
            out: Mutex::new(Some(out)),
            ended: AtomicBool::new(false),
            budget: Mutex::new((BURST, Instant::now())),
            signs: Mutex::new((BURST, Instant::now())),
            sending: Mutex::new(Instant::now()),
            asked: Mutex::new(None),
            work: Mutex::default(),
            looks: Mutex::default(),
            singly: Mutex::default(),
            hung: AtomicBool::new(false),
            troubled: AtomicBool::new(false),
            toolbox: Toolbox::for_plugin(server.clone(), plugin),
            calls: Mutex::default(),
            requests: Arc::new(Semaphore::new(api::REQUESTS)),
            store: Mutex::default(),
            line: Arc::new(Semaphore::new(1)),
            written: Mutex::new((Instant::now(), 0)),
            data,
            handed: Mutex::default(),
            tabs: Mutex::default(),
            on_the_way: Mutex::default(),
            taken: tokio::sync::Notify::new(),
            draft: Mutex::default(),
            bodies: Mutex::default(),
            toast: Mutex::default(),
            reveal: Mutex::default(),
            show: Mutex::default(),
            shows: Mutex::default(),
            hovers: hover::Hovers::default(),
            fill: Mutex::default(),
            questions: AtomicU64::new(1),
            no_passphrase: AtomicBool::new(false),
            answers: Mutex::default(),
            verdicts: Mutex::default(),
        });
        if let Some(at) = &server.config.plugin_fault {
            at("open");
        }
        self.views.lock().insert(view.id.clone(), view.clone());
        // who switched it off since it was looked at above has found no view to close (one whose author
        // built another meanwhile is loaded again: `following`)
        if !view.is_on(server) {
            self.end(server, &view.id, End::Closed);
            return refuse(tr!("先在设置的「插件」页启用它"));
        }
        self.watch(server, &view);
        Ok(Opened { view, inbox })
    }

    /// Waits until nothing is written any more for a plugin's views that have ended. Under `opening`.
    fn settle(&self, plugin: &str) {
        let mine: Vec<_> = {
            let mut all = self.writing.lock();
            let (mine, others) = std::mem::take(&mut *all)
                .into_iter()
                .partition(|v| v.plugin == plugin);
            *all = others;
            mine
        };
        for v in mine {
            drop(v.store.lock().take());
        }
    }

    /// Before a plugin's files and data are changed: its view goes, with what it was just writing
    /// written, and it doesn't open again until the answer is dropped. On a thread that may wait.
    pub fn hold(&self, server: &Arc<Server>, plugin: &str) -> Held {
        let _one = self.opening.lock();
        self.held.lock().push(plugin.to_owned());
        for v in self.all().iter().filter(|v| v.plugin == plugin) {
            self.end(server, &v.id, End::Closed);
        }
        self.settle(plugin);
        Held(server.clone(), plugin.to_owned())
    }

    /// Whether a plugin's page has something under way.
    pub fn busy(&self, plugin: &str) -> bool {
        let of = |v: &Arc<View>| {
            v.plugin == plugin && (!v.calls.lock().is_empty() || v.work.lock().now.is_some())
        };
        self.all().iter().any(of)
    }

    pub fn get(&self, view: &str) -> Option<Arc<View>> {
        self.views.lock().get(view).cloned()
    }

    /// What the shell found out about the system's sandbox for the pages (docs/plugins.md, section
    /// 11). Once it wasn't there for one, it isn't there.
    pub fn set_sandbox(&self, server: &Arc<Server>, there: bool) {
        let mut known = self.sandbox.lock();
        let now = there && *known != Some(false);
        if known.replace(now) != Some(now) {
            drop(known);
            crate::handlers::plugins::changed(server);
        }
    }

    /// The system doesn't keep the pages in: the web view's own walls are all there is.
    pub fn no_sandbox(&self) -> bool {
        *self.sandbox.lock() == Some(false)
    }

    pub fn all(&self) -> Vec<Arc<View>> {
        self.views.lock().values().cloned().collect()
    }

    /// The last lines a plugin's page printed.
    pub fn log(&self, plugin: &str) -> Vec<LogLine> {
        self.logs
            .lock()
            .get(plugin)
            .map_or_else(Vec::new, |l| l.iter().cloned().collect())
    }

    /// A view is gone, or has to go: closing its inbox tells the shell. A plugin whose views keep
    /// ending by themselves is switched off.
    pub fn end(&self, server: &Arc<Server>, view: &str, how: End) {
        let Some(v) = self.views.lock().remove(view) else {
            return;
        };
        v.ended.store(true, Ordering::Release);
        *v.out.lock() = None;
        v.taken.notify_waiters();
        // what it is writing now is written still, and nothing after that
        let over = |v: &Arc<View>| v.store.try_lock().map(|mut s| drop(s.take())).is_some();
        let mut writing = self.writing.lock();
        writing.retain(|v| !over(v));
        if !over(&v) {
            writing.push(v.clone());
        }
        drop(writing);
        for (_, c) in v.calls.lock().drain() {
            c.stop.abort();
        }
        v.answers.lock().clear();
        v.toolbox.close();
        v.toolbox.close_scans();
        tracing::info!("plugin {}: view {}", v.plugin, how.as_str());
        let mut off = false;
        if how.counts() {
            let mut crashes = self.crashes.lock();
            let times = crashes.entry(v.plugin.clone()).or_default();
            times.retain(|t| t.elapsed() < CRASH_WINDOW);
            times.push(Instant::now());
            off = times.len() >= CRASHES;
            if off {
                times.clear();
            }
        }
        self.tell(server, &v, PluginViewNews::Ended, how.as_str());
        if off {
            tracing::warn!(
                "plugin {}: ended {CRASHES} times in a row, switched off",
                v.plugin
            );
            let (server, plugin) = (server.clone(), v.plugin.clone());
            server.rt.clone().spawn_blocking(move || {
                if let Err(e) = server.plugins.enable(&plugin, false) {
                    tracing::warn!("plugin {plugin}: {e}");
                }
                crate::handlers::plugins::changed(&server);
            });
        }
    }

    /// Asks the interface to open a plugin's panel.
    pub fn show(&self, server: &Server, plugin: &str) {
        let event = PluginViewEvent {
            view: String::new(),
            plugin: plugin.to_owned(),
            news: PluginViewNews::Show,
            detail: String::new(),
            busy: None,
            looks: Vec::new(),
        };
        server.broadcast::<PluginView>(&event, None);
    }

    /// Closes the views of plugins that may not run any more (switched off, uninstalled, changed).
    pub fn recheck(&self, server: &Arc<Server>) {
        self.check_following(server);
        self.said.recheck(server);
        for v in self.all() {
            if !v.may_run(server) {
                self.end(server, &v.id, End::Closed);
                continue;
            }
            // a permission taken away stops what was under way with it
            let Some(p) = server.plugins.get(&v.plugin) else {
                continue;
            };
            let mut stopped = Vec::new();
            v.calls.lock().retain(|id, c| {
                let why = match (c.need, &c.to) {
                    (Some(n), _) if let Some(no) = n.missing(|x| api::allows(&p, x)) => {
                        api::denied(no)
                    }
                    (_, Some((to, at))) if p.address(to).map(|a| a.0) != *at => api::no_address(),
                    _ => return true,
                };
                c.stop.abort();
                stopped.push((*id, why));
                false
            });
            for (id, why) in stopped {
                v.send(&answer(id, why));
            }
            v.send(&json!({ "event": "settings", "data": p.settings() }));
            v.send(&json!({ "event": "context", "data": api::context(server, &v, &p) }));
        }
    }

    /// Where the user is, from the interface; the open page hears what it may.
    pub fn set_context(&self, server: &Server, c: Whereabouts) {
        if std::mem::replace(&mut *self.context.lock(), c.clone()) == c {
            return;
        }
        self.tell_context(server);
    }

    pub fn theme(&self) -> String {
        self.context.lock().theme.clone()
    }

    /// The user did something themselves in the view of a scan: it is theirs, whoever started it.
    pub fn taken(&self, scan: &str) {
        for v in self.all() {
            v.toolbox.taken(scan);
        }
    }

    /// The interface's language may be another one now: that is in the context too.
    pub fn language(&self, server: &Server) {
        let now = sk_core::i18n::language();
        if self.said_in.lock().replace(now).is_some_and(|l| l != now) {
            self.tell_context(server);
        }
    }

    /// The user's accent, the classes' colours or less motion may be others now.
    pub fn look(&self, server: &Arc<Server>) {
        let now = look::message(server);
        let was = std::mem::replace(&mut *self.dressed.lock(), now.clone());
        if was != now {
            for v in self.all() {
                v.send(&now);
            }
        }
    }

    fn tell_context(&self, server: &Server) {
        for v in self.all() {
            if let Some(p) = server.plugins.get(&v.plugin) {
                v.send(&json!({ "event": "context", "data": api::context(server, &v, &p) }));
            }
        }
    }

    /// The user chose one of the plugin's commands.
    pub fn command(&self, view: &str, command: &str) -> bool {
        self.get(view).is_some_and(|v| {
            v.manifest.commands.iter().any(|c| c.id == command)
                && v.send(&json!({ "event": "command", "data": { "id": command } }))
        })
    }

    /// The user's answer to something a page asked for ([`api`]): a path, or no.
    pub fn answer(&self, view: &str, request: u64, answer: Answer) {
        if let Some(tx) = self
            .get(view)
            .and_then(|v| v.answers.lock().remove(&request))
        {
            let _ = tx.send(answer);
        }
    }

    /// The last requests sent for a plugin.
    pub fn requests(&self, plugin: &str) -> Vec<NetLine> {
        self.requests
            .lock()
            .get(plugin)
            .map_or_else(Vec::new, |l| l.iter().cloned().collect())
    }

    fn sent(&self, plugin: &str, line: NetLine) {
        let mut all = self.requests.lock();
        let lines = all.entry(plugin.to_owned()).or_default();
        if lines.len() >= LOG_LINES {
            lines.pop_front();
        }
        lines.push_back(line);
    }

    /// Tells the interface about a view.
    fn tell(&self, server: &Server, v: &View, what: PluginViewNews, detail: &str) {
        server.broadcast::<PluginView>(
            &PluginViewEvent {
                view: v.id.clone(),
                plugin: v.plugin.clone(),
                news: what,
                detail: detail.to_owned(),
                busy: None,
                looks: Vec::new(),
            },
            None,
        );
    }

    /// What the page is at now, for the interface: ten times a second at most, the last of it.
    fn work(&self, server: &Arc<Server>, v: &Arc<View>, now: Option<PluginBusy>) {
        let wait = {
            let mut w = v.work.lock();
            if w.now == now {
                return;
            }
            w.now = now;
            if w.due {
                return;
            }
            w.due = true;
            let since = w.said.map_or(WORK_EVERY, |t| t.elapsed());
            WORK_EVERY.saturating_sub(since)
        };
        let (server, v, rt) = (server.clone(), v.clone(), server.rt.clone());
        let tell = async move {
            tokio::time::sleep(wait).await;
            let mut w = v.work.lock();
            (w.due, w.said) = (false, Some(Instant::now()));
            if v.ended.load(Ordering::Acquire) {
                return;
            }
            let event = PluginViewEvent {
                view: v.id.clone(),
                plugin: v.plugin.clone(),
                news: PluginViewNews::Busy,
                detail: String::new(),
                busy: w.now.clone(),
                looks: Vec::new(),
            };
            server.broadcast::<PluginView>(&event, None);
            drop(w);
            // (it is over with what it was at: with what it looked at as well)
            looking::tell(&server, &v, Duration::ZERO);
        };
        rt.spawn(tell);
    }

    /// A page that asks about one place after the other in a loop does by hand, slowly, what
    /// `survey` does in one call: its author reads that in the plugin's log, once while it is open.
    fn count_single(&self, v: &View, tool: &str) {
        if !["describe", "list_children", "find"].contains(&tool) {
            return;
        }
        {
            let mut s = v.singly.lock();
            if s.1.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
                (s.0, s.1) = (0, Some(Instant::now()));
            }
            s.0 += 1;
            if s.0 != SINGLY || s.2 {
                return;
            }
            s.2 = true;
        }
        self.note(
            &v.plugin,
            "warn",
            format!(
                "SpaceKnife: {SINGLY} calls of describe, list_children and find within a minute. \
                 Asking about one item after the other is slow and keeps the processor busy: ask \
                 for all of them at once with the tool `survey` (docs/plugins.md, section 5.9)."
            ),
        );
    }

    fn note(&self, plugin: &str, level: &str, text: String) {
        let mut logs = self.logs.lock();
        let lines = logs.entry(plugin.to_owned()).or_default();
        if lines.len() >= LOG_LINES {
            lines.pop_front();
        }
        lines.push_back(LogLine {
            at: chrono::Utc::now().timestamp_millis(),
            level: level.to_owned(),
            text,
        });
    }

    /// The page asked for a file that the plugin doesn't have. Its author reads that in the output, and
    /// the user where they wait for the page: it may be all there is to know.
    pub fn missing(&self, server: &Server, view: &str, path: &str) {
        let Some(v) = self.get(view).filter(|v| v.may_say()) else {
            return;
        };
        // (browsers ask for that one by themselves)
        if path.ends_with("favicon.ico") {
            return;
        }
        let path = sk_core::plugins::manifest::quoted(path.trim_start_matches('/'));
        let what = tr!("页面要的文件「{path}」不在插件里", path = path);
        self.note(&v.plugin, "error", what.clone());
        self.trouble(server, &v, &what);
    }

    fn trouble(&self, server: &Server, v: &View, what: &str) {
        if !v.troubled.swap(true, Ordering::AcqRel) {
            self.tell(server, v, PluginViewNews::Trouble, what);
        }
    }

    /// The user wants the page to stop what it is at.
    pub fn stop_work(&self, view: &str) {
        if let Some(v) = self.get(view) {
            v.send(&json!({ "event": "stop", "data": null }));
        }
    }

    /// Text a page posted. `view` is the one the shell got it from.
    pub fn receive(&self, server: &Arc<Server>, view: &str, text: &str) {
        let Some(v) = self.get(view) else { return };
        // what it took: not one of the messages it is allowed, there is one for so many of ours
        if text.starts_with("{\"got\":") && text.len() < MAX_MESSAGE {
            if let Ok(Message { got: Some(n), .. }) = serde_json::from_str(text) {
                v.took(&n);
            }
            return;
        }
        // more than any page has to send: read only when that is cheap, to say so to a call
        let flood = v.budget.lock().0 <= -(api::AT_ONCE as f64);
        if text.len() > MAX_MESSAGE {
            // (one far beyond is not even looked at)
            if v.may_say() && text.len() <= 2 * MAX_MESSAGE {
                refuse(&v, text, "TOO_LARGE", "a message is at most 1 MB");
            }
            return;
        }
        if flood && text.len() > 4096 {
            v.turn(0); // (it recovers with time)
            return;
        }
        let m = match serde_json::from_str::<Message>(text) {
            Ok(m) => m,
            Err(e) if v.may_say() => return refuse(&v, text, "BAD_REQUEST", &e.to_string()),
            Err(_) => return,
        };
        if let (Some(id), Some(call)) = (m.id, m.call) {
            return self.begin(server, &v, id, call, m.args, text.len());
        }
        if let Some(id) = m.cancel {
            let known = v.calls.lock().remove(&id).map(|c| c.stop.abort()).is_some();
            // given up while the answer was on its way: the page doesn't know the scan it opened
            let mut handed = v.handed.lock();
            let scan = handed.iter().position(|h| h.0 == id && !known);
            if let Some((_, scan)) = scan.and_then(|i| handed.remove(i)) {
                v.toolbox.close_own(scan);
            }
            return;
        }
        if m.ready.is_some() {
            self.work(server, &v, None); // (a page that was loaded again)
            // What was asked before went to a page that wasn't there yet, or is gone: nobody will ever
            // answer that, and this one isn't deaf. (Ready says so to the interface)
            *v.asked.lock() = None;
            v.hung.store(false, Ordering::Release);
            v.send(&look::message(server));
            self.tell(server, &v, PluginViewNews::Ready, "");
        }
        if m.drawn.is_some() {
            self.tell(server, &v, PluginViewNews::Drawn, "");
        }
        if m.up.is_some() {
            self.tell(server, &v, PluginViewNews::Up, "");
        }
        // (what it is at may be lost among too many; that it is over never is)
        if m.idle.is_some() {
            self.work(server, &v, None);
        }
        if !v.may_say() {
            return;
        }
        if let Some(b) = m.busy {
            self.work(server, &v, Some(at_work(b)));
        }
        if m.pong.is_some() {
            *v.asked.lock() = None;
            if v.hung.swap(false, Ordering::AcqRel) {
                self.tell(server, &v, PluginViewNews::Answers, "");
            }
        }
        // a few keys, and what they do is the interface's: nothing a plugin gains by making them up
        let ours = ["palette", "leave", "close", "next", "previous"];
        if let Some(key) = m.key.as_deref().filter(|k| ours.contains(k)) {
            self.tell(server, &v, PluginViewNews::Key, key);
        }
        if let Some(l) = m.log {
            let level = ["debug", "info", "warn", "error"]
                .into_iter()
                .find(|x| *x == l.level);
            let shown = |text: &str, most| -> String {
                let text = sk_core::plugins::manifest::visible(text);
                text.chars().take(most).collect()
            };
            // (its own words, marked as such; where it was, the author reads below)
            if level == Some("error")
                && let Some(first) = l.text.lines().find(|l| !l.trim().is_empty())
            {
                let text = shown(first, 200);
                self.trouble(server, &v, &tr!("插件说：{text}", text = text));
            }
            self.note(&v.plugin, level.unwrap_or("info"), shown(&l.text, 2000));
        }
    }

    /// Runs a call of the page, beside the others, and answers it.
    fn begin(
        &self,
        server: &Arc<Server>,
        v: &Arc<View>,
        id: u64,
        call: String,
        args: Value,
        bytes: usize,
    ) {
        let mut calls = v.calls.lock();
        let free = calls.len() < api::AT_ONCE && !calls.contains_key(&id);
        // (an answer to each of a flood would be one as well)
        let turn = v.turn(if free { bytes } else { 0 });
        let Some(turn) = turn.filter(|_| free) else {
            drop(calls);
            v.send(&answer(id, api::error("BUSY", "too many calls at once")));
            return;
        };
        let need = api::needs(&call, &args);
        // (what goes by the order they came in is settled here: the tasks run in any)
        let place = call.starts_with("store.").then(|| v.line_up());
        let hover = if call == "view.hover" {
            v.hovers.line_up()
        } else {
            0
        };
        let to = args["endpoint"].as_str().filter(|_| call == "net.fetch");
        let to = to.map(|to| {
            let p = server.plugins.get(&v.plugin);
            (to.to_owned(), p.and_then(|p| Some(p.address(to)?.0)))
        });
        let (s, view) = (server.clone(), v.clone());
        let task = server.rt.spawn(async move {
            let opens = call == "tools.call"
                && matches!(args["name"].as_str(), Some("scan" | "open_snapshot"));
            // (a tool's own work says for itself whether it stops half way: `Toolbox::run`)
            let caller = view.toolbox.caller();
            tokio::time::sleep(turn).await;
            let work = api::call(&s, &view, id, &call, args, place, hover);
            let done = crate::compute::on_behalf(caller, true, work).await;
            let scan = done.as_ref().ok().filter(|_| opens);
            let scan = scan.and_then(|v| Some(v["scan_id"].as_str()?.to_owned()));
            // (closed when nobody takes the answer: the call can still be given up while it waits)
            let scan = Unhanded(view.clone(), Mutex::new(scan));
            // It stays in the list till its answer is on the way: what waits for the page to take it
            // is no more than it may have under way. No answer to a call that was stopped.
            let mine = || {
                let there = view.calls.lock().remove(&id).is_some();
                if there && let Some(scan) = scan.1.lock().take() {
                    let mut handed = view.handed.lock();
                    if handed.len() >= api::AT_ONCE {
                        handed.pop_front();
                    }
                    handed.push_back((id, scan));
                }
                there
            };
            view.send_if(&answer(id, done), mine).await;
        });
        // under the lock the task takes at its end: it can't be over before it is in the list
        let under = Under {
            stop: task.abort_handle(),
            need,
            to,
        };
        calls.insert(id, under);
    }

    /// Asks the page every few seconds whether it still answers; the interface says when it
    /// doesn't, and the user may stop it.
    fn watch(&self, server: &Arc<Server>, view: &Arc<View>) {
        let (server, view) = (Arc::downgrade(server), Arc::downgrade(view));
        tokio_handle(&server).spawn(async move {
            loop {
                tokio::time::sleep(PING_EVERY).await;
                let (Some(server), Some(v)) = (server.upgrade(), view.upgrade()) else {
                    return;
                };
                if v.ended.load(Ordering::Acquire) {
                    return;
                }
                if v.on_the_way.lock().stuck() {
                    // it asks and asks, and takes nothing
                    server.plugin_host.end(&server, &v.id, End::Flood);
                    return;
                }
                let since = *v.asked.lock();
                match since {
                    None => {
                        *v.asked.lock() = Some(Instant::now());
                        v.send(&json!({ "ping": PINGS.fetch_add(1, Ordering::Relaxed) }));
                    }
                    Some(t) if t.elapsed() >= PING_WAIT => {
                        if !v.hung.swap(true, Ordering::AcqRel) {
                            server
                                .plugin_host
                                .tell(&server, &v, PluginViewNews::Silent, "");
                        }
                    }
                    Some(_) => {}
                }
            }
        });
    }
}

fn answer(id: u64, r: api::CallResult) -> Value {
    match r {
        Ok(v) => json!({ "id": id, "ok": v }),
        Err(e) => json!({ "id": id, "error": { "code": e.code, "message": e.message } }),
    }
}

fn tokio_handle(server: &std::sync::Weak<Server>) -> tokio::runtime::Handle {
    server
        .upgrade()
        .map_or_else(tokio::runtime::Handle::current, |s| s.rt.clone())
}
