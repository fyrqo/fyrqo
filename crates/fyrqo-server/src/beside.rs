//! The JavaScript of an app beside its server (RFC 0046 §4): starts Bun with the app's `beside.js`, carries the calls of
//! [`fyrqo::beside::call`] to it over a Unix socket, and starts it again when it ends. With several of them
//! (`backend.processes`) a call goes to the one that has the fewest at work, and one that ends takes only its own calls
//! with it. Where the app does not say how many, there is one until it is busy ([`Beside::grow`]).
//! `packages/fyrqo/src/serve/beside.ts` is the other end.
//!
//! A frame is its length and the number of its call (4 bytes each, little endian), then the payload, which the crate
//! `fyrqo` writes and reads. Bun's first frame, of call 0, says that it is ready, and each further one that it computes
//! without a pause. A call has one frame each way; the one of a whole route has many, and a number with the highest bit.

use futures_util::future::join_all;
use fyrqo::{BoxFuture, Error, defaults as d};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

pub(crate) mod front;
mod process;
mod routes;
mod runner;
mod said;
mod turns;
use process::Program;
use runner::{AtWork, Frame, Line, Peers, Runner};
pub(crate) use turns::Turns;

/// A program beside the server, and every process of it.
pub(crate) struct Beside {
    /// Those that may run, in the order in which they start.
    runners: Vec<Arc<Runner>>,
    /// How many of them run from the start.
    first: usize,
    peers: Arc<Peers>,
    /// Starts the others when they are needed.
    grower: Mutex<Option<JoinHandle<()>>>,
    stop: CancellationToken,
    name: &'static str,
}

/// What a call gets while no process runs.
fn away() -> Error {
    fyrqo::error(503, "Service Unavailable")
}

impl Beside {
    /// `file`: as the app names it, next to its program. `share`: what this JavaScript may start of a program that the
    /// server calls too ([`d::BESIDE_SHARE_ENV`]). `first` processes run from the start, and more when these are busy, up
    /// to `most`.
    pub fn new(
        file: &str,
        bun: Option<String>,
        pause: Duration,
        (first, most): (usize, usize),
        share: String,
    ) -> Arc<Beside> {
        let file = crate::start::dist_dir().join("server").join(file);
        Beside::of(
            Program {
                name: "Bun",
                runs: "the JavaScript of this app",
                command: bun.unwrap_or_else(|| "bun".into()),
                // Bun sees that its input closes only between two turns of its loop. With this flag the system ends it
                // also while it computes.
                args: vec!["--no-orphans".into(), file.clone().into()],
                env: vec![(d::BESIDE_SHARE_ENV, share)],
                file,
                limit: Duration::from_millis(d::BESIDE_START_TIMEOUT),
                why: "Some code of this app is JavaScript, which runs in Bun beside the server".into(),
                help: format!("Install Bun where the server runs (https://bun.sh), or set {} to its path.", d::ENV_BUN),
                one_call: false,
            },
            pause,
            (first, most),
        )
    }

    fn of(program: Program, pause: Duration, (first, most): (usize, usize)) -> Arc<Beside> {
        let (program, peers) = (Arc::new(program), Arc::<Peers>::default());
        let first = first.max(1);
        let runner = |_| Runner::new(program.clone(), pause, peers.clone(), None);
        Arc::new(Beside {
            runners: (0..most.max(first)).map(runner).collect(),
            first,
            peers,
            grower: Mutex::default(),
            stop: CancellationToken::new(),
            name: program.name,
        })
    }

    /// Starts the first processes and waits until they are ready. From then on each is started again when it ends.
    ///
    /// # Errors
    /// Why one does not run, and what to do. None runs then.
    pub async fn start(self: &Arc<Self>) -> Result<(), String> {
        let started = join_all(self.runners.iter().take(self.first).map(Runner::start)).await;
        if let Some(why) = started.into_iter().find_map(Result::err) {
            self.stop(Instant::now()).await;
            return Err(why);
        }
        if self.first < self.runners.len() {
            let grower = tokio::spawn(self.clone().grow());
            *self.grower.lock().unwrap_or_else(PoisonError::into_inner) = Some(grower);
        }
        Ok(())
    }

    /// Starts one more process each time that one says it is busy, until all run or the server stops. Only while every
    /// one of them has a call that waits for another: a single visitor with long calls needs no second process.
    async fn grow(self: Arc<Self>) {
        for next in self.runners.iter().skip(self.first) {
            loop {
                tokio::select! {
                    () = self.stop.cancelled() => return,
                    () = self.peers.busy.notified() => {}
                }
                let behind = |line: Line| line.at_work() > 1;
                if !self.runners.iter().filter_map(|runner| runner.line()).all(behind) {
                    continue;
                }
                let started = tokio::select! {
                    () = self.stop.cancelled() => return,
                    started = next.start() => started,
                };
                let Err(why) = started else { break };
                eprintln!("{why} The processes that run go on.");
                tokio::select! {
                    () = self.stop.cancelled() => return,
                    () = tokio::time::sleep(Duration::from_millis(d::INIT_RETRY_MAX)) => {}
                }
            }
        }
    }

    /// Whether calls are answered now.
    pub fn runs(&self) -> bool {
        self.runners.iter().any(|runner| runner.line().is_some())
    }

    /// The way for one more call: to the process with the fewest at work, which has this one from now on. The first of
    /// several, so one alone does the work as long as it keeps up.
    fn line(&self) -> fyrqo::Result<(Line, AtWork)> {
        let open = self.runners.iter().filter_map(|runner| runner.line()).filter(Line::is_open);
        let line = open.min_by_key(Line::at_work).ok_or_else(away)?;
        let at_work = line.takes_one();
        Ok((line, at_work))
    }

    /// Sends one call and waits for its answer. A call is never sent twice.
    pub fn call(self: &Arc<Self>, id: &'static str, payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        let beside = self.clone();
        Box::pin(async move {
            loop {
                let (line, at_work) = beside.line()?;
                // A process that ended before it was sent this call is not chosen again.
                let Ok(place) = line.frames.reserve().await else { continue };
                let Some((call, mut waiting)) = line.calls.begin(at_work) else { continue };
                place.send(Frame { call, payload: payload.into() });
                return waiting.answer().await.ok_or_else(|| {
                    fyrqo::error::other(format!("{id}: {} ended before it answered this call", beside.name))
                });
            }
        })
    }

    /// Ends every process: once no request is left that could call it, and by `deadline` whatever it does.
    pub async fn stop(&self, deadline: Instant) {
        self.stop.cancel();
        let grower = self.grower.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(grower) = grower {
            // It has nothing to wait for any more, and starts none after this.
            let _ = grower.await;
        }
        join_all(self.runners.iter().map(|runner| runner.stop(deadline))).await;
    }
}
