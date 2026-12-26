//! Functions of another language in a program beside the server (RFC 0046): who gets which process, and what a call gets
//! when its process does not answer. The program is a script of the tests, which `packages/fyrqo/test/serve/program.test.ts`
//! has too: a JavaScript server does the same with it.
#![cfg(all(unix, feature = "beside"))]

use fyrqo::program::{Function, Program};
use fyrqo::{App, Value};
use fyrqo_server::{Running, ServeOptions};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

const SCRIPT: &str = include_str!("../../../packages/fyrqo/test/serve/program-script.mjs");

/// A folder of a test with its program.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str, script: &str) -> Folder {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("fyrqo-program-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("program.mjs");
        std::fs::write(&file, script).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        Folder(dir)
    }
    fn program(&self) -> Program {
        Program {
            file: Box::leak(self.0.join("program.mjs").to_string_lossy().into_owned().into_boxed_str()),
            language: "Duoryn",
            settings: "duoryn",
            processes: Some(3),
            shared: false,
            time_limit: 5000,
        }
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The script, which the Bun of this machine runs.
fn script() -> String {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let bun = std::env::split_paths(&path).map(|dir| dir.join("bun")).find(|bun| bun.is_file()).expect("Bun");
    format!("#!{}\n{SCRIPT}", bun.display())
}

async fn serve(program: Program) -> std::io::Result<Running> {
    let options = r#"{ "listen": ["127.0.0.1:0"], "shutdown": { "signals": false } }"#;
    let app = App::builder().program(program).build().unwrap();
    fyrqo_server::serve(Arc::new(app), ServeOptions::from_json(options).unwrap(), Vec::new()).await
}

/// Calls a function of the script as code of the app does.
fn call(
    server: &Running,
    unit: &'static str,
    args: Vec<Value>,
) -> impl Future<Output = Result<Value, String>> + Send + 'static {
    let function =
        Function { language: "Duoryn", error: "DuorynError", unit, name: unit, takes: args.len(), library: None };
    let run = async move { fyrqo::program::call(function, &args).await };
    let run = fyrqo::platform::scope(server.server.platform(), Box::pin(run));
    async move { run.await.map_err(|error| error.to_string()) }
}

async fn pid(server: &Running) -> i64 {
    whole(&call(server, "pid", vec![]).await.unwrap())
}

#[allow(clippy::cast_possible_truncation)]
fn whole(value: &Value) -> i64 {
    value.to_number() as i64
}

fn json(value: Result<Value, String>) -> String {
    value.unwrap().to_json().unwrap()
}

#[tokio::test]
async fn one_process_answers_as_long_as_it_keeps_up() {
    let folder = Folder::new("one", &script());
    let server = serve(folder.program()).await.unwrap();
    let first = pid(&server).await;
    for _ in 0..20 {
        assert_eq!(pid(&server).await, first);
    }
    let text = Value::str("line\nbreak \u{1F600}");
    assert_eq!(
        json(call(&server, "echo", vec![text, Value::Undefined, 3.into()]).await),
        "[\"line\\nbreak \u{1F600}\",null,3]"
    );
    let large = Value::str("ä".repeat(1_500_000));
    assert_eq!(
        call(&server, "echo", vec![large.clone()]).await.unwrap().items()[0].to_js_string(),
        large.to_js_string()
    );
    let error = call(&server, "echo", vec![Value::str("x".repeat(34_000_000))]).await.unwrap_err();
    assert_eq!(error, "RangeError: echo: the call takes 34000007 bytes as JSON, and one call can have 33554432");
    server.stop().await;
}

#[tokio::test]
async fn more_of_them_run_while_all_are_busy() {
    let folder = Folder::new("more", &script());
    let server = serve(folder.program()).await.unwrap();
    let calls: Vec<_> = (0..12).map(|_| tokio::spawn(call(&server, "slow", vec![100.into()]))).collect();
    let mut pids = HashSet::new();
    for call in calls {
        pids.insert(whole(&call.await.unwrap().unwrap()));
    }
    assert_eq!(pids.len(), 3);
    server.stop().await;
}

