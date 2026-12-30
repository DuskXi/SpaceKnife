//! Work for somebody who isn't at the screen: a plugin's questions, an assistant's. It is done
//! aside, on threads of its own that are few and stand back for everything else, one job at a time,
//! so that however much is asked for, the computer stays the user's. A job can be stopped while it
//! runs, and what it cost is known.
//!
//! Stopping works by looking: a long loop takes [`here`] when it begins and calls [`Stop::check`]
//! now and then. That leaves the job by unwinding (no panic: nothing is logged), so it is only for
//! work that changes nothing others see. For the user's own work `here` never stops anything.
//! A parallel loop has pieces of some thousand rounds at least (`with_min_len`): those that have not
//! begun are still handed out one by one, each to stop at once.

use std::cell::RefCell;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// How a job ends that was stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stopped {
    /// nobody waits for it any more
    Unwanted,
    /// it took too long
    TooLong,
}

/// The way to stop a job.
#[derive(Clone, Default)]
pub struct Stop(Option<Arc<Flag>>);

struct Flag {
    set: AtomicBool,
    until: Instant,
}

impl Stop {
    /// Stops by itself after `longest`.
    pub fn within(longest: Duration) -> Stop {
        Stop(Some(Arc::new(Flag {
            set: AtomicBool::new(false),
            until: Instant::now() + longest,
        })))
    }

    pub fn stop(&self) {
        if let Some(f) = &self.0 {
            f.set.store(true, Relaxed);
        }
    }

    /// Goes no further when the job was stopped. For every few thousand rounds of a loop.
    #[inline]
    pub fn check(&self) {
        let Some(f) = &self.0 else { return };
        if f.set.load(Relaxed) {
            resume_unwind(Box::new(Stopped::Unwanted));
        }
        if Instant::now() >= f.until {
            resume_unwind(Box::new(Stopped::TooLong));
        }
    }

    /// [`Stop::check`] in every 16384th round.
    #[inline(always)]
    pub fn check_at(&self, round: usize) {
        if round & 0x3fff == 0 {
            self.check();
        }
    }
}

thread_local! {
    static HERE: RefCell<Option<Stop>> = const { RefCell::new(None) };
}

/// What stops the job this thread is at. Taken where a computation begins: the threads that help
/// with it don't have it.
pub fn here() -> Stop {
    HERE.with_borrow(Clone::clone).unwrap_or_default()
}

/// Whether this thread is at work aside: it may be slow, so it holds no lock meanwhile that the
/// user's own work waits for.
pub fn is_aside() -> bool {
    std::thread::current()
        .name()
        .is_some_and(|n| n.starts_with(NAME))
}

/// The user's own work, with everything the computer has, that can be stopped all the same.
pub fn stoppable<T>(stop: &Stop, f: impl FnOnce() -> T) -> Result<T, Stopped> {
    caught(|| with(stop, f))
}

/// Runs `f` on this thread; [`here`] gives `stop` there.
fn with<T>(stop: &Stop, f: impl FnOnce() -> T) -> T {
    struct Back(Option<Stop>);
    impl Drop for Back {
        fn drop(&mut self) {
            HERE.set(self.0.take());
        }
    }
    let _back = Back(HERE.replace(Some(stop.clone())));
    stop.check();
    f()
}

/// Whether what was caught is a job being stopped: whoever catches panics lets it pass.
pub fn is_stop(caught: &(dyn std::any::Any + Send)) -> bool {
    caught.is::<Stopped>()
}

/// Threads of the pool: about a quarter of what this process may use.
pub fn threads() -> usize {
    (sk_native::cpus::usable() / 4).clamp(1, 16)
}

const NAME: &str = "aside-";

struct Pool {
    threads: rayon::ThreadPool,
    /// held while a job runs: the processor time all of them had used after the last one
    used: Mutex<u64>,
}

