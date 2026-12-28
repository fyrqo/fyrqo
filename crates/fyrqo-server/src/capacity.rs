//! Server capacity (RFC 0026): `workers` worker threads, a reserve of CPU and memory, and a bounded queue. While the
//! machine is fuller than `1 - reserve`, a new request waits in the queue instead of starting, for `queueTime` at most;
//! running ones go on, and the internal endpoints (health, readiness, metrics, profile) answer at once. A full queue
//! answers `503` with `Retry-After`. Below the limit nothing waits: admission is a few atomic reads. `fyrqo/serve` does
//! the same per worker.
//!
//! Of quick requests a number may start in each millisecond ([`pace`]). For those that compute for long there is a limit
//! on how many run, which follows the measured share. No thread sleeps for either.
//!
//! With fewer worker threads than cores the process's share stays low however busy they are. When they are, and the
//! server is late, nobody has an answer meanwhile, a health check neither: as long as a task can run, tokio looks at the
//! connections after 61 of them only. Then as many requests start at once as there are workers, each after that look.
//! A count of those running can't do that: a page that only computes is done before the next request is read.
//!
//! `server.limits.requests` is a limit on those running that always holds, beside the measured one (RFC 0045). The worker
//! threads share it.

use crate::args::{Args, parse_args};
use crate::options::ServeOptions;
use fyrqo::Response;
use fyrqo::defaults as d;
use http::{HeaderValue, header};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::sync::oneshot;

mod machine;
mod pace;
mod watch;
pub use watch::watch;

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

/// What a file of cgroup v2 says for this process and for each group around it.
fn group_limits(file: &str) -> Vec<String> {
    let Ok(membership) = std::fs::read_to_string("/proc/self/cgroup") else { return Vec::new() };
    let Some(relative) = membership.lines().find_map(|s| s.strip_prefix("0::/")) else { return Vec::new() };
    let root = std::path::Path::new("/sys/fs/cgroup");
    let mut path = root.to_owned();
    if relative.split('/').all(|p| p != ".." && p != ".") {
        path.push(relative.trim_start_matches('/'));
    }
    let groups = path.ancestors().take_while(|p| p.starts_with(root));
    groups.filter_map(|dir| std::fs::read_to_string(dir.join(file)).ok()).collect()
}

/// Measure admission against actual CPU time, including sub-core cgroup v2 quotas.
fn cpu_allowance(cores: f64) -> f64 {
    group_limits("cpu.max").iter().fold(cores, |available, limit| cpu_limit(available, limit))
}

/// Bytes of memory that this process may use: those of the machine, or the least that a group around it allows. 0 where
/// the system does not say it.
pub(crate) fn memory() -> u64 {
    let info = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let total = info.lines().find_map(|line| line.strip_prefix("MemTotal:")?.trim().strip_suffix(" kB")?.parse().ok());
    let limits = group_limits("memory.max").into_iter().filter_map(|limit| limit.trim().parse().ok());
    limits.fold(total.unwrap_or(0_u64) * 1024, u64::min)
}