#[tokio::test]
async fn one_that_stops_takes_only_its_own_call_with_it() {
    let folder = Folder::new("stops", &script());
    let server = serve(Program { processes: Some(2), ..folder.program() }).await.unwrap();
    let slow = tokio::spawn(call(&server, "slow", vec![300.into()]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    let stopped = call(&server, "stop", vec![]).await.unwrap_err();
    assert_eq!(stopped, "DuorynError: app.duo:3: list index 7 outside range\n  called from app.duo:9");
    slow.await.unwrap().unwrap();
    assert_eq!(
        call(&server, "quit", vec![]).await.unwrap_err(),
        "DuorynError: quit ended its process with the status 3"
    );
    assert_eq!(json(call(&server, "echo", vec![1.into()]).await), "[1]");
    // What an earlier call has written is not why a later one stops.
    call(&server, "warn", vec![]).await.unwrap();
    assert!(call(&server, "stop", vec![]).await.unwrap_err().starts_with("DuorynError: app.duo:3"));
    // One that leaves a process of its own behind, which has its standard error for longer.
    let begun = Instant::now();
    assert!(call(&server, "leave", vec![]).await.unwrap_err().starts_with("DuorynError: app.duo:3"));
    assert_eq!(json(call(&server, "echo", vec![1.into()]).await), "[1]");
    assert!(begun.elapsed() < Duration::from_secs(4), "{:?}", begun.elapsed());
    // One that somebody else ends while it has no work: the next call has another one.
    let idle = pid(&server).await;
    std::process::Command::new("kill").args(["-9", &idle.to_string()]).status().unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_ne!(pid(&server).await, idle);
    server.stop().await;
}

#[tokio::test]
async fn an_error_has_its_reason_and_no_number_is_rounded() {
    let folder = Folder::new("errors", &script());
    let server = serve(folder.program()).await.unwrap();
    let raw = |answer: &str| call(&server, "raw", vec![Value::str(answer)]);
    assert_eq!(raw("!\"few\"").await.unwrap_err(), "DuorynError: few");
    assert_eq!(
        raw("=[9007199254740993]").await.unwrap_err(),
        "RangeError: the Int 9007199254740993 does not fit into a number of JavaScript, let the function return it as a Text"
    );
    assert!(raw("=0.12345678901234567891").await.unwrap_err().starts_with("RangeError: the Decimal"));
    assert_eq!(json(raw("=[\"9007199254740993\",9007199254740992]").await), "[\"9007199254740993\",9007199254740992]");
    server.stop().await;
}

#[tokio::test]
async fn the_reason_of_a_stop_is_the_end_of_all_that_was_written() {
    let folder = Folder::new("flood", &script());
    let server = serve(Program { processes: Some(1), time_limit: 1000, ..folder.program() }).await.unwrap();
    let stopped = call(&server, "flood", vec![40_000.into()]).await.unwrap_err();
    let reason = "\nline 39999\napp.duo:3: list index 7 outside range\n  called from app.duo:9";
    assert!(stopped.starts_with("DuorynError: line ") && stopped.ends_with(reason), "{stopped}");
    assert!(stopped.len() as u64 <= fyrqo::defaults::DUORYN_SAID);
    // One that never ends to write is stopped at its time, as any other.
    let endless = call(&server, "shout", vec![]).await.unwrap_err();
    assert_eq!(endless, "shout did not end within 1000 ms, and was stopped (`duoryn.timeLimit`)");
    assert_eq!(json(call(&server, "echo", vec![1.into()]).await), "[1]");
    server.stop().await;
}

#[tokio::test]
async fn one_that_takes_too_long_is_stopped() {
    let folder = Folder::new("late", &script());
    let program = Program { processes: Some(1), time_limit: 1000, ..folder.program() };
    let server = serve(program).await.unwrap();
    let late = tokio::spawn(call(&server, "forever", vec![]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    // The one that waits has its own time, in a new process.
    let next = tokio::spawn(call(&server, "echo", vec![1.into()]));
    assert_eq!(
        late.await.unwrap().unwrap_err(),
        "forever did not end within 1000 ms, and was stopped (`duoryn.timeLimit`)"
    );
    assert_eq!(json(next.await.unwrap()), "[1]");
    server.stop().await;
}

#[tokio::test]
async fn the_time_of_a_call_begins_when_a_process_has_it() {
    let folder = Folder::new("turn", &script());
    let server = serve(Program { processes: Some(1), time_limit: 1000, ..folder.program() }).await.unwrap();
    let started = Instant::now();
    let calls = [("slow", vec![700.into()]), ("slow", vec![700.into()]), ("forever", vec![])];
    let mut calls: Vec<_> = calls.into_iter().map(|(unit, args)| tokio::spawn(call(&server, unit, args))).collect();
    let forever = calls.pop().unwrap();
    for call in calls {
        call.await.unwrap().unwrap();
    }
    let late = forever.await.unwrap().unwrap_err();
    assert_eq!(late, "forever did not end within 1000 ms, and was stopped (`duoryn.timeLimit`)");
    let took = started.elapsed();
    assert!(took >= Duration::from_millis(2400) && took < Duration::from_millis(3400), "{took:?}");
    server.stop().await;
}

#[tokio::test]
async fn a_call_whose_request_is_gone_before_its_turn_is_not_made() {
    let folder = Folder::new("gone", &script());
    let server = serve(Program { processes: Some(1), ..folder.program() }).await.unwrap();
    let process = pid(&server).await;
    let busy = tokio::spawn(call(&server, "slow", vec![300.into()]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    let gone = tokio::spawn(call(&server, "quit", vec![]));
    let next = tokio::spawn(call(&server, "pid", vec![]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    gone.abort();
    busy.await.unwrap().unwrap();
    // It would have ended the process.
    assert_eq!(whole(&next.await.unwrap().unwrap()), process);
    server.stop().await;
}

#[tokio::test]
async fn calls_that_wait_have_a_limit_and_those_whose_request_is_gone_do_not_count() {
    let folder = Folder::new("queue", &script());
    let server = serve(Program { processes: Some(1), ..folder.program() }).await.unwrap();
    let busy = tokio::spawn(call(&server, "slow", vec![1500.into()]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    let gone: Vec<_> = (0..1000).map(|_| tokio::spawn(call(&server, "echo", vec![]))).collect();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let refused = call(&server, "echo", vec![]).await.unwrap_err();
    let wanted =
        "echo: 1000 calls of Duoryn functions wait already, with at most 1 at the same time (`duoryn.processes`)";
    assert_eq!(refused, wanted);
    for call in gone {
        call.abort();
        let _ = call.await;
    }
    assert_eq!(json(call(&server, "echo", vec![2.into()]).await), "[2]");
    busy.await.unwrap().unwrap();
    server.stop().await;
}

/// Calls the function that notes in a file which calls ran: `ms` is how long it takes.
async fn note(server: &Running, path: &str, id: i64, ms: i32) -> Result<i64, String> {
    #[allow(clippy::cast_precision_loss)]
    let args = vec![Value::str(path), Value::Number(id as f64), ms.into()];
    call(server, "note", args).await.map(|id| whole(&id))
}

/// A file for a test. After this both processes are there, and the function is known as a short one.
async fn notes(folder: &Folder, server: &Running) -> String {
    let path = folder.0.join("notes").to_string_lossy().into_owned();
    let slow = || call(server, "slow", vec![150.into()]);
    let (one, other) = tokio::join!(slow(), slow());
    assert_ne!(whole(&one.unwrap()), whole(&other.unwrap()));
    for id in 1..=30 {
        let both = tokio::join!(note(server, &path, -id, 0), note(server, &path, -id, 0));
        assert_eq!(both, (Ok(-id), Ok(-id)));
    }
    path
}

/// The calls that ran, in order.
fn ran(path: &str) -> Vec<i64> {
    let notes = std::fs::read_to_string(path).unwrap();
    let mut ran: Vec<i64> = notes.lines().map(|id| id.parse().unwrap()).filter(|id| *id >= 0).collect();
    ran.sort_unstable();
    ran
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_that_takes_long_has_no_short_calls_behind_it_for_long() {
    let folder = Folder::new("long", &script());
    let server = serve(Program { processes: Some(2), ..folder.program() }).await.unwrap();
    let path = notes(&folder, &server).await;
    let long = note(&server, &path, 40, 2000);
    let short = async {
        let started = Instant::now();
        for (id, answer) in
            futures_util::future::join_all((0..40).map(|id| note(&server, &path, id, 0))).await.iter().enumerate()
        {
            assert_eq!(*answer, Ok(i64::try_from(id).unwrap()));
        }
        let took = started.elapsed();
        assert!(took < Duration::from_millis(1500), "{took:?}");
    };
    let (long, ()) = tokio::join!(long, short);
    assert_eq!(long, Ok(40));
    assert_eq!(ran(&path), (0..=40).collect::<Vec<_>>());
    // It takes calls again.
    assert_eq!(note(&server, &path, 41, 0).await, Ok(41));
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_that_stops_or_never_ends_fails_one_call_and_those_behind_it_run_once() {
    let folder = Folder::new("once", &script());
    let server = serve(Program { processes: Some(2), time_limit: 300, ..folder.program() }).await.unwrap();
    let path = notes(&folder, &server).await;
    let next = std::sync::atomic::AtomicI64::new(0);
    let caller = || async {
        loop {
            let id = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if id >= 3000 {
                return;
            }
            if id % 200 == 50 {
                let stopped = call(&server, "stop", vec![]).await.unwrap_err();
                assert_eq!(stopped, "DuorynError: app.duo:3: list index 7 outside range\n  called from app.duo:9");
            }
            if id % 1000 == 70 {
                let late = call(&server, "forever", vec![]).await.unwrap_err();
                assert!(late.contains("did not end within 300 ms"), "{late}");
            }
            assert_eq!(note(&server, &path, id, 0).await, Ok(id));
        }
    };
    futures_util::future::join_all((0..40).map(|_| caller())).await;
    assert_eq!(ran(&path), (0..3000).collect::<Vec<_>>());
    server.stop().await;
}

#[tokio::test]
async fn it_ends_with_the_server_whatever_it_does() {
    let folder = Folder::new("ends", &script());
    let server = serve(Program { processes: Some(1), ..folder.program() }).await.unwrap();
    let process = pid(&server).await;
    let platform = server.server.platform();
    let late = tokio::spawn(call(&server, "echo", vec![]));
    late.await.unwrap().unwrap();
    let started = Instant::now();
    server.stop().await;
    assert!(started.elapsed() < Duration::from_secs(5));
    let lives = std::process::Command::new("kill").args(["-0", &process.to_string()]).output().unwrap();
    assert!(!lives.status.success());
    let function =
        Function { language: "Duoryn", error: "DuorynError", unit: "pid", name: "pid", takes: 0, library: None };
    let after = fyrqo::platform::scope(platform, Box::pin(async move { fyrqo::program::call(function, &[]).await }));
    let error = after.await.unwrap_err().to_string();
    assert_eq!(error, "The program with the app's Duoryn functions was ended");
}

#[tokio::test]
async fn a_server_whose_program_can_not_start_says_so_at_its_start() {
    let folder = Folder::new("broken", "#!/bin/sh\necho 'no memory' >&2\nexit 1\n");
    let missing = Program { file: "/none/fyrqo-duoryn", ..folder.program() };
    let error = serve(missing).await.err().unwrap().to_string();
    assert!(error.contains("This app calls functions in Duoryn"), "{error}");
    assert!(error.contains("`/none/fyrqo-duoryn` can't be started"), "{error}");
    let error = serve(folder.program()).await.err().unwrap().to_string();
    assert!(error.contains("Duoryn ended before"), "{error}");
}
