//! JavaScript beside the server (RFC 0046 §4), with a real Bun: what crosses, and what becomes of the calls when either
//! side ends. `packages/fyrqo/test/serve/beside.test.ts` has what the JavaScript side does by itself.
#![cfg(all(unix, feature = "beside"))]

#[path = "beside/by_need.rs"]
mod by_need;
#[path = "beside/load.rs"]
mod load;
#[path = "beside/routes.rs"]
mod routes;

use fyrqo::answers::{Exit, given};
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::{App, AppBuilder, Error, Route, Value};
use fyrqo_server::{Running, ServeOptions};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The app's functions, as `fyrqo build` writes them.
const UNITS: &str = r#"
const parts = { calls: 0 }
serveBeside({
  'a.ts#echo': (value) => value,
  'a.ts#later': async (value, ms) => { await Bun.sleep(ms); return value },
  'a.ts#count': () => ++parts.calls,
  'a.ts#pid': () => process.pid,
  'a.ts#crash': () => process.exit(7),
  'a.ts#hang': () => { for (;;); },
  'a.ts#text': (length) => 'é'.repeat(length),
  'a.ts#date': () => ({ created: new Date() }),
  'a.ts#push': (list) => list.push(1),
  'a.ts#refuse': () => error(403, 'No'),
  'a.ts#lost': () => { throw notFound() },
  'a.ts#moved': () => { throw redirect('/new', 308) },
  'a.ts#fail': () => { throw new RangeError('the secret') },
  'a.ts#0': ($0) => { Promise.reject(new Error($0)) },
})
"#;

/// A folder of a test with its `beside.js`.
struct Files(PathBuf);

