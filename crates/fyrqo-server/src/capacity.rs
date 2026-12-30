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
pub(crate) use pace::clock_seconds;
pub(crate) use watch::watch;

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

/// The processors that the server does not leave free (`server.reserve`), in whole ones: 1.8 are two, and it is one at
/// least.
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
pub(crate) fn unreserved(reserve: Option<f64>) -> usize {
    ((cores() as f64 * (1.0 - reserve.unwrap_or(d::SERVER_RESERVE))).round() as usize).max(1)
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
    /// Those of `running` that compute for long, or wait for a place to: they have places of their own (`places`), and
    /// the limit is for the others.
    aside: AtomicUsize,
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
    fullest: AtomicU64,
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

/// A request that computes for long now. Dropped, it is one of the others again.
pub(crate) struct Aside(Arc<Capacity>);

impl Drop for Aside {
    fn drop(&mut self) {
        self.0.aside.fetch_sub(1, Ordering::SeqCst);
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
            aside: AtomicUsize::new(0),
            waiting: Mutex::new(VecDeque::new()),
            left: AtomicUsize::new(0),
            queued: AtomicUsize::new(0),
            slow: AtomicBool::new(false),
            starts: AtomicI64::new(ANY),
            fits: AtomicUsize::new(usize::MAX),
            fullest: AtomicU64::new(0),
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
        self.with_aside(self.limit.load(Ordering::SeqCst)).min(self.fits.load(Ordering::SeqCst))
    }
    /// The limit on all that run, of one on those that compute for no long time.
    fn with_aside(&self, limit: usize) -> usize {
        limit.saturating_add(self.aside.load(Ordering::SeqCst)).min(self.most)
    }
    /// A request that runs computes for long from now on: another one has its slot.
    pub(crate) fn aside(self: &Arc<Self>) -> Aside {
        self.aside.fetch_add(1, Ordering::SeqCst);
        if self.waiting() > 0 {
            self.wake();
        }
        Aside(self.clone())
    }
    /// Those that run and do not compute for long.
    fn short(&self) -> usize {
        self.running().saturating_sub(self.aside.load(Ordering::SeqCst))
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
        // A `most` counts all of them, as does the memory: no limit at all is needed for this way.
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

    /// So many requests had their turn in a second, for the last `time`. One slow moment would refuse those whose turn
    /// comes: the queue gets shorter over the time that one waits.
    fn turns(&self, each_second: f64, time: Duration) {
        if self.grows {
            let all = each_second * self.patience.as_secs_f64();
            let kept = (1.0 - time.as_secs_f64() / self.patience.as_secs_f64()).max(0.0);
            let before = self.queue.load(Ordering::SeqCst) as f64 * kept;
            self.queue.store((all.max(before) as usize).max(d::SERVER_QUEUE as usize), Ordering::SeqCst);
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
    /// less is left. While it is not fuller than it was before, they are not what fills it, and more may run
    /// again, until half of the reserve is gone.
    fn memory(&self, used: f64) {
        let fits = self.fits.load(Ordering::SeqCst);
        let next = if used < self.target {
            self.fullest.store(0, Ordering::SeqCst);
            usize::MAX
        } else if used > f64::from_bits(self.fullest.load(Ordering::SeqCst)) {
            self.fullest.store(used.to_bits(), Ordering::SeqCst);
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
            let short = self.short().max(1) as f64;
            let running = if waiting { f64::INFINITY } else { short };
            let base = if limit.is_finite() { limit.min(running) } else { short };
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
        limit = self.with_aside(limit).min(self.fits.load(Ordering::SeqCst));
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
mod tests;
