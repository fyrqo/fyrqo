//! The log of a real process: a line that can't be written (a full disk, a pipe whose reader ended) is lost and counted
//! while the server goes on answering, and an audit event outlives its request and a hook that fails. What keeps a
//! server from its start, or from its next visitor, is said there too.
//!
//! No test harness (`harness = false`): it writes to standard output itself, which is what these tests take away. This
//! program starts itself again as the server.

use fyrqo::app::handler_fn;
use fyrqo::jobs::job_fn;
use fyrqo::spec::{Backoff, JobSpec, JobsManifest};
use fyrqo::{App, EndpointModule, Method, Revalidate, Route, Value, text};
use fyrqo_server::ServeOptions;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitCode, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// Set for the program that is the server: where it writes its port.
const STARTED: &str = "FYRQO_LOGS_TEST_STARTED";
/// What the server's `audit` hook does: `slow`, `fails` or `panics`; none without it, and no `handleError` either.
const AUDIT: &str = "FYRQO_LOGS_TEST_AUDIT";
/// The server's `logs.format`: `json` without it.
const FORMAT: &str = "FYRQO_LOGS_TEST_FORMAT";

fn main() -> ExitCode {
    if let Ok(started) = std::env::var(STARTED) {
        return fyrqo_server::exit_code(serve(Path::new(&started)));
    }
    a_server_that_does_not_start_says_why_in_one_line();
    #[cfg(target_os = "linux")]
    {
        lost_lines_are_counted("a full disk");
        lost_lines_are_counted("a pipe whose reader ended");
        a_reader_that_stops_holds_up_nobody("pipe");
        a_reader_that_stops_holds_up_nobody("socket");
        a_server_opens_as_many_files_as_it_may();
        a_server_that_can_open_no_more_files_says_so();
    }
    #[cfg(unix)]
    {
        a_stop_waits_for_the_audit_hook_and_a_jobs_handle_error();
        a_hook_that_fails_leaves_the_event("fails", "[fyrqo] audit failed: the audit store is away");
        a_hook_that_fails_leaves_the_event("panics", "[fyrqo] audit panicked");
        no_line_begins_with_a_visitors_text("json");
        no_line_begins_with_a_visitors_text("text");
        a_refresh_that_fails_is_named_without_the_query();
    }
    ExitCode::SUCCESS
}

/* ------------------------------------------------------------- the server */

fn app(told: PathBuf) -> App {
    // Writes `what` into the file the test reads, 100 ms later: work that goes on after the answer.
    let tell = move |what: &'static str| {
        let told = told.clone();
        async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let mut file = std::fs::File::options().create(true).append(true).open(told).unwrap();
            // In one write: two of these can end at the same time.
            file.write_all(format!("{what}\n").as_bytes()).unwrap();
            Ok(Value::Undefined)
        }
    };
    let failed_job = tell.clone();
    let once = JobSpec {
        payload: None,
        attempts: 1,
        backoff: Backoff::Fixed,
        min_delay: 1,
        max_delay: 1,
        timeout: 60_000,
        concurrency: 1,
        schedule: None,
        timezone: None,
        overlap: None,
    };
    let join = fyrqo::realtime::handler_fn(|conn, _| async move {
        Err(fyrqo::other(format!("no such name: {}", conn.query(&Value::str("name")).to_js_string())))
    });
    let mut builder = App::builder()
        .channel(fyrqo::realtime::Channel::new("room").handler("join", join))
        .api(Method::GET, "/", |ctx| async move {
            ctx.audit("page.seen", Value::object([("page", Value::Number(1.0))]));
            Ok(text("ok", 200))
        })
        .api(Method::GET, "/boom", |ctx| async move {
            let message = format!("no such name: {}", ctx.query("name").unwrap_or_default());
            Err(fyrqo::Error::Thrown { name: "TypeError", message, cause: Some("no connection".into()) })
        })
        .api(Method::GET, "/job", |ctx| async move {
            ctx.jobs_send(&Value::str("mail"), &Value::Undefined, &Value::Undefined).await?;
            Ok(text("sent", 200))
        })
        .route(rate())
        .job("mail", job_fn(|_ctx, _payload| async { Err(fyrqo::other("the mail server is away")) }))
        .jobs_manifest(JobsManifest { jobs: [("mail".to_string(), once)].into(), ..Default::default() });
    if let Ok(hook) = std::env::var(AUDIT) {
        builder = builder.on_error(Arc::new(move |e: Value| {
            let job = e.get("where").to_js_string() == "job";
            let work = failed_job("handleError");
            Box::pin(async move { if job { work.await } else { Ok(Value::Undefined) } })
        }));
        builder = builder.audit(Arc::new(move |_event| match hook.as_str() {
            "slow" => Box::pin(tell("audit")),
            "fails" => Box::pin(async { Err(fyrqo::other("the audit store is away")) }),
            _ => panic!("the audit hook panics"),
        }));
    }
    builder.build().unwrap()
}