/// How many processes, threads included, this one and its children may be: the least of what the user, the machine and a
/// group they are in allow. `u64::MAX` where nothing says so.
#[cfg(all(unix, feature = "beside"))]
pub(crate) fn processes() -> u64 {
    let limits = std::fs::read_to_string("/proc/self/limits").unwrap_or_default();
    let user =
        limits.lines().find_map(|line| line.strip_prefix("Max processes")?.split_whitespace().next()?.parse().ok());
    let machine = std::fs::read_to_string("/proc/sys/kernel/pid_max").ok();
    let all = group_limits("pids.max").into_iter().chain(machine).filter_map(|limit| limit.trim().parse().ok());
    all.fold(user.unwrap_or(u64::MAX), u64::min)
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

/// The processors that the server does not leave free (`server.reserve`): at least one.
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
pub(crate) fn unreserved(reserve: Option<f64>) -> usize {
    ((cores() as f64 * (1.0 - reserve.unwrap_or(d::SERVER_RESERVE))) as usize).max(1)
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

/// The tokio runtime a server runs on: `workers` worker threads, and what looks after them. Flag errors are reported by
/// `serve`. The process may have as many files open from here on as its system lets it.
pub fn runtime(options: &ServeOptions, argv: &[String]) -> std::io::Result<tokio::runtime::Runtime> {
    crate::open_files::raise();
    let args = parse_args(argv.to_vec()).unwrap_or_default();
    let runtime = threads().worker_threads(worker_threads(options, &args)).build()?;
    crate::lookout::begin(&runtime);
    Ok(runtime)
}

/// The parts of one request in [`Capacity::part`].
const WHOLE: usize = 1000;

/// More requests than ever start between two looks.
const ANY: i64 = i64::MAX / 2;

/// What admits requests: the limit on those running, the ones running, and the ones waiting.
pub struct Capacity {
    /// Requests that may run at once; `most` while the share is below the target.
    limit: AtomicUsize,
    /// What the limit has beyond that, in thousandths. Of quick requests, one at once can be too few for the processors
    /// and two too many: then a part of those that end let in one more.
    part: AtomicUsize,
    /// What those that ended have of one more, in thousandths.
    owed: AtomicUsize,
    /// `server.limits.requests`; `usize::MAX` without.
    most: usize,
    /// The server has done what it could before its stop: nobody waits any more.
    closed: AtomicBool,
    running: AtomicUsize,
    /// Those that wait for a slot or for their turn, oldest first. `true` tells one that it starts slowly.
    waiting: Mutex<VecDeque<oneshot::Sender<bool>>>,
    /// About how many of `waiting` belong to visitors who have left.
    left: AtomicUsize,
    /// `waiting.len()`, read without the lock.
    queued: AtomicUsize,
    /// The workers were late: requests start slowly, until none waits.
    slow: AtomicBool,
    /// How many requests may start until the next look; far more than come while the process has time to spare.
    starts: AtomicI64,
    /// Requests that may run at once by the memory in use, and how much that was (the bits of an `f64`).
    fits: AtomicUsize,
    used: AtomicU64,
    /// Requests that ended while others waited, since the last measurement.
    ended: AtomicUsize,
    /// Requests that are starting, while `slow`; at most `workers`.
    starting: AtomicUsize,
    workers: AtomicUsize,
    /// Requests that may wait at once. It `grows` without a `server.queue`: as many as have their turn within `patience`.
    queue: AtomicUsize,
    grows: bool,
    /// How long one waits at most (`server.queueTime`).
    patience: Duration,
    target: f64,
}

/// A request let in; dropping it lets the next one in.
pub struct Permit<'a>(&'a Capacity);

impl Drop for Permit<'_> {
    fn drop(&mut self) {
        self.0.release();
    }
}

/// A request that starts slowly; dropping it lets the next one start.
struct Start(Arc<Capacity>);

impl Drop for Start {
    fn drop(&mut self) {
        self.0.starting.fetch_sub(1, Ordering::SeqCst);
        self.0.wake();
    }
}

/// A request in the queue. Dropped (the client left) after it was let in but before it ran, it gives its slot back.
struct Waiting<'a> {
    capacity: &'a Arc<Capacity>,
    rx: oneshot::Receiver<bool>,
    /// It has heard whether it runs.
    heard: bool,
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.rx.close();
        if let Ok(slowly) = self.rx.try_recv() {
            drop(slowly.then(|| Start(self.capacity.clone())));
            self.capacity.release();
        } else if !self.heard {
            self.capacity.left.fetch_add(1, Ordering::SeqCst);
        }
    }
}