impl Files {
    fn new(name: &str, code: &str) -> Files {
        let dir = std::env::temp_dir().join(format!("fyrqo-beside-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/fyrqo/src");
        let imports = format!(
            "import '{src}/serve/beside-first.ts'\nimport {{ serveBeside }} from '{src}/serve/beside.ts'\nimport {{ besideRoutes }} from '{src}/serve/beside-route.ts'\nimport {{ error, notFound, redirect }} from '{src}/server/responses.ts'\n"
        );
        std::fs::write(dir.join("beside.js"), imports + code).unwrap();
        Files(dir)
    }
    fn beside(&self) -> String {
        self.0.join("beside.js").to_string_lossy().into_owned()
    }
}

impl Drop for Files {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An app whose `/<name>` calls `a.ts#<name>`.
fn app(file: String) -> AppBuilder {
    let mut app = App::builder().beside(file);
    for (path, id) in [
        ("/count", "a.ts#count"),
        ("/fail", "a.ts#fail"),
        ("/crash", "a.ts#crash"),
        ("/moved", "a.ts#moved"),
        ("/pid", "a.ts#pid"),
    ] {
        let mut module = EndpointModule::default();
        let handler = handler_fn(move |_| async move {
            let value = given(fyrqo::beside::call(id, Vec::new()).await?)?;
            Ok(fyrqo::json(&value))
        });
        module.handlers.insert("GET".into(), handler);
        let mut route = Route::new(path);
        route.endpoint = Some(module);
        app = app.route(route);
    }
    app
}

fn options(more: serde_json::Value) -> ServeOptions {
    let mut json = serde_json::json!({ "listen": ["127.0.0.1:0"], "health": true, "shutdown": { "signals": false }, "restartDelay": 300 });
    json.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    ServeOptions::from_json(&json.to_string()).unwrap()
}

async fn serve(files: &Files, more: serde_json::Value) -> std::io::Result<Running> {
    fyrqo_server::serve(Arc::new(app(files.beside()).build().unwrap()), options(more), Vec::new()).await
}

async fn started(files: &Files) -> Running {
    serve(files, serde_json::json!({})).await.unwrap()
}

/// Calls a function of `UNITS` as code of the app does.
fn call(
    server: &Running,
    id: &'static str,
    args: Vec<Value>,
) -> impl Future<Output = fyrqo::Result<Value>> + Send + 'static {
    fyrqo::platform::scope(server.server.platform(), Box::pin(fyrqo::beside::call(id, args)))
}

async fn get(server: &Running, path: &str) -> (u16, String) {
    let request = http::Request::get(path).header("host", "acme.test").body(fyrqo::Body::Empty).unwrap();
    let response = server.server.fetch(request, None).await;
    let status = response.status().as_u16();
    let body = response.into_body().bytes(None).await.unwrap();
    (status, String::from_utf8_lossy(&body).into_owned())
}

async fn pid(server: &Running) -> String {
    call(server, "a.ts#pid", vec![]).await.unwrap().to_js_string()
}

fn runs(pid: &str) -> bool {
    // One that nobody has waited for yet is a zombie: it has ended.
    let ps = std::process::Command::new("ps").args(["-o", "stat=", "-p", pid]).output().unwrap();
    let state = String::from_utf8_lossy(&ps.stdout).trim().to_string();
    !state.is_empty() && !state.starts_with('Z')
}

fn kill(pid: &str) {
    assert!(std::process::Command::new("kill").args(["-9", pid]).status().unwrap().success());
}

async fn until(what: &str, mut so: impl AsyncFnMut() -> bool) {
    let limit = Instant::now() + Duration::from_secs(20);
    while !so().await {
        assert!(Instant::now() < limit, "not {what} in 20 s");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Runs `test` on workers and a thread of its own: workers that spin run no timer, and only another thread can tell.
fn in_time<F: Future<Output = ()>>(limit: Duration, test: impl FnOnce() -> F + Send + 'static) {
    let (done, ended) = std::sync::mpsc::channel();
    let running = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap();
        runtime.block_on(test());
        let _ = done.send(());
    });
    if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = ended.recv_timeout(limit) {
        panic!("the server hangs");
    }
    running.join().unwrap();
}

/// What tells two values apart: `undefined`, `NaN` and `-0` have forms of their own.
fn form(v: &Value) -> String {
    fyrqo::serial::stringify(v).unwrap()
}

/// Values made from a fixed seed.
struct Random(u64);

impl Random {
    fn below(&mut self, n: u64) -> u64 {
        // SplitMix64.
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % n
    }
    fn text(&mut self) -> String {
        (0..self.below(40)).map(|_| ['a', '\0', 'é', '日', '😀', '\u{feff}'][self.below(6) as usize]).collect()
    }
    fn value(&mut self, depth: u32) -> Value {
        match self.below(if depth > 0 { 8 } else { 6 }) {
            0 => Value::Undefined,
            1 => Value::Null,
            2 => Value::Bool(self.below(2) == 1),
            3 => Value::from(self.below(1000) as i64 - 500),
            4 => Value::Number(f64::from_bits(self.below(u64::MAX))),
            5 => Value::str(self.text()),
            6 => Value::array((0..self.below(6)).map(|_| self.value(depth - 1)).collect()),
            _ => Value::object((0..self.below(6)).map(|_| (self.text(), self.value(depth - 1))).collect::<Vec<_>>()),
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn values_come_back_as_they_were() {
    #[derive(serde::Deserialize)]
    struct Row {
        name: String,
        value: serde_json::Value,
    }
    let files = Files::new("values", UNITS);
    let server = started(&files).await;
    let table = include_str!("../../../packages/fyrqo/test/spec/fixtures/beside.json");
    for Row { name, value } in serde_json::from_str::<Vec<Row>>(table).unwrap() {
        let value = fyrqo::serial::parse(&value).unwrap();
        let back = call(&server, "a.ts#echo", vec![value.clone()]).await.unwrap();
        assert_eq!(form(&back), form(&value), "{name}");
    }
    let mut random = Random(46);
    for i in 0..1000 {
        let value = random.value(5);
        let back = call(&server, "a.ts#echo", vec![value.clone()]).await.unwrap();
        assert_eq!(form(&back), form(&value), "{i}");
    }
    // Nearly as large as a frame, in both directions.
    let large = Value::str("é".repeat(15 << 20));
    let back = call(&server, "a.ts#echo", vec![large.clone()]).await.unwrap();
    assert!(back.as_str() == large.as_str());
    let e = call(&server, "a.ts#text", vec![Value::from(17 << 20)]).await.unwrap_err();
    assert_eq!(e.to_string(), "RangeError: text() returned more than 32 MiB");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_function_answers_or_throws_arrives_as_that() {
    let files = Files::new("answers", UNITS);
    let server = started(&files).await;
    let failed = async |id, args| call(&server, id, args).await.unwrap_err().to_string();
    assert_eq!(
        failed("a.ts#date", vec![]).await,
        "TypeError: date() returned a Date at .created: only plain data goes from JavaScript to Rust"
    );
    let list = Value::array(vec![Value::from(1)]);
    assert_eq!(
        failed("a.ts#push", vec![list.clone()]).await,
        "TypeError: push() changed argument 1: Rust keeps the value as it was"
    );
    assert_eq!(form(&list), "[[1],1]");
    assert_eq!(failed("a.ts#none", vec![]).await, "The build has no JavaScript for a.ts#none");
    assert_eq!(failed("a.ts#fail", vec![]).await, "RangeError: the secret");
    let refused = call(&server, "a.ts#refuse", vec![]).await.unwrap();
    assert!(matches!(given(refused), Err(Exit::Returned(Error::Http { status: 403, .. }))));
    let lost = call(&server, "a.ts#lost", vec![]).await;
    assert!(matches!(lost, Err(Error::Http { status: 404, .. })));

    let request = http::Request::get("/moved").header("host", "acme.test").body(fyrqo::Body::Empty).unwrap();
    let moved = server.server.fetch(request, None).await;
    assert_eq!((moved.status().as_u16(), moved.headers()["location"].to_str().unwrap()), (308, "/new"));
    // The visitor hears nothing of the error.
    let (status, body) = get(&server, "/fail").await;
    assert!(status == 500 && !body.contains("secret") && !body.contains("beside.js"), "{status} {body}");
    // A promise that fails with nobody to await it ends nothing.
    let before = pid(&server).await;
    let floating = call(&server, "a.ts#0", vec![Value::str("nobody awaits this")]).await.unwrap();
    assert!(matches!(floating, Value::Undefined));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(pid(&server).await, before);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn many_calls_at_once_each_get_their_own_answer() {
    let files = Files::new("many", UNITS);
    let server = started(&files).await;
    let calls = (0..5000_i64).map(|i| {
        // Later ones come back earlier, and some are large.
        let pad = if i % 500 == 0 { 300_000 } else { 10 };
        let value = Value::object([("i", Value::from(i)), ("pad", Value::str("x".repeat(pad)))]);
        let call = call(&server, "a.ts#later", vec![value.clone(), Value::from(50 - i % 50)]);
        tokio::spawn(async move { assert_eq!(form(&call.await.unwrap()), form(&value)) })
    });
    for done in futures_util::future::join_all(calls).await {
        done.unwrap();
    }
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_that_is_given_up_disturbs_no_other() {
    let files = Files::new("given-up", UNITS);
    let server = started(&files).await;
    for i in 0..200 {
        let late = call(&server, "a.ts#later", vec![Value::str("late"), Value::from(30)]);
        assert!(tokio::time::timeout(Duration::from_millis(1), late).await.is_err());
        let next = call(&server, "a.ts#echo", vec![Value::from(i)]).await.unwrap();
        assert_eq!(next.to_number(), f64::from(i));
    }
    // While their answers come in.
    for i in 0..50 {
        let next = call(&server, "a.ts#later", vec![Value::from(i), Value::from(1)]).await.unwrap();
        assert_eq!(next.to_number(), f64::from(i));
    }
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn when_bun_ends_its_calls_fail_and_it_starts_again() {
    let files = Files::new("crash", UNITS);
    let server = started(&files).await;
    assert_eq!(get(&server, "/_fyrqo/ready").await, (200, r#"{"status":"ready"}"#.into()));
    let before = pid(&server).await;
    assert_eq!(get(&server, "/count").await, (200, "1".into()));

    let waiting = tokio::spawn(call(&server, "a.ts#later", vec![Value::from(1), Value::from(60_000)]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    let crashed = call(&server, "a.ts#crash", vec![]).await.unwrap_err();
    assert_eq!(crashed.to_string(), "a.ts#crash: Bun ended before it answered this call");
    let waited = waiting.await.unwrap().unwrap_err();
    assert_eq!(waited.to_string(), "a.ts#later: Bun ended before it answered this call");

    // At once, not once it is back.
    let asked = Instant::now();
    let meanwhile = call(&server, "a.ts#echo", vec![]).await;
    assert!(matches!(meanwhile, Err(Error::Http { status: 503, .. })), "{meanwhile:?}");
    assert_eq!(get(&server, "/count").await.0, 503);
    assert_eq!(get(&server, "/_fyrqo/ready").await, (503, r#"{"status":"no javascript"}"#.into()));
    assert!(asked.elapsed() < Duration::from_millis(200), "{:?}", asked.elapsed());

    until("ready again", async || get(&server, "/_fyrqo/ready").await.0 == 200).await;
    // Another process, and nothing was sent to it a second time.
    assert_eq!(get(&server, "/count").await, (200, "1".into()));
    let after = pid(&server).await;
    assert!(after != before && !runs(&before));

    // Killed, and by itself at work: the same.
    let hangs = tokio::spawn(call(&server, "a.ts#hang", vec![]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    kill(&after);
    assert!(hangs.await.unwrap().is_err());
    until("ready again", async || get(&server, "/_fyrqo/ready").await.0 == 200).await;
    let last = pid(&server).await;
    server.stop().await;
    assert!(!runs(&last));
}

#[tokio::test(flavor = "multi_thread")]
async fn of_several_processes_each_has_its_own_calls() {
    let files = Files::new("several", UNITS);
    let three = app(files.beside()).beside_processes(3).build().unwrap();
    let server = fyrqo_server::serve(Arc::new(three), options(serde_json::json!({})), Vec::new()).await.unwrap();
    // One at a time: the first does it all.
    let first = pid(&server).await;
    for _ in 0..20 {
        assert_eq!(pid(&server).await, first);
    }
    // A process that has a call is chosen after those that have none, also when nobody waits for that call any more.
    let given_up = call(&server, "a.ts#later", vec![Value::Null, Value::from(2000)]);
    assert!(tokio::time::timeout(Duration::from_millis(20), given_up).await.is_err());
    let second = pid(&server).await;
    let on_second = tokio::spawn(call(&server, "a.ts#later", vec![Value::from(2), Value::from(800)]));
    tokio::time::sleep(Duration::from_millis(20)).await;
    let third = pid(&server).await;
    assert!(first != second && second != third && third != first);

    // One ends: only its own call fails, and the others take the next ones at once.
    let crashed = call(&server, "a.ts#crash", vec![]).await;
    assert!(crashed.is_err() && !runs(&third));
    let calls = (0..200_i64).map(|i| tokio::spawn(call(&server, "a.ts#later", vec![Value::from(i), Value::from(5)])));
    for (i, done) in futures_util::future::join_all(calls.collect::<Vec<_>>()).await.into_iter().enumerate() {
        assert_eq!(done.unwrap().unwrap().to_number(), i as f64);
    }
    assert_eq!(get(&server, "/_fyrqo/ready").await.0, 200);
    assert_eq!(on_second.await.unwrap().unwrap().to_number(), 2.0);

    // It is back: with a call each on the first two, the next goes to another process.
    until("three again", async || {
        let busy = [first.as_str(), second.as_str()]
            .map(|_| tokio::spawn(call(&server, "a.ts#later", vec![Value::Null, Value::from(100)])));
        tokio::time::sleep(Duration::from_millis(20)).await;
        let now = pid(&server).await;
        futures_util::future::join_all(busy).await;
        now != first && now != second
    })
    .await;
    // None is left of any.
    let last = pid(&server).await;
    server.stop().await;
    assert!(!runs(&first) && !runs(&second) && !runs(&last));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stop_waits_for_the_last_request_and_ends_bun() {
    let files = Files::new("stop", UNITS);
    let server = started(&files).await;
    let bun = pid(&server).await;
    // A task that the server waits for, as one of `ctx.waitUntil`.
    let platform = server.server.platform();
    let last = call(&server, "a.ts#later", vec![Value::str("last"), Value::from(300)]);
    let (told, heard) = tokio::sync::oneshot::channel();
    platform.wait_until(Box::pin(async move {
        let _ = told.send(last.await.map(|v| v.to_js_string()).map_err(|e| e.to_string()));
    }));
    server.stop().await;
    assert_eq!(heard.await.unwrap(), Ok("last".to_string()));
    assert!(!runs(&bun));

    // One that computes without an end has no say in it.
    let short = serde_json::json!({ "shutdown": { "signals": false, "timeout": 1000 } });
    let server = serve(&files, short).await.unwrap();
    let bun = pid(&server).await;
    let hangs = tokio::spawn(call(&server, "a.ts#hang", vec![]));
    tokio::time::sleep(Duration::from_millis(50)).await;
    let stopping = Instant::now();
    server.stop().await;
    assert!(stopping.elapsed() < Duration::from_secs(3), "{:?}", stopping.elapsed());
    assert!(!runs(&bun) && hangs.await.unwrap().is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_bun_that_gets_ready_the_server_does_not_start() {
    let files = Files::new("no-bun", UNITS);
    let refused = async |files: &Files, env: serde_json::Value| {
        serve(files, serde_json::json!({ "env": env })).await.err().expect("no server").to_string()
    };
    let e = refused(&files, serde_json::json!({ "FYRQO_BUN": "/nowhere/bun" })).await;
    assert!(
        e.contains("`/nowhere/bun` can't be started") && e.contains("Install Bun") && e.contains("FYRQO_BUN"),
        "{e}"
    );
    let broken = Files::new("broken", "throw new Error('no database')");
    let e = refused(&broken, serde_json::json!({})).await;
    assert!(e.contains("ended before") && e.contains("beside.js was ready (exit status: 1)"), "{e}");
    let e = refused(&files, serde_json::json!({ "FYRQO_BUN": "true" })).await;
    assert!(e.contains("was ready (exit status: 0)"), "{e}");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_this_user_reaches_the_socket_and_nothing_of_it_stays() {
    use std::os::unix::fs::PermissionsExt;
    let files = Files::new("socket", UNITS);
    let bun = files.0.join("bun");
    let script = format!(
        "#!/bin/sh\nd=$(dirname \"$FYRQO_BESIDE_SOCKET\")\n{{ echo \"$d\"; ls -ld \"$d\"; }} > '{}'\nexec bun \"$@\"\n",
        files.0.join("seen").display()
    );
    std::fs::write(&bun, script).unwrap();
    std::fs::set_permissions(&bun, std::fs::Permissions::from_mode(0o755)).unwrap();
    let server = serve(&files, serde_json::json!({ "env": { "FYRQO_BUN": bun } })).await.unwrap();
    let seen = std::fs::read_to_string(files.0.join("seen")).unwrap();
    let (folder, listed) = seen.split_once('\n').unwrap();
    assert!(listed.starts_with("drwx------"), "{listed}");
    assert!(!std::path::Path::new(folder).exists(), "{folder}");
    assert_eq!(get(&server, "/count").await, (200, "1".into()));
    server.stop().await;
}

/// Not a test: the program of an app, as `fyrqo build` runs it to write its pages (`app render <dir>`). The harness takes
/// the arguments for names of tests, and this is the only one with the first of them in its name.
#[test]
fn a_program_told_to_render() {
    if std::env::var("FYRQO_TEST_RENDER").is_err() {
        return;
    }
    if let Err(e) = fyrqo_server::start(app("beside.js".into()), &[]) {
        // The harness keeps what `eprintln!` says.
        std::io::Write::write_all(&mut std::io::stderr(), e.to_string().as_bytes()).unwrap();
        std::process::exit(1);
    }
}

/// `fyrqo build` writes prerendered pages with the program itself, and `FYRQO_DIST` says where the build is.
#[test]
fn pages_written_at_build_time_have_their_javascript() {
    use std::io::Write;
    let files = Files::new("build", UNITS);
    let server = files.0.join("dist/server");
    std::fs::create_dir_all(&server).unwrap();
    std::fs::rename(files.0.join("beside.js"), server.join("beside.js")).unwrap();
    for file in ["manifest.json", "options.json"] {
        std::fs::write(server.join(file), "{}").unwrap();
    }
    let out = files.0.join("out");
    let run = |jobs: &str| {
        let mut program = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("render")
            .arg(&out)
            .env("FYRQO_TEST_RENDER", "1")
            .env("FYRQO_DIST", files.0.join("dist"))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        program.stdin.take().unwrap().write_all(jobs.as_bytes()).unwrap();
        program.wait_with_output().unwrap()
    };
    let done = run(
        r#"[{ "path": "/count", "file": "one" }, { "path": "/count", "file": "two" }, { "path": "/pid", "file": "pid" }]"#,
    );
    assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stderr));
    let read = |file: &str| std::fs::read_to_string(out.join(file)).unwrap();
    // One Bun for all of them, which has ended with the program.
    assert_eq!((read("one"), read("two")), ("1".into(), "2".into()));
    assert!(!runs(&read("pid")));
    // Without the file the build stops and says so.
    std::fs::remove_file(server.join("beside.js")).unwrap();
    let failed = run("[]");
    let said = String::from_utf8_lossy(&failed.stderr);
    assert!(!failed.status.success() && said.contains("dist/server/beside.js was ready"), "{said}");
}

/// Not a test: the server that the next one kills.
#[tokio::test(flavor = "multi_thread")]
async fn a_server_of_its_own() {
    let Ok(dir) = std::env::var("FYRQO_TEST_BESIDE") else { return };
    let files = std::mem::ManuallyDrop::new(Files(dir.into()));
    let server = started(&files).await;
    let bun = pid(&server).await;
    if std::env::var("FYRQO_TEST_HANG").is_ok() {
        tokio::spawn(call(&server, "a.ts#hang", vec![]));
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    std::fs::write(files.0.join("pid"), bun).unwrap();
    std::future::pending::<()>().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn bun_does_not_outlive_a_server_that_is_killed() {
    // Also one that computes: it can't see that its input has closed.
    for hangs in [false, true] {
        let files = Files::new(if hangs { "killed-at-work" } else { "killed" }, UNITS);
        let mut server = std::process::Command::new(std::env::current_exe().unwrap());
        server.args(["--exact", "a_server_of_its_own"]).env("FYRQO_TEST_BESIDE", &files.0);
        if hangs {
            server.env("FYRQO_TEST_HANG", "1");
        }
        let mut server = server.stdout(std::process::Stdio::null()).spawn().unwrap();
        let read = || std::fs::read_to_string(files.0.join("pid")).unwrap_or_default();
        until("started", async || !read().is_empty()).await;
        let bun = read();
        assert!(runs(&bun));
        server.kill().unwrap();
        server.wait().unwrap();
        if hangs && !cfg!(target_os = "linux") {
            kill(&bun);
            continue;
        }
        until("ended", async || !runs(&bun)).await;
    }
}
