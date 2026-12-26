//! Several processes under load, over real connections: visitors leave in the middle of a call or of a streamed answer,
//! and now and then one process is killed.

use super::routes::random;
use super::{Files, call, get, in_time, kill, options, until};
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::{App, Route};
use fyrqo_server::Running;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// Each request says which one it is, and each process writes down which it has got.
const ROUTES: &str = r#"
import { appendFileSync } from 'node:fs'
const headers = { 'x-pid': String(process.pid) }
const noted = (handler) => (ctx) => {
  const n = ctx.request.headers.get('x-n')
  appendFileSync(import.meta.dir + '/at-' + process.pid, n + '\n')
  return handler(ctx, n)
}
serveBeside({
  'a.ts#hold': async () => {
    await Bun.sleep(600)
    return process.pid
  },
}, besideRoutes({
  'r.ts#mirror': noted(async ({ request }, n) => new Response(n + ' ' + await request.text(), { headers })),
  'r.ts#lines': noted((ctx, n) => {
    let at = 0
    return new Response(new ReadableStream({
      async pull(controller) {
        await Bun.sleep(1)
        controller.enqueue(new TextEncoder().encode(n + ':' + at + '\n'))
        if (++at === 20) controller.close()
      },
    }), { headers })
  }),
}))
"#;

struct Load {
    files: Files,
    server: Running,
    /// The visitors stop.
    enough: AtomicBool,
    /// The processes that have given a right answer.
    answered: Mutex<HashSet<String>>,
}

/// A request that got no answer, or a part of one.
struct Failed {
    n: String,
    begun: Instant,
    ended: Instant,
    what: String,
}

#[derive(Default)]
struct Seen {
    right: usize,
    left: usize,
    failed: Vec<Failed>,
}

impl Load {
    async fn start(processes: usize) -> Load {
        let files = Files::new(&format!("load-{processes}"), ROUTES);
        let mut app = App::builder().beside(files.beside()).beside_processes(processes);
        for (path, method, id) in [("/mirror", "POST", "r.ts#mirror"), ("/lines", "GET", "r.ts#lines")] {
            let mut module = EndpointModule::default();
            let handler = handler_fn(move |ctx| fyrqo::beside::endpoint(id, ctx));
            module.handlers.insert(method.into(), handler);
            let mut route = Route::new(path);
            route.endpoint = Some(module);
            app = app.route(route);
        }
        let app = Arc::new(app.build().unwrap());
        let server = fyrqo_server::serve(app, options(serde_json::json!({})), Vec::new()).await.unwrap();
        Load { files, server, enough: AtomicBool::new(false), answered: Mutex::default() }
    }

    /// The processes that run, in no order.
    fn running(&self) -> Vec<String> {
        let found = std::process::Command::new("pgrep").args(["-f", &self.files.beside()]).output().unwrap();
        String::from_utf8_lossy(&found.stdout).split_whitespace().map(String::from).collect()
    }

    /// Which process gets each of so many calls, one after the other, that are at work at the same time. Without any
    /// other call these are the processes in the order that the server has them in.
    async fn order(&self, calls: usize) -> Vec<String> {
        let mut held = Vec::new();
        for _ in 0..calls {
            held.push(tokio::spawn(call(&self.server, "a.ts#hold", vec![])));
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        let done = futures_util::future::join_all(held).await;
        done.into_iter().map(|pid| pid.unwrap().unwrap().to_js_string()).collect()
    }

    /// Which process had each request.
    fn places(&self) -> HashMap<String, String> {
        let mut places = HashMap::new();
        for entry in std::fs::read_dir(&self.files.0).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(pid) = name.strip_prefix("at-") else { continue };
            for n in std::fs::read_to_string(entry.path()).unwrap().lines() {
                // A call is never sent twice.
                assert_eq!(places.insert(n.to_string(), pid.to_string()), None, "{n} was asked twice");
            }
        }
        places
    }
}

/// What came over a connection until its end.
struct Answer {
    status: u16,
    pid: String,
    body: String,
    /// Whether all of the body is there.
    whole: bool,
}

fn read(bytes: &[u8]) -> Answer {
    let text = String::from_utf8_lossy(bytes);
    let (head, mut rest) = text.split_once("\r\n\r\n").unwrap_or(("", ""));
    let field = |name: &str| {
        let mut fields = head.lines().filter_map(|line| line.split_once(':'));
        fields.find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim().to_string())
    };
    let status = head.split(' ').nth(1).and_then(|status| status.parse().ok()).unwrap_or(0);
    let pid = field("x-pid").unwrap_or_default();
    if field("transfer-encoding").is_none() {
        let length = field("content-length").and_then(|length| length.parse().ok());
        return Answer { status, pid, body: rest.into(), whole: length == Some(rest.len()) };
    }
    let mut body = String::new();
    while let Some((size, after)) = rest.split_once("\r\n") {
        let size = usize::from_str_radix(size, 16).unwrap();
        if size == 0 {
            return Answer { status, pid, body, whole: true };
        }
        body += after.get(..size).unwrap_or(after);
        rest = after.get(size + 2..).unwrap_or("");
    }
    Answer { status, pid, body, whole: false }
}

