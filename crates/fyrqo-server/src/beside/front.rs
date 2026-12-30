//! A server in Duoryn in front of this one (RFC 0046). The program has the public address and answers the routes that
//! are compiled into it; it hands all other requests to this server, on a socket in a folder that only this user can
//! open. This server starts it, starts it again when it ends, and ends it before itself.
//! `packages/fyrqo/src/serve/hosts/duoryn.ts` is the same for an app whose other routes run in Bun.

use super::process::{Folder, spawn};
use crate::listen::Address;
use crate::options::ServeOptions;
use fyrqo::defaults as d;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdout, Command};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_util::task::TaskTracker;

/// How many requests the program computes at once on `cores`, where the config does not say it.
fn workers(cores: usize) -> u64 {
    let cores = u64::try_from(cores).unwrap_or(u64::MAX);
    cores.clamp(d::DUORYN_WORKERS_LEAST, d::DUORYN_MOST_WORKERS)
}

/// How many requests may wait in it at once with so much memory and so many processes, where the config does not say it.
fn waiting(memory: u64, processes: u64) -> u64 {
    let room = memory / d::DUORYN_WAITING_PART / d::DUORYN_WAITING_BYTES;
    room.min(processes / d::DUORYN_WAITING_PROCESSES).clamp(d::DUORYN_WAITING_LEAST, d::DUORYN_WAITING_MOST)
}

