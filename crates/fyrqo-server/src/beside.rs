//! The JavaScript of an app beside its server (RFC 0046 §4): starts Bun with the app's `beside.js`, carries the calls of
//! [`fyrqo::beside::call`] to it over one Unix socket, and starts it again when it ends. `packages/fyrqo/src/serve/beside.ts`
//! is the other end.
//!
//! A frame is its length and the number of its call (4 bytes each, little endian), then the payload, which the crate
//! `fyrqo` writes and reads. Bun's first frame, of call 0, says that it is ready. A call has one frame each way; the one
//! of a whole route has many, and a number with the highest bit.

use fyrqo::defaults as d;
use fyrqo::{BoxFuture, Error};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

mod process;
mod routes;
use process::Process;

/// The calls that wait to be written. More of them wait before this queue, each in its own request.
const QUEUE: usize = 256;
/// Frames up to this size are written together.
const TOGETHER: usize = 64 * 1024;
/// How long a process whose socket is closed has to end by itself: then the log says how it ended.
const LAST_WORDS: Duration = Duration::from_secs(1);

/// The JavaScript of the app, and the Bun it runs in.
pub(crate) struct Beside {
    file: PathBuf,
    bun: String,
    /// `server.restartDelay`: the first pause before Bun is started again.
    pause: Duration,
    /// The way to the running process; `None` before it is ready, and after it ended.
    line: RwLock<Option<Line>>,
    stop: CancellationToken,
    /// Looks after the process.
    keeper: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

/// The way to one process.
#[derive(Clone)]
struct Line {
    frames: mpsc::Sender<Frame>,
    calls: Arc<Calls>,
}

struct Frame {
    call: u32,
    payload: Vec<u8>,
}

/// The calls that one process has not answered.
#[derive(Default)]
struct Calls(Mutex<Open>);

#[derive(Default)]
struct Open {
    last: u32,
    /// `None`: nobody waits for this answer any more. It still comes, so its number stays taken.
    waiting: HashMap<u32, Option<oneshot::Sender<Vec<u8>>>>,
    /// The routes at work. A number is free again once both sides are done with it.
    routes: routes::Open,
    /// The process has ended.
    over: bool,
}

impl Calls {
    fn open(&self) -> MutexGuard<'_, Open> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A number for a new call, and its answer. `None` once the process has ended.
    fn begin(self: &Arc<Self>) -> Option<(u32, Waiting)> {
        let mut open = self.open();
        if open.over {
            return None;
        }
        // 0 is Bun's own, and the highest bit is for routes.
        let after = |call: u32| (call.wrapping_add(1) & !routes::ROUTE).max(1);
        let mut call = after(open.last);
        while open.waiting.contains_key(&call) {
            call = after(call);
        }
        open.last = call;
        let (sender, answer) = oneshot::channel();
        open.waiting.insert(call, Some(sender));
        Some((call, Waiting { calls: self.clone(), call, answer }))
    }

    fn answer(&self, call: u32, payload: Vec<u8>) {
        if call & routes::ROUTE != 0 {
            self.open().routes.frame(call, payload);
            return;
        }
        let sender = self.open().waiting.remove(&call);
        if let Some(Some(sender)) = sender {
            let _ = sender.send(payload);
        }
    }

    /// Every call that waits fails, and no other begins.
    fn end(&self) {
        let mut open = self.open();
        open.over = true;
        open.waiting.clear();
        open.routes.end();
    }
}

/// A call on its way. Dropped before its answer is there, nobody waits for that any more.
struct Waiting {
    calls: Arc<Calls>,
    call: u32,
    answer: oneshot::Receiver<Vec<u8>>,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        if let Some(waiting) = self.calls.open().waiting.get_mut(&self.call) {
            *waiting = None;
        }
    }
}

/// What a call gets while no process runs.
fn away() -> Error {
    fyrqo::error(503, "Service Unavailable")
}

impl Beside {
    /// `file`: as the app names it, next to its program.
    pub fn new(file: &str, bun: Option<String>, pause: Duration) -> Arc<Beside> {
        Arc::new(Beside {
            file: crate::start::dist_dir().join("server").join(file),
            bun: bun.unwrap_or_else(|| "bun".into()),
            pause: pause.max(Duration::from_millis(1)),
            line: RwLock::new(None),
            stop: CancellationToken::new(),
            keeper: Mutex::new(None),
        })
    }

    /// Starts Bun and waits until it is ready. From then on it is started again when it ends.
    ///
    /// # Errors
    /// Why it does not run, and what to do.
    pub async fn start(self: &Arc<Self>) -> Result<(), String> {
        let process = Process::start(&self.bun, &self.file).await?;
        let frames = self.open();
        let keeper = tokio::spawn(self.clone().keep(process, frames));
        *self.keeper.lock().unwrap_or_else(PoisonError::into_inner) = Some(keeper);
        Ok(())
    }

    /// Whether calls are answered now.
    pub fn runs(&self) -> bool {
        self.line.read().unwrap_or_else(PoisonError::into_inner).is_some()
    }

