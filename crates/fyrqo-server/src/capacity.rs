//! Server capacity (RFC 0026): `workers` worker threads, a CPU reserve and a bounded queue. While the process's CPU
//! share is above `1 - reserve`, a new request waits in the queue instead of starting; running ones go on, and the
//! internal endpoints (health, readiness, metrics, profile) answer at once. A full queue answers `503` with
//! `Retry-After`. Below the limit nothing waits: admission is one atomic read. `fyrqo/serve` does the same per worker.

use crate::args::{Args, parse_args};
use crate::options::ServeOptions;
use fyrqo::Response;
use fyrqo::defaults as d;
use http::{HeaderValue, header};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use tokio::sync::oneshot;

/// `server.workers`: every core the process may use, or a count.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workers {
    Auto,
    Count(usize),
}

/// A `--workers` or `FYRQO_WORKERS` value: `auto` or a whole number from 1.
pub fn parse_workers(value: &str) -> Option<Workers> {
    if value == "auto" {
        return Some(Workers::Auto);
    }
    value.parse::<usize>().ok().filter(|n| *n >= 1).map(Workers::Count)
}

/// The cores this process may use (`available_parallelism` follows a container's CPU limit).
pub fn cores() -> usize {
    std::thread::available_parallelism().map_or(1, std::num::NonZero::get)
}

/// Measure admission against actual CPU time, including sub-core cgroup v2 quotas.
fn cpu_allowance(cores: f64) -> f64 {
    let Ok(membership) = std::fs::read_to_string("/proc/self/cgroup") else { return cores };
    let Some(relative) = membership.lines().find_map(|s| s.strip_prefix("0::/")) else { return cores };
    let root = std::path::Path::new("/sys/fs/cgroup");
    let mut path = root.to_owned();
    if relative.split('/').all(|p| p != ".." && p != ".") {
        path.push(relative.trim_start_matches('/'));
    }
    path.ancestors().take_while(|p| p.starts_with(root)).fold(cores, |available, dir| {
        let Ok(limit) = std::fs::read_to_string(dir.join("cpu.max")) else { return available };
        cpu_limit(available, &limit)
    })
}

fn cpu_limit(cores: f64, text: &str) -> f64 {
    let mut fields = text.split_whitespace();
    let mut number = || fields.next().and_then(|s| s.parse::<f64>().ok()).filter(|n| *n > 0.0);
    match (number(), number()) {
        (Some(quota), Some(period)) => cores.min(quota / period),
        _ => cores,
    }
}

/// Worker threads: `--workers`, then `FYRQO_WORKERS`, then `server.workers`, then `'auto'`. A variable that is not
/// a count is said, and skipped.
pub fn worker_threads(options: &ServeOptions, args: &Args) -> usize {
    let from_env = std::env::var(d::ENV_WORKERS).ok().filter(|v| !v.is_empty()).and_then(|v| {
        let w = parse_workers(&v);
        if w.is_none() {
            eprintln!("[fyrqo] {}=\"{v}\" is not auto or a whole number from 1: ignored", d::ENV_WORKERS);
        }
        w
    });
    let from_options = match &options.workers {
        Some(serde_json::Value::String(s)) => parse_workers(s),
        Some(serde_json::Value::Number(n)) => {
            n.as_u64().and_then(|n| usize::try_from(n).ok()).filter(|n| *n >= 1).map(Workers::Count)
        }
        _ => None,
    };
    match args.workers.or(from_env).or(from_options).or_else(|| parse_workers(d::SERVER_WORKERS)) {
        Some(Workers::Count(n)) => n,
        _ => cores(),
    }
}

/// The stack of a thread that runs an app's code: functions that call themselves go about as deep as in JavaScript.
/// The system gives a thread the memory it really uses.
const STACK_BYTES: usize = 8 * 1024 * 1024;

/// The threads an app runs on.
pub fn threads() -> tokio::runtime::Builder {
    let mut threads = tokio::runtime::Builder::new_multi_thread();
    threads.enable_all().thread_stack_size(STACK_BYTES);
    threads
}

/// The tokio runtime a server runs on: `workers` worker threads. Flag errors are reported by `serve`.
pub fn runtime(options: &ServeOptions, argv: &[String]) -> std::io::Result<tokio::runtime::Runtime> {
    let args = parse_args(argv.to_vec()).unwrap_or_default();
    threads().worker_threads(worker_threads(options, &args)).build()
}

/// What admits requests: the limit on those running, the ones running, and the ones waiting.
pub struct Capacity {
    /// Requests that may run at once; `usize::MAX` while the share is below the target.
    limit: AtomicUsize,
    running: AtomicUsize,
    waiting: Mutex<VecDeque<oneshot::Sender<()>>>,
    /// `waiting.len()`, read without the lock.
    queued: AtomicUsize,
    queue: usize,
    target: f64,
}

