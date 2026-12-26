//! A program that has one call at a time (RFC 0046), such as the functions of an app's `.duo` files: a call that stops or
//! takes too long takes nothing with it but its own process. When all are busy another one starts, up to a limit.
//! `packages/fyrqo/src/serve/program.ts` does the same for JavaScript.
//!
//! While all processes are busy, calls that take a moment are sent before the ones ahead of them are answered: a process
//! then goes from one to the next without a wait. It works in the order of the calls, so when it stops, the first one
//! without an answer is the one it had, and those behind it have not begun: another process gets them.
//!
//! Another process also gets them when the one ahead takes long. Nobody waits for the program there, which can't answer:
//! the server writes that it takes them back, and looks for an answer after that. The program writes an answer, and reads
//! after that whether something was taken back, before it begins a call. So one of the two sees what the other one wrote:
//! when the server finds no answer of the first call, the program will not begin the next one.

use super::process::Program;
use super::runner::{Frame, Last, Line, Runner, TAKE_BACK};
use bytes::Bytes;
use futures_util::future::join_all;
use fyrqo::program::Function;
use fyrqo::{BoxFuture, Error, defaults as d};
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;
use tokio::sync::oneshot;
use tokio::time::Instant;

const PATIENCE: Duration = Duration::from_millis(d::DUORYN_AHEAD_PATIENCE);
const AHEAD_TIME: Duration = Duration::from_millis(d::DUORYN_AHEAD_TIME);

/// The processes of one program, and who has them.
pub(crate) struct Turns {
    program: fyrqo::program::Program,
    /// Each stands for a process that runs or can be started.
    runners: Vec<Arc<Runner>>,
    limit: Duration,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// What each runner's process has, while that runs.
    lanes: Vec<Option<Work>>,
    /// The calls that wait, the first one first.
    waiting: VecDeque<Call>,
    /// How long a call of each function took lately, the way there and back included.
    costs: HashMap<&'static str, Duration>,
    /// The number of the last call.
    last: u64,
    /// One starts now. One at a time: short calls are over before a second one would be there.
    starting: bool,
    /// Somebody looks after those without work.
    resting: bool,
    /// Somebody looks after calls that are behind another one.
    watching: bool,
    stopped: bool,
}

/// A process, and the calls it was sent and has not answered. It works on the first one.
struct Work {
    line: Line,
    calls: VecDeque<Call>,
    /// The number of the first one, as the program sends it back.
    number: u32,
    /// What they take together.
    load: Duration,
    /// Since when it has been at the first one, or has had none.
    since: Instant,
    /// They were taken back, and it has not said yet that it knows. Until then it gets no other.
    held: bool,
    /// It was told to end, and gets nothing more.
    ending: bool,
}

/// A call. It has all that is sent, so that the process gets it from whoever finds it free: nobody has to wake up first
/// while that has nothing to do.
struct Call {
    id: u64,
    unit: &'static str,
    payload: Bytes,
    cost: Duration,
    to: oneshot::Sender<Result<Vec<u8>, Failed>>,
    /// Its time was over, and its caller knows.
    late: bool,
}

/// Why a call has no answer.
enum Failed {
    /// Its process ended while it had it.
    Stopped(Last),
    /// It was behind the call that its process ended in, and may have run.
    Unknown,
    /// No process can be started.
    NoStart(String),
}

/// The calls of one process, for the task that carries them.
pub(super) struct Lane {
    turns: Weak<Turns>,
    /// Which of the runners has it.
    at: usize,
}

impl Lane {
    pub fn answered(&self, number: u32, payload: Vec<u8>) {
        if let Some(turns) = self.turns.upgrade() {
            turns.answered(self.at, number, payload);
        }
    }

    /// Whether its calls were taken back, and the program has not said that it knows.
    pub fn is_held(&self) -> bool {
        let turns = self.turns.upgrade();
        turns.is_some_and(|turns| turns.state().lanes[self.at].as_ref().is_some_and(|work| work.held))
    }

    /// What is behind the first call has not begun, and will not.
    pub fn not_begun(&self) {
        if let Some(turns) = self.turns.upgrade() {
            turns.not_begun(self.at);
        }
    }

