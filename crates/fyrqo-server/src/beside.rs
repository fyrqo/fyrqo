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
mod long;
mod process;
mod routes;
mod runner;
mod said;
mod turns;
mod zone;
use long::Apart;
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
    /// Those for calls that compute for long, where there may be some.
    apart: Option<Apart>,
    /// Start the others when they are needed.
    growers: Mutex<Vec<JoinHandle<()>>>,
    stop: CancellationToken,
    name: &'static str,
}

/// What a call gets while no process runs.
fn away() -> Error {
    fyrqo::error(503, "Service Unavailable")
}

impl Beside {
    /// `file`: as the app names it, next to its program. `first` processes run from the start, and more when these are busy,
    /// up to `most`. As many as `apart` run beside them for calls that compute for long. `shares`: what each of the first ones, and of the later ones, may start of a program that the server
    /// calls too ([`d::BESIDE_SHARE_ENV`]).
    pub fn new(
        file: &str,
        bun: Option<String>,
        pause: Duration,
        (first, most): (usize, usize),
        apart: usize,
        shares: [String; 2],
    ) -> Arc<Beside> {
        let file = crate::start::dist_dir().join("server").join(file);
        let command = bun.unwrap_or_else(|| "bun".into());
        let program = |share: String, apart: bool| {
            let mut env = vec![(d::BESIDE_SHARE_ENV, share)];
            if apart {
                env.push((d::ENV_ASIDE, "1".into()));
            }
            Arc::new(Program {
                name: "Bun",
                runs: "the JavaScript of this app",
                command: command.clone(),
                // Bun sees that its input closes only between two turns of its loop. With this flag the system ends it
                // also while it computes.
                args: vec!["--no-orphans".into(), file.clone().into()],
                env,
                file: file.clone(),
                limit: Duration::from_millis(d::BESIDE_START_TIMEOUT),
                why: "Some code of this app is JavaScript, which runs in Bun beside the server".into(),
                help: format!("Install Bun where the server runs (https://bun.sh), or set {} to its path.", d::ENV_BUN),
                one_call: false,
            })
        };
        let (first, peers) = (first.max(1), Arc::<Peers>::default());
        let of_apart = program(shares[1].clone(), true);
        let programs = shares.map(|share| program(share, false));
        let name = programs[0].name;
        let theirs = Arc::new(peers.apart());
        let make = move || Runner::new(of_apart.clone(), pause, theirs.clone(), None);
        let apart = (apart > 0).then(|| Apart::new(&peers, apart, Box::new(make)));
        let runner = |at| Runner::new(programs[usize::from(at >= first)].clone(), pause, peers.clone(), None);
        Arc::new(Beside {
            runners: (0..most.max(first)).map(runner).collect(),
            first,
            peers,
            apart,
            growers: Mutex::default(),
            stop: CancellationToken::new(),
            name,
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
        let mut growers = self.growers.lock().unwrap_or_else(PoisonError::into_inner);
        if self.first < self.runners.len() {
            growers.push(tokio::spawn(self.clone().grow()));
        }
        if self.apart.is_some() {
            let beside = self.clone();
            growers.push(tokio::spawn(async move {
                if let Some(apart) = &beside.apart {
                    apart.keep(&beside.stop).await;
                }
            }));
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

    /// The way for one more call of `id`: to the process with the fewest at work, which has this one from now on. The
    /// first of several, so one alone does the work as long as it keeps up. A call that computes for long goes to one
    /// apart, and may be measured there.
    fn line(&self, id: &str) -> fyrqo::Result<(Line, AtWork, bool)> {
        if let Some(way) = self.apart.as_ref().and_then(|apart| apart.line(id)) {
            return Ok(way);
        }
        let open = self.runners.iter().filter_map(|runner| runner.line()).filter(Line::is_open);
        let line = open.min_by_key(Line::at_work).ok_or_else(away)?;
        let at_work = line.takes_one();
        Ok((line, at_work, false))
    }

    /// Sends one call and waits for its answer. A call is never sent twice.
    pub fn call(self: &Arc<Self>, id: &'static str, payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        let beside = self.clone();
        Box::pin(async move {
            loop {
                let (line, at_work, trial) = beside.line(id)?;
                // A process that ended before it was sent this call is not chosen again.
                let Some(place) = line.place(trial).await else { continue };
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
        let growers = std::mem::take(&mut *self.growers.lock().unwrap_or_else(PoisonError::into_inner));
        // They have nothing to wait for any more, and start none after this.
        join_all(growers).await;
        let apart = async {
            if let Some(apart) = &self.apart {
                apart.stop(deadline).await;
            }
        };
        tokio::join!(join_all(self.runners.iter().map(|runner| runner.stop(deadline))), apart);
    }
}
