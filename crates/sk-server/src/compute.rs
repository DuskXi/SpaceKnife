//! Bounded blocking work for calls that walk a whole scan: renders, filters, summaries, searches
//! (Python `server/compute.py`).
//!
//! Each such call allocates temporaries proportional to the scan; a burst of requests running them
//! all at once makes the machine page. [`compute`] runs at most [`workers`] of them at a time on
//! tokio's blocking pool; a call still waiting for its turn is dropped when the request is
//! cancelled. [`Latest`] drops waiting calls that a newer request with the same key made pointless
//! (the side panel asking for the summary of every frame while a scan runs).
//!
//! What is computed for a plugin or an assistant ([`on_behalf`]) takes none of those slots: it is
//! done aside ([`sk_core::aside`]), one at a time, each asker in its turn, and stops when nobody
//! waits for it any more.

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use parking_lot::Mutex;
use sk_core::aside::{self, Stop, Stopped};
use tokio::sync::Semaphore;

use crate::rpc::{RpcError, RpcResult};

/// Calls running at once.
pub fn workers() -> usize {
    let cpus = std::thread::available_parallelism().map_or(4, |n| n.get());
    (cpus / 2).clamp(2, 4)
}

static PERMITS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(workers()));

/// The longest one computation for a plugin or an assistant takes: others wait for their turn.
const LONGEST: Duration = Duration::from_secs(60);

/// Somebody the program computes for who isn't the user.
pub struct Caller {
    /// one at a time, so that the turn of the next asker comes after each of its computations
    one: Arc<Semaphore>,
    spent: AtomicU64,
}

impl Default for Caller {
    fn default() -> Self {
        Caller {
            one: Arc::new(Semaphore::new(1)),
            spent: AtomicU64::new(0),
        }
    }
}

impl Caller {
    /// The processor time of all its computations.
    pub fn spent(&self) -> Duration {
        Duration::from_nanos(self.spent.load(Relaxed))
    }
}

/// The callers of a server, by name, since it started.
#[derive(Default)]
pub struct Callers(Mutex<HashMap<String, Arc<Caller>>>);

impl Callers {
    pub fn get(&self, name: &str) -> Arc<Caller> {
        self.0.lock().entry(name.to_owned()).or_default().clone()
    }
}

#[derive(Clone)]
struct For {
    caller: Arc<Caller>,
    stops: bool,
}

tokio::task_local! {
    static FOR: For;
    static CAME: u64;
}

/// A place in the order requests come in, later ones higher. Given out where they are read, one
/// after the other: each is answered in a task of its own, and those start in any order. Two that
/// come in the same moment, such as a question and the one that replaces it, are often the wrong way
/// round there.
pub fn next_in_line() -> u64 {
    static COMING: AtomicU64 = AtomicU64::new(1);
    COMING.fetch_add(1, Relaxed)
}

/// Answers a request that came in at this place ([`came`]).
pub async fn in_order<W: Future>(place: u64, work: W) -> W::Output {
    CAME.scope(place, work).await
}

/// When the request being answered came in; outside of one, now.
pub fn came() -> u64 {
    CAME.try_with(|n| *n).unwrap_or_else(|_| next_in_line())
}

static TURN: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(1)));

/// What `work` computes is for `caller` (not what it leaves to other tasks). `stops`: when it is
/// dropped, the computation it is at ends too, wherever that is; only for work that changes nothing.
pub async fn on_behalf<W: Future>(caller: Arc<Caller>, stops: bool, work: W) -> W::Output {
    FOR.scope(For { caller, stops }, work).await
}

/// Stops a computation when nobody waits for the answer any more.
struct Gone(Stop);
impl Drop for Gone {
    fn drop(&mut self) {
        self.0.stop();
    }
}

/// [`compute`] for work that changes nothing: it ends in the middle when this is dropped.
pub async fn stoppable<T, F>(f: F) -> RpcResult<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    if FOR.try_with(|_| ()).is_ok() {
        return compute(f).await;
    }
    let stop = Stop::within(LONGEST);
    let _gone = Gone(stop.clone());
    let done = compute(move || aside::stoppable(&stop, f)).await?;
    done.map_err(|_| RpcError::cancelled())
}