    /// Sends one call and waits for its answer. A call is never sent twice.
    pub fn call(&self, id: &'static str, payload: Vec<u8>) -> BoxFuture<'static, fyrqo::Result<Vec<u8>>> {
        let line = self.line.read().unwrap_or_else(PoisonError::into_inner).clone();
        Box::pin(async move {
            let Line { frames, calls } = line.ok_or_else(away)?;
            let place = frames.reserve().await.map_err(|_| away())?;
            let (call, mut waiting) = calls.begin().ok_or_else(away)?;
            place.send(Frame { call, payload });
            (&mut waiting.answer)
                .await
                .map_err(|_| fyrqo::error::other(format!("{id}: Bun ended before it answered this call")))
        })
    }

    /// Ends Bun: once no request is left that could call it, and by `deadline` whatever it does.
    pub async fn stop(&self, deadline: Instant) {
        self.stop.cancel();
        let keeper = self.keeper.lock().unwrap_or_else(PoisonError::into_inner).take();
        let Some(mut keeper) = keeper else { return };
        if tokio::time::timeout_at(deadline, &mut keeper).await.is_err() {
            // The process goes with the task that holds it.
            keeper.abort();
            let _ = keeper.await;
        }
    }

    /// Opens the way for calls. What they send comes out of what this returns.
    fn open(&self) -> mpsc::Receiver<Frame> {
        let (frames, sent) = mpsc::channel(QUEUE);
        let line = Line { frames, calls: Arc::default() };
        *self.line.write().unwrap_or_else(PoisonError::into_inner) = Some(line);
        sent
    }

    /// Closes it: calls get a 503 from here on, and those that wait for an answer an error.
    fn close(&self) {
        let line = self.line.write().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(line) = line {
            line.calls.end();
        }
    }

    /// Looks after the process until the server stops.
    async fn keep(self: Arc<Self>, mut process: Process, mut frames: mpsc::Receiver<Frame>) {
        let longest = Duration::from_millis(d::INIT_RETRY_MAX).max(self.pause);
        let mut pause = self.pause;
        loop {
            let since = Instant::now();
            let Some(ended) = self.serve(process, frames).await else { return };
            // One that ran for a while did not fail at its start.
            if since.elapsed() >= longest {
                pause = self.pause;
            }
            let mut why = format!("Bun, which runs the JavaScript of this app, ended ({ended})");
            process = loop {
                eprintln!(
                    "[fyrqo] {why}. It starts again in {} s; until then, what needs it is answered with a 503",
                    pause.as_secs_f64()
                );
                let again = async {
                    tokio::time::sleep(pause).await;
                    Process::start(&self.bun, &self.file).await
                };
                let started = tokio::select! {
                    () = self.stop.cancelled() => return,
                    started = again => started,
                };
                pause = (2 * pause).min(longest);
                match started {
                    Ok(process) => break process,
                    Err(e) => why = e.trim_start_matches("[fyrqo] ").trim_end_matches('.').to_string(),
                }
            };
            frames = self.open();
            eprintln!("[fyrqo] Bun runs the JavaScript of this app again");
        }
    }

    /// Carries calls and answers until the process ends: how it did. `None` when the server stops, once it has ended.
    async fn serve(&self, mut process: Process, frames: mpsc::Receiver<Frame>) -> Option<String> {
        let calls = self.line.read().unwrap_or_else(PoisonError::into_inner).as_ref().map(|l| l.calls.clone());
        let (read, write) = process.stream.take()?.into_split();
        let answers = async {
            if let Some(calls) = &calls {
                read_answers(read, calls).await;
            }
        };
        let sending = async {
            // When it can't be written to, it has ended, and its last answers may still be there to read.
            let _keep = write_calls(write, frames).await;
            std::future::pending::<()>().await;
        };
        let stops = tokio::select! {
            () = answers => false,
            () = sending => false,
            () = self.stop.cancelled() => true,
        };
        self.close();
        if stops {
            process.end().await;
            return None;
        }
        Some(process.ended(LAST_WORDS).await)
    }
}

/// Hands each answer to who waits for it, until the socket ends.
async fn read_answers(read: OwnedReadHalf, calls: &Calls) {
    let mut read = BufReader::with_capacity(TOGETHER, read);
    while let Ok(size) = read.read_u32_le().await {
        let Ok(call) = read.read_u32_le().await else { return };
        if u64::from(size) > d::BESIDE_FRAME_BYTES {
            eprintln!("[fyrqo] Bun sent an answer of {size} bytes, over the limit of {}", d::BESIDE_FRAME_BYTES);
            return;
        }
        let mut payload = vec![0; size as usize];
        if read.read_exact(&mut payload).await.is_err() {
            return;
        }
        calls.answer(call, payload);
    }
}

/// Writes the calls as they come, those that wait together, until the socket ends. Gives the socket back.
async fn write_calls(mut write: OwnedWriteHalf, mut frames: mpsc::Receiver<Frame>) -> OwnedWriteHalf {
    let mut out = Vec::with_capacity(TOGETHER);
    while let Some(frame) = frames.recv().await {
        let mut next = Some(frame);
        while let Some(Frame { call, payload }) = next.take() {
            // `fyrqo` writes no more than a frame takes.
            #[allow(clippy::cast_possible_truncation)]
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&call.to_le_bytes());
            out.extend_from_slice(&payload);
            if out.len() < TOGETHER {
                next = frames.try_recv().ok();
            }
        }
        if write.write_all(&out).await.is_err() {
            break;
        }
        out.clear();
        out.shrink_to(TOGETHER);
    }
    write
}
