//! One process beside the server: its calls, and the task that starts it again when it ends.

use super::long::Verdicts;
use super::process::{Process, Program};
use super::routes;
use super::turns::Lane;
use bytes::Bytes;
use fyrqo::defaults as d;
use socket2::SockRef;
use std::collections::HashMap;
use std::io::ErrorKind;
use std::process::ExitStatus;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

/// The calls that wait to be written. More of them wait before this queue, each in its own request.
const QUEUE: usize = 256;
/// The number of a frame that takes calls back, and of the answer to that.
#[allow(clippy::cast_possible_truncation)]
pub(super) const TAKE_BACK: u32 = d::DUORYN_TAKE_BACK as u32;
/// The number of a frame of no call. The first one says that its process is ready, and each further one that it computes
/// without a pause, or what it knows of its calls ([`Verdicts`]). To a process it says that the next call is measured.
pub(super) const BUSY: u32 = 0;
/// Frames up to this size are written together.
const TOGETHER: usize = 64 * 1024;
/// How long a process whose socket is closed has to end by itself: then the log says how it ended.
pub(super) const LAST_WORDS: Duration = Duration::from_millis(d::BESIDE_LAST_WORDS);

/// What the processes of one program know of each other.
#[derive(Default)]
pub(super) struct Peers {
    /// How many take calls.
    running: AtomicUsize,
    /// One of them computes without a pause.
    pub busy: Notify,
    /// Which calls compute for long.
    pub verdicts: Arc<Verdicts>,
}

impl Peers {
    /// Those of the processes apart: they say what they know of the calls to the same place. One counts for the others
    /// of the program, which take the calls when none of these runs.
    pub fn apart(&self) -> Peers {
        Peers { verdicts: self.verdicts.clone(), running: AtomicUsize::new(1), ..Peers::default() }
    }
}

/// One process of a program.
pub(super) struct Runner {
    program: Arc<Program>,
    /// `server.restartDelay`: the first pause before it is started again.
    pause: Duration,
    peers: Arc<Peers>,
    /// Who has the calls of a program that has one at a time.
    lane: Option<Lane>,
    /// The way to the running process; `None` before it is ready, and after it ended.
    line: RwLock<Option<Line>>,
    stop: CancellationToken,
    /// Looks after the process.
    keeper: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

/// The way to one process. Each call takes one along, so it is one handle.
#[derive(Clone)]
pub(super) struct Line(Arc<Way>);

pub(super) struct Way {
    pub frames: mpsc::Sender<Frame>,
    pub calls: Arc<Calls>,
    /// How many calls are at work there: each has a clone of its own ([`AtWork`]).
    at_work: Arc<AtomicUsize>,
    /// Lets the process end by itself, as nothing needs it.
    pub rest: CancellationToken,
    /// Ends it at once, whatever it does.
    pub kill: CancellationToken,
    /// Its process is gone, and its place is free.
    pub closed: CancellationToken,
}

/// Counts a call for its process, from the moment that it was chosen.
pub(super) struct AtWork {
    count: Arc<AtomicUsize>,
}

impl Drop for AtWork {
    fn drop(&mut self) {
        self.count.fetch_sub(1, Relaxed);
    }
}

impl std::ops::Deref for Line {
    type Target = Way;
    fn deref(&self) -> &Way {
        &self.0
    }
}

impl Line {
    pub fn at_work(&self) -> usize {
        self.0.at_work.load(Relaxed)
    }

    pub fn takes_one(&self) -> AtWork {
        self.0.at_work.fetch_add(1, Relaxed);
        AtWork { count: self.0.at_work.clone() }
    }

    /// A place for the first frame of a call, once there is one. `measured`: the process hears of that before.
    /// `None` when it has ended.
    pub async fn place(&self, measured: bool) -> Option<mpsc::Permit<'_, Frame>> {
        if !measured {
            return self.frames.reserve().await.ok();
        }
        let mut places = self.frames.reserve_many(2).await.ok()?;
        places.next()?.send(Frame { call: BUSY, payload: Bytes::new() });
        places.next()
    }

    /// Whether its process still takes calls.
    pub fn is_open(&self) -> bool {
        !self.frames.is_closed()
    }
}

/// Who waits for the answer of a call. It is dropped when the process ends first.
type Answer = oneshot::Sender<Vec<u8>>;

pub(super) struct Frame {
    pub call: u32,
    pub payload: Bytes,
}

