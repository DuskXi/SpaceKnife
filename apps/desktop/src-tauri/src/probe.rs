//! Only in builds of the isolation tests (feature `probe`, never in a release;
//! tests/plugins/isolation/run.mjs): asks the window's page every 100 ms for an answer and writes
//! how long each took, in ms, to the file `SPACEKNIFE_PROBE` names, with how large the page is, whether
//! it has the keyboard and how many keys it has heard; and on Windows, with `SPACEKNIFE_PROBE_CLICK`,
//! clicks into the open plugin's view now and then, as a user would.

use std::collections::HashMap;
use std::io::Write as _;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

static SENT: Mutex<Option<HashMap<u64, Instant>>> = Mutex::new(None);
static FILE: Mutex<Option<std::fs::File>> = Mutex::new(None);

/// What the page says of itself ([`probe_pong`]).
const ASK: &str = "((k) => window.__TAURI_INTERNALS__?.invoke('probe_pong', { n: #, page: [\
    Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio), \
    +document.hasFocus(), k.n].join(' ') }))\
    (window.__skKeys ??= (() => { const k = { n: 0 }; \
    addEventListener('keydown', () => k.n++, true); return k; })())";

#[tauri::command]
pub fn probe_pong(n: u64, page: String) {
    let sent = SENT.lock().unwrap().as_mut().and_then(|s| s.remove(&n));
    if let (Some(t), Some(f)) = (sent, FILE.lock().unwrap().as_mut()) {
        let _ = writeln!(f, "{} {page}", t.elapsed().as_millis());
    }
}

pub fn start(app: &AppHandle) {
    let Some(path) = std::env::var_os("SPACEKNIFE_PROBE") else {
        return;
    };
    *FILE.lock().unwrap() = std::fs::File::create(path).ok();
    *SENT.lock().unwrap() = Some(HashMap::new());
    let app = app.clone();
    let clicks = std::env::var_os("SPACEKNIFE_PROBE_CLICK").is_some();
    std::thread::spawn(move || {
        let mut n = 0u64;
        loop {
            n += 1;
            if let Some(s) = SENT.lock().unwrap().as_mut() {
                s.insert(n, Instant::now());
            }
            if let Some(w) = app.get_webview_window(crate::window::MAIN) {
                let _ = w.eval(ASK.replace('#', &n.to_string()));
            }
            if clicks && n.is_multiple_of(17) {
                let _ = app.run_on_main_thread(crate::plugin_view::click);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
}