/// The program with the public address.
pub(crate) struct Front {
    file: PathBuf,
    folder: Folder,
    address: Address,
    /// The app's files, which the program sends itself.
    files: String,
    /// This start has a list of the routes to serve. The program has all of the build, so it leaves the choice to us.
    listed: bool,
    /// What it keeps new requests waiting by, and how often it looks at the machine.
    gate: [(&'static str, String); 2],
    /// What it writes of its answers.
    log: String,
    /// Whether it counts its answers, and for whom.
    metrics: String,
    /// `profile.slow` in nanoseconds: 0 is none.
    slow: u64,
    /// What begins the line of a span, and how many of a million new traces are recorded. "": there are none.
    traces: String,
    /// Where its spans go.
    spans: OnceLock<Arc<crate::otlp::Exporter>>,
    pause: Duration,
    port: OnceLock<u16>,
    /// Set for its end: until then it may finish what it has.
    end: watch::Sender<Option<Instant>>,
    keeper: TaskTracker,
}

/// One process of it that listens. Dropped, it is killed.
struct Listening {
    child: Child,
    port: u16,
    /// Passes on what it writes, until its end.
    said: JoinHandle<()>,
    /// Ends the thread that started it.
    _starter: oneshot::Sender<()>,
}

impl Front {
    /// `file`: the program. `address`: where visitors come. The names of the app's files are in a table that the build
    /// wrote next to the program.
    ///
    /// # Errors
    /// The folder of the socket can't be made.
    pub fn new(file: PathBuf, address: Address, options: &ServeOptions) -> std::io::Result<Arc<Front>> {
        let folder = Folder::new()?;
        let files = options.r#static.as_ref().and_then(|files| files.dir.as_ref());
        let files = files.and_then(|dir| std::fs::canonicalize(dir).ok());
        let table = file.with_extension(d::DUORYN_FILE_TABLE);
        if files.is_some() && table.exists() {
            std::fs::copy(table, folder.0.join(d::DUORYN_FILE_TABLE))?;
        }
        let set = |name: &str| {
            options.env.get(name).is_some_and(|list| !list.is_empty())
                || std::env::var(name).is_ok_and(|list| !list.is_empty())
        };
        Ok(Arc::new(Front {
            file,
            folder,
            address,
            files: files.map(|dir| dir.to_string_lossy().into_owned()).unwrap_or_default(),
            listed: set(d::ENV_ROUTES_INCLUDE) || set(d::ENV_ROUTES_EXCLUDE),
            gate: gate(options),
            log: log(options),
            metrics: metrics(options),
            slow: slow(options),
            traces: traces(options),
            spans: OnceLock::new(),
            pause: Duration::from_millis(options.restart_delay.unwrap_or(d::WORKER_RESTART_DELAY)),
            port: OnceLock::new(),
            end: watch::channel(None).0,
            keeper: TaskTracker::new(),
        }))
    }

    /// What only the two servers see.
    pub fn folder(&self) -> &Path {
        &self.folder.0
    }

    /// Where the program looks for the compressed copies of files.
    #[cfg(feature = "compression")]
    pub fn copies(&self) -> PathBuf {
        self.folder.0.join(d::DUORYN_COPIES)
    }

    /// Where this server listens for it. The program counts the sockets from 0.
    pub fn socket(&self) -> Address {
        Address::Unix(self.folder.0.join("0").to_string_lossy().into_owned())
    }

    /// The port it has, once it runs: 0 for a Unix socket.
    pub fn port(&self) -> Option<u16> {
        self.port.get().copied()
    }

    /// Starts it and waits until it listens. From then on it is started again when it ends. Its spans go to `spans`.
    ///
    /// # Errors
    /// Why it does not listen.
    pub async fn start(self: &Arc<Self>, spans: Option<Arc<crate::otlp::Exporter>>) -> Result<(), String> {
        if let Some(spans) = spans {
            let _ = self.spans.set(spans);
        }
        if self.listed {
            eprintln!(
                "[fyrqo] The Rust server answers all routes, as this start has a list of those to serve: with `backend.routes` in the config the build leaves the others out, and Duoryn answers its own."
            );
        }
        let first = self.begin().await?;
        let _ = self.port.set(first.port);
        // A task that is on its way when the stop begins sees `end`, which the stop sets first.
        self.keeper.spawn(self.clone().keep(first));
        Ok(())
    }

    /// Lets it finish what it has, until `deadline`.
    pub async fn stop(&self, deadline: Instant) {
        self.end.send_replace(Some(deadline));
        self.keeper.close();
        self.keeper.wait().await;
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.file);
        let (host, port) = match &self.address {
            // One that starts again has the port of the one before.
            Address::Tcp { host, port, .. } => (host.clone(), self.port().unwrap_or(*port)),
            unix @ Address::Unix(_) => (unix.to_string(), 0),
        };
        command.env(d::ENV_PORT, port.to_string()).env(d::ENV_HOST, host);
        command.env(d::DUORYN_BEHIND, &self.folder.0).env(d::DUORYN_BEHIND_COUNT, "1");
        command.env(d::DUORYN_WORKERS_ENV, workers(crate::capacity::cores()).to_string());
        command
            .env(d::DUORYN_WAITING_ENV, waiting(crate::capacity::memory(), crate::capacity::processes()).to_string());
        command.env(d::DUORYN_ALL_BEHIND, if self.listed { "1" } else { "" });
        command.env(d::DUORYN_FILES, &self.files).env(d::DUORYN_LOG, &self.log).env(d::DUORYN_METRICS, &self.metrics);
        command.env(d::DUORYN_ZONE, super::zone::name());
        command.env(d::DUORYN_SLOW, self.slow.to_string()).env(d::DUORYN_TRACES, &self.traces);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).kill_on_drop(true);
        command.envs(self.gate.iter().map(|(name, value)| (name, value)));
        system::set(&mut command);
        command
    }

