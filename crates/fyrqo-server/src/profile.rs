//! `server.profile`: the process's memory, read at an endpoint, and heap and CPU profiles on request (`?heap`,
//! `?cpu=<seconds>`). A heap profile needs the `memory-profile` build (`profile: { heap: true }`), where dhat counts
//! every allocation by where it was made; a CPU profile the `cpu-profile` build (`profile: { cpu: true }`), where
//! pprof samples the process while one is asked for. Without them the endpoint has the readings only.

#[cfg(feature = "cpu-profile")]
mod system;

use fyrqo::defaults as d;
use serde_json::{Value, json};

/// `server.profile` as the server runs it.
pub struct Profile {
    pub path: String,
    /// `FYRQO_PROFILE_TOKEN`, when set.
    pub token: Option<String>,
    /// Heap profiles are served: with a token, or in `dev`.
    pub heap: bool,
    /// CPU profiles are served: with a token, or in `dev`.
    pub cpu: bool,
    /// `profile.cpuMaxSeconds`: the longest CPU profile one request may ask for.
    pub cpu_max: u64,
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

/// The seconds `?cpu=<seconds>` asks for: digits with an optional fraction, more than 0 and at most `max`
/// (`profile.cpuMaxSeconds`); `?cpu` alone is `PROFILE_CPU_SECONDS`. `None` for anything else (`fyrqo/serve` reads it
/// by the same rule).
pub fn cpu_seconds(value: &str, max: u64) -> Option<f64> {
    if value.is_empty() {
        return Some(d::PROFILE_CPU_SECONDS as f64);
    }
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (whole, fraction) = value.split_once('.').unwrap_or((value, "0"));
    if !digits(whole) || !digits(fraction) {
        return None;
    }
    let n: f64 = value.parse().ok()?;
    (n > 0.0 && n <= max as f64).then_some(n)
}

/// A CPU profile for `?cpu=<value>`: pprof's gzipped protobuf, or the status and message that refuse it (the same
/// as `fyrqo/serve`'s: 404 without the token outside `dev`, 400 for the seconds, 501 without a profiler, 409 while
/// one runs).
pub async fn cpu_profile(p: &Profile, value: &str) -> Result<Vec<u8>, (u16, String)> {
    if !p.cpu {
        return Err((404, "CPU profiles need FYRQO_PROFILE_TOKEN outside dev.".into()));
    }
    let Some(seconds) = cpu_seconds(value, p.cpu_max) else {
        return Err((400, format!("?cpu takes the seconds to sample: more than 0 and at most {}.", p.cpu_max)));
    };
    // Each has a lock of its own and takes the one of `backtrace` as well, in the other order: they would wait for each
    // other for ever, and with them every request.
    #[cfg(all(feature = "cpu-profile", feature = "memory-profile"))]
    if heap::counting() {
        let why =
            "CPU profiles are not available on rust while the heap is counted: build without `server.profile.heap`.";
        return Err((501, why.into()));
    }
    #[cfg(feature = "cpu-profile")]
    return cpu::sample(seconds).await;
    #[cfg(not(feature = "cpu-profile"))]
    {
        let _ = seconds;
        Err((501, "CPU profiles are not available on rust without `server.profile.cpu` (a profiling build).".into()))
    }
}

#[cfg(feature = "cpu-profile")]
mod cpu {
    use super::system;
    use fyrqo::defaults as d;
    use std::io::Write;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// One CPU profile at a time: the profiler (its timer signal) is the process's.
    static SAMPLING: AtomicBool = AtomicBool::new(false);

    /// Lets the next profile start when this one ends, however it ends (a client that goes away drops it).
    struct Turn;
    impl Drop for Turn {
        fn drop(&mut self) {
            SAMPLING.store(false, Ordering::Release);
        }
    }

    /// Samples the process for `seconds`, then builds the profile on the blocking pool (symbols are resolved there).
    pub async fn sample(seconds: f64) -> Result<Vec<u8>, (u16, String)> {
        if SAMPLING.swap(true, Ordering::AcqRel) {
            return Err((409, "A CPU profile is already running; ask again when it ends.".into()));
        }
        let turn = Turn;
        let hz = i32::try_from(1_000_000 / d::PROFILE_CPU_SAMPLE_US.max(1)).unwrap_or(i32::MAX);
        // pprof's advice: it walks no stack from inside these. The unwinder may wait there for a lock that the thread
        // it stopped holds, and the frames can't always be walked. `system` counts these samples.
        let guard = pprof::ProfilerGuardBuilder::default()
            .frequency(hz)
            .blocklist(&system::LIBRARIES)
            .build()
            .map_err(|e| (501, format!("CPU profiles are not available on rust: {e}")))?;
        system::count();
        tokio::time::sleep(std::time::Duration::from_secs_f64(seconds)).await;
        let built = tokio::task::spawn_blocking(move || {
            let _turn = turn;
            encode(&guard)
        })
        .await;
        built.map_err(|e| e.to_string()).and_then(|r| r).map_err(|e| (500, format!("The CPU profile failed: {e}")))
    }

    /// The profile as pprof reads it: the `perftools.profiles.Profile` protobuf, gzipped.
    fn encode(guard: &pprof::ProfilerGuard<'_>) -> Result<Vec<u8>, String> {
        use pprof::protos::Message;
        let mut report =
            guard.report().frames_post_processor(system::without_signal).build().map_err(|e| e.to_string())?;
        report.data.extend(system::counted());
        let profile = report.pprof().map_err(|e| e.to_string())?;
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(&profile.encode_to_vec()).map_err(|e| e.to_string())?;
        gz.finish().map_err(|e| e.to_string())
    }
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

    /// Whether allocations are counted now.
    pub fn counting() -> bool {
        PROFILER.lock().is_ok_and(|p| p.is_some())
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