/// A request let in; dropping it lets the next one in.
pub struct Permit<'a>(&'a Capacity);

impl Drop for Permit<'_> {
    fn drop(&mut self) {
        self.0.release();
    }
}

/// A request in the queue. Dropped (the client left) after it was let in but before it ran, it gives its slot back.
struct Waiting<'a> {
    capacity: &'a Capacity,
    rx: oneshot::Receiver<()>,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.rx.close();
        if self.rx.try_recv().is_ok() {
            self.capacity.release();
        }
    }
}

impl Capacity {
    pub fn new(reserve: f64, queue: usize) -> Capacity {
        Capacity {
            limit: AtomicUsize::new(usize::MAX),
            running: AtomicUsize::new(0),
            waiting: Mutex::new(VecDeque::new()),
            queued: AtomicUsize::new(0),
            queue,
            target: 1.0 - reserve,
        }
    }

    /// From `reserve` and `queue`; `None` with `reserve: 0`.
    pub fn from_options(options: &ServeOptions) -> Option<Capacity> {
        let reserve = options.reserve.unwrap_or(d::SERVER_RESERVE);
        let queue = usize::try_from(options.queue.unwrap_or(d::SERVER_QUEUE)).unwrap_or(usize::MAX);
        (reserve > 0.0).then(|| Capacity::new(reserve, queue))
    }

    pub fn limit(&self) -> usize {
        self.limit.load(Ordering::SeqCst)
    }
    pub fn running(&self) -> usize {
        self.running.load(Ordering::SeqCst)
    }
    pub fn waiting(&self) -> usize {
        self.queued.load(Ordering::SeqCst)
    }

    /// Lets a request in now, or once a slot is free; `None` when the queue is full (answer 503).
    pub async fn admit(&self) -> Option<Permit<'_>> {
        if self.limit.load(Ordering::Relaxed) == usize::MAX {
            self.running.fetch_add(1, Ordering::SeqCst);
            return Some(Permit(self));
        }
        let rx = {
            let mut q = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
            if self.running.load(Ordering::SeqCst) < self.limit.load(Ordering::SeqCst) {
                self.running.fetch_add(1, Ordering::SeqCst);
                return Some(Permit(self));
            }
            if q.len() >= self.queue {
                return None;
            }
            let (tx, rx) = oneshot::channel();
            q.push_back(tx);
            self.queued.store(q.len(), Ordering::SeqCst);
            rx
        };
        let mut waiting = Waiting { capacity: self, rx };
        (&mut waiting.rx).await.ok().map(|()| Permit(self))
    }

    fn release(&self) {
        self.running.fetch_sub(1, Ordering::SeqCst);
        // Taken under the lock whenever anything may wait, so a request queued as this one ends is let in.
        if self.limit.load(Ordering::SeqCst) != usize::MAX || self.queued.load(Ordering::SeqCst) > 0 {
            self.wake();
        }
    }

    /// Sets the limit by hand (tests, or a host that measures elsewhere).
    pub fn set_limit(&self, limit: usize) {
        self.limit.store(limit.max(1), Ordering::SeqCst);
        self.wake();
    }

    /// One measurement: `share` is the part of the CPU the process used since the last one (0 to 1). Above the
    /// target, the limit becomes what was running scaled down to the target; below it, it grows back the same way,
    /// and it goes when nothing waits.
    pub fn adjust(&self, share: f64) {
        let limit = self.limit();
        if share > self.target {
            let base = limit.min(self.running().max(1));
            self.limit.store(((base as f64 * self.target / share).floor() as usize).max(1), Ordering::SeqCst);
        } else if limit != usize::MAX {
            let next = if self.waiting() == 0 {
                usize::MAX
            } else {
                (limit + 1).max((limit as f64 * self.target / share.max(0.01)).ceil() as usize)
            };
            self.limit.store(next, Ordering::SeqCst);
        }
        self.wake();
    }

    fn wake(&self) {
        let mut q = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        while self.running.load(Ordering::SeqCst) < self.limit.load(Ordering::SeqCst) {
            let Some(tx) = q.pop_front() else { break };
            self.running.fetch_add(1, Ordering::SeqCst);
            // The client left while it waited.
            if tx.send(()).is_err() {
                self.running.fetch_sub(1, Ordering::SeqCst);
            }
        }
        self.queued.store(q.len(), Ordering::SeqCst);
    }
}