    /// Starts one process and waits until it listens.
    async fn begin(&self) -> Result<Listening, String> {
        let never = |how: &str| format!("[fyrqo] The server in Duoryn stopped ({how}) before it listened");
        let (mut child, _starter) = spawn(self.command()).await.map_err(|e| never(&e.to_string()))?;
        let Some(out) = child.stdout.take() else { return Err(never("it has no output")) };
        let mut lines = BufReader::new(out);
        let port = async {
            loop {
                let line = next_line(&mut lines).await?;
                if let Some(port) = line.strip_prefix(d::DUORYN_LISTENS).and_then(|port| port.parse().ok()) {
                    break Some(port);
                }
                fyrqo::log::out(format_args!("{line}"));
            }
        };
        let limit = Duration::from_millis(d::DUORYN_START_TIMEOUT);
        match tokio::time::timeout(limit, port).await {
            Ok(Some(port)) => {
                // What it says later goes where ours goes.
                let mark = self.traces.split_once('\n').map(|(mark, _)| mark.to_string()).unwrap_or_default();
                let spans = self.spans.get().cloned().filter(|_| !mark.is_empty());
                let said = tokio::spawn(async move {
                    while let Some(line) = next_line(&mut lines).await {
                        match spans.as_ref().and_then(|to| Some((to, line.strip_prefix(&mark)?))) {
                            Some((to, span)) => {
                                if let Some(span) = crate::otlp::ServerSpan::told(span) {
                                    to.record(span);
                                }
                            }
                            None => fyrqo::log::out(format_args!("{line}")),
                        }
                    }
                });
                Ok(Listening { child, port, said, _starter })
            }
            Ok(None) => Err(never(&super::process::how(child.wait().await))),
            Err(_) => Err(never(&format!("it took more than {} s", limit.as_secs()))),
        }
    }

    /// Starts another when it ends, until the stop.
    async fn keep(self: Arc<Self>, mut running: Listening) {
        let mut end = self.end.subscribe();
        loop {
            let mut why = tokio::select! {
                ended = running.child.wait() => super::process::how(ended),
                deadline = stopped(&mut end) => return finish(running, deadline).await,
            };
            eprintln!("[fyrqo] the server in Duoryn stopped ({why}): starting another");
            running = loop {
                let another = async {
                    tokio::time::sleep(self.pause).await;
                    self.begin().await
                };
                let another = tokio::select! {
                    another = another => another,
                    _ = stopped(&mut end) => return,
                };
                match another {
                    Ok(another) => break another,
                    Err(e) => why = e,
                }
                eprintln!("{why}: starting another");
            };
        }
    }
}

/// The next line of what it writes.
async fn next_line(from: &mut BufReader<ChildStdout>) -> Option<String> {
    let mut line = Vec::new();
    let read = from.read_until(b'\n', &mut line).await.ok()?;
    (read > 0).then(|| String::from_utf8_lossy(&line).trim_end().to_string())
}

/// Waits for the stop: when its time is over.
async fn stopped(end: &mut watch::Receiver<Option<Instant>>) -> Instant {
    match end.wait_for(Option::is_some).await {
        Ok(deadline) => deadline.unwrap_or_else(Instant::now),
        // The sender lives as long as the one that asks.
        Err(_) => Instant::now(),
    }
}

/// Asks it to end. It closes its port, and answers what it has.
async fn finish(mut running: Listening, deadline: Instant) {
    system::ask_to_end(&running.child);
    if tokio::time::timeout_at(deadline, running.child.wait()).await.is_err() {
        let _ = running.child.kill().await;
    }
    // Its last lines come after its end. A process of its own may keep them open: they are not waited for long.
    let _ = tokio::time::timeout_at(deadline, running.said).await;
}

