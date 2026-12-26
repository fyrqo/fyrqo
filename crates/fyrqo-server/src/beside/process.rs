//! One process of a program beside the server: its start, up to its first word on the socket, and its end.

use fyrqo::defaults as d;
use std::ffi::OsString;
use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::{UnixListener, UnixStream};
use tokio::process::{Child, ChildStderr, ChildStdin, Command};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

/// What runs beside the server.
pub(super) struct Program {
    /// Its name in the log and in errors.
    pub name: &'static str,
    /// What of the app it runs.
    pub runs: &'static str,
    pub command: String,
    pub args: Vec<OsString>,
    /// What it gets besides the environment of the server.
    pub env: Vec<(&'static str, String)>,
    /// The file of the build that it runs.
    pub file: PathBuf,
    /// How long it has to get ready.
    pub limit: Duration,
    /// Why the app needs it.
    pub why: String,
    /// What to do when it can't be started.
    pub help: String,
    /// Whether it answers one call after the other, and can stop in one. What it writes to standard error then belongs
    /// to a call.
    pub one_call: bool,
}

/// One that is ready. Dropped, it is killed.
pub(super) struct Process {
    child: Child,
    /// The way for the calls, until somebody takes it.
    pub stream: Option<UnixStream>,
    /// What a program with one call at a time writes to standard error.
    pub said: Option<Said>,
    /// Its standard input, which nothing is written to: it closes when this process ends, however it ends, and
    /// it then ends as well.
    input: Option<ChildStdin>,
    /// Ends the thread that started it.
    _starter: oneshot::Sender<()>,
}

impl Process {
    /// Starts `program` and waits until it is ready.
    ///
    /// # Errors
    /// Why it does not run, and what to do.
    pub async fn start(program: &Program) -> Result<Process, String> {
        let shown = program.file.display();
        let no_socket = |e: std::io::Error| format!("[fyrqo] can't make the socket for {shown}: {e}");
        // The folder goes as soon as the two are connected.
        let folder = Folder::new().map_err(no_socket)?;
        let socket = folder.0.join("beside.sock");
        let listener = UnixListener::bind(&socket).map_err(no_socket)?;
        let mut command = Command::new(&program.command);
        command.args(&program.args).envs(program.env.iter().map(|(name, value)| (name, value)));
        command.env(d::BESIDE_SOCKET_ENV, &socket);
        command.stdin(Stdio::piped()).kill_on_drop(true);
        if program.one_call {
            command.stderr(Stdio::piped());
        }
        let (child, _starter) = spawn(command).await.map_err(|e| {
            format!("[fyrqo] {}, and `{}` can't be started: {e}. {}", program.why, program.command, program.help)
        })?;
        let mut process = Process { child, stream: None, said: None, input: None, _starter };
        process.input = process.child.stdin.take();
        process.said = process.child.stderr.take().map(Said::of);
        let ready = async {
            let (mut stream, _) = listener.accept().await?;
            // The first frame: nothing for nobody.
            stream.read_u64_le().await?;
            std::io::Result::Ok(stream)
        };
        let ready = tokio::select! {
            ready = tokio::time::timeout(program.limit, ready) => ready,
            ended = process.child.wait() => {
                process.tell().await;
                return Err(not_ready(program, &how(ended)));
            }
        };
        match ready {
            Ok(Ok(stream)) => process.stream = Some(stream),
            Ok(Err(_)) => {
                process.tell().await;
                let ended = process.ended(super::runner::LAST_WORDS).await;
                return Err(not_ready(program, &ended.map_or_else(|why| why, |status| status.to_string())));
            }
            Err(_) => {
                return Err(format!(
                    "[fyrqo] {shown} was not ready after {} s, so {} was ended. Look for what its modules wait for while they load.",
                    program.limit.as_secs(),
                    program.name
                ));
            }
        }
        Ok(process)
    }

    /// Shows what a program that did not get ready has written.
    async fn tell(&mut self) {
        if let Some(said) = self.said.take() {
            eprint!("{}", said.rest().await);
        }
    }