    /// The process is gone. `all`: every answer that it sent was read.
    pub fn ended(&self, last: Last, all: bool) {
        if let Some(turns) = self.turns.upgrade() {
            turns.ended(self.at, last, all);
        }
    }
}

impl Work {
    fn takes_calls(&self) -> bool {
        !self.held && !self.ending && self.line.is_open()
    }

    /// Whether a short call can go behind those that it has.
    fn has_room(&self, call: &Call) -> bool {
        self.takes_calls()
            && (self.calls.len() as u64) < d::DUORYN_AHEAD
            && self.load.saturating_add(call.cost) <= AHEAD_TIME
            && call.payload.len() as u64 <= d::DUORYN_AHEAD_BYTES
    }

    /// Sends it a call. Gives that back when its process has ended.
    fn send(&mut self, call: Call) -> Result<(), Call> {
        #[allow(clippy::cast_possible_truncation)]
        let number = self.number.wrapping_add(self.calls.len() as u32);
        if self.line.frames.try_send(Frame { call: number, payload: call.payload.clone() }).is_err() {
            self.ending = true;
            return Err(call);
        }
        if self.calls.is_empty() {
            self.since = Instant::now();
        }
        self.load = self.load.saturating_add(call.cost);
        self.calls.push_back(call);
        Ok(())
    }
}

impl State {
    fn cost(&self, unit: &'static str) -> Duration {
        self.costs.get(unit).copied().unwrap_or(Duration::MAX)
    }

    /// Whether there can be no more processes than run now.
    fn is_full(&self) -> bool {
        self.lanes.iter().all(Option::is_some)
    }

    /// The process for a call that comes now: the one without work that had some last, or while all are busy the one
    /// that has the least, if `call` is short.
    fn place(&mut self, call: &Call) -> Option<&mut Work> {
        let behind = self.waiting.is_empty() && self.is_full();
        let lanes = || self.lanes.iter().enumerate().filter_map(|(at, work)| Some((at, work.as_ref()?)));
        let free = lanes().filter(|(_, work)| work.calls.is_empty() && work.takes_calls());
        let at = free.max_by_key(|(_, work)| work.since).or_else(|| {
            let room = lanes().filter(|(_, work)| behind && work.has_room(call));
            room.min_by_key(|(_, work)| work.load)
        })?;
        let at = at.0;
        self.lanes[at].as_mut()
    }

    /// Gives a process the next call, when it has none, and short ones behind it.
    fn fill(&mut self, at: usize) {
        let full = self.is_full();
        while let Some(mut call) = self.waiting.pop_front() {
            // One whose request is gone is not made.
            if call.to.is_closed() {
                continue;
            }
            // What it took lately can be known by now.
            call.cost = self.cost(call.unit);
            let work = self.lanes[at].as_mut();
            let Some(work) = work
                .filter(|work| if work.calls.is_empty() { work.takes_calls() } else { full && work.has_room(&call) })
            else {
                self.waiting.push_front(call);
                return;
            };
            if let Err(call) = work.send(call) {
                self.waiting.push_front(call);
                return;
            }
        }
    }

    /// Other processes get these calls, which have not begun.
    fn again(&mut self, calls: VecDeque<Call>) {
        for call in calls.into_iter().rev().filter(|call| !call.late) {
            self.waiting.push_front(call);
        }
        for at in 0..self.lanes.len() {
            self.fill(at);
        }
    }

    fn has_free(&self) -> bool {
        self.lanes.iter().flatten().filter(|work| work.calls.is_empty() && !work.ending).count() > 1
    }

    fn has_behind(&self) -> bool {
        self.lanes.iter().flatten().any(|work| work.calls.len() > 1 && !work.held && !work.ending)
    }
}