/// What the program keeps new requests waiting by. The paths that are always answered follow in lines of their own.
fn gate(options: &ServeOptions) -> [(&'static str, String); 2] {
    let reserve = options.reserve.unwrap_or(d::SERVER_RESERVE);
    let path = |of: Option<&serde_json::Value>, name: &str, default: &str| {
        crate::options::feature(of).map(|o| o.get(name).and_then(|v| v.as_str()).unwrap_or(default).to_string())
    };
    let health = options.health.as_ref().filter(|_| cfg!(feature = "health"));
    let metrics = options.metrics.as_ref().filter(|_| cfg!(feature = "metrics"));
    let profile = options.profile.as_ref().filter(|_| cfg!(feature = "profile"));
    let paths = [
        path(health, "path", d::HEALTH_PATH),
        path(health, "readyPath", d::READY_PATH),
        path(metrics, "path", d::METRICS_PATH),
        path(profile, "path", d::PROFILE_PATH),
    ];
    let numbers = [
        ((1.0 - reserve) * 1000.0).round().max(1.0) as u64,
        options.queue_time.unwrap_or(d::SERVER_QUEUE_TIME),
        options.queue.unwrap_or(0),
        options.retry_after.unwrap_or(d::CAPACITY_RETRY_AFTER),
    ];
    let lines: Vec<String> = numbers.iter().map(u64::to_string).chain(paths.into_iter().flatten()).collect();
    // Near the limit is where it matters how soon it looks again, and one look costs a program next to nothing.
    let every = crate::capacity::interval(options).as_millis() as u64 / d::CAPACITY_NEAR;
    [
        (d::DUORYN_GATE, if reserve > 0.0 { lines.join("\n") } else { String::new() }),
        (d::DUORYN_GATE_INTERVAL, every.max(1).to_string()),
    ]
}

/// What the program is told of `server.logs`: the format, and the names of parameters that it hides. "": there is no log.
fn log(options: &ServeOptions) -> String {
    let on = crate::options::feature(options.logs.as_ref());
    if on.is_none() && slow(options) == 0 {
        return String::new();
    }
    let format =
        on.map(|on| on.get("format").and_then(|v| v.as_str()).unwrap_or("json").to_string()).unwrap_or_default();
    std::iter::once(format).chain(crate::server::redacted(options)).collect::<Vec<_>>().join("\n")
}

/// `profile.slow` in nanoseconds, 0 where this stage has none.
#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a time: not negative, and whole here")]
fn slow(options: &ServeOptions) -> u64 {
    let on = crate::options::feature(options.profile.as_ref().filter(|_| cfg!(feature = "profile")));
    on.and_then(|on| on.get("slow")?.as_f64()).map_or(0, |ms| (ms * 1e6).round() as u64)
}

/// `telemetry`, where this stage has it.
fn telemetry(options: &ServeOptions) -> Option<serde_json::Map<String, serde_json::Value>> {
    crate::options::feature(options.telemetry.as_ref().filter(|_| cfg!(feature = "telemetry")))
}

/// What it is told of `server.telemetry`. Nobody but this server and the program knows what begins the line of a span, so
/// no text of a visitor in the log can be one.
fn traces(options: &ServeOptions) -> String {
    let Some(on) = telemetry(options) else { return String::new() };
    let sample = on.get("sample").and_then(serde_json::Value::as_f64).unwrap_or(d::TELEMETRY_SAMPLE as f64);
    format!("{} \n{:.0}", uuid::Uuid::new_v4(), sample * d::DUORYN_SAMPLE_PARTS as f64)
}

/// What it is told of `server.metrics`: whether it counts, whether somebody reads that at any time, the path where a
/// scraper asks, and the bounds of the histogram in nanoseconds. "": it counts nothing.
fn metrics(options: &ServeOptions) -> String {
    let on = crate::options::feature(options.metrics.as_ref());
    let sent = telemetry(options).is_some();
    if on.is_none() && !sent {
        return String::new();
    }
    let path = on.as_ref().filter(|_| options.admin.is_none());
    let path = path.map(|on| on.get("path").and_then(|v| v.as_str()).unwrap_or(d::METRICS_PATH));
    let read = if sent || (on.is_some() && path.is_none()) { "1" } else { "" };
    let bounds = on.as_ref().and_then(|on| on.get("buckets")?.as_array());
    let bounds = bounds.map_or_else(
        || d::METRICS_BUCKETS.to_vec(),
        |list| list.iter().filter_map(serde_json::Value::as_f64).collect(),
    );
    let bounds = bounds.iter().map(|bound| format!("{:.0}", bound * 1e9));
    ["1", read, path.unwrap_or_default()].map(str::to_string).into_iter().chain(bounds).collect::<Vec<_>>().join("\n")
}

/// The counts in `folder`, added up: one that started again has a file of its own, so no count goes back.
pub(crate) async fn counts(folder: &Path) -> crate::metrics::Counts {
    let mut files = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(folder).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            if entry.file_name().to_string_lossy().starts_with(d::DUORYN_COUNTED) {
                files.push(entry.path());
            }
        }
    }
    files.sort();
    let mut all = crate::metrics::Counts::default();
    for file in files {
        if let Ok(text) = tokio::fs::read(file).await {
            crate::metrics::add_counts(&mut all, &text);
        }
    }
    all
}