async fn aside<T, F>(who: For, stale: impl FnOnce() -> bool, f: F) -> RpcResult<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    let closed = |_| RpcError::internal("compute pool closed");
    let one = who.caller.one.clone().acquire_owned().await;
    let one = one.map_err(closed)?;
    let turn = TURN.clone().acquire_owned().await.map_err(closed)?;
    if stale() {
        return Err(RpcError::superseded());
    }
    let stop = if who.stops {
        Stop::within(LONGEST)
    } else {
        Stop::default()
    };
    let _gone = Gone(stop.clone());
    let rt = tokio::runtime::Handle::current();
    let done = tokio::task::spawn_blocking(move || {
        // it keeps its turn until it has really ended, however early it was given up
        let _turn = (one, turn);
        let (out, took) = aside::run(&stop, || {
            let _rt = rt.enter();
            f()
        });
        let took = took.as_nanos().try_into().unwrap_or(u64::MAX);
        who.caller.spent.fetch_add(took, Relaxed);
        out
    });
    match done.await {
        Ok(Ok(out)) => Ok(out),
        Ok(Err(Stopped::Unwanted)) => Err(RpcError::cancelled()),
        Ok(Err(Stopped::TooLong)) => Err(RpcError::invalid_params(format!(
            "this was stopped after {} seconds of computing: ask for less at a time, such as one \
             folder instead of the whole scan, or a simpler filter",
            LONGEST.as_secs()
        ))),
        Err(e) => {
            if e.is_panic() {
                tracing::error!("a computation panicked: {e}");
            }
            Err(RpcError::internal("internal error"))
        }
    }
}

/// [`blocking`] for work that keeps every core busy (reading a snapshot): aside when it is not for
/// the user.
pub async fn reading<T, F>(f: F) -> RpcResult<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    match FOR.try_with(For::clone) {
        Ok(who) => aside(who, || false, f).await,
        Err(_) => blocking(f).await,
    }
}

/// Run `f` on a blocking thread once one of the [`workers`] slots is free.
pub async fn compute<T, F>(f: F) -> RpcResult<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    if let Ok(who) = FOR.try_with(For::clone) {
        return aside(who, || false, f).await;
    }
    let _permit = PERMITS
        .acquire()
        .await
        .map_err(|_| RpcError::internal("compute pool closed"))?;
    tokio::task::spawn_blocking(f).await.map_err(|e| {
        if e.is_panic() {
            tracing::error!("a computation panicked: {e}");
        }
        RpcError::internal("internal error")
    })
}

/// Run `f` on a blocking thread right away (blocking I/O: volume probes, snapshot files).
pub async fn blocking<T, F>(f: F) -> RpcResult<T>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| RpcError::internal("internal error"))
}

/// Latest-wins slots: a call still waiting when a newer one with the same key arrives is dropped
/// (answered with REQUEST_CANCELLED "superseded"). The newer one is the one whose request came in
/// later ([`came`]), whichever gets here first.
pub struct Latest<K> {
    gens: Mutex<HashMap<K, u64>>,
}

impl<K: Hash + Eq + Clone + Send + 'static> Default for Latest<K> {
    fn default() -> Self {
        Latest {
            gens: Mutex::new(HashMap::new()),
        }
    }
}