    /// Waits for its end after the socket has closed, and kills it when that takes longer than `limit`: then the `Err`
    /// says so.
    pub async fn ended(mut self, limit: Duration) -> Result<ExitStatus, String> {
        match tokio::time::timeout(limit, self.child.wait()).await {
            Ok(ended) => ended.map_err(|e| e.to_string()),
            Err(_) => {
                self.kill().await;
                Err("it closed its socket".into())
            }
        }
    }

    pub async fn kill(&mut self) {
        let _ = self.child.kill().await;
    }

    /// Lets it end by itself: its socket is closed, and now its input.
    pub async fn end(mut self) {
        self.input = None;
        let _ = self.child.wait().await;
    }
}

fn how(ended: std::io::Result<ExitStatus>) -> String {
    ended.map_or_else(|e| e.to_string(), |status| status.to_string())
}

fn not_ready(program: &Program, how: &str) -> String {
    format!(
        "[fyrqo] {} ended before {} was ready ({how}). What it says of that is in the lines above; `fyrqo build` writes the file.",
        program.name,
        program.file.display()
    )
}

/// What a program writes to standard error. After a call that may have written something it writes a mark: what stands
/// before one is of calls that are over, and is shown. What follows is of the call it has, and can be why it stops.
pub(super) struct Said {
    text: Arc<Mutex<Vec<u8>>>,
    reader: JoinHandle<()>,
}

impl Said {
    fn of(mut stderr: ChildStderr) -> Said {
        let text = Arc::new(Mutex::new(Vec::new()));
        let to = text.clone();
        let reader = tokio::spawn(async move {
            let mut read = Vec::with_capacity(4096);
            while stderr.read_buf(&mut read).await.is_ok_and(|size| size > 0) {
                let mut text = to.lock().unwrap_or_else(PoisonError::into_inner);
                text.append(&mut read);
                let mark = d::DUORYN_MARK.as_bytes();
                let Some(at) = text.windows(mark.len()).rposition(|part| part == mark) else { continue };
                let over: Vec<u8> = text.drain(..at + mark.len()).collect();
                drop(text);
                eprint!("{}", String::from_utf8_lossy(&over).replace(d::DUORYN_MARK, ""));
            }
        });
        Said { text, reader }
    }

    /// What has not been shown, once the program has ended. Another one that it started can hold its standard error open:
    /// nobody waits long for that.
    pub async fn rest(self) -> String {
        let _ = tokio::time::timeout(super::runner::LAST_WORDS, self.reader).await;
        let text = std::mem::take(&mut *self.text.lock().unwrap_or_else(PoisonError::into_inner));
        String::from_utf8_lossy(&text).into_owned()
    }
}

/// Starts a process from a thread that stays as long as the process: on Linux, a program can end with the thread
/// that started it, and the runtime ends threads that have nothing to do.
async fn spawn(mut command: Command) -> std::io::Result<(Child, oneshot::Sender<()>)> {
    let runtime = tokio::runtime::Handle::current();
    let (started, child) = oneshot::channel();
    let (starter, over) = oneshot::channel::<()>();
    std::thread::Builder::new().name("fyrqo-beside".into()).spawn(move || {
        let child = {
            let _runtime = runtime.enter();
            command.spawn()
        };
        if started.send(child).is_ok() {
            let _ = over.blocking_recv();
        }
    })?;
    let child = child.await.map_err(std::io::Error::other)??;
    Ok((child, starter))
}

/// A folder that only this user can open. Dropped, it is removed.
struct Folder(PathBuf);

impl Folder {
    fn new() -> std::io::Result<Folder> {
        let folder = std::env::temp_dir().join(format!("fyrqo-{}", uuid::Uuid::new_v4().simple()));
        // It fails when something is there already.
        std::fs::DirBuilder::new().mode(0o700).create(&folder)?;
        Ok(Folder(folder))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
