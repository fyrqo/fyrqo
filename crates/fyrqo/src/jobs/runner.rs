//! The runner of a long-lived server: it polls the queue, keeps each job's concurrency, queues the schedules' ticks
//! (once across instances), and stops gracefully. One future, which the host spawns: the runs are its own, so it
//! needs no executor of the crate's choosing.

use std::collections::{HashMap, HashSet, VecDeque};
use std::future::poll_fn;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::task::{Context, Poll};

use futures_util::future::{join, select};
use futures_util::stream::FuturesUnordered;
use futures_util::{FutureExt, StreamExt};

use super::schedule::TickNotes;
use super::{Jobs, QUEUE_ONLY, RUNNER, in_time};
use crate::defaults as d;
use crate::spec::JobRecord;
use crate::{BoxFuture, Platform, Result};

/// Stops a runner.
#[derive(Clone)]
pub struct Runner {
    jobs: Arc<Jobs>,
    stopping: Arc<AtomicBool>,
    grace: Arc<AtomicU64>,
}

impl Runner {
    /// Stops taking jobs; running ones get `grace` ms to finish, then go back to the queue. The runner's future
    /// ends once that is done.
    pub fn stop(&self, grace: u64) {
        self.grace.store(grace, Ordering::Release);
        self.stopping.store(true, Ordering::Release);
        self.jobs.wake();
    }

    fn stopping(&self) -> bool {
        self.stopping.load(Ordering::Acquire)
    }
}

/// A runner for `jobs` on `platform`, polling every `poll` ms: its handle, and the future that runs it.
pub fn runner(jobs: Arc<Jobs>, platform: Arc<dyn Platform>, poll: u64) -> (Runner, BoxFuture<'static, ()>) {
    let handle =
        Runner { jobs: jobs.clone(), stopping: Arc::new(AtomicBool::new(false)), grace: Arc::new(AtomicU64::new(0)) };
    let state = handle.clone();
    if jobs.mode.load(Ordering::Acquire) != QUEUE_ONLY {
        // From now on: a job sent before the host gives the future its first turn is the runner's too.
        jobs.mode.store(RUNNER, Ordering::Release);
    }
    (handle, Box::pin(run(jobs, platform, poll, state)))
}

/// What the runner asks the queue about: the due tick of a schedule, or the due jobs of a name (their places in the
/// app's lists), or the names that this build does not have.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Question {
    Schedule(usize),
    Job(usize),
    Unknown,
}

enum Answer {
    /// The schedule's ticks up to this time are done with: queued, here or by another instance, or left out.
    Queued(i64),
    Claimed(Vec<JobRecord>),
    /// Due jobs of names that this build does not have: how many of each, and those that have waited for long enough.
    Unknown(Vec<(String, u64)>, Vec<JobRecord>),
}

enum Event {
    /// A run has ended: its job's name and id.
    Ended(String, String),
    Answered(Question, Result<Answer>),
    /// A job was sent, or the runner has to stop.
    Woken,
    Time,
}

type Running = FuturesUnordered<BoxFuture<'static, (String, String)>>;
type Asked = FuturesUnordered<BoxFuture<'static, (Question, Result<Answer>)>>;

/// What the runs and the queue have to say. Never ready when there is neither.
fn news(cx: &mut Context<'_>, running: &mut Running, asked: &mut Asked) -> Poll<Event> {
    if let Poll::Ready(Some((name, id))) = running.poll_next_unpin(cx) {
        return Poll::Ready(Event::Ended(name, id));
    }
    if let Poll::Ready(Some((question, answer))) = asked.poll_next_unpin(cx) {
        return Poll::Ready(Event::Answered(question, answer));
    }
    Poll::Pending
}

