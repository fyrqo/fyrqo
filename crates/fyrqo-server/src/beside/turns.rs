//! A program that has one call at a time (RFC 0046), such as the functions of an app's `.duo` files: a call has a process
//! for itself, and one that stops or takes too long takes nothing with it but that. When all are busy another one starts,
//! up to a limit, and a call waits for its turn. `packages/fyrqo/src/serve/program.ts` does the same for JavaScript.

use super::process::Program;
use super::runner::{Frame, Last, Line, Runner};
use futures_util::future::join_all;
use fyrqo::program::Function;
use fyrqo::{BoxFuture, Error, defaults as d};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::oneshot;
use tokio::time::Instant;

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
    /// The processes without work, and since when. The one that worked last is at the end, and gets the next call.
    free: Vec<(Line, Instant)>,
    /// The calls that wait, the first one first.
    waiting: VecDeque<oneshot::Sender<fyrqo::Result<Turn>>>,
    /// One starts now. One at a time: short calls are over before a second one would be there.
    starting: bool,
    /// Somebody looks after those without work.
    resting: bool,
    stopped: bool,
}

/// A process for one call. Dropped, the next call has it.
pub(super) struct Turn {
    turns: Arc<Turns>,
    way: Option<Line>,
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(way) = self.way.take() {
            self.turns.next(way);
        }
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
        // Nobody starts one again but a call, so there is no pause.
        let runner = |_| Runner::new(of.clone(), Duration::ZERO, false);
        Arc::new(Turns {
            program: *program,
            runners: (0..processes.max(1)).map(runner).collect(),
            limit: Duration::from_millis(limit),
            state: Mutex::default(),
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
        tokio::spawn(self.clone().runs(runner.clone()));
        Ok(())
    }

    /// Calls `function`, once a process is free. The call is never sent twice.
    pub fn call(self: &Arc<Self>, function: Function, payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        let turns = self.clone();
        Box::pin(async move {
            loop {
                let turn = turns.turn(function.name).await?;
                let Some(line) = turn.way.clone() else { continue };
                // One that ended before it was sent this call is not free again.
                let Ok(place) = line.frames.reserve().await else { continue };
                let Some((call, mut waiting)) = line.calls.begin(line.takes_one(Some(turn))) else { continue };
                place.send(Frame { call, payload });
                // Without its caller the call goes on: the program itself ends one that takes too long.
                return match tokio::time::timeout(turns.limit, waiting.answer()).await {
                    Ok(Some(answer)) => Ok(answer),
                    Ok(None) => {
                        let last = line.calls.open().last.take().unwrap_or_default();
                        let ended = last.status.map_or_else(|| "no status".into(), |status| status.to_string());
                        Err(function.stopped(why(function.name, last), ended))
                    }
                    Err(_) => {
                        line.kill.cancel();
                        Err(fyrqo::error::other(format!(
                            "{} did not end within {} ms, and was stopped (`{}.timeLimit`)",
                            function.name,
                            turns.limit.as_millis(),
                            turns.program.settings
                        )))
                    }
                };
            }
        })
    }

    /// A process for the function `name`: one without work, or the next that has done its work.
    async fn turn(self: &Arc<Self>, name: &str) -> fyrqo::Result<Turn> {
        let turn = {
            let mut state = self.state();
            if state.stopped {
                return Err(self.over());
            }
            while let Some((way, _)) = state.free.pop() {
                if way.is_open() {
                    return Ok(Turn { turns: self.clone(), way: Some(way) });
                }
            }
            let most = usize::try_from(d::DUORYN_QUEUE).unwrap_or(usize::MAX);
            if state.waiting.len() >= most {
                // Those whose request is gone don't wait any more.
                state.waiting.retain(|call| !call.is_closed());
            }
            if state.waiting.len() >= most {
                return Err(fyrqo::error::other(format!(
                    "{name}: {most} calls of {} functions wait already, with at most {} at the same time (`{}.processes`)",
                    self.program.language,
                    self.runners.len(),
                    self.program.settings
                )));
            }
            let (call, turn) = oneshot::channel();
            state.waiting.push_back(call);
            turn
        };
        self.grow();
        turn.await.unwrap_or_else(|_| Err(self.over()))
    }

    /// Gives a process that has nothing to do the next call.
    fn next(self: &Arc<Self>, mut way: Line) {
        while way.is_open() {
            let call = {
                let mut state = self.state();
                let Some(call) = state.waiting.pop_front() else {
                    state.free.push((way, Instant::now()));
                    let rests = state.free.len() > 1 && !std::mem::replace(&mut state.resting, true);
                    drop(state);
                    if rests {
                        tokio::spawn(self.clone().rest());
                    }
                    return;
                };
                call
            };
            // One whose request is gone gives it back.
            let Err(Ok(mut turn)) = call.send(Ok(Turn { turns: self.clone(), way: Some(way) })) else { return };
            match turn.way.take() {
                Some(back) => way = back,
                None => return,
            }
        }
        self.grow();
    }

    /// Starts a process when calls wait and there is room for one.
    fn grow(self: &Arc<Self>) {
        let runner = {
            let mut state = self.state();
            if state.starting || state.stopped || state.waiting.is_empty() {
                return;
            }
            let Some(runner) = self.runners.iter().find(|runner| runner.line().is_none()) else { return };
            state.starting = true;
            runner.clone()
        };
        let turns = self.clone();
        tokio::spawn(async move {
            let started = runner.start().await;
            turns.state().starting = false;
            match started {
                Ok(()) => turns.runs(runner).await,
                Err(why) => turns.failed(&why),
            }
        });
    }

    /// Gives calls to a process that is ready, and its place to another one when it has ended.
    async fn runs(self: Arc<Self>, runner: Arc<Runner>) {
        if let Some(line) = runner.line() {
            let closed = line.closed.clone();
            self.next(line);
            self.grow();
            closed.cancelled().await;
        }
        self.grow();
    }

    /// No other process can be started. Those that run can still take what waits.
    fn failed(&self, why: &str) {
        if self.runners.iter().any(|runner| runner.line().is_some()) {
            return;
        }
        let waiting = std::mem::take(&mut self.state().waiting);
        for call in waiting {
            let _ = call.send(Err(fyrqo::error::other(why.trim_start_matches("[fyrqo] "))));
        }
    }

    /// Ends the processes that had nothing to do for a while, all but one.
    async fn rest(self: Arc<Self>) {
        let idle = Duration::from_millis(d::DUORYN_IDLE);
        loop {
            tokio::time::sleep(idle).await;
            let mut state = self.state();
            let most = state.free.len().saturating_sub(1);
            let old = state.free.iter().take(most).take_while(|(_, since)| since.elapsed() >= idle).count();
            for (way, _) in state.free.drain(..old) {
                way.rest.cancel();
            }
            if state.free.len() <= 1 {
                state.resting = false;
                return;
            }
        }
    }

    /// Ends every process: once no request is left that could call it, and by `deadline` whatever it does.
    pub async fn stop(&self, deadline: Instant) {
        let (waiting, free) = {
            let mut state = self.state();
            state.stopped = true;
            (std::mem::take(&mut state.waiting), std::mem::take(&mut state.free))
        };
        drop((waiting, free));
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