/// The address for the program.
///
/// # Errors
/// What a server in Duoryn can't do yet.
pub(crate) fn public_address(list: &[Address], tls: bool, proxied: bool) -> Result<Address, String> {
    let not = |what: &str, instead: &str| Err(format!("[fyrqo] A server in Duoryn has no {what} yet: {instead}."));
    let proxy = "let a proxy in front do it, or build with `--runtime rust`";
    if tls {
        return not("`server.tls`", proxy);
    }
    if proxied {
        return not("`server.proxyProtocol`", proxy);
    }
    match list {
        [unix @ Address::Unix(_)] => Ok(unix.clone()),
        [Address::Tcp { host, .. }] if host.contains(':') => {
            not("IPv6 address", &format!("use `0.0.0.0` or an IPv4 address for {host}"))
        }
        [Address::Tcp { host, port, v6_only }] => {
            let host = if host == "localhost" { "127.0.0.1" } else { host };
            Ok(Address::Tcp { host: host.into(), port: *port, v6_only: *v6_only })
        }
        _ => not("second address", "give it one in `server.listen`"),
    }
}

/// The program of a build, when it has one.
pub(crate) fn program(dist: &Path) -> Option<PathBuf> {
    Some(dist.join("server").join(d::DUORYN_FRONT)).filter(|file| file.exists())
}

/// What the standard library has no function for.
mod system {
    use tokio::process::{Child, Command};