/// Asks again and again until it is enough. One time in four it leaves before it has all of the answer.
async fn visitor(load: Arc<Load>, visitor: u64) -> Seen {
    let mut seed = (visitor + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut seen = Seen::default();
    for round in 0.. {
        if load.enough.load(Relaxed) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(random(&mut seed, 20))).await;
        let n = format!("{visitor}-{round}");
        let streams = random(&mut seed, 2) == 0;
        let sent = if streams { String::new() } else { "x".repeat(random(&mut seed, 3000) as usize) };
        let right: String =
            if streams { (0..20).map(|at| format!("{n}:{at}\n")).collect() } else { format!("{n} {sent}") };
        let head = if streams {
            "GET /lines HTTP/1.1".to_string()
        } else {
            format!("POST /mirror HTTP/1.1\r\ncontent-length: {}", sent.len())
        };

        let begun = Instant::now();
        let mut socket = TcpStream::connect(load.server.addr).await.unwrap();
        let head = format!("{head}\r\nhost: acme.test\r\nconnection: close\r\nx-n: {n}\r\n\r\n");
        socket.write_all(head.as_bytes()).await.unwrap();
        if random(&mut seed, 4) == 0 {
            // Some have not sent all that they promised.
            if random(&mut seed, 2) == 0 {
                let _ = socket.write_all(sent.as_bytes()).await;
            }
            tokio::time::sleep(Duration::from_micros(random(&mut seed, 25_000))).await;
            seen.left += 1;
            continue;
        }
        let _ = socket.write_all(sent.as_bytes()).await;
        let mut bytes = Vec::new();
        let _ = socket.read_to_end(&mut bytes).await;
        let answer = read(&bytes);
        if answer.status == 200 && answer.whole {
            assert_eq!(answer.body, right, "{n} got the answer of another");
            load.answered.lock().unwrap().insert(answer.pid);
            seen.right += 1;
            continue;
        }
        // The others take what comes next, so nobody hears that none runs.
        let cut = answer.status == 200 && right.starts_with(&answer.body);
        let what = format!("{} with {} bytes", answer.status, answer.body.len());
        assert!(cut || answer.status == 500, "{n}: {what}");
        seen.failed.push(Failed { n, begun, ended: Instant::now(), what });
    }
    seen
}

fn under_load(processes: usize, kills: usize) {
    in_time(Duration::from_secs(60), async move || {
        let load = Arc::new(Load::start(processes).await);
        // As the server has them. A new one takes the place of the one that was killed.
        let mut order = load.order(processes).await;
        assert_eq!(order.iter().collect::<HashSet<_>>().len(), processes, "{order:?}");
        let visitors: Vec<_> = (0..32).map(|n| tokio::spawn(visitor(load.clone(), n))).collect();

        let mut killed = Vec::new();
        let mut seed = 46;
        for _ in 0..kills {
            until("all at work", async || {
                let answered = load.answered.lock().unwrap();
                order.iter().all(|pid| answered.contains(pid))
            })
            .await;
            tokio::time::sleep(Duration::from_millis(300)).await;
            let place = random(&mut seed, processes as u64) as usize;
            killed.push((order[place].clone(), Instant::now()));
            kill(&order[place]);
            until("replaced", async || {
                let new = load.running().into_iter().find(|pid| !order.contains(pid));
                new.map(|pid| order[place] = pid).is_some()
            })
            .await;
        }
        until("all at work", async || {
            let answered = load.answered.lock().unwrap();
            order.iter().all(|pid| answered.contains(pid))
        })
        .await;
        load.enough.store(true, Relaxed);
        let mut all = Seen::default();
        for seen in futures_util::future::join_all(visitors).await {
            let seen = seen.unwrap();
            all.right += seen.right;
            all.left += seen.left;
            all.failed.extend(seen.failed);
        }
        println!("{} right, {} left, {} failed, {kills} killed", all.right, all.left, all.failed.len());
        assert!(all.right > 300 && all.left > 50, "{} right, {} left", all.right, all.left);

        // Only what a killed process had fails.
        assert!(!all.failed.is_empty(), "nothing was at work when a process was killed");
        let places = load.places();
        for Failed { n, begun, ended, what } in &all.failed {
            let at = places.get(n);
            let with_it = killed.iter().any(|(pid, when)| {
                // The server sees a moment later that it has ended.
                at.is_none_or(|at| at == pid) && when <= ended && *begun <= *when + Duration::from_secs(1)
            });
            assert!(with_it, "{n} failed ({what}) at {at:?}, killed were {killed:?}");
        }

        // No call is counted any more: with one that is, its process would come later.
        until("without a call", async || load.order(processes).await == order).await;
        assert_eq!(get(&load.server, "/_fyrqo/ready").await.0, 200);
        let load = Arc::into_inner(load).unwrap();
        let stopping = Instant::now();
        load.server.stop().await;
        assert!(stopping.elapsed() < Duration::from_secs(3), "{:?}", stopping.elapsed());
        let left = std::process::Command::new("pgrep").args(["-f", &load.files.beside()]).output().unwrap();
        assert!(left.stdout.is_empty(), "left: {}", String::from_utf8_lossy(&left.stdout));
    });
}

#[test]
fn two_processes_of_which_one_is_killed_now_and_then() {
    under_load(2, 3);
}

#[test]
fn four_processes_of_which_one_is_killed_now_and_then() {
    under_load(4, 5);
}