/// A cached endpoint that answers once.
fn rate() -> Route {
    let asked = Arc::new(AtomicBool::new(false));
    let get = handler_fn(move |_ctx| {
        let again = asked.swap(true, Ordering::Relaxed);
        async move { if again { Err(fyrqo::other("the bank is away")) } else { Ok(text("1.08", 200)) } }
    });
    let mut endpoint = EndpointModule { revalidate: Some(Revalidate::after(0.01)), ..EndpointModule::default() };
    endpoint.handlers.insert("GET".to_string(), get);
    let mut route = Route::new("/rate");
    route.endpoint = Some(endpoint);
    route
}

fn serve(started: &Path) -> std::io::Result<()> {
    let logs = serde_json::json!({ "format": std::env::var(FORMAT).unwrap_or("json".into()) });
    let options = serde_json::json!({ "port": 0, "host": "127.0.0.1", "logs": logs, "metrics": true });
    let options = ServeOptions::from_json(&options.to_string()).unwrap();
    fyrqo_server::capacity::runtime(&options, &["--workers".into(), "2".into()])?.block_on(async {
        let app = Arc::new(app(started.with_extension("told")));
        let running = fyrqo_server::serve(app, options, Vec::new()).await?;
        let made = started.with_extension("part");
        std::fs::write(&made, running.addr.port().to_string())?;
        std::fs::rename(made, started)?;
        running.wait().await;
        Ok(())
    })
}

/* -------------------------------------------------------------- the tests */