impl Capacity {
    pub fn new(reserve: f64, queue: usize) -> Capacity {
        Capacity {
            limit: AtomicUsize::new(usize::MAX),
            part: AtomicUsize::new(0),
            owed: AtomicUsize::new(0),
            most: usize::MAX,
            closed: AtomicBool::new(false),
            running: AtomicUsize::new(0),
            waiting: Mutex::new(VecDeque::new()),
            left: AtomicUsize::new(0),
            queued: AtomicUsize::new(0),
            slow: AtomicBool::new(false),
            starts: AtomicI64::new(ANY),
            fits: AtomicUsize::new(usize::MAX),
            used: AtomicU64::new(0),
            ended: AtomicUsize::new(0),
            starting: AtomicUsize::new(0),
            workers: AtomicUsize::new(1),
            queue: AtomicUsize::new(queue),
            grows: false,
            patience: Duration::MAX,
            target: 1.0 - reserve,
        }
    }

    /// With `most` requests at once at any time.
    #[must_use]
    pub fn with_most(self, most: usize) -> Capacity {
        Capacity { limit: AtomicUsize::new(most), most, ..self }
    }

    /// From `reserve`, `queue` and `limits.requests`; `None` with `reserve: 0` and no limit.
    pub fn from_options(options: &ServeOptions) -> Option<Capacity> {
        let reserve = options.reserve.unwrap_or(d::SERVER_RESERVE);
        let queue = usize::try_from(options.queue.unwrap_or(d::SERVER_QUEUE)).unwrap_or(usize::MAX);
        let most = match options.limits.requests.unwrap_or(d::LIMIT_REQUESTS) {
            0 => usize::MAX,
            most => usize::try_from(most).unwrap_or(usize::MAX),
        };
        let patience = Duration::from_millis(options.queue_time.unwrap_or(d::SERVER_QUEUE_TIME).max(1));
        (reserve > 0.0 || most < usize::MAX).then(|| Capacity {
            patience,
            grows: options.queue.is_none(),
            ..Capacity::new(reserve, queue).with_most(most)
        })
    }

    pub fn limit(&self) -> usize {
        self.limit.load(Ordering::SeqCst).min(self.fits.load(Ordering::SeqCst))
    }
    pub fn running(&self) -> usize {
        self.running.load(Ordering::SeqCst)
    }
    pub fn waiting(&self) -> usize {
        self.queued.load(Ordering::SeqCst)
    }