async fn run(jobs: Arc<Jobs>, platform: Arc<dyn Platform>, poll: u64, state: Runner) {
    if jobs.mode.load(Ordering::Acquire) == QUEUE_ONLY {
        return;
    }
    let mut asking = Asking::new(jobs.clone(), platform.clone(), poll);
    let mut running = Running::new();
    let mut held: HashMap<String, JobRecord> = HashMap::new();
    // A send from now on wakes the runner, also one that comes while it looks for jobs.
    let mut woken = jobs.listen();
    while !state.stopping() {
        // The runs go on while the queue is asked: one of them may have what the queue waits for (its place in line for
        // the database, or a transaction).
        let mut pause = platform.sleep(asking.go_on());
        let event = poll_fn(|cx| {
            if woken.poll_unpin(cx).is_ready() {
                return Poll::Ready(Event::Woken);
            }
            if let Poll::Ready(event) = news(cx, &mut running, &mut asking.asked) {
                return Poll::Ready(event);
            }
            pause.poll_unpin(cx).map(|()| Event::Time)
        })
        .await;
        match event {
            Event::Woken => {
                woken = jobs.listen();
                asking.look_at = 0.0;
            }
            Event::Ended(name, id) => {
                held.remove(&id);
                asking.ended(&name);
            }
            Event::Answered(question, answer) => {
                for job in asking.answered(question, answer) {
                    held.insert(job.id.clone(), job.clone());
                    if state.stopping() {
                        continue;
                    }
                    *asking.busy.entry(job.name.clone()).or_default() += 1;
                    let (jobs, platform) = (jobs.clone(), platform.clone());
                    running.push(Box::pin(async move {
                        let (name, id) = (job.name.clone(), job.id.clone());
                        jobs.run(job, &platform).await;
                        (name, id)
                    }));
                }
            }
            Event::Time => asking.time(),
        }
    }
    // Stopping: the runs get the grace period, then what is still running goes back to the queue (another worker
    // runs it; it may run twice, as at least once allows).
    {
        let grace = platform.sleep(state.grace.load(Ordering::Acquire));
        let finish = async {
            while !(running.is_empty() && asking.asked.is_empty()) {
                match poll_fn(|cx| news(cx, &mut running, &mut asking.asked)).await {
                    Event::Ended(_, id) => {
                        held.remove(&id);
                    }
                    Event::Answered(_, Ok(Answer::Claimed(jobs) | Answer::Unknown(_, jobs))) => {
                        held.extend(jobs.into_iter().map(|job| (job.id.clone(), job)));
                    }
                    _ => {}
                }
            }
        };
        futures_util::pin_mut!(finish);
        let _ = select(finish, grace).await;
    }
    // Cut off first: they may hold what the queue needs (a transaction in the jobs' database).
    drop(running);
    // A run that has ended does not run again: its note is tried once more. The others go back.
    let ended = jobs.cut_notes();
    held.retain(|id, _| !ended.contains_key(id));
    let left: Vec<JobRecord> = held.into_values().collect();
    let give_back = async {
        if !left.is_empty()
            && let Err(e) = in_time(&platform, jobs.queue.release(&left)).await
        {
            eprintln!("[fyrqo] jobs: giving back {} running jobs failed: {e}", left.len());
        }
    };
    join(jobs.note_all(&ended, &platform), give_back).await;
    jobs.mode.store(super::BACKGROUND, Ordering::Release);
}

/// What the runner asks the queue, one question after the other. One that takes its time does not keep the others from
/// being asked, and is not asked a second time meanwhile.
struct Asking {
    jobs: Arc<Jobs>,
    platform: Arc<dyn Platform>,
    poll: f64,
    /// When the runner started. A tick before that was missed.
    started: i64,
    /// The time at the last look.
    clock: i64,
    /// Each schedule's next tick.
    next: Vec<Option<i64>>,
    /// The runs of each job.
    busy: HashMap<String, u32>,
    asked: Asked,
    /// The questions in `asked`, and since when.
    open: HashMap<Question, f64>,
    /// What this look still has to ask.
    line: VecDeque<Question>,
    /// The question whose answer the next one waits for, and until when.
    waiting: Option<(Question, f64)>,
    /// What a look left out, because the queue had not answered it yet.
    left: HashSet<Question>,
    /// When the next look begins, if no schedule is due before.
    look_at: f64,
    /// The questions the queue fails, and how. Each message is said once: a database that is down fails every look.
    failing: HashMap<Question, String>,
    /// Since when it has only failed.
    failing_since: Option<f64>,
    answered_at: f64,
    /// Marks the locks of this runner ([`TickNotes`]).
    mark: u16,
    /// The unknown names that were told, and when to look for more.
    told: HashSet<String>,
    unknown_at: f64,
}