static POOL: LazyLock<Option<Pool>> = LazyLock::new(|| {
    let threads = rayon::ThreadPoolBuilder::new()
        .num_threads(threads())
        .thread_name(|i| format!("{NAME}{i}"))
        .start_handler(|_| sk_native::threads::stand_back())
        .build()
        .inspect_err(|e| tracing::error!("no threads for work aside: {e}"))
        .ok()?;
    Some(Pool {
        threads,
        used: Mutex::new(0),
    })
});

/// Does `f` aside (blocking until it is done, and before that until what runs there is), and says
/// what processor time it took.
pub fn run<T: Send>(stop: &Stop, f: impl FnOnce() -> T + Send) -> (Result<T, Stopped>, Duration) {
    let job = || with(stop, f);
    let Some(pool) = &*POOL else {
        return (caught(job), Duration::ZERO);
    };
    let mut used = pool.used.lock();
    let out = catch_unwind(AssertUnwindSafe(|| pool.threads.install(job)));
    let now: u64 = pool
        .threads
        .broadcast(|_| sk_native::threads::used_ns())
        .iter()
        .sum();
    let took = Duration::from_nanos(now.saturating_sub(*used));
    *used = now;
    drop(used);
    (caught(|| out.unwrap_or_else(|e| resume_unwind(e))), took)
}

fn caught<T>(f: impl FnOnce() -> T) -> Result<T, Stopped> {
    catch_unwind(AssertUnwindSafe(f)).map_err(|e| match e.downcast::<Stopped>() {
        Ok(s) => *s,
        Err(e) => resume_unwind(e),
    })
}

#[cfg(test)]
mod tests {
    use rayon::prelude::*;

    use super::*;

    #[test]
    fn a_job_has_few_threads_and_is_paid_for() {
        let stop = Stop::within(Duration::from_secs(60));
        let (n, took) = run(&stop, || {
            assert_eq!(rayon::current_num_threads(), threads());
            let t = Instant::now();
            (0..threads() * 2).into_par_iter().for_each(|_| {
                while t.elapsed() < Duration::from_millis(200) {
                    std::hint::black_box((0..1000u64).sum::<u64>());
                }
            });
            7
        });
        assert_eq!(n, Ok(7));
        assert!(took > Duration::ZERO);
        // the next one pays for itself only (counted in ticks, by the system: some of them for a little)
        let idle = (0..3).map(|_| run(&stop, || std::thread::sleep(Duration::from_millis(50))).1);
        let idle = idle.min().unwrap();
        assert!(idle < took, "{idle:?} {took:?}");
    }

    #[test]
    fn a_job_stops_in_the_middle() {
        let stop = Stop::within(Duration::from_secs(60));
        let s = stop.clone();
        let t = std::thread::spawn(move || {
            run(&s, || {
                let stop = here();
                let all = (0..1usize << 40).into_par_iter();
                all.with_min_len(1 << 32).for_each(|i| {
                    stop.check_at(i);
                    std::hint::black_box(i);
                });
            })
            .0
        });
        std::thread::sleep(Duration::from_millis(100));
        stop.stop();
        assert_eq!(t.join().unwrap(), Err(Stopped::Unwanted));
        // and by itself; whoever runs next is not stopped
        let short = Stop::within(Duration::from_millis(30));
        let forever = || {
            loop {
                here().check();
            }
        };
        assert_eq!(run::<()>(&short, forever).0, Err(Stopped::TooLong));
        assert_eq!(run(&Stop::default(), || here().check()).0, Ok(()));
        here().check();
        assert_eq!(
            (run(&short, is_aside).0, is_aside()),
            (Err(Stopped::TooLong), false)
        );
        assert_eq!(run(&Stop::default(), is_aside).0, Ok(true));
    }

    #[test]
    fn a_panic_stays_one() {
        let hit = catch_unwind(|| run(&Stop::default(), || panic!("oh")).0.is_ok());
        assert!(!is_stop(&*hit.unwrap_err()));
        assert_eq!(run(&Stop::default(), || 1).0, Ok(1));
    }
}