    /// Lets a request in now, or once a slot is free; `None` when the queue is full (answer 503).
    pub async fn admit(self: &Arc<Self>) -> Option<Permit<'_>> {
        if let Some(permit) = self.at_once() {
            return Some(permit);
        }
        let rx = {
            let mut q = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
            if self.start_at_once() {
                return Some(Permit(self));
            }
            let free = self.starts.load(Ordering::SeqCst) > 0 && self.running() < self.limit();
            // Who has left keeps nobody out of the queue. All of them go at once, so that few requests look through it.
            if q.len() >= self.queue.load(Ordering::SeqCst) && self.left.swap(0, Ordering::SeqCst) > 0 {
                q.retain(|tx| !tx.is_closed());
            }
            // The next one to start waits for no slot.
            if self.closed.load(Ordering::SeqCst) {
                return None;
            }
            if q.len() >= self.queue.load(Ordering::SeqCst).max(usize::from(free)) {
                return None;
            }
            let (tx, rx) = oneshot::channel();
            q.push_back(tx);
            self.queued.store(q.len(), Ordering::SeqCst);
            // One that ended meanwhile may have seen an empty queue, and woken nobody.
            self.let_in(&mut q, false);
            rx
        };
        let mut waiting = Waiting { capacity: self, rx, heard: false };
        // It gives its place back when it has waited for too long.
        let slowly = tokio::time::timeout(self.patience, &mut waiting.rx).await.ok()?;
        waiting.heard = true;
        let slowly = slowly.ok()?;
        let permit = Permit(self);
        if slowly {
            let start = Start(self.clone());
            // The other tasks and the connections come first.
            tokio::task::yield_now().await;
            // The next one starts when a worker has time for this task: after what this request computes now.
            tokio::spawn(async move { drop(start) });
        }
        Some(permit)
    }

    /// Lets a request in that has nothing to wait for.
    pub(crate) fn at_once(self: &Arc<Self>) -> Option<Permit<'_>> {
        let limit = self.limit.load(Ordering::Relaxed).min(self.fits.load(Ordering::Relaxed));
        if limit == usize::MAX && !self.slow.load(Ordering::Relaxed) && self.starts() {
            self.running.fetch_add(1, Ordering::SeqCst);
            return Some(Permit(self));
        }
        // Who comes behind others waits as they do. Without any, a free slot is taken without the lock.
        (self.queued.load(Ordering::SeqCst) == 0 && self.start_at_once()).then(|| Permit(self))
    }

    /// Takes a free slot, unless requests start slowly.
    fn start_at_once(&self) -> bool {
        !self.slow.load(Ordering::SeqCst) && self.begin(self.limit())
    }

    /// So many requests have their turn in a second.
    fn turns(&self, each_second: f64) {
        if self.grows {
            let all = each_second * self.patience.as_secs_f64();
            self.queue.store((all as usize).max(d::SERVER_QUEUE as usize), Ordering::SeqCst);
        }
    }

    /// How many requests have started of the `given` ones.
    fn started(&self, given: i64) -> i64 {
        given - self.starts.load(Ordering::SeqCst).max(0)
    }

    /// Lets so many requests start until this is said again, and those that wait first.
    fn let_start(&self, starts: i64) {
        self.starts.store(starts, Ordering::SeqCst);
        if self.waiting() > 0 {
            self.wake();
        }
    }

    /// Takes one of the starts, if one is left.
    fn starts(&self) -> bool {
        self.starts.load(Ordering::SeqCst) > 0 && self.starts.fetch_sub(1, Ordering::SeqCst) > 0
    }

    /// Takes a slot and a start.
    fn begin(&self, limit: usize) -> bool {
        if !self.take(limit) {
            return false;
        }
        let starts = self.starts();
        if !starts {
            self.running.fetch_sub(1, Ordering::SeqCst);
        }
        starts
    }

    /// Whether new requests may have to wait.
    fn holds(&self) -> bool {
        self.starts.load(Ordering::SeqCst) < ANY / 2 || self.slow.load(Ordering::SeqCst) || self.limit() < self.most
    }

    /// One look at the memory: `used` is the part of it in use. Above the target fewer may run than do, the fewer the
    /// less is left. While it does not rise, they are not what fills it, and more may run again, until half of the
    /// reserve is gone.
    fn memory(&self, used: f64) {
        let fits = self.fits.load(Ordering::SeqCst);
        let before = f64::from_bits(self.used.swap(used.to_bits(), Ordering::SeqCst));
        let next = if used < self.target {
            usize::MAX
        } else if used > before || fits == usize::MAX {
            let left = (1.0 - used).max(0.0) / (1.0 - self.target);
            ((fits.min(self.running()) as f64 * left).round() as usize).max(1)
        } else if used < f64::midpoint(1.0, self.target) {
            fits.saturating_add(1 + fits / 10)
        } else {
            fits
        };
        self.fits.store(next, Ordering::SeqCst);
        self.wake();
    }

    /// Takes a slot while fewer than `limit` run. In one step, as it is taken with the lock and without.
    fn take(&self, limit: usize) -> bool {
        let mut running = self.running.load(Ordering::SeqCst);
        while running < limit {
            match self.running.compare_exchange_weak(running, running + 1, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => return true,
                Err(now) => running = now,
            }
        }
        false
    }

    fn release(&self) {
        self.running.fetch_sub(1, Ordering::SeqCst);
        // One that queues as this one ends says so before it looks at those running: it sees this, or is seen here.
        if self.queued.load(Ordering::SeqCst) > 0 {
            self.wake_after(true);
        }
    }

    /// The server has done what it could before its stop: who still waits is not let in any more.
    pub fn close(&self) {
        let mut q = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        self.closed.store(true, Ordering::SeqCst);
        // Each hears it, as its sender drops.
        q.clear();
        self.queued.store(0, Ordering::SeqCst);
    }

    /// Sets the limit by hand (tests, or a host that measures elsewhere).
    pub fn set_limit(&self, limit: usize) {
        self.set(limit as f64);
        self.wake();
    }

    fn set(&self, limit: f64) {
        let limit = limit.max(1.0);
        let whole = (limit as usize).min(self.most);
        let part = if whole == self.most { 0.0 } else { limit.fract() * WHOLE as f64 };
        self.limit.store(whole, Ordering::SeqCst);
        self.part.store(part as usize, Ordering::SeqCst);
    }

    /// The limit with its part; infinite without one.
    fn exact(&self) -> f64 {
        match self.limit.load(Ordering::SeqCst) {
            usize::MAX => f64::INFINITY,
            whole => whole as f64 + self.part.load(Ordering::SeqCst) as f64 / WHOLE as f64,
        }
    }

    /// One measurement: `share` is the part of its cores the process used since the last one (0 to 1). Above the
    /// target, the limit becomes what was running scaled down to the target; below it, it grows back the same way,
    /// and it goes when nothing waits. `workers` is the part of its time that a worker thread was busy, and `late` how
    /// long after its time the measurement came: busy workers that are late start requests slowly. When they are late
    /// all the same, the requests are too many for them once they run, and half as many may. The limit has a fraction:
    /// between one request and two are 36% of four processors.
    pub fn adjust(&self, share: f64, workers: f64, late: Duration) {
        let limit = self.exact();
        let busy = workers > self.target;
        let slow = busy && late > Duration::from_millis(d::CAPACITY_LATE);
        let waiting = self.waiting() > 0;
        if share > self.target || (slow && self.slow.load(Ordering::SeqCst)) {
            // Where some wait, the limit is what runs. The count of one moment is too rough for a small one.
            let running = if waiting { f64::INFINITY } else { self.running().max(1) as f64 };
            let base = if limit.is_finite() { limit.min(running) } else { self.running().max(1) as f64 };
            self.set(base * (self.target / share).min(if slow { 0.5 } else { 1.0 }));
        } else if !waiting && !busy {
            self.limit.store(self.most, Ordering::SeqCst);
            self.part.store(0, Ordering::SeqCst);
            self.slow.store(false, Ordering::SeqCst);
        } else if limit.is_finite() && !busy {
            // Only `most` keeps them waiting now, not the workers.
            if self.limit.load(Ordering::SeqCst) == self.most {
                self.slow.store(false, Ordering::SeqCst);
            }
            self.set(limit * self.target / share.max(workers).max(0.01));
        }
        if slow {
            self.slow.store(true, Ordering::SeqCst);
        }
        self.wake();
    }

    fn wake(&self) {
        self.wake_after(false);
    }

    /// `ended`: a request has, which counts for the part of the limit.
    fn wake_after(&self, ended: bool) {
        self.let_in(&mut self.waiting.lock().unwrap_or_else(PoisonError::into_inner), ended);
    }

    fn let_in(&self, q: &mut VecDeque<oneshot::Sender<bool>>, ended: bool) {
        self.ended.fetch_add(usize::from(ended), Ordering::Relaxed);
        let slow = self.slow.load(Ordering::SeqCst);
        let mut limit = self.limit.load(Ordering::SeqCst);
        if ended && !q.is_empty() {
            let owed = self.owed.load(Ordering::SeqCst) + self.part.load(Ordering::SeqCst);
            limit = limit.saturating_add(owed / WHOLE);
            self.owed.store(owed % WHOLE, Ordering::SeqCst);
        }
        limit = limit.min(self.fits.load(Ordering::SeqCst));
        while !q.is_empty()
            && !(slow && self.starting.load(Ordering::SeqCst) >= self.workers.load(Ordering::SeqCst))
            && self.begin(limit)
        {
            let Some(tx) = q.pop_front() else { break };
            self.starting.fetch_add(usize::from(slow), Ordering::SeqCst);
            // The client left while it waited.
            if tx.send(slow).is_err() {
                self.running.fetch_sub(1, Ordering::SeqCst);
                self.starting.fetch_sub(usize::from(slow), Ordering::SeqCst);
            }
        }
        self.queued.store(q.len(), Ordering::SeqCst);
    }
}

