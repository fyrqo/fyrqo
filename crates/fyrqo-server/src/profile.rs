//! `server.profile`: the process's memory, read at an endpoint, and heap profiles on request (`?heap`). A heap
//! profile needs the `memory-profile` build (`profile: { heap: true }`), where dhat counts every allocation by
//! where it was made; without it the endpoint has the readings only.

use serde_json::{Value, json};

/// `server.profile` as the server runs it.
pub struct Profile {
    pub path: String,
    /// `FYRQO_PROFILE_TOKEN`, when set.
    pub token: Option<String>,
    /// Heap profiles are served: with a token, or in `dev`.
    pub heap: bool,
    /// `Server-Timing` is sent: to requests with the token, or in `dev` when none is set.
    pub timing: bool,
    /// `profile.slow`: requests slower than this many milliseconds are logged with their phases.
    pub slow: Option<f64>,
}

/// The process's memory in bytes, as `fyrqo/serve` names it: `rss` and `peakRss` (Linux), and with the
/// `memory-profile` build, the heap dhat sees.
pub fn readings() -> Value {
    let mut o = json!({ "runtime": "rust" });
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        let kb = |name: &str| {
            status
                .lines()
                .find_map(|l| l.strip_prefix(name))
                .and_then(|v| v.trim().trim_end_matches(" kB").parse::<u64>().ok())
        };
        if let Some(v) = kb("VmRSS:") {
            o["rss"] = json!(v * 1024);
        }
        if let Some(v) = kb("VmHWM:") {
            o["peakRss"] = json!(v * 1024);
        }
    }
    #[cfg(feature = "memory-profile")]
    if let Some(h) = heap::stats() {
        o["heapUsed"] = json!(h.curr_bytes);
        o["heap"] = json!({
            "bytes": h.curr_bytes, "blocks": h.curr_blocks,
            "peakBytes": h.max_bytes, "peakBlocks": h.max_blocks,
            "totalBytes": h.total_bytes, "totalBlocks": h.total_blocks,
        });
    }
    o
}

/// The heap profile since the last one (dhat's JSON, for its viewer), when this is a `memory-profile` build.
pub fn heap_profile() -> Option<String> {
    #[cfg(feature = "memory-profile")]
    return heap::cut();
    #[cfg(not(feature = "memory-profile"))]
    None
}

#[cfg(feature = "memory-profile")]
pub mod heap {
    use std::path::PathBuf;
    use std::sync::{Mutex, OnceLock};

    static PROFILER: Mutex<Option<dhat::Profiler>> = Mutex::new(None);
    static FILE: OnceLock<PathBuf> = OnceLock::new();

    fn begin(file: &std::path::Path) -> dhat::Profiler {
        dhat::Profiler::builder().file_name(file).build()
    }

    /// Starts counting. The profile is written to `file` on `stop` and on every `cut`.
    pub fn start(file: PathBuf) {
        if let Ok(mut p) = PROFILER.lock() {
            *p = Some(begin(&file));
        }
        let _ = FILE.set(file);
    }

    /// Writes the profile so far and stops counting (at shutdown).
    pub fn stop() {
        if let Ok(mut p) = PROFILER.lock() {
            drop(p.take());
        }
    }

    pub fn stats() -> Option<dhat::HeapStats> {
        let p = PROFILER.lock().ok()?;
        p.as_ref().map(|_| dhat::HeapStats::get())
    }

    /// Writes the profile so far, reads it back and starts a new one: each covers the time since the last.
    pub fn cut() -> Option<String> {
        let file = FILE.get()?;
        let mut p = PROFILER.lock().ok()?;
        drop(p.take()?);
        let text = std::fs::read_to_string(file).ok();
        *p = Some(begin(file));
        text
    }
}