/// The 503 of a full queue, with `Retry-After: retry_after` seconds (`server.retryAfter`).
pub fn busy(retry_after: u64) -> Response {
    let mut r = fyrqo::json_status(&serde_json::json!({ "status": 503, "message": "Service Unavailable" }), 503);
    let h = r.headers_mut();
    h.insert(header::RETRY_AFTER, HeaderValue::from(retry_after));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// The CPU time this process has used (all threads), in seconds, from `/proc/self/stat`; `None` where there is none.
pub fn cpu_seconds() -> Option<f64> {
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    // Fields after the command name (which may hold spaces, inside parentheses): utime and stime are the 12th and
    // 13th, in clock ticks. `USER_HZ` is 100 on every Linux architecture Rust targets.
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    let ticks = fields.get(11)?.parse::<u64>().ok()? + fields.get(12)?.parse::<u64>().ok()?;
    Some(ticks as f64 / 100.0)
}

/// `server.reserveInterval`: how often the CPU share is measured (at least a millisecond).
pub fn interval(options: &ServeOptions) -> std::time::Duration {
    std::time::Duration::from_millis(options.reserve_interval.unwrap_or(d::CAPACITY_INTERVAL).max(1))
}

/// Measures the CPU share every `every` (`interval`) and feeds it to `capacity`, while it exists. Where the CPU time
/// can't be read the reserve is off, said once.
pub fn watch(capacity: &Arc<Capacity>, every: std::time::Duration) {
    let Some(first) = cpu_seconds() else {
        eprintln!("[fyrqo] this system doesn't say how much CPU the process uses: server.reserve is off");
        return;
    };
    let weak: Weak<Capacity> = Arc::downgrade(capacity);
    let cores = cpu_allowance(cores() as f64);
    tokio::spawn(async move {
        let mut last = (first, std::time::Instant::now());
        let mut tick = tokio::time::interval(every);
        tick.tick().await;
        loop {
            tick.tick().await;
            let Some(capacity) = weak.upgrade() else { return };
            let (Some(cpu), now) = (cpu_seconds(), std::time::Instant::now()) else { continue };
            let wall = now.duration_since(last.1).as_secs_f64();
            if wall > 0.0 {
                capacity.adjust((cpu - last.0) / (wall * cores));
            }
            last = (cpu, now);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn below_the_limit_nothing_waits_at_it_requests_queue_then_are_refused() {
        let c = Capacity::new(0.1, 1);
        let a = c.admit().await.unwrap();
        drop(a);
        c.set_limit(1);
        let first = c.admit().await.unwrap();
        let waiting = c.admit();
        tokio::pin!(waiting);
        let wait = std::time::Duration::from_millis(20);
        assert!(tokio::time::timeout(wait, &mut waiting).await.is_err(), "it waits");
        assert!(c.admit().await.is_none(), "the queue holds one");
        drop(first);
        let second = waiting.await;
        assert!(second.is_some());
        assert_eq!((c.running(), c.waiting()), (1, 0));
    }

    #[tokio::test]
    async fn the_limit_follows_the_share() {
        let c = Capacity::new(0.1, 10);
        let held: Vec<_> = futures_util::future::join_all((0..10).map(|_| c.admit())).await;
        c.adjust(0.5);
        assert_eq!(c.limit(), usize::MAX);
        c.adjust(1.0);
        assert_eq!(c.limit(), 9);
        drop(held);
        c.adjust(0.6);
        assert_eq!(c.limit(), usize::MAX, "nothing waits");
    }

    #[test]
    fn fractional_and_unlimited_quota() {
        assert_eq!(cpu_limit(4.0, "25000 100000"), 0.25);
        assert_eq!(cpu_limit(0.25, "max 100000"), 0.25);
        assert_eq!(cpu_limit(cpu_limit(4.0, "50000 100000"), "25000 100000"), 0.25);
        assert_eq!(cpu_limit(1.0, "200000 100000"), 1.0);
        assert_eq!(cpu_limit(2.0, "1000 0"), 2.0);
    }

    #[test]
    fn reserve_interval_sets_how_often_the_cpu_is_measured() {
        assert_eq!(interval(&ServeOptions::default()), std::time::Duration::from_millis(d::CAPACITY_INTERVAL));
        let options = ServeOptions { reserve_interval: Some(250), ..Default::default() };
        assert_eq!(interval(&options), std::time::Duration::from_millis(250));
    }

    #[test]
    fn workers() {
        assert_eq!(parse_workers("auto"), Some(Workers::Auto));
        assert_eq!(parse_workers("3"), Some(Workers::Count(3)));
        assert_eq!(parse_workers("0"), None);
        let options = ServeOptions { workers: Some(serde_json::json!(2)), ..Default::default() };
        assert_eq!(worker_threads(&options, &Args::default()), 2);
        let args = Args { workers: Some(Workers::Count(5)), ..Default::default() };
        assert_eq!(worker_threads(&options, &args), 5);
        let auto = ServeOptions { workers: Some(serde_json::json!("auto")), ..Default::default() };
        assert_eq!(worker_threads(&auto, &Args::default()), cores());
        #[cfg(target_os = "linux")]
        assert!(cpu_seconds().is_some());
    }
}
