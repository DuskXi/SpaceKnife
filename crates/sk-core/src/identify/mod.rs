//! What a file is, from its contents (docs/identify.md): only for the files the user asks about,
//! never as part of a scan.
//!
//! `sk_identify` draws the conclusion from bytes; this module gets them, and is where the promises
//! about reading are kept:
//!
//! * at most 4 KB from each end of a file ([`open::read`]), and for the details of a few formats up
//!   to 16 pages of 4 KB more (`sk_identify::source`); the bytes are dropped at once, only the
//!   conclusion is kept or passed on;
//! * nothing whose contents are not on this computer is opened (`crate::cloud`), nothing but plain
//!   files, no link is followed, and the time of last access stays as it was where the system lets
//!   us;
//! * the disk's load limit holds, and the work runs at low priority on threads of its own, a few
//!   at a time; it stops between two files when it is called off;
//! * the model (3 MB of memory) is loaded for the first file that needs it and let go after a
//!   minute without work ([`Keeper`]).
//!
//! A conclusion is remembered for a file as long as its identity, size and time of change stay the
//! same, so asking again reads nothing.

mod open;
mod words;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use sk_identify::details::Details;
use sk_identify::model::Model;
use sk_identify::source::Source;
use sk_identify::{Guess, Sample};
use sk_protocol::identify::{IdentifiedFile, IdentifyState};
use sk_protocol::place::PlaceKind;

use crate::io::{IoGovernor, IoRegistry, Permit};

/// Files looked at together.
const WORKERS: usize = 4;
/// Conclusions remembered.
const REMEMBERED: usize = 4096;
/// The model is let go after this long without a file that needs it.
const KEEP_MODEL: Duration = Duration::from_secs(60);

/// A file to look at.
#[derive(Clone, Debug)]
pub struct Item {
    pub path: PathBuf,
    /// Its node in a scan, passed on to the answer
    pub node: Option<u32>,
    /// The scan has it on this computer (`cloud::contents_here`); true without a scan. The file
    /// itself is asked again before it is opened.
    pub here: bool,
}

impl Item {
    pub fn path(path: impl Into<PathBuf>) -> Item {
        Item {
            path: path.into(),
            node: None,
            here: true,
        }
    }
}

/// How the work is held back and called off.
#[derive(Default)]
pub struct Pace<'a> {
    /// The disks' load limits; None: none
    pub io: Option<&'a IoRegistry>,
    pub cancelled: Option<&'a (dyn Fn() -> bool + Sync)>,
    /// Called after each file with the number done so far, from the working threads
    pub done: Option<&'a (dyn Fn(usize) + Sync)>,
}

/// Looks at the files; the answers are in their order. None: called off.
pub fn identify(items: &[Item], pace: &Pace<'_>) -> Option<Vec<IdentifiedFile>> {
    let cancelled = || pace.cancelled.is_some_and(|c| c());
    let folders = Folders::new(pace.io);
    let answers: Vec<Mutex<Option<IdentifiedFile>>> = items.iter().map(|_| None.into()).collect();
    let (next, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let work = || {
        // these threads do nothing else and end with the batch
        crate::io::set_thread_low_io_priority(true);
        calm();
        while !cancelled() {
            let i = next.fetch_add(1, Ordering::Relaxed);
            let Some(item) = items.get(i) else { return };
            let Some(answer) = one(item, &folders, &cancelled) else {
                return;
            };
            *answers[i].lock() = Some(answer);
            let n = done.fetch_add(1, Ordering::Relaxed) + 1;
            if let Some(f) = pace.done {
                f(n);
            }
        }
    };
    let cpus = std::thread::available_parallelism().map_or(1, |n| n.get());
    let workers = (cpus / 2).clamp(1, WORKERS).min(items.len());
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(work);
        }
    });
    answers.into_iter().map(Mutex::into_inner).collect()
}

/// One file; None: called off.
fn one(item: &Item, folders: &Folders<'_>, cancelled: &dyn Fn() -> bool) -> Option<IdentifiedFile> {
    let ext = extension_of(&item.path);
    let folder = folders.of(&item.path);
    let looked = if !item.here || folder.online {
        Err((IdentifyState::Online, String::new()))
    } else {
        // the disk's turn: for the reading only, not for the thinking after it
        let _permit = folder.gate.as_ref().and_then(|g| turn(g, cancelled));
        if cancelled() {
            return None;
        }
        open::read(&item.path, |key| MEMORY.lock().get(key, &ext))
    };
    let looked = match looked {
        Ok(open::Read::Known(found)) => Ok(found),
        Ok(open::Read::Fresh(key, bytes, file)) => {
            // each page further on waits for the disk's turn as well
            let mut fetch = |at: u64, n: usize| {
                let _permit = folder.gate.as_ref().and_then(|g| turn(g, cancelled));
                if cancelled() {
                    return Vec::new();
                }
                open::page(&file, at, n)
            };
            let sample = bytes.sample();
            let mut source = Source::new(&sample, &mut fetch).stopping(cancelled);
            let (guess, details) = sk_identify::look(&mut source, &ext, |x| MODEL.get().scores(x));
            if cancelled() {
                return None; // the pages may be missing: nothing to remember
            }
            let found = (guess, Arc::new(details));
            MEMORY.lock().put(key, &ext, found.clone());
            Ok(found)
        }
        Err(why) => Err(why),
    };
    Some(words::answer(item, &ext, looked))
}