impl Turns {
    /// `processes`: at most so many.
    pub fn new(program: &fyrqo::program::Program, processes: usize) -> Arc<Turns> {
        let file = crate::start::dist_dir().join("server").join(program.file);
        let of = Arc::new(Program {
            name: program.language,
            runs: "functions of this app",
            command: file.to_string_lossy().into_owned(),
            args: Vec::new(),
            env: Vec::new(),
            file,
            limit: Duration::from_millis(d::DUORYN_START_TIMEOUT),
            why: format!("This app calls functions in {}, which are a program beside the server", program.language),
            help: "`fyrqo build` writes it next to the server, for the same system.".into(),
            one_call: true,
        });
        let limit = if program.time_limit == 0 { d::DUORYN_LONGEST } else { program.time_limit };
        let processes = processes.max(1);
        Arc::new_cyclic(|turns| {
            // Nobody starts one again but a call, so there is no pause.
            let runner = |at| Runner::new(of.clone(), Duration::ZERO, false, Some(Lane { turns: turns.clone(), at }));
            Turns {
                program: *program,
                runners: (0..processes).map(runner).collect(),
                limit: Duration::from_millis(limit),
                state: Mutex::new(State { lanes: (0..processes).map(|_| None).collect(), ..State::default() }),
            }
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts the first process, so that a server whose program is missing says so at its start.
    ///
    /// # Errors
    /// Why it does not run, and what to do.
    pub async fn start(self: &Arc<Self>) -> Result<(), String> {
        let Some(runner) = self.runners.first() else { return Ok(()) };
        self.state().starting = true;
        let started = runner.start().await;
        self.state().starting = false;
        started?;
        self.runs(0);
        Ok(())
    }

    /// Calls `function`, once a process is free. The call never runs twice.
    pub fn call(self: &Arc<Self>, function: Function, payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        let turns = self.clone();
        Box::pin(async move {
            let (to, mut answer) = oneshot::channel();
            let id = turns.begin(function, payload.into(), to)?;
            let mut until = Instant::now() + turns.limit;
            // Without its caller the call goes on: the program itself ends one that takes too long.
            loop {
                match tokio::time::timeout_at(until, &mut answer).await {
                    Ok(Ok(Ok(answer))) => return Ok(answer),
                    Ok(Ok(Err(failed))) => return Err(turns.failed(function, failed)),
                    Ok(Err(_)) => return Err(turns.over()),
                    Err(_) => {}
                }
                // Its time began when a process came to it, and nobody told it here.
                if let Some(later) = turns.late(id) {
                    until = later;
                    continue;
                }
                return Err(fyrqo::error::other(format!(
                    "{} did not end within {} ms, and was stopped (`{}.timeLimit`)",
                    function.name,
                    turns.limit.as_millis(),
                    turns.program.settings
                )));
            }
        })
    }

    fn failed(&self, function: Function, failed: Failed) -> Error {
        match failed {
            Failed::Stopped(last) => {
                let ended = last.status.map_or_else(|| "no status".into(), |status| status.to_string());
                function.stopped(why(function.name, last), ended)
            }
            Failed::Unknown => function.stopped(
                format!(
                    "{} was sent to a process that has ended. It may have run, and is not called again",
                    function.name
                ),
                "no status".into(),
            ),
            Failed::NoStart(why) => fyrqo::error::other(why),
        }
    }

    /// Looks at the time of a call: when to look again, or `None` when it is over and its process is stopped.
    fn late(&self, id: u64) -> Option<Instant> {
        let mut state = self.state();
        let now = Instant::now();
        let has_it = |work: &&mut Work| work.calls.front().is_some_and(|call| call.id == id);
        let Some(work) = state.lanes.iter_mut().flatten().find(has_it) else { return Some(now + self.limit) };
        let until = work.since + self.limit;
        if until > now {
            return Some(until);
        }
        work.ending = true;
        work.line.kill.cancel();
        let call = work.calls.front_mut()?;
        call.late = true;
        let unit = call.unit;
        state.costs.insert(unit, self.limit);
        None
    }

    /// Gives a call to a process without work, or to the next that has done its work. Returns its number.
    fn begin(
        self: &Arc<Self>,
        function: Function,
        payload: Bytes,
        to: oneshot::Sender<Result<Vec<u8>, Failed>>,
    ) -> fyrqo::Result<u64> {
        let mut state = self.state();
        if state.stopped {
            return Err(self.over());
        }
        state.last += 1;
        let id = state.last;
        let mut call = Call { id, unit: function.unit, payload, cost: state.cost(function.unit), to, late: false };
        while let Some(work) = state.place(&call) {
            let behind = !work.calls.is_empty();
            match work.send(call) {
                Ok(()) => {
                    if behind {
                        self.watches(&mut state);
                    }
                    return Ok(id);
                }
                // One that has ended is not chosen again.
                Err(back) => call = back,
            }
        }
        let most = usize::try_from(d::DUORYN_QUEUE).unwrap_or(usize::MAX);
        if state.waiting.len() >= most {
            // Those whose request is gone don't wait any more.
            state.waiting.retain(|call| !call.to.is_closed());
        }
        if state.waiting.len() >= most {
            return Err(fyrqo::error::other(format!(
                "{}: {most} calls of {} functions wait already, with at most {} at the same time (`{}.processes`)",
                function.name,
                self.program.language,
                self.runners.len(),
                self.program.settings
            )));
        }
        state.waiting.push_back(call);
        self.grow(&mut state);
        Ok(id)
    }

    fn answered(self: &Arc<Self>, at: usize, number: u32, payload: Vec<u8>) {
        let mut state = self.state();
        let State { lanes, costs, .. } = &mut *state;
        let Some(work) = lanes[at].as_mut() else { return };
        let now = Instant::now();
        if number == TAKE_BACK && payload.is_empty() {
            work.held = false;
            if work.ending {
                return;
            }
            // Also the first one, if it is without an answer now.
            work.load = Duration::ZERO;
            work.since = now;
            let calls = std::mem::take(&mut work.calls);
            state.again(calls);
            self.after(&mut state);
            return;
        }
        if number != work.number {
            return;
        }
        let Some(call) = work.calls.pop_front() else { return };
        work.number = number.wrapping_add(1);
        work.load = if work.calls.is_empty() { Duration::ZERO } else { work.load.saturating_sub(call.cost) };
        let took = now - work.since;
        work.since = now;
        costs.entry(call.unit).and_modify(|cost| *cost = (*cost * 7 + took) / 8).or_insert(took);
        state.fill(at);
        self.after(&mut state);
        drop(state);
        // Whoever waits for it goes on once its process has the next call: the one after this may be for it again.
        let _ = call.to.send(Ok(payload));
    }

    /// What is behind the first call of a process goes to others.
    fn not_begun(self: &Arc<Self>, at: usize) {
        let mut state = self.state();
        let Some(work) = state.lanes[at].as_mut().filter(|work| work.held && !work.calls.is_empty()) else { return };
        let behind = work.calls.split_off(1);
        state.again(behind);
        self.after(&mut state);
    }

    /// After calls have gone to processes: more of these, or somebody who looks after them.
    fn after(self: &Arc<Self>, state: &mut State) {
        self.grow(state);
        self.watches(state);
        if state.has_free() && !std::mem::replace(&mut state.resting, true) {
            tokio::spawn(self.clone().rest());
        }
    }

    /// Starts a process when calls wait and there is room for one.
    fn grow(self: &Arc<Self>, state: &mut State) {
        if state.starting || state.stopped || state.waiting.is_empty() {
            return;
        }
        let Some(at) = state.lanes.iter().position(Option::is_none) else { return };
        state.starting = true;
        let turns = self.clone();
        tokio::spawn(async move {
            let started = turns.runners[at].start().await;
            turns.state().starting = false;
            match started {
                Ok(()) => turns.runs(at),
                Err(why) => turns.no_start(&why),
            }
        });
    }

    /// Gives calls to a process that is ready.
    fn runs(self: &Arc<Self>, at: usize) {
        let line = self.runners[at].line();
        let mut state = self.state();
        // One that has ended by now has said so already, or does it after this.
        if let Some(line) = line.filter(|line| !line.closed.is_cancelled()) {
            state.lanes[at] = Some(Work {
                line,
                calls: VecDeque::new(),
                number: 1,
                load: Duration::ZERO,
                since: Instant::now(),
                held: false,
                ending: false,
            });
            state.fill(at);
        }
        self.after(&mut state);
    }

    /// A process is gone, and its place is free. The call it had fails, and is not made again: it may have written
    /// something. Those behind it have not begun, unless answers can be missing here.
    fn ended(self: &Arc<Self>, at: usize, last: Last, all: bool) {
        let mut state = self.state();
        let Some(mut work) = state.lanes[at].take() else { return };
        let first = work.calls.pop_front();
        let mut unknown = VecDeque::new();
        if state.stopped {
            // Their callers hear that the program was ended.
            work.calls.clear();
        } else if all {
            state.again(work.calls);
        } else {
            unknown = work.calls;
        }
        self.after(&mut state);
        drop(state);
        for call in unknown {
            let _ = call.to.send(Err(Failed::Unknown));
        }
        if let Some(call) = first.filter(|call| !call.late) {
            // Without a caller this shows what the program said.
            let _ = call.to.send(Err(Failed::Stopped(last)));
        }
    }

    /// No other process can be started. Those that run can still take what waits.
    fn no_start(&self, why: &str) {
        let mut state = self.state();
        if state.lanes.iter().any(Option::is_some) {
            return;
        }
        for call in std::mem::take(&mut state.waiting) {
            let _ = call.to.send(Err(Failed::NoStart(why.trim_start_matches("[fyrqo] ").to_string())));
        }
    }

    fn watches(self: &Arc<Self>, state: &mut State) {
        if state.has_behind() && !std::mem::replace(&mut state.watching, true) {
            tokio::spawn(self.clone().watch());
        }
    }

    /// Takes back what is behind a call that takes long.
    async fn watch(self: Arc<Self>) {
        loop {
            tokio::time::sleep(PATIENCE).await;
            let mut state = self.state();
            if !state.has_behind() {
                state.watching = false;
                return;
            }
            let State { lanes, costs, .. } = &mut *state;
            for work in lanes.iter_mut().flatten() {
                let took = work.since.elapsed();
                if work.calls.len() < 2 || work.held || work.ending || took < PATIENCE {
                    continue;
                }
                // None goes behind the next calls of that function for a while.
                if let Some(first) = work.calls.front() {
                    costs.insert(first.unit, took);
                }
                work.held = work.line.frames.try_send(Frame { call: TAKE_BACK, payload: Bytes::new() }).is_ok();
            }
        }
    }

    /// Ends the processes that had nothing to do for a while, all but one.
    async fn rest(self: Arc<Self>) {
        let idle = Duration::from_millis(d::DUORYN_IDLE);
        loop {
            tokio::time::sleep(idle).await;
            let mut state = self.state();
            let is_free = |work: &&mut Work| work.calls.is_empty() && !work.ending;
            let mut free: Vec<&mut Work> = state.lanes.iter_mut().flatten().filter(is_free).collect();
            free.sort_by_key(|work| work.since);
            // The one that had work last stays.
            free.pop();
            for work in free.into_iter().filter(|work| work.since.elapsed() >= idle) {
                work.ending = true;
                work.line.rest.cancel();
            }
            if !state.has_free() {
                state.resting = false;
                return;
            }
        }
    }

    /// Ends every process: once no request is left that could call it, and by `deadline` whatever it does.
    pub async fn stop(&self, deadline: Instant) {
        let waiting = {
            let mut state = self.state();
            state.stopped = true;
            std::mem::take(&mut state.waiting)
        };
        drop(waiting);
        join_all(self.runners.iter().map(|runner| runner.stop(deadline))).await;
    }

    fn over(&self) -> Error {
        fyrqo::error::other(format!("The program with the app's {} functions was ended", self.program.language))
    }
}

/// Why the function `name` stopped: what the program said of it, or how it ended.
fn why(name: &str, mut last: Last) -> String {
    let (said, status) = (std::mem::take(&mut last.said), last.status);
    // The part of it that the build wrote is nothing the app knows.
    let own = |line: &&str| !line.strip_prefix("  called from ").is_some_and(|at| at.starts_with(d::DUORYN_MAIN));
    let said = said.lines().filter(own).collect::<Vec<_>>().join("\n");
    if !said.trim_end().is_empty() {
        return said.trim_end().to_string();
    }
    match status {
        Some(status) => match status.code() {
            Some(code) => format!("{name} ended its process with the status {code}"),
            None => format!("{name} was ended by {}", signal(&status.to_string())),
        },
        None => format!("{name} closed its connection to the server"),
    }
}

/// `SIGKILL` of `signal: 9 (SIGKILL)`.
fn signal(status: &str) -> &str {
    status.split_once('(').and_then(|(_, rest)| rest.split_once(')')).map_or(status, |(name, _)| name)
}