    const SIGTERM: i32 = 15;

    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }

    pub fn ask_to_end(child: &Child) {
        // `None` once its end is known: the number may be another process's by then.
        if let Some(pid) = child.id().and_then(|pid| i32::try_from(pid).ok()) {
            // SAFETY: a call with two numbers, for a process of ours that nobody has waited for yet.
            unsafe { kill(pid, SIGTERM) };
        }
    }

    /// The program ends when this server is killed: nobody would start it again or stop it, and it would keep the port.
    #[cfg(target_os = "linux")]
    pub fn set(command: &mut Command) {
        const PR_SET_PDEATHSIG: i32 = 1;
        unsafe extern "C" {
            fn prctl(option: i32, ...) -> i32;
        }
        // SAFETY: between `fork` and `exec` it makes one system call and takes no memory. It can't harm the start:
        // a system that refuses it runs the program as it is.
        unsafe {
            command.pre_exec(|| {
                prctl(PR_SET_PDEATHSIG, SIGTERM as std::ffi::c_ulong);
                Ok(())
            });
        }
    }

    #[cfg(not(target_os = "linux"))]
    pub fn set(_command: &mut Command) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tcp(host: &str) -> Address {
        Address::Tcp { host: host.into(), port: 3000, v6_only: false }
    }

    #[test]
    fn the_address_is_one_that_the_program_can_have() {
        assert_eq!(public_address(&[tcp("localhost")], false, false), Ok(tcp("127.0.0.1")));
        assert_eq!(public_address(&[tcp("0.0.0.0")], false, false), Ok(tcp("0.0.0.0")));
        let unix = Address::Unix("/run/app.sock".into());
        assert_eq!(public_address(std::slice::from_ref(&unix), false, false), Ok(unix));
        let said = |list: &[Address], tls, proxied| public_address(list, tls, proxied).unwrap_err();
        assert!(said(&[tcp("::1")], false, false).contains("no IPv6 address yet"));
        assert!(said(&[tcp("0.0.0.0"), tcp("127.0.0.1")], false, false).contains("no second address yet"));
        assert!(said(&[tcp("0.0.0.0")], true, false).contains("`server.tls`"));
        assert!(said(&[tcp("0.0.0.0")], false, true).contains("`server.proxyProtocol`"));
    }

    #[test]
    fn the_processors_say_how_many_requests_compute_at_once() {
        // `packages/fyrqo/test/serve/duoryn-workers.test.ts` has the same.
        let all = [(1, 8), (2, 8), (9, 9), (16, 16), (128, 128), (100_000, 65_536), (usize::MAX, 65_536)];
        assert_eq!(all.map(|(cores, _)| (cores, workers(cores))), all);
    }

    #[test]
    fn it_hears_what_new_requests_wait_by() {
        // `packages/fyrqo/test/serve/duoryn-workers.test.ts` has the same.
        let said = |options: serde_json::Value| gate(&serde_json::from_value(options).unwrap()).map(|(_, value)| value);
        assert_eq!(said(serde_json::json!({})), ["900\n5000\n0\n1", "250"]);
        assert_eq!(said(serde_json::json!({ "reserve": 0 })), ["", "250"]);
        let own = serde_json::json!({
            "reserve": 0.05, "reserveInterval": 100, "queue": 20, "queueTime": 300, "retryAfter": 7,
        });
        assert_eq!(said(own), ["950\n300\n20\n7", "25"]);
    }

    #[test]
    fn it_hears_what_the_log_has() {
        // `packages/fyrqo/test/serve/duoryn-workers.test.ts` has the same.
        let said = |options: serde_json::Value| log(&serde_json::from_value(options).unwrap());
        assert_eq!(said(serde_json::json!({})), "");
        assert_eq!(said(serde_json::json!({ "logs": false })), "");
        assert!(said(serde_json::json!({ "logs": true })).starts_with("json\ntoken\n"));
        let own = said(serde_json::json!({ "logs": { "format": "text", "redact": ["Email"] } }));
        assert!(own.starts_with("text\n") && own.ends_with("\nemail"), "{own}");
    }

    #[test]
    fn it_hears_what_is_slow_and_what_is_traced() {
        // `packages/fyrqo/test/serve/duoryn-workers.test.ts` has the same.
        let options = |options: serde_json::Value| serde_json::from_value::<ServeOptions>(options).unwrap();
        assert_eq!(slow(&options(serde_json::json!({ "profile": true }))), 0);
        let own = options(serde_json::json!({ "profile": { "slow": 1.5 } }));
        assert_eq!(slow(&own), 1_500_000);
        // The names that stay out of a slow line come without a log too.
        assert!(log(&own).starts_with("\ntoken\n"));
        assert_eq!(traces(&options(serde_json::json!({}))), "");
        let said = traces(&options(serde_json::json!({ "telemetry": { "sample": 0.25 } })));
        let (mark, sample) = said.split_once('\n').unwrap();
        assert_eq!((mark.len(), sample), (37, "250000"));
        assert_ne!(traces(&options(serde_json::json!({ "telemetry": true }))), said);
    }

    #[test]
    fn it_hears_what_it_counts() {
        // `packages/fyrqo/test/serve/duoryn-workers.test.ts` has the same.
        let said = |options: serde_json::Value| metrics(&serde_json::from_value(options).unwrap());
        assert_eq!(said(serde_json::json!({})), "");
        assert!(said(serde_json::json!({ "metrics": true })).starts_with("1\n\n/_fyrqo/metrics\n5000000\n10000000\n"));
        let own = serde_json::json!({ "path": "/n", "buckets": [0.000_001, 2.5] });
        assert_eq!(said(serde_json::json!({ "metrics": own })), "1\n\n/n\n1000\n2500000000");
        assert_eq!(said(serde_json::json!({ "metrics": own, "admin": { "port": 1 } })), "1\n1\n\n1000\n2500000000");
        // The collector gets the counts, and no scraper.
        assert!(said(serde_json::json!({ "telemetry": true })).starts_with("1\n1\n\n5000000\n"));
        assert!(said(serde_json::json!({ "telemetry": true, "metrics": own })).starts_with("1\n1\n/n\n1000\n"));
    }

    #[test]
    fn the_memory_and_the_processes_say_how_many_requests_may_wait() {
        // `packages/fyrqo/test/serve/duoryn-workers.test.ts` has the same.
        const GB: u64 = 1 << 30;
        const ANY: u64 = u64::MAX;
        let all = [
            ((0, ANY), 256),
            ((GB / 8, ANY), 256),
            ((GB / 2, ANY), 994),
            ((GB, ANY), 1988),
            ((64 * GB, ANY), 127_258),
            ((4096 * GB, ANY), 772_000),
            ((64 * GB, 4096), 2048),
            ((64 * GB, 100), 256),
        ];
        assert_eq!(all.map(|((memory, processes), _)| ((memory, processes), waiting(memory, processes))), all);
        assert!(crate::capacity::memory() > GB / 8);
        assert!(crate::capacity::processes() > 100);
    }

    /// A script in place of the program: it says what it was started with.
    fn front(script: &str) -> (Arc<Front>, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("fyrqo-front-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("front");
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        let options = ServeOptions { restart_delay: Some(1), ..Default::default() };
        (Front::new(file, Address::Tcp { host: "127.0.0.1".into(), port: 0, v6_only: false }, &options).unwrap(), dir)
    }

    #[tokio::test]
    async fn one_that_ends_starts_again_on_the_same_port() {
        let (front, dir) = front(
            "echo \"$PORT\" >> \"$(dirname \"$0\")/ports\"; echo 'fyrqo listens on 4321'; [ \"$PORT\" = 0 ] && exit 3; exec sleep 60",
        );
        front.start(None).await.unwrap();
        assert_eq!(front.port(), Some(4321));
        let ports = async {
            loop {
                let ports = std::fs::read_to_string(dir.join("ports")).unwrap_or_default();
                if ports.lines().count() > 1 {
                    break ports;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        assert_eq!(tokio::time::timeout(Duration::from_secs(10), ports).await.unwrap(), "0\n4321\n");
        let begun = Instant::now();
        front.stop(begun + Duration::from_secs(30)).await;
        assert!(begun.elapsed() < Duration::from_secs(10), "it ends when it is asked to");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn the_program_keeps_its_connection_and_says_who_asks() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (started, dir) =
            front("echo \"$FYRQO_BEHIND\" > \"$(dirname \"$0\")/at\"; echo 'fyrqo listens on 4321'; exec sleep 60");
        let app = crate::FetchFn(|request: fyrqo::Request, platform: Arc<dyn fyrqo::Platform>| async move {
            let sent = request.headers().contains_key(d::PEER_HEADER);
            fyrqo::text(format!("{:?} {sent}!", platform.client_address()), 200)
        });
        let limits = crate::spec::LimitOptions { keep_alive_timeout: Some(1), ..Default::default() };
        let options = ServeOptions { port: Some(0), host: Some("127.0.0.1".into()), limits, ..ServeOptions::default() };
        let file = Some(started.file.clone());
        let running = crate::host::serve_behind(file, Arc::new(app), options, Vec::new()).await.unwrap();
        assert_eq!((running.addr.port(), running.addresses.len()), (4321, 1));

        let folder = std::fs::read_to_string(dir.join("at")).unwrap();
        let mut connection = tokio::net::UnixStream::connect(Path::new(folder.trim()).join("0")).await.unwrap();
        for (peer, seen) in [("x-fyrqo-peer: 192.0.2.7\r\n", "Some(\"192.0.2.7\") false!"), ("", "None false!")] {
            connection.write_all(format!("GET / HTTP/1.1\r\nhost: a\r\n{peer}\r\n").as_bytes()).await.unwrap();
            let mut answer = Vec::new();
            while !answer.ends_with(b"!") {
                assert_ne!(connection.read_buf(&mut answer).await.unwrap(), 0, "the connection has ended");
            }
            assert!(String::from_utf8_lossy(&answer).ends_with(seen), "{}", String::from_utf8_lossy(&answer));
            // Longer than a visitor may be silent.
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
        drop(connection);
        running.stop().await;
        assert!(!Path::new(folder.trim()).exists(), "the folder of the socket goes with it");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(feature = "metrics")]
    #[tokio::test]
    async fn a_scrape_has_what_the_program_has_counted() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // It has started again: both files count, and only the last one can have requests now.
        let (started, dir) = front(
            r#"echo "$FYRQO_BEHIND" > "$(dirname "$0")/at"
echo '{"in flight":9,"total":2,"seconds":0.5,"bucket 0":1,"bucket 1":2,"answered GET 200 /a b":2}' > "$FYRQO_BEHIND/counted.1"
echo '{"in flight":3,"total":1,"seconds":0.25,"bucket 0":1,"bucket 1":1,"answered GET 200 /a b":1}' > "$FYRQO_BEHIND/counted.2"
echo 'fyrqo listens on 4321'; exec sleep 60"#,
        );
        let app = crate::FetchFn(|_: fyrqo::Request, _: Arc<dyn fyrqo::Platform>| async { fyrqo::text("yes", 200) });
        let options = ServeOptions {
            port: Some(0),
            host: Some("127.0.0.1".into()),
            metrics: Some(serde_json::json!({ "buckets": [0.1, 60] })),
            ..ServeOptions::default()
        };
        let file = Some(started.file.clone());
        let running = crate::host::serve_behind(file, Arc::new(app), options, Vec::new()).await.unwrap();
        let folder = std::fs::read_to_string(dir.join("at")).unwrap();
        let ask = async |path: &str| {
            let mut connection = tokio::net::UnixStream::connect(Path::new(folder.trim()).join("0")).await.unwrap();
            let request = format!("GET {path} HTTP/1.1\r\nhost: a\r\nconnection: close\r\n\r\n");
            connection.write_all(request.as_bytes()).await.unwrap();
            let mut answer = String::new();
            connection.read_to_string(&mut answer).await.unwrap();
            answer
        };
        assert!(ask("/own").await.ends_with("yes"));
        // Twice: a scrape reads the counts and keeps none.
        for _ in 0..2 {
            let text = ask("/_fyrqo/metrics").await;
            for line in [
                "fyrqo_requests_total{method=\"GET\",route=\"/a b\",status=\"200\"} 3",
                "fyrqo_request_duration_seconds_bucket{le=\"60\"} 4",
                "fyrqo_request_duration_seconds_count 4",
                "fyrqo_requests_in_flight 3",
            ] {
                assert!(text.lines().any(|one| one == line), "{line} is not in {text}");
            }
        }
        running.stop().await;
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn one_that_does_not_listen_says_why_and_one_that_does_not_end_is_killed() {
        let (broken, dir) = front("exit 7");
        assert!(broken.start(None).await.unwrap_err().contains("exit status: 7"));
        broken.stop(Instant::now()).await;
        std::fs::remove_dir_all(dir).unwrap();

        let (deaf, dir) = front("trap '' TERM; echo 'fyrqo listens on 1'; while :; do sleep 1; done");
        deaf.start(None).await.unwrap();
        let begun = Instant::now();
        deaf.stop(begun + Duration::from_millis(100)).await;
        assert!(begun.elapsed() < Duration::from_secs(10));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
