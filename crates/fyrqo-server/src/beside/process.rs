//! One Bun process: its start, up to its first word on the socket, and its end.

use fyrqo::defaults as d;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::{UnixListener, UnixStream};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::oneshot;

/// A Bun that is ready. Dropped, it is killed.
pub(super) struct Process {
    child: Child,
    /// The way for the calls, until somebody takes it.
    pub stream: Option<UnixStream>,
    /// Its standard input, which nothing is written to: it closes when this process ends, however it ends, and Bun
    /// then ends as well.
    input: Option<ChildStdin>,
    /// Ends the thread that started it.
    _starter: oneshot::Sender<()>,
}

impl Process {
    /// Starts `bun file` and waits until its JavaScript is loaded.
    ///
    /// # Errors
    /// Why it does not run, and what to do.
    pub async fn start(bun: &str, file: &Path) -> Result<Process, String> {
        let shown = file.display();
        let no_socket = |e: std::io::Error| format!("[fyrqo] can't make the socket for {shown}: {e}");
        // The folder goes as soon as the two are connected.
        let folder = Folder::new().map_err(no_socket)?;
        let socket = folder.0.join("bun.sock");
        let listener = UnixListener::bind(&socket).map_err(no_socket)?;
        let mut command = Command::new(bun);
        // Bun sees that its input closes only between two turns of its loop. With this flag the system ends it also
        // while it computes.
        command.arg("--no-orphans").arg(file).env(d::BESIDE_SOCKET_ENV, &socket);
        command.stdin(Stdio::piped()).kill_on_drop(true);
        let (child, _starter) = spawn(command).await.map_err(|e| {
            format!(
                "[fyrqo] Some code of this app is JavaScript, which runs in Bun beside the server, and `{bun}` can't be started: {e}. Install Bun where the server runs (https://bun.sh), or set {} to its path.",
                d::ENV_BUN
            )
        })?;
        let mut process = Process { child, stream: None, input: None, _starter };
        process.input = process.child.stdin.take();
        let limit = Duration::from_millis(d::BESIDE_START_TIMEOUT);
        let ready = async {
            let (mut stream, _) = listener.accept().await?;
            // The first frame: nothing for nobody.
            stream.read_u64_le().await?;
            std::io::Result::Ok(stream)
        };
        let ready = tokio::select! {
            ready = tokio::time::timeout(limit, ready) => ready,
            ended = process.child.wait() => return Err(not_ready(file, &how(ended))),
        };
        match ready {
            Ok(Ok(stream)) => process.stream = Some(stream),
            Ok(Err(_)) => {
                let how = process.ended(super::LAST_WORDS).await;
                return Err(not_ready(file, &how));
            }
            Err(_) => {
                return Err(format!(
                    "[fyrqo] {shown} was not ready after {} s, so Bun was ended. Look for what its modules wait for while they load.",
                    limit.as_secs()
                ));
            }
        }
        Ok(process)
    }

    /// Waits for its end after the socket has closed, and kills it when that takes longer than `limit`.
    pub async fn ended(mut self, limit: Duration) -> String {
        match tokio::time::timeout(limit, self.child.wait()).await {
            Ok(ended) => how(ended),
            Err(_) => {
                let _ = self.child.kill().await;
                "it closed its socket".into()
            }
        }
    }

    /// Lets it end by itself: its socket is closed, and now its input.
    pub async fn end(mut self) {
        self.input = None;
        let _ = self.child.wait().await;
    }
}

fn how(ended: std::io::Result<std::process::ExitStatus>) -> String {
    ended.map_or_else(|e| e.to_string(), |status| status.to_string())
}

fn not_ready(file: &Path, how: &str) -> String {
    format!(
        "[fyrqo] Bun ended before {} was ready ({how}). What it says of that is in the lines above; `fyrqo build` writes the file.",
        file.display()
    )
}

/// Starts a process from a thread that stays as long as the process: on Linux, `--no-orphans` ends Bun with the thread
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