/// The calls that one process has not answered.
#[derive(Default)]
pub(super) struct Calls(Mutex<Open>);

#[derive(Default)]
pub(super) struct Open {
    number: u32,
    waiting: HashMap<u32, Unanswered>,
    /// The routes at work. A number is free again once both sides are done with it.
    pub routes: routes::Open,
    /// The process has ended.
    over: bool,
}

/// The end of a process that has one call at a time.
#[derive(Default)]
pub(super) struct Last {
    /// What it wrote to standard error since its last call.
    pub said: String,
    /// `None`: it had to be killed.
    pub status: Option<ExitStatus>,
}

/// Shows what no call has taken, because it had none or nobody waits for it any more.
impl Drop for Last {
    fn drop(&mut self) {
        if !self.said.is_empty() {
            eprint!("{}", self.said);
        }
    }
}

/// A call that its process has not answered.
struct Unanswered {
    /// `None`: nobody waits for it any more. It still comes, so its number stays taken.
    to: Option<Answer>,
    at_work: AtWork,
}

impl Open {
    /// `None` once the process has ended.
    pub fn begin_route(&mut self) -> Option<(u32, fyrqo::beside::Frames)> {
        (!self.over).then(|| self.routes.begin())
    }
}

impl Calls {
    pub fn open(&self) -> MutexGuard<'_, Open> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A number for a new call, and its answer. `None` once the process has ended.
    pub fn begin(self: &Arc<Self>, at_work: AtWork) -> Option<(u32, Waiting)> {
        let (to, answer) = oneshot::channel();
        let mut open = self.open();
        if open.over {
            return None;
        }
        // 0 is the process's own, and the highest bit is for routes.
        let after = |call: u32| (call.wrapping_add(1) & !routes::ROUTE).max(1);
        let mut call = after(open.number);
        while open.waiting.contains_key(&call) {
            call = after(call);
        }
        open.number = call;
        open.waiting.insert(call, Unanswered { to: Some(to), at_work });
        drop(open);
        Some((call, Waiting { calls: self.clone(), call, answer, over: false }))
    }

    fn answer(&self, call: u32, payload: Vec<u8>) {
        if call & routes::ROUTE != 0 {
            self.open().routes.frame(call, payload);
            return;
        }
        let waiting = self.open().waiting.remove(&call);
        let Some(Unanswered { to, at_work }) = waiting else { return };
        // Before the answer: the next call of who waits for it may be this process's again.
        drop(at_work);
        if let Some(sender) = to {
            let _ = sender.send(payload);
        }
    }

    /// Every call that waits fails, and no other begins.
    fn end(&self) {
        let mut open = self.open();
        open.over = true;
        open.routes.end();
        open.waiting.clear();
    }
}

/// A call on its way. Dropped before its answer is there, nobody waits for that any more.
pub(super) struct Waiting {
    calls: Arc<Calls>,
    call: u32,
    answer: oneshot::Receiver<Vec<u8>>,
    /// Its number is free again.
    over: bool,
}

impl Waiting {
    /// `None` when the process ended first.
    pub async fn answer(&mut self) -> Option<Vec<u8>> {
        let answer = (&mut self.answer).await.ok();
        self.over = true;
        answer
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        // Every other call wants this lock too.
        if self.over {
            return;
        }
        if let Some(waiting) = self.calls.open().waiting.get_mut(&self.call) {
            waiting.to = None;
        }
    }
}

impl Runner {
    pub fn new(program: Arc<Program>, pause: Duration, peers: Arc<Peers>, lane: Option<Lane>) -> Arc<Runner> {
        Arc::new(Runner {
            program,
            pause: pause.max(Duration::from_millis(1)),
            peers,
            lane,
            line: RwLock::new(None),
            stop: CancellationToken::new(),
            keeper: Mutex::new(None),
        })
    }

    /// Starts the process and waits until it is ready. From then on it is started again when it ends, unless the
    /// program has one call at a time: then the next call does it.
    ///
    /// # Errors
    /// Why it does not run, and what to do.
    pub async fn start(self: &Arc<Self>) -> Result<(), String> {
        let process = Process::start(&self.program).await?;
        let frames = self.open();
        let keeper = tokio::spawn(self.clone().keep(process, frames));
        *self.keeper.lock().unwrap_or_else(PoisonError::into_inner) = Some(keeper);
        Ok(())
    }