#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
impl Asking {
    fn new(jobs: Arc<Jobs>, platform: Arc<dyn Platform>, poll: u64) -> Asking {
        let now = platform.now_ms();
        let started = now as i64;
        let mut mark = [0; 2];
        crate::random::fill(&mut mark);
        // Where all instances share the queue's locks, a run that was due while none of them was there is made up for:
        // the latest one of each schedule. Whoever starts `fyrqo dev` in the morning wants no nightly report.
        let catch_up = jobs.queue.is_shared() && !jobs.dev;
        let next = jobs.schedules.iter().map(|s| s.last(started).filter(|_| catch_up).or_else(|| s.next(started)));
        Asking {
            started,
            clock: started,
            next: next.collect(),
            jobs,
            platform,
            poll: poll as f64,
            busy: HashMap::new(),
            asked: Asked::new(),
            open: HashMap::new(),
            line: VecDeque::new(),
            waiting: None,
            left: HashSet::new(),
            look_at: 0.0,
            failing: HashMap::new(),
            failing_since: None,
            answered_at: now,
            mark: u16::from_le_bytes(mark),
            told: HashSet::new(),
            unknown_at: 0.0,
        }
    }

    /// Asks what is due. The answer: for how many milliseconds there is nothing more to ask, by a timer: the clock may
    /// be set meanwhile.
    fn go_on(&mut self) -> u64 {
        let now = self.platform.now_ms().floor();
        self.follow(now as i64);
        if self.waiting.is_none() {
            if self.line.is_empty() && self.next_look() <= now {
                self.look_at = f64::INFINITY;
                let schedules = (0..self.next.len()).map(Question::Schedule);
                let names = (0..self.jobs.specs.len()).map(Question::Job);
                self.line = schedules.chain(names).chain([Question::Unknown]).collect();
            }
            while self.waiting.is_none()
                && let Some(question) = self.line.pop_front()
            {
                self.ask(question, now);
            }
        }
        let pause = if let Some((_, until)) = self.waiting {
            (until - now).min(d::JOBS_QUEUE_PATIENCE as f64)
        } else {
            self.look_at = self.look_at.min(now + self.poll);
            (self.next_look() - now).min(self.poll)
        };
        pause.max(0.0).ceil() as u64
    }

    /// A clock that is set back, as on a machine that started with a wrong one, would reach the next ticks late. One
    /// that was queued already does not come twice: its lock is still there.
    fn follow(&mut self, now: i64) {
        if now < self.clock {
            self.started = self.started.min(now);
            for (next, schedule) in self.next.iter_mut().zip(&self.jobs.schedules) {
                *next = schedule.next(now).into_iter().chain(*next).min();
            }
        }
        self.clock = now;
    }

    /// The pause of [`Asking::go_on`] is over.
    fn time(&mut self) {
        if self.waiting.take().is_none() {
            self.look_at = 0.0;
        }
    }

    /// When the next look begins: at the next tick, or after `poll`. A tick that failed is tried again after `poll`.
    fn next_look(&self) -> f64 {
        let ticks = self.next.iter().enumerate().filter_map(|(i, tick)| {
            let question = Question::Schedule(i);
            tick.filter(|_| !self.open.contains_key(&question) && !self.failing.contains_key(&question))
        });
        ticks.fold(self.look_at, |first, tick| first.min(tick as f64))
    }

    fn ask(&mut self, question: Question, now: f64) {
        let Some(answer) = self.question(question, now) else { return };
        if self.open.contains_key(&question) {
            self.left.insert(question);
            return;
        }
        self.open.insert(question, now);
        self.asked.push(Box::pin(async move { (question, answer.await) }));
        self.waiting = Some((question, now + d::JOBS_QUEUE_PATIENCE as f64));
    }