impl<K: Hash + Eq + Clone + Send + Sync + 'static> Latest<K> {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn run<T, F>(&self, key: K, f: F) -> RpcResult<T>
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static,
    {
        let generation = came();
        {
            let mut g = self.gens.lock();
            let newest = g.entry(key.clone()).or_insert(generation);
            *newest = (*newest).max(generation);
        }
        // forget the slot when done, also when the request is cancelled meanwhile
        struct Slot<'a, K: Hash + Eq> {
            gens: &'a Mutex<HashMap<K, u64>>,
            key: K,
            generation: u64,
        }
        impl<K: Hash + Eq> Drop for Slot<'_, K> {
            fn drop(&mut self) {
                let mut g = self.gens.lock();
                if g.get(&self.key) == Some(&self.generation) {
                    g.remove(&self.key);
                }
            }
        }
        let slot = Slot {
            gens: &self.gens,
            key,
            generation,
        };
        let stale = || slot.gens.lock().get(&slot.key) != Some(&slot.generation);
        if let Ok(who) = FOR.try_with(For::clone) {
            return aside(who, stale, f).await;
        }
        let permit = PERMITS.acquire().await;
        let stale = stale();
        match (permit, stale) {
            (Err(_), _) => Err(RpcError::internal("compute pool closed")),
            (_, true) => Err(RpcError::superseded()),
            (Ok(_p), false) => tokio::task::spawn_blocking(f)
                .await
                .map_err(|_| RpcError::internal("internal error")),
        }
    }

    pub fn len(&self) -> usize {
        self.gens.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Free slots and the slot count (diagnostics).
pub fn stats() -> (usize, usize) {
    (PERMITS.available_permits(), workers())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;
    use std::time::Instant;

    use super::*;

    /// Computes till it is stopped.
    fn forever(at: Arc<AtomicUsize>) {
        struct Out(Arc<AtomicUsize>);
        impl Drop for Out {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Relaxed);
            }
        }
        at.fetch_add(1, Relaxed);
        let _out = Out(at);
        let (stop, t) = (aside::here(), Instant::now());
        while t.elapsed() < Duration::from_secs(20) {
            stop.check();
        }
        panic!("nobody stopped it");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_given_up_ends_before_the_next_begins() {
        let (callers, at) = (Callers::default(), Arc::new(AtomicUsize::new(0)));
        let a = callers.get("a");
        let t = Instant::now();
        // asked for and given up again and again: never two at once
        for _ in 0..20 {
            let (a, at2) = (a.clone(), at.clone());
            let asked = tokio::spawn(on_behalf(a, true, compute(move || forever(at2))));
            tokio::time::sleep(Duration::from_millis(10)).await;
            assert!(at.load(Relaxed) <= 1);
            asked.abort();
        }
        // the user waits for none of that, nor does somebody else for all of it
        assert_eq!(compute(|| aside::here().check()).await.ok(), Some(()));
        let b = callers.get("b");
        assert_eq!(on_behalf(b, true, compute(|| 5)).await.ok(), Some(5));
        assert_eq!(at.load(Relaxed), 0);
        assert!(t.elapsed() < Duration::from_secs(15), "{:?}", t.elapsed());
        assert!(callers.get("a").spent() >= callers.get("b").spent());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn askers_take_turns() {
        let (callers, order) = (Callers::default(), Arc::new(Mutex::new(Vec::new())));
        let ask = |name: &'static str| {
            let (caller, order) = (callers.get(name), order.clone());
            tokio::spawn(on_behalf(caller, false, async move {
                compute(move || {
                    order.lock().push(name);
                    std::thread::sleep(Duration::from_millis(40));
                })
                .await
                .unwrap();
            }))
        };
        let mut all: Vec<_> = (0..6).map(|_| ask("greedy")).collect();
        tokio::time::sleep(Duration::from_millis(20)).await;
        all.push(ask("other"));
        for t in all {
            t.await.unwrap();
        }
        let at = order.lock().iter().position(|n| *n == "other").unwrap();
        assert!(at <= 2, "{:?}", order.lock());
    }

    /// The tasks of two requests start in any order: the one that came in last is answered.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_newest_is_the_one_that_came_in_last() {
        let latest: Arc<Latest<&str>> = Arc::default();
        let ask = |place| {
            let latest = latest.clone();
            tokio::spawn(in_order(place, async move {
                latest.run("k", move || place).await
            }))
        };
        let a_while = || tokio::time::sleep(Duration::from_millis(30));
        let (older, newer) = (next_in_line(), next_in_line());
        let busy = PERMITS.acquire_many(workers() as u32).await.unwrap();
        let second = ask(newer);
        a_while().await;
        let first = ask(older);
        a_while().await;
        drop(busy);
        assert_eq!(second.await.unwrap().ok(), Some(newer));
        assert_eq!(first.await.unwrap().unwrap_err().code, -32800);
        assert!(latest.is_empty());

        // one that is given up late takes nothing with it that isn't its own
        let busy = PERMITS.acquire_many(workers() as u32).await.unwrap();
        let (old, gone) = (ask(next_in_line()), next_in_line());
        a_while().await;
        let gone = ask(gone);
        a_while().await;
        gone.abort();
        a_while().await;
        let last = next_in_line();
        let wanted = ask(last);
        a_while().await;
        old.abort();
        a_while().await;
        drop(busy);
        assert_eq!(wanted.await.unwrap().ok(), Some(last));
        assert!(latest.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_panic_is_an_error_and_the_next_one_works() {
        let c = Callers::default().get("a");
        let r = on_behalf(c.clone(), true, compute(|| panic!("oh"))).await;
        assert_eq!(r.map(|()| 0).unwrap_err().message, "internal error");
        let latest = Latest::new();
        let r = on_behalf(c, true, latest.run((), rayon_threads)).await;
        assert_eq!(r.ok(), Some(aside::threads()));
        assert!(latest.is_empty());
    }

    fn rayon_threads() -> usize {
        // (a job runs on the few threads: seen by their names)
        let name = std::thread::current().name().unwrap_or("").to_owned();
        assert!(name.starts_with("aside-"), "{name}");
        aside::threads()
    }
}