    /// The way to the process, while it runs.
    pub fn line(&self) -> Option<Line> {
        self.line.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Ends it: once no request is left that could call it, and by `deadline` whatever it does.
    pub async fn stop(&self, deadline: Instant) {
        let line = self.line();
        self.stop.cancel();
        let keeper = self.keeper.lock().unwrap_or_else(PoisonError::into_inner).take();
        let Some(mut keeper) = keeper else { return };
        if tokio::time::timeout_at(deadline, &mut keeper).await.is_err() {
            // Whoever waits for the stop finds no process any more.
            if let Some(line) = line {
                line.kill.cancel();
                if tokio::time::timeout(LAST_WORDS, &mut keeper).await.is_ok() {
                    return;
                }
            }
            // The process goes with the task that holds it.
            keeper.abort();
            let _ = keeper.await;
        }
    }

    /// Opens the way for calls. What they send comes out of what this returns.
    fn open(&self) -> mpsc::Receiver<Frame> {
        let (frames, sent) = mpsc::channel(QUEUE);
        let line = Line(Arc::new(Way {
            frames,
            calls: Arc::default(),
            at_work: Arc::default(),
            rest: CancellationToken::new(),
            kill: CancellationToken::new(),
            closed: CancellationToken::new(),
        }));
        *self.line.write().unwrap_or_else(PoisonError::into_inner) = Some(line);
        self.peers.running.fetch_add(1, Relaxed);
        sent
    }

    /// Closes it: calls get a 503 from here on, and those that wait for an answer an error.
    fn close(&self) {
        let line = self.line.write().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(line) = line {
            self.peers.running.fetch_sub(1, Relaxed);
            line.calls.end();
            line.closed.cancel();
        }
    }

    /// Looks after the process until the server stops.
    async fn keep(self: Arc<Self>, mut process: Process, mut frames: mpsc::Receiver<Frame>) {
        let longest = Duration::from_millis(d::INIT_RETRY_MAX).max(self.pause);
        let Program { name, runs, .. } = *self.program;
        let mut pause = self.pause;
        loop {
            let since = Instant::now();
            let Some(ended) = self.serve(process, frames).await else { return };
            if self.program.one_call {
                return;
            }
            // One that ran for a while did not fail at its start.
            if since.elapsed() >= longest {
                pause = self.pause;
            }
            let others = self.peers.running.load(Relaxed) > 0;
            let meanwhile = if others { "the others take its calls" } else { "what needs it is answered with a 503" };
            let mut why = format!("{name}, which runs {runs}, ended ({ended})");
            process = loop {
                eprintln!("[fyrqo] {why}. It starts again in {} s; until then, {meanwhile}", pause.as_secs_f64());
                let again = async {
                    tokio::time::sleep(pause).await;
                    Process::start(&self.program).await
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
            eprintln!("[fyrqo] {name} runs {runs} again");
        }
    }

    /// Carries calls and answers until the process ends: how it did. `None` when it was to end, once it has.
    async fn serve(&self, mut process: Process, frames: mpsc::Receiver<Frame>) -> Option<String> {
        if let Some(lane) = &self.lane {
            self.serve_one(lane, process, frames).await;
            return Some(String::new());
        }
        let line = self.line()?;
        let (read, write) = process.stream.take()?.into_split();
        let idle = AtomicBool::default();
        let answers = read_answers(read, self.program.name, &idle, |call, payload| match call {
            BUSY if payload.is_empty() => self.peers.busy.notify_one(),
            BUSY => self.peers.verdicts.said(&payload),
            call => line.calls.answer(call, payload),
        });
        let sending = async {
            // When it can't be written to, it has ended, and its last answers may still be there to read.
            let _keep = write_calls(write, frames).await;
            std::future::pending::<()>().await;
        };
        let stops = tokio::select! {
            () = answers => false,
            () = sending => false,
            () = line.kill.cancelled() => {
                process.kill().await;
                true
            }
            () = self.stop.cancelled() => true,
        };
        self.close();
        if stops {
            process.end(&line.kill).await;
            return None;
        }
        Some(process.ended(LAST_WORDS).await.map_or_else(|why| why, |status| status.to_string()))
    }

    /// The same for a program that has one call at a time. Its calls are told why it ended, and what it said.
    async fn serve_one(&self, lane: &Lane, mut process: Process, frames: mpsc::Receiver<Frame>) {
        let (Some(line), Some(stream), Some(calls)) = (self.line(), process.stream.take(), process.calls.take()) else {
            return;
        };
        // Nothing is written there, but the program would see its end.
        let (read, answers_kept) = stream.into_split();
        let (calls_kept, write) = calls.into_split();
        let idle = AtomicBool::default();
        let mut stops = false;
        // Whether every answer was read that it has sent.
        let mut all = true;
        {
            let answers = read_answers(read, self.program.name, &idle, |call, payload| lane.answered(call, payload));
            tokio::pin!(answers);
            let sending = async {
                let _keep = write_one(write, frames, answers_kept.as_ref(), &idle, lane).await;
                std::future::pending::<()>().await;
            };
            tokio::select! {
                () = &mut answers => {}
                () = sending => {}
                () = line.kill.cancelled() => {
                    process.kill().await;
                    all = tokio::time::timeout(LAST_WORDS, answers).await.is_ok();
                }
                () = line.rest.cancelled() => stops = true,
                () = self.stop.cancelled() => stops = true,
            }
        }
        drop((answers_kept, calls_kept));
        let said = process.said.take();
        let status = if stops {
            self.close();
            process.end(&line.kill).await;
            None
        } else {
            process.ended(LAST_WORDS).await.ok()
        };
        let said = match said {
            Some(said) => said.rest().await,
            None => String::new(),
        };
        self.close();
        lane.ended(Last { said, status }, all);
    }
}

/// Hands each answer to `each`, until the socket ends. `idle` holds while no byte of a next one has come.
async fn read_answers(read: OwnedReadHalf, name: &str, idle: &AtomicBool, each: impl Fn(u32, Vec<u8>)) {
    let mut read = BufReader::with_capacity(TOGETHER, read);
    loop {
        idle.store(read.buffer().is_empty(), Relaxed);
        let Ok(size) = read.read_u32_le().await else { return };
        idle.store(false, Relaxed);
        let Ok(call) = read.read_u32_le().await else { return };
        if u64::from(size) > d::BESIDE_FRAME_BYTES {
            eprintln!("[fyrqo] {name} sent an answer of {size} bytes, over the limit of {}", d::BESIDE_FRAME_BYTES);
            return;
        }
        let mut payload = vec![0; size as usize];
        if read.read_exact(&mut payload).await.is_err() {
            return;
        }
        each(call, payload);
    }
}

/// Puts a frame into `out`.
fn put(out: &mut Vec<u8>, Frame { call, payload }: &Frame) {
    // `fyrqo` writes no more than a frame takes.
    #[allow(clippy::cast_possible_truncation)]
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&call.to_le_bytes());
    out.extend_from_slice(payload);
}

/// Writes the calls as they come, those that wait together, until the socket ends. Gives the socket back.
async fn write_calls(mut write: OwnedWriteHalf, mut frames: mpsc::Receiver<Frame>) -> OwnedWriteHalf {
    let mut out = Vec::with_capacity(TOGETHER);
    while let Some(frame) = frames.recv().await {
        let mut next = Some(frame);
        while let Some(frame) = next.take() {
            put(&mut out, &frame);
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

/// The same for a program that has one call at a time. When its calls are taken back, this finds out whether it can have
/// begun the next one: `answers` is the socket with its answers, and `idle` whether all that came from there is read.
async fn write_one(
    mut write: OwnedWriteHalf,
    mut frames: mpsc::Receiver<Frame>,
    answers: &UnixStream,
    idle: &AtomicBool,
    lane: &Lane,
) -> OwnedWriteHalf {
    let mut out = Vec::with_capacity(TOGETHER);
    while let Some(frame) = frames.recv().await {
        let mut next = Some(frame);
        let mut back = false;
        while let Some(frame) = next.take() {
            put(&mut out, &frame);
            back = frame.call == TAKE_BACK;
            if out.len() < TOGETHER {
                next = frames.try_recv().ok();
            }
        }
        if write.write_all(&out).await.is_err() {
            break;
        }
        out.clear();
        out.shrink_to(TOGETHER);
        // An answer that is there now was sent before the program could read this, so it may have begun the next call.
        // Without one it reads this first. The reader is in this task: it does nothing between these two looks.
        while back && lane.is_held() {
            let mut one = [std::mem::MaybeUninit::uninit()];
            let none = SockRef::from(answers).peek(&mut one).is_err_and(|e| e.kind() == ErrorKind::WouldBlock);
            if none && idle.load(Relaxed) {
                lane.not_begun();
                break;
            }
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }
    write
}