/// The 503 of a full queue, with `Retry-After: retry_after` seconds (`server.retryAfter`).
pub fn busy(retry_after: u64) -> Response {
    let mut r = fyrqo::schema::error_json(503, "Service Unavailable");
    let h = r.headers_mut();
    h.insert(header::RETRY_AFTER, HeaderValue::from(retry_after));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// The CPU time this process has used (all threads), in seconds, from the system's clock for it or `/proc/self/stat`;
/// `None` where there is neither.
pub fn cpu_seconds() -> Option<f64> {
    pace::exact_cpu_seconds().or_else(|| {
        let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
        // Fields after the command name (which may hold spaces, inside parentheses): utime and stime are the 12th and
        // 13th, in clock ticks. `USER_HZ` is 100 on every Linux architecture Rust targets.
        let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
        let ticks = fields.get(11)?.parse::<u64>().ok()? + fields.get(12)?.parse::<u64>().ok()?;
        Some(ticks as f64 / 100.0)
    })
}

/// `server.reserveInterval`: how often the CPU share is measured (at least a millisecond).
pub fn interval(options: &ServeOptions) -> Duration {
    Duration::from_millis(options.reserve_interval.unwrap_or(d::CAPACITY_INTERVAL).max(1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn below_the_limit_nothing_waits_at_it_requests_queue_then_are_refused() {
        let c = Arc::new(Capacity::new(0.1, 1));
        let a = c.admit().await.unwrap();
        drop(a);
        c.set_limit(1);
        let first = c.admit().await.unwrap();
        let waiting = c.admit();
        tokio::pin!(waiting);
        let wait = Duration::from_millis(20);
        assert!(tokio::time::timeout(wait, &mut waiting).await.is_err(), "it waits");
        assert!(c.admit().await.is_none(), "the queue holds one");
        drop(first);
        let second = waiting.await;
        assert!(second.is_some());
        assert_eq!((c.running(), c.waiting()), (1, 0));
    }

    #[tokio::test]
    async fn the_limit_follows_the_share() {
        let c = Arc::new(Capacity::new(0.1, 10));
        let held: Vec<_> = futures_util::future::join_all((0..10).map(|_| c.admit())).await;
        c.adjust(0.5, 0.5, Duration::ZERO);
        assert_eq!(c.limit(), usize::MAX);
        c.adjust(1.0, 1.0, Duration::ZERO);
        assert_eq!(c.limit(), 9);
        drop(held);
        c.adjust(0.6, 0.6, Duration::ZERO);
        assert_eq!(c.limit(), usize::MAX, "nothing waits");
    }

    #[tokio::test]
    async fn quick_requests_come_to_the_target_between_two_whole_numbers() {
        // As measured on four processors: 62% of them with one request at once, 98% with two.
        let share = |c: &Capacity| (0.26 + 0.36 * c.exact()).min(0.98);
        let c = Arc::new(Capacity::new(0.1, 100));
        c.adjust(0.98, 0.95, Duration::ZERO);
        assert_eq!(c.limit(), 1);
        let _held = c.admit().await.unwrap();
        let _waiting: Vec<_> =
            (0..20).map(|_| Box::pin(c.admit())).map(|mut w| (w.as_mut().now_or_never().is_none(), w)).collect();
        for _ in 0..10 {
            c.adjust(share(&c), share(&c), Duration::ZERO);
        }
        assert!((0.89..0.901).contains(&share(&c)), "{} with a limit of {}", share(&c), c.exact());
    }

    #[tokio::test]
    async fn a_part_of_those_that_end_let_in_one_more() {
        let c = Arc::new(Capacity::new(0.1, 1000));
        c.set(1.0);
        let mut running = vec![c.admit().await.unwrap()];
        let mut waiting: VecDeque<_> = (0..400).map(|_| Box::pin(c.admit())).collect();
        for w in &mut waiting {
            tokio::task::yield_now().await;
            assert!(w.as_mut().now_or_never().is_none());
        }
        c.set(1.25);
        let mut two = 0;
        for _ in 0..200 {
            // Tokio lets a task look at 128 of them, and then has it wait.
            tokio::task::yield_now().await;
            running.remove(0);
            while c.running() > running.len() {
                running.push(waiting.pop_front().unwrap().now_or_never().unwrap().unwrap());
            }
            two += usize::from(running.len() == 2);
            assert!((1..=2).contains(&running.len()));
        }
        // Each fourth one that ends.
        assert_eq!(two, 50);
        drop(running);
    }

    #[tokio::test]
    async fn new_requests_wait_when_no_more_may_start_and_what_runs_goes_on() {
        let c = Arc::new(Capacity { patience: Duration::from_millis(30), ..Capacity::new(0.1, 2) });
        let held = c.admit().await.unwrap();
        assert_eq!(c.started(ANY), 1);
        c.let_start(0);
        let mut waiting = Box::pin(c.admit());
        assert!(waiting.as_mut().now_or_never().is_none());
        assert_eq!((c.running(), c.waiting()), (1, 1));
        c.let_start(1);
        assert_eq!(c.started(1), 1);
        assert!(waiting.now_or_never().flatten().is_some(), "who waits comes first");
        assert!(c.admit().await.is_none(), "it has waited for too long");
        c.let_start(ANY);
        assert!(c.admit().now_or_never().flatten().is_some(), "who has gone is in nobody's way");
        drop(held);
        assert_eq!(c.running(), 0);
    }

    #[tokio::test]
    async fn as_many_wait_as_have_their_turn_in_time_unless_the_app_says_how_many() {
        let own = ServeOptions { queue: Some(5), ..Default::default() };
        let queues = [ServeOptions::default(), own].map(|options| {
            let c = Capacity::from_options(&options).unwrap();
            [100_000.0, 1.0].map(|each_second| {
                c.turns(each_second);
                c.queue.load(Ordering::SeqCst)
            })
        });
        assert_eq!(queues, [[500_000, 1024], [5, 5]]);
    }

    #[tokio::test]
    async fn the_fuller_the_memory_the_fewer_run() {
        let c = Arc::new(Capacity::new(0.1, 100));
        let held: Vec<_> = futures_util::future::join_all((0..40).map(|_| c.admit())).await;
        let limits = [0.89, 0.925, 0.95, 0.93, 0.96, 0.96, 1.0].map(|used| {
            c.memory(used);
            c.limit()
        });
        // Others fill it when it is as full as before: more may run, until half of the reserve is gone.
        assert_eq!(limits, [usize::MAX, 30, 15, 17, 7, 7, 1]);
        assert_eq!(c.running(), 40, "what runs goes on");
        let mut waiting = Box::pin(c.admit());
        assert!(waiting.as_mut().now_or_never().is_none());
        c.memory(0.5);
        assert!(waiting.now_or_never().flatten().is_some());
        drop(held);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn on_many_threads_no_more_run_than_may_and_nobody_is_forgotten() {
        for most in [1, 3] {
            let c = Arc::new(Capacity::new(0.0, 1000).with_most(most));
            let (now, seen) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
            let visitors = (0..16).map(|_| {
                let (c, now, seen) = (c.clone(), now.clone(), seen.clone());
                tokio::spawn(async move {
                    for turn in 0..2000 {
                        let permit = c.admit().await.unwrap();
                        seen.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                        if turn % 7 == 0 {
                            tokio::task::yield_now().await;
                        }
                        now.fetch_sub(1, Ordering::SeqCst);
                        drop(permit);
                    }
                })
            });
            let all = futures_util::future::join_all(visitors.collect::<Vec<_>>());
            let ended = tokio::time::timeout(Duration::from_secs(30), all).await.expect("somebody waits for ever");
            assert!(ended.iter().all(Result::is_ok));
            assert!(seen.load(Ordering::SeqCst) <= most);
            assert_eq!((c.running(), c.waiting()), (0, 0));
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn one_that_queues_as_the_last_one_ends_is_let_in() {
        let c = Arc::new(Capacity::new(0.0, 10).with_most(1));
        for round in 0..20_000 {
            let held = c.admit().await.unwrap();
            let (other, ready) = (c.clone(), Arc::new(AtomicBool::new(false)));
            let begun = ready.clone();
            let next = tokio::spawn(async move {
                begun.store(true, Ordering::SeqCst);
                other.admit().await.is_some()
            });
            while !ready.load(Ordering::SeqCst) {
                std::hint::spin_loop();
            }
            // Each round ends at another moment of the other's start.
            (0..round % 64).for_each(|_| std::hint::spin_loop());
            drop(held);
            let let_in = tokio::time::timeout(Duration::from_secs(10), next).await;
            assert!(let_in.expect("it waits for ever").unwrap(), "round {round}");
        }
    }

    /// Ends the tasks that a start leaves behind.
    async fn settle() {
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn busy_workers_that_are_late_start_one_request_after_the_other_until_none_waits() {
        let c = Arc::new(Capacity::new(0.1, 100));
        // One of sixteen cores: the machine has plenty.
        c.adjust(1.0 / 16.0, 1.0, Duration::from_millis(d::CAPACITY_LATE));
        assert!(tokio::time::timeout(Duration::ZERO, c.admit()).await.is_ok(), "in time: nobody waits");
        c.adjust(1.0 / 16.0, 1.0, Duration::from_millis(d::CAPACITY_LATE + 1));
        // Pages that only compute: with each, what a connection asked for meanwhile has its turn.
        let seen = Arc::new(Mutex::new(Vec::new()));
        let pages = (0..3).map(|n| {
            let (c, seen) = (c.clone(), seen.clone());
            tokio::spawn(async move {
                let _permit = c.admit().await.unwrap();
                seen.lock().unwrap().push(format!("page {n}"));
                let seen = seen.clone();
                tokio::spawn(async move { seen.lock().unwrap().push(format!("asked beside {n}")) });
            })
        });
        for page in pages.collect::<Vec<_>>() {
            page.await.unwrap();
        }
        settle().await;
        let expected = ["page 0", "asked beside 0", "page 1", "asked beside 1", "page 2", "asked beside 2"];
        assert_eq!(*seen.lock().unwrap(), expected);
        assert_eq!((c.running(), c.waiting(), c.starting.load(Ordering::SeqCst)), (0, 0, 0));
        // One that leaves while it starts gives its turn back.
        {
            let left = c.admit();
            tokio::pin!(left);
            assert!(futures_util::poll!(&mut left).is_pending());
            assert_eq!(c.running(), 1);
        }
        assert_eq!((c.running(), c.starting.load(Ordering::SeqCst)), (0, 0));
        c.adjust(1.0 / 16.0, 0.5, Duration::ZERO);
        assert!(futures_util::poll!(std::pin::pin!(c.admit())).is_ready(), "less to do, and nobody waits: as before");
    }

    #[tokio::test]
    async fn workers_that_are_late_all_the_same_let_half_as_many_run() {
        let c = Arc::new(Capacity::new(0.1, 100));
        let _held: Vec<_> = futures_util::future::join_all((0..64).map(|_| c.admit())).await;
        let limits = [1500, 1500, 750, 375, 180, 90].map(|late| {
            c.adjust(1.0 / 16.0, 1.0, Duration::from_millis(late));
            c.limit()
        });
        assert_eq!(limits, [usize::MAX, 32, 16, 8, 4, 4]);
        // Late with time to spare: something else had kept them.
        c.adjust(1.0 / 16.0, 0.5, Duration::from_millis(1500));
        assert_eq!(c.limit(), usize::MAX);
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
        assert_eq!(interval(&ServeOptions::default()), Duration::from_millis(d::CAPACITY_INTERVAL));
        let options = ServeOptions { reserve_interval: Some(250), ..Default::default() };
        assert_eq!(interval(&options), Duration::from_millis(250));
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