/// Waits for the disk's turn. None: called off, or a scan of the disk is paused. That was said to
/// the scan, and this was asked for now: it does not wait for it.
fn turn(gate: &Arc<IoGovernor>, cancelled: &dyn Fn() -> bool) -> Option<Permit> {
    while !cancelled() && !gate.paused() {
        // in short waits: the governor calls the closure under its own lock, so it can't ask there
        // whether it is paused
        let end = Instant::now() + Duration::from_millis(500);
        let permit = gate.permit_until(&|| cancelled() || Instant::now() >= end);
        if permit.is_some() {
            return permit;
        }
    }
    None
}

/// The extension as the classes have it: lower case, without the dot; none for ".name".
fn extension_of(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

// --------------------------------------------------------------------------- folders

/// What holds for all files of one folder, asked once per batch.
#[derive(Clone, Default)]
struct Folder {
    /// On a cloud service's drive: every read would fetch from there
    online: bool,
    gate: Option<Arc<IoGovernor>>,
}

struct Folders<'a> {
    io: Option<&'a IoRegistry>,
    known: Mutex<HashMap<PathBuf, Folder>>,
}

impl<'a> Folders<'a> {
    fn new(io: Option<&'a IoRegistry>) -> Folders<'a> {
        Folders {
            io,
            known: Mutex::default(),
        }
    }

    fn of(&self, path: &Path) -> Folder {
        let Some(dir) = path.parent().filter(|_| open::plain(path)) else {
            return Folder::default();
        };
        if let Some(f) = self.known.lock().get(dir) {
            return f.clone();
        }
        // asks the system: not under the lock
        let place = crate::place::gvfs_place(&dir.to_string_lossy())
            .map(|p| p.kind)
            .or_else(|| crate::volume::volume_for(dir).ok().map(|v| v.place));
        let folder = Folder {
            online: place == Some(PlaceKind::Cloud),
            gate: self.io.map(|io| io.governor_for_path(dir)),
        };
        self.known.lock().insert(dir.to_owned(), folder.clone());
        folder
    }
}

/// Lets other work go first: this thread, for the rest of its life.
fn calm() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
        };
        // SAFETY: the pseudo handle of this thread.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) };
    }
    #[cfg(target_os = "macos")]
    // SAFETY: no pointers; it is about the calling thread.
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0)
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    // SAFETY: no pointers; on Linux 0 is the calling thread, not the process.
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS as _, 0, 10)
    };
}

// --------------------------------------------------------------------------- memory

/// A file as it was: the volume and its number there, size and time of change.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Key {
    volume: u64,
    file: u128,
    size: u64,
    changed: Option<std::time::SystemTime>,
}

/// What is known of a file: its type and the details.
type Found = (Guess, Arc<Details>);

/// The last conclusions. The extension is part of the key: it takes part in the conclusion, and a
/// renamed file is the same file.
#[derive(Default)]
struct Memory {
    known: HashMap<(Key, String), Found>,
    order: VecDeque<(Key, String)>,
}

impl Memory {
    fn get(&self, key: &Key, ext: &str) -> Option<Found> {
        self.known.get(&(*key, ext.to_owned())).cloned()
    }

    fn put(&mut self, key: Key, ext: &str, found: Found) {
        let key = (key, ext.to_owned());
        if self.known.insert(key.clone(), found).is_none() {
            self.order.push_back(key);
        }
        while self.order.len() > REMEMBERED {
            if let Some(old) = self.order.pop_front() {
                self.known.remove(&old);
            }
        }
    }
}

static MEMORY: LazyLock<Mutex<Memory>> = LazyLock::new(Mutex::default);

/// Holds the model while it is in use.
struct Keeper {
    keep: Duration,
    slot: Mutex<Option<(Arc<Model>, Instant)>>,
}

static MODEL: Keeper = Keeper::new(KEEP_MODEL);

impl Keeper {
    const fn new(keep: Duration) -> Keeper {
        Keeper {
            keep,
            slot: Mutex::new(None),
        }
    }

    fn get(&'static self) -> Arc<Model> {
        let mut slot = self.slot.lock();
        if let Some((model, used)) = &mut *slot {
            *used = Instant::now();
            return model.clone();
        }
        let model = Arc::new(Model::load());
        *slot = Some((model.clone(), Instant::now()));
        drop(slot);
        // a thread that waits for the end of the work, and ends with it
        let watch = move || {
            let mut wait = self.keep;
            loop {
                std::thread::sleep(wait);
                let mut slot = self.slot.lock();
                let Some((_, used)) = &*slot else { return };
                let idle = used.elapsed();
                if idle >= self.keep {
                    *slot = None;
                    return;
                }
                wait = self.keep - idle;
            }
        };
        if std::thread::Builder::new()
            .name("identify-idle".into())
            .spawn(watch)
            .is_err()
        {
            *self.slot.lock() = None; // no thread to let it go later: it is loaded again
        }
        model
    }
}

/// The two ends of a file, for as long as it takes to look at them.
struct Ends {
    head: Vec<u8>,
    /// None: the file is no longer than the head
    tail: Option<Vec<u8>>,
    size: u64,
}

impl Ends {
    fn sample(&self) -> Sample<'_> {
        Sample {
            head: &self.head,
            tail: self.tail.as_ref().unwrap_or(&self.head),
            size: self.size,
        }
    }
}

#[cfg(test)]
mod tests;