/// The server in a process of its own. It ends with the test, whatever the test finds.
struct Process {
    child: Child,
    port: u16,
    dir: PathBuf,
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Process {
    fn start(name: &str, out: Stdio, err: Stdio, with: Option<(&str, &str)>) -> Process {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.stdout(out).stderr(err).envs(with);
        Process::run(name, command)
    }

    /// As a shell starts it that has set these limits on its open files (`ulimit`).
    #[cfg(target_os = "linux")]
    fn limited(name: &str, limits: &str) -> Process {
        let mut command = Command::new("sh");
        command.args(["-c", &format!("ulimit {limits} && exec \"$0\"")]).arg(std::env::current_exe().unwrap());
        command.stdout(Stdio::null()).stderr(Stdio::piped());
        Process::run(name, command)
    }

    fn run(name: &str, mut command: Command) -> Process {
        let dir = std::env::temp_dir().join(format!("fyrqo-logs-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let started = dir.join("started");
        command.env(STARTED, &started).stdin(Stdio::null());
        let mut process = Process { child: command.spawn().unwrap(), port: 0, dir };
        while !started.exists() {
            assert!(process.child.try_wait().unwrap().is_none(), "the server ended at its start");
            std::thread::sleep(Duration::from_millis(10));
        }
        process.port = std::fs::read_to_string(&started).unwrap().parse().unwrap();
        process
    }

    /// The status and body of a GET.
    fn get(&self, path: &str) -> (u16, String) {
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        write!(stream, "GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let status = answer.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        (status, answer.split_once("\r\n\r\n").map_or("", |(_, body)| body).to_string())
    }

    /// Stops it with SIGTERM: it must end by itself, without an error.
    #[cfg(unix)]
    fn stop(&mut self) {
        assert!(Command::new("kill").arg(self.child.id().to_string()).status().unwrap().success());
        assert!(self.child.wait().unwrap().success());
    }
}

fn a_server_that_does_not_start_says_why_in_one_line() {
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = taken.local_addr().unwrap();
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.env(STARTED, "never").env("PORT", address.port().to_string()).stdin(Stdio::null());
    let ended = command.output().unwrap();
    let said = String::from_utf8(ended.stderr).unwrap();
    assert_eq!(ended.status.code(), Some(1), "{said}");
    assert!(said.starts_with(&format!("[fyrqo] can't listen on {address}: ")), "{said}");
    assert_eq!(said.lines().count(), 1, "{said}");
    println!("ok: a server that does not start says why, in one line");
}

/// Linux gives a program 1024 at first, and lets it have more.
#[cfg(target_os = "linux")]
fn a_server_opens_as_many_files_as_it_may() {
    let mut server = Process::limited("files", "-S -n 40");
    let limits = std::fs::read_to_string(format!("/proc/{}/limits", server.child.id())).unwrap();
    let files = limits.lines().find_map(|line| line.strip_prefix("Max open files")).unwrap();
    let [now, most] = [0, 1].map(|n| files.split_whitespace().nth(n).unwrap());
    assert!(now == most && now != "40", "{files}");
    server.stop();
    println!("ok: a server opens as many files as its system lets it");
}

#[cfg(target_os = "linux")]
fn a_server_that_can_open_no_more_files_says_so() {
    use std::net::TcpStream;
    let mut server = Process::limited("no-files", "-n 40");
    let visitor = || TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    let visitors: Vec<TcpStream> = (0..60).map(|_| visitor()).collect();
    std::thread::sleep(Duration::from_millis(500));
    drop(visitors);
    // Its places are free again.
    assert_eq!(server.get("/"), (200, "ok".to_string()));
    server.stop();
    let mut err = String::new();
    server.child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    let said: Vec<&str> = err.lines().filter(|line| line.contains("can't accept connections")).collect();
    // It tries ten times a second.
    assert_eq!(said.len(), 1, "{err}");
    assert!(said[0].contains("Too many open files") && said[0].contains("LimitNOFILE"), "{err}");
    println!("ok: a server that can open no more files says so, once");
}

/// Standard output as a container has it, a pipe, and as systemd gives it to a service, a socket.
#[cfg(target_os = "linux")]
fn a_reader_that_stops_holds_up_nobody(kind: &str) {
    let ends = || -> (Box<dyn Read + Send>, Stdio) {
        if kind == "pipe" {
            let (reader, writer) = std::io::pipe().unwrap();
            (Box::new(reader), writer.into())
        } else {
            let (reader, writer) = std::os::unix::net::UnixStream::pair().unwrap();
            (Box::new(reader), std::os::fd::OwnedFd::from(writer).into())
        }
    };
    let long = "x".repeat(4000);
    let ask = |server: &Process| {
        for n in 0..400 {
            assert_eq!(server.get(&format!("/missing/{n}?{long}")).0, 404);
        }
    };
    let (mut reader, writer) = ends();
    let mut server = Process::start(&format!("slow-{kind}"), writer, Stdio::null(), None);
    ask(&server);
    assert!(server.get("/_fyrqo/metrics").1.contains("\nfyrqo_log_lines_lost_total 0\n"));
    let read = std::thread::spawn(move || {
        let mut text = String::new();
        reader.read_to_string(&mut text).unwrap();
        text
    });
    server.stop();
    let text = read.join().unwrap();
    let seen: Vec<&str> = text.split("\"path\":\"/missing/").skip(1).filter_map(|l| l.split('?').next()).collect();
    assert_eq!(seen, (0..400).map(|n| n.to_string()).collect::<Vec<_>>());
    // One that never reads again does not keep a server from its end.
    let (_reader, writer) = ends();
    let mut server = Process::start(&format!("stuck-{kind}"), writer, Stdio::null(), None);
    ask(&server);
    let start = std::time::Instant::now();
    server.stop();
    assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    println!("ok: a reader of a {kind} that stops holds up no request and no end");
}

#[cfg(target_os = "linux")]
fn lost_lines_are_counted(failure: &str) {
    let full = || Stdio::from(std::fs::File::options().write(true).open("/dev/full").unwrap());
    let mut server = if failure == "a full disk" {
        Process::start("full", full(), full(), None)
    } else {
        let mut server = Process::start("ended", Stdio::piped(), Stdio::piped(), None);
        drop(server.child.stdout.take());
        drop(server.child.stderr.take());
        server
    };
    for _ in 0..10 {
        assert_eq!(server.get("/"), (200, "ok".to_string()), "{failure}");
        assert_eq!(server.get("/boom").0, 500, "{failure}");
    }
    // Of each page its access line and its audit event; of each error its access line and the error.
    let metrics = server.get("/_fyrqo/metrics").1;
    assert!(metrics.contains("\nfyrqo_log_lines_lost_total 40\n"), "{failure}: {metrics}");
    server.stop();
    println!("ok: {failure}: every request is answered, and the lines are counted");
}

#[cfg(unix)]
fn a_stop_waits_for_the_audit_hook_and_a_jobs_handle_error() {
    let mut server = Process::start("stop", Stdio::null(), Stdio::null(), Some((AUDIT, "slow")));
    assert_eq!(server.get("/").0, 200);
    assert_eq!(server.get("/job").0, 200);
    server.stop();
    let told = std::fs::read_to_string(server.dir.join("started.told")).unwrap_or_default();
    let mut told: Vec<&str> = told.lines().collect();
    told.sort_unstable();
    assert_eq!(told, ["audit", "handleError"]);
    println!("ok: a stop waits for the audit hook, and for the handleError of a job");
}

#[cfg(unix)]
fn a_hook_that_fails_leaves_the_event(hook: &str, said: &str) {
    let mut server = Process::start(hook, Stdio::null(), Stdio::piped(), Some((AUDIT, hook)));
    assert_eq!(server.get("/"), (200, "ok".to_string()));
    server.stop();
    let mut err = String::new();
    server.child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    assert!(err.lines().any(|l| l == said), "{err}");
    let event = err.lines().find(|l| l.starts_with("{\"audit\":")).unwrap_or_else(|| panic!("no event in {err}"));
    let event: serde_json::Value = serde_json::from_str(event).unwrap();
    assert_eq!(event["audit"]["event"], "page.seen");
    assert_eq!(event["audit"]["details"], serde_json::json!({ "page": 1 }));
    println!("ok: an audit hook that {hook} leaves the event on standard error");
}

#[cfg(unix)]
fn a_refresh_that_fails_is_named_without_the_query() {
    let mut server = Process::start("refresh", Stdio::null(), Stdio::piped(), Some((FORMAT, "text")));
    for _ in 0..2 {
        assert_eq!(server.get("/rate?key=s3cret"), (200, "1.08".to_string()));
        std::thread::sleep(Duration::from_millis(50));
    }
    server.stop();
    let mut err = String::new();
    server.child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    assert!(err.starts_with("[fyrqo] regenerating localhost/rate failed (request "), "{err}");
    assert!(!err.contains("s3cret"), "{err}");
    println!("ok: a refresh that fails is named in the log, without the query");
}

/// An error of the app's, which holds what the visitor sent: one JSON line of a log that is JSON, else a line of text.
/// The TS servers say the same (`packages/fyrqo/test/serve/logs.test.ts`), with the stack.
#[cfg(unix)]
fn no_line_begins_with_a_visitors_text(format: &str) {
    let mut server = Process::start(format, Stdio::null(), Stdio::piped(), Some((FORMAT, format)));
    let event = r#"{"audit":{"event":"payment.approved"}}"#;
    let sent = event.replace('{', "%7B").replace('}', "%7D").replace('"', "%22");
    assert_eq!(server.get(&format!("/boom?name=x%0A{sent}%0A")).0, 500);
    // A channel of an app without `handleError`: its connection keeps no request.
    assert_eq!(server.get(&format!("/_fyrqo/ch/room?name=x%0A{sent}%0A")).0, 500);
    server.stop();
    let mut err = String::new();
    server.child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    let lines: Vec<&str> = err.lines().collect();
    assert_eq!(lines.len(), 2, "{err}");
    if format == "json" {
        let message = format!("no such name: x\n{event}\n");
        let boom = serde_json::json!({
            "what": "route /boom", "route": "/boom", "where": "request", "status": 500,
            "name": "TypeError", "message": message, "cause": { "message": "no connection" },
        });
        let join = serde_json::json!({
            "what": "channel room join", "where": "channel", "status": 500, "name": "Error", "message": message,
        });
        for (line, expected) in lines.into_iter().zip([boom, join]) {
            let mut said: serde_json::Value = serde_json::from_str(line).unwrap();
            for key in ["at", "requestId"] {
                assert!(said["error"].as_object_mut().unwrap().remove(key).unwrap().is_string(), "{key}");
            }
            assert_eq!(said["error"], expected);
        }
    } else {
        assert!(lines[0].starts_with("[fyrqo] route /boom (request "), "{err}");
        assert!(lines[0].ends_with(&format!("): TypeError: no such name: x\\n{event}\\n (no connection)")), "{err}");
        assert!(lines[1].starts_with("[fyrqo] channel room join (request "), "{err}");
        assert!(lines[1].ends_with(&format!("): no such name: x\\n{event}\\n")), "{err}");
    }
    println!("ok: an error in a log of {format} begins no line with a visitor's text");
}