    /// The question in full, if there is something to ask: a tick that is due, or room for a run.
    fn question(&self, question: Question, now: f64) -> Option<BoxFuture<'static, Result<Answer>>> {
        let (jobs, platform) = (self.jobs.clone(), self.platform.clone());
        match question {
            Question::Schedule(i) => {
                let at = now as i64;
                let due = self.next[i].filter(|due| *due <= at)?;
                let missed = due <= self.started;
                let notes = TickNotes { mark: self.mark, again: self.failing.contains_key(&question), missed };
                let (tick, upto) = if missed { (due, self.started) } else { (jobs.schedules[i].latest(due, at), at) };
                Some(Box::pin(async move {
                    jobs.enqueue_tick(&platform, &jobs.schedules[i], tick, now, Some(notes)).await?;
                    Ok(Answer::Queued(upto))
                }))
            }
            Question::Job(i) => {
                let (name, spec) = jobs.specs.get_index(i)?;
                let free = spec.concurrency.saturating_sub(self.busy.get(name).copied().unwrap_or(0));
                let limit = usize::try_from(free).ok().filter(|free| *free > 0)?;
                let name = name.clone();
                Some(Box::pin(async move { jobs.claim(&platform, &name, limit, now).await.map(Answer::Claimed) }))
            }
            Question::Unknown => (now >= self.unknown_at).then(|| -> BoxFuture<'static, Result<Answer>> {
                Box::pin(async move {
                    let (names, overdue) = jobs.unknown_jobs(&platform, now).await?;
                    Ok(Answer::Unknown(names, overdue))
                })
            }),
        }
    }

    /// Notes an answer, and gives the jobs it brings.
    fn answered(&mut self, question: Question, answer: Result<Answer>) -> Vec<JobRecord> {
        let now = self.platform.now_ms();
        let asked_at = self.open.remove(&question).unwrap_or(now);
        self.waiting = self.waiting.filter(|(waiting, _)| *waiting != question);
        if self.left.remove(&question) {
            self.look_at = 0.0;
        }
        let answer = match answer {
            Ok(answer) => answer,
            Err(e) => {
                let message = e.to_string();
                if !self.failing.values().any(|said| *said == message) {
                    eprintln!("[fyrqo] jobs: the queue failed: {message}");
                }
                self.failing.insert(question, message);
                let since = *self.failing_since.get_or_insert(asked_at.max(self.answered_at));
                self.jobs.queue_away.store(now - since >= self.poll, Ordering::Release);
                return Vec::new();
            }
        };
        self.failing.remove(&question);
        self.failing_since = None;
        self.answered_at = now;
        self.jobs.queue_away.store(false, Ordering::Release);
        match (question, answer) {
            (Question::Schedule(i), Answer::Queued(at)) => {
                self.next[i] = self.jobs.schedules[i].next(at.min(now as i64));
                Vec::new()
            }
            (_, Answer::Claimed(jobs)) => jobs,
            (_, Answer::Unknown(names, overdue)) => {
                for (name, jobs) in names {
                    if !self.told.contains(&name) {
                        super::tell_unknown(&name, jobs);
                        self.told.insert(name);
                    }
                }
                // There may be more of them.
                let more = overdue.len() >= super::UNKNOWN_BATCH;
                self.unknown_at = now + if more { 0.0 } else { d::JOBS_UNKNOWN_EVERY as f64 };
                overdue
            }
            _ => Vec::new(),
        }
    }

    /// A run of `name` has ended: there is room again.
    fn ended(&mut self, name: &str) {
        if let Some(n) = self.busy.get_mut(name) {
            *n = n.saturating_sub(1);
        }
        self.look_at = 0.0;
    }
}

/// Adds what failed to what is said of it, each text once.
pub(super) fn note(failed: &mut Vec<String>, e: &crate::Error) {
    let text = e.to_string();
    if !failed.contains(&text) {
        failed.push(text);
    }
}
