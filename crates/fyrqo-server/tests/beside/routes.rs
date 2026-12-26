//! Handlers that stay JavaScript as a whole, asked over a socket. `scripts/parity-beside.ts` compares what they answer
//! with the TypeScript server.

use super::{Files, get, kill, options, pid, until};
use fyrqo::app::{EndpointModule, after_fn, handler_fn};
use fyrqo::{App, Route, Value};
use fyrqo_server::Running;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

const ROUTES: &str = r#"
import { appendFileSync } from 'node:fs'
const state = { left: [], ticks: 0, cancelled: 0, deferred: 0 }
serveBeside({ 'a.ts#pid': () => process.pid }, besideRoutes({
  'r.ts#echo': ({ request }) => new Response(request.body),
  'r.ts#text': async ({ request }) => new Response(await request.text()),
  'r.ts#trace': ({ platform }) => Response.json(platform.trace),
  'r.ts#state': () => Response.json(state),
  'r.ts#waits': async ({ request }) => {
    await new Promise((resolve) => request.signal.addEventListener('abort', resolve))
    state.left.push(String(request.signal.reason.name))
    return new Response('nobody')
  },
  'r.ts#file': () => new Response(new Blob(['x'.repeat(1500000)])),
  'r.ts#ticks': ({ request }) => request.signal.addEventListener('abort', () => { state.left.push('ticks') }) ?? new Response(new ReadableStream({
    async pull(controller) {
      await Bun.sleep(5)
      state.ticks++
      controller.enqueue(new Uint8Array(1024))
    },
    cancel: () => { state.cancelled++ },
  })),
  'r.ts#crash': ({ request }) => {
    appendFileSync(import.meta.dir + '/asked', request.headers.get('x-n') + '\n')
    process.exit(7)
  },
  'r.ts#breaks': () => new Response(new ReadableStream({
    async pull(controller) {
      controller.enqueue(new Uint8Array(10))
      await Bun.sleep(20)
      process.exit(7)
    },
  })),
  'r.ts#defers': (ctx) => {
    ctx.defer(async () => {
      await Bun.sleep(300)
      await ctx.kv.set('deferred', [1])
      appendFileSync(import.meta.dir + '/deferred', JSON.stringify(await ctx.kv.get('deferred')))
    })
    return new Response('now')
  },
  'r.ts#quick': (ctx) => {
    ctx.defer(async () => { await ctx.kv.get('quick') })
    return new Response('quick')
  },
  'r.ts#shared': async (ctx) => {
    await ctx.kv.set('n', { n: ctx.locals.n })
    ctx.locals.n = 2
    return Response.json(await ctx.kv.get('n'))
  },
  'r.ts#deep': (ctx) => Response.json(typeof ctx.locals.deep),
}))
"#;

struct Site {
    files: Files,
    server: Running,
}

impl Site {
    async fn start(name: &str, more: serde_json::Value) -> Site {
        let files = Files::new(name, ROUTES);
        let mut app = App::builder().beside(files.beside()).after(after_fn(|ctx, response| async move {
            let replace = ctx.header("x-after") == Some("replace");
            Ok(if replace { response.map(|_| "short".into()) } else { response })
        }));
        for (path, id) in [
            ("/echo", "r.ts#echo"),
            ("/text", "r.ts#text"),
            ("/trace", "r.ts#trace"),
            ("/state", "r.ts#state"),
            ("/waits", "r.ts#waits"),
            ("/ticks", "r.ts#ticks"),
            ("/file", "r.ts#file"),
            ("/quick", "r.ts#quick"),
            ("/crash", "r.ts#crash"),
            ("/breaks", "r.ts#breaks"),
            ("/defers", "r.ts#defers"),
        ] {
            let mut module = EndpointModule::default();
            for method in ["GET", "POST"] {
                let handler = handler_fn(move |ctx| fyrqo::beside::endpoint(id, ctx));
                module.handlers.insert(method.into(), handler);
            }
            let mut route = Route::new(path);
            route.endpoint = Some(module);
            app = app.route(route);
        }
        let mut module = EndpointModule::default();
        // What code in Rust put there, and what the JavaScript made of it.
        let shared = handler_fn(|ctx| async move {
            ctx.set_local("n", Value::from(1));
            let answer = fyrqo::beside::endpoint("r.ts#shared", ctx.clone()).await?;
            let body = answer.into_body().bytes(None).await.map_err(|e| fyrqo::other(e.to_string()))?;
            let local = ctx.local("n").to_number();
            Ok(fyrqo::json(&Value::str(format!("{} {local}", String::from_utf8_lossy(&body)))))
        });
        module.handlers.insert("GET".into(), shared);
        // Deeper than any stack.
        let deep = handler_fn(|ctx| async move {
            let mut value = Value::Null;
            for _ in 0..1_000 {
                value = Value::array(vec![value]);
            }
            ctx.set_local("deep", value);
            fyrqo::beside::endpoint("r.ts#deep", ctx).await
        });
        module.handlers.insert("POST".into(), deep);
        let mut route = Route::new("/shared");
        route.endpoint = Some(module);
        let app = app.route(route).build().unwrap();
        let server = fyrqo_server::serve(Arc::new(app), options(more), Vec::new()).await.unwrap();
        Site { files, server }
    }

    async fn plain(name: &str) -> Site {
        Site::start(name, serde_json::json!({})).await
    }

    async fn ask(&self, head: &str) -> TcpStream {
        let mut socket = TcpStream::connect(self.server.addr).await.unwrap();
        socket.write_all(format!("{head}\r\nhost: acme.test\r\n\r\n").as_bytes()).await.unwrap();
        socket
    }

    async fn state(&self) -> serde_json::Value {
        serde_json::from_str(&get(&self.server, "/state").await.1).unwrap()
    }

    async fn post(&self, path: &str, body: String) -> (u16, String) {
        let request = http::Request::post(path).header("host", "acme.test").body(body.into()).unwrap();
        let response = self.server.server.fetch(request, None).await;
        let status = response.status().as_u16();
        (status, String::from_utf8_lossy(&response.into_body().bytes(None).await.unwrap()).into_owned())
    }
}

/// Reads until `what` is there.
async fn read_until(socket: &mut TcpStream, what: &str) -> String {
    let mut got = String::new();
    let mut buffer = [0; 4096];
    while !got.contains(what) {
        let read = tokio::time::timeout(Duration::from_secs(10), socket.read(&mut buffer)).await;
        let size = read.unwrap_or_else(|_| panic!("no {what} in {got}")).unwrap();
        assert!(size > 0, "the end before {what}: {got}");
        got.push_str(&String::from_utf8_lossy(&buffer[..size]));
    }
    got
}

#[tokio::test(flavor = "multi_thread")]
async fn a_body_goes_piece_by_piece_in_both_directions() {
    let site = Site::plain("pieces").await;
    let mut socket = site.ask("POST /echo HTTP/1.1\r\ntransfer-encoding: chunked").await;
    for piece in ["first", "second", "third"] {
        socket.write_all(format!("{:x}\r\n{piece}\r\n", piece.len()).as_bytes()).await.unwrap();
        // It comes back before the next one is sent.
        read_until(&mut socket, piece).await;
    }
    socket.write_all(b"0\r\n\r\n").await.unwrap();
    read_until(&mut socket, "0\r\n\r\n").await;

    // Larger than what may be on its way at once, and each its own.
    let large = |i: usize| char::from(b'a' + u8::try_from(i).unwrap()).to_string().repeat(3_000_000 + i);
    let all = futures_util::future::join_all((0..8).map(|i| site.post("/echo", large(i)))).await;
    for (i, (status, body)) in all.into_iter().enumerate() {
        assert!(status == 200 && body == large(i), "{i}: {status}, {} bytes", body.len());
    }
    site.server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_visitor_that_leaves_ends_the_work() {
    let site = Site::plain("leaves").await;
    let waits = site.ask("GET /waits HTTP/1.1").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(site.state().await["left"], serde_json::json!([]));
    drop(waits);
    until("aborted", async || site.state().await["left"] == serde_json::json!(["AbortError"])).await;

    let mut ticks = site.ask("GET /ticks HTTP/1.1").await;
    read_until(&mut ticks, "\0").await;
    // It reads no more, so no more is made than fits on the way.
    drop(ticks);
    until("cancelled", async || site.state().await["cancelled"] == 1).await;
    // One may have been in the making.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(site.state().await["left"], serde_json::json!(["AbortError", "ticks"]));
    let made = site.state().await["ticks"].clone();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(site.state().await["ticks"], made);
    site.server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hook_that_sends_another_body_drops_the_first_alone() {
    let site = Site::plain("after").await;
    let head = async |method: &str, after: &str| {
        let ask = format!("{method} /file HTTP/1.1\r\nx-after: {after}\r\nconnection: close");
        read_until(&mut site.ask(&ask).await, "\r\n\r\n").await.to_lowercase()
    };
    assert!(head("GET", "").await.contains("content-length: 1500000\r\n"));
    assert!(head("GET", "replace").await.contains("content-length: 5\r\n"));
    for after in ["", "replace"] {
        assert!(!head("HEAD", after).await.contains("content-length: 1"));
    }

    let mut ticks = site.ask("GET /ticks HTTP/1.1\r\nx-after: replace").await;
    read_until(&mut ticks, "short").await;
    until("cancelled", async || site.state().await["cancelled"] == 1).await;
    // The visitor is still there.
    assert_eq!(site.state().await["left"], serde_json::json!([]));
    drop(ticks);
    site.server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_is_sent_once_and_answered_503_while_bun_is_away() {
    let site = Site::plain("route-crash").await;
    let mut waiting = site.ask("GET /waits HTTP/1.1").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut crash = site.ask("POST /crash HTTP/1.1\r\nx-n: 1\r\ncontent-length: 0").await;
    assert!(read_until(&mut crash, "\r\n\r\n").await.starts_with("HTTP/1.1 500"));
    assert!(read_until(&mut waiting, "\r\n\r\n").await.starts_with("HTTP/1.1 500"));
    let asked = Instant::now();
    assert_eq!(get(&site.server, "/state").await.0, 503);
    assert!(asked.elapsed() < Duration::from_millis(200));
    until("ready again", async || get(&site.server, "/state").await.0 == 200).await;
    let seen = std::fs::read_to_string(site.files.0.join("asked")).unwrap();
    assert_eq!(seen, "1\n");

    // An answer that has begun breaks off: it is no whole body for the visitor.
    let mut breaks = site.ask("GET /breaks HTTP/1.1").await;
    let mut got = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(10), breaks.read_to_end(&mut got)).await.unwrap();
    assert!(got.starts_with(b"HTTP/1.1 200") && !got.ends_with(b"0\r\n\r\n"));
    until("ready again", async || get(&site.server, "/state").await.0 == 200).await;
    kill(&pid(&site.server).await);
    until("away", async || get(&site.server, "/state").await.0 == 503).await;
    until("ready again", async || get(&site.server, "/state").await.0 == 200).await;
    site.server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_program_keeps_the_state_and_the_limits() {
    let site = Site::start("state", serde_json::json!({ "limits": { "bodyBytes": 1000 } })).await;
    assert_eq!(get(&site.server, "/shared").await, (200, r#""{\"n\":1} 2""#.into()));
    // Known from its length, and counted when it has none.
    for (size, status) in [(1000, "200"), (1001, "413")] {
        let mut socket = site.ask(&format!("POST /text HTTP/1.1\r\ncontent-length: {size}")).await;
        let _ = socket.write_all("x".repeat(size).as_bytes()).await;
        let got = read_until(&mut socket, "\r\n\r\n").await;
        assert!(got.starts_with(&format!("HTTP/1.1 {status}")), "{got}");
    }
    let mut socket = site.ask("POST /text HTTP/1.1\r\ntransfer-encoding: chunked").await;
    for _ in 0..3 {
        socket.write_all(format!("190\r\n{}\r\n", "x".repeat(400)).as_bytes()).await.unwrap();
    }
    assert!(read_until(&mut socket, "\r\n\r\n").await.starts_with("HTTP/1.1 413"));
    // A value that is too deep is one request's error.
    let deep = site.post("/shared", String::new()).await;
    assert!(matches!(deep.0, 200 | 500), "{deep:?}");
    assert_eq!(get(&site.server, "/state").await.0, 200);
    site.server.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stop_waits_for_deferred_work_that_needs_the_program() {
    let site = Site::plain("defers").await;
    assert_eq!(get(&site.server, "/defers").await, (200, "now".into()));
    let stopping = Instant::now();
    site.server.stop().await;
    assert!(stopping.elapsed() >= Duration::from_millis(200), "{:?}", stopping.elapsed());
    assert_eq!(std::fs::read_to_string(site.files.0.join("deferred")).unwrap(), "[1]");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_handler_gets_the_whole_trace() {
    // Nobody listens there: only what the handler sees matters.
    let site = Site::start("trace", serde_json::json!({ "telemetry": { "endpoint": "http://127.0.0.1:9" } })).await;
    let (trace, parent) = ("4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7");
    let request = http::Request::get("/trace")
        .header("host", "acme.test")
        .header("traceparent", format!("00-{trace}-{parent}-01"))
        .body(fyrqo::Body::Empty)
        .unwrap();
    let response = site.server.server.fetch(request, None).await;
    let body = response.into_body().bytes(None).await.unwrap();
    let seen: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let span = seen["spanId"].as_str().unwrap();
    assert_ne!(span, parent);
    let whole = serde_json::json!({
        "traceId": trace, "spanId": span, "parentId": parent, "sampled": true,
        "traceparent": format!("00-{trace}-{span}-01"),
    });
    assert_eq!(seen, whole);
    site.server.stop().await;
}

/// Many at once, of which some leave at any moment. A stop waits for every call that is still open: a call is over here
/// when the JavaScript has closed it.
#[test]
fn visitors_that_leave_at_any_moment_hold_nothing() {
    // Workers that spin run no timer: only another thread can tell.
    let (done, ended) = std::sync::mpsc::channel();
    let running = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(4).enable_all().build().unwrap();
        runtime.block_on(async {
            let site = Arc::new(Site::plain("leaving").await);
            let visitors = (0..64_u64).map(|n| tokio::spawn(visitor(site.clone(), n)));
            let calls = futures_util::future::join_all((0..64).map(|n| tokio::spawn(caller(site.clone(), n))));
            let answers: usize = futures_util::future::join_all(visitors).await.into_iter().map(|n| n.unwrap()).sum();
            assert!(answers > 500, "{answers} answers");
            let dropped: usize = calls.await.into_iter().map(|n| n.unwrap()).sum();
            assert!(dropped > 500, "{dropped} dropped");
            assert_eq!(get(&site.server, "/shared").await.0, 200);
            assert_eq!(site.post("/text", "still here".into()).await, (200, "still here".into()));
            let stopping = Instant::now();
            Arc::into_inner(site).unwrap().server.stop().await;
            assert!(stopping.elapsed() < Duration::from_secs(3), "{:?}", stopping.elapsed());
        });
        let _ = done.send(());
    });
    if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = ended.recv_timeout(Duration::from_secs(60)) {
        panic!("the server hangs");
    }
    running.join().unwrap();
}

fn random(seed: &mut u64, below: u64) -> u64 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    *seed % below
}

/// Calls without a connection between, of which half are given up, often when the answer has just come. Gives how many
/// were.
async fn caller(site: Arc<Site>, n: u64) -> usize {
    let mut seed = (n + 100).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut dropped = 0;
    for _ in 0..100 {
        let path = ["/quick", "/shared", "/file", "/ticks"][usize::try_from(random(&mut seed, 4)).unwrap()];
        let asking = site.clone();
        let call = tokio::spawn(async move {
            let request = http::Request::get(path).header("host", "acme.test").body(fyrqo::Body::Empty).unwrap();
            asking.server.server.fetch(request, None).await.status()
        });
        if random(&mut seed, 2) == 0 {
            tokio::time::sleep(Duration::from_micros(random(&mut seed, 4000))).await;
            call.abort();
        }
        dropped += usize::from(call.await.is_err());
    }
    dropped
}

/// Asks again and again. A third of the time it leaves after some microseconds. Gives how many answers it has read.
async fn visitor(site: Arc<Site>, n: u64) -> usize {
    let mut seed = n.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut answers = 0;
    for _ in 0..40 {
        let head = match random(&mut seed, 6) {
            0 => "GET /ticks HTTP/1.1",
            1 => "GET /shared HTTP/1.1",
            2 => "POST /text HTTP/1.1\r\ncontent-length: 5",
            3 => "GET /file HTTP/1.1",
            4 => "GET /file HTTP/1.1\r\nx-after: replace",
            _ => "GET /quick HTTP/1.1",
        };
        let mut socket = site.ask(head).await;
        let endless = head.contains("ticks");
        if head.starts_with("POST") && random(&mut seed, 4) > 0 {
            let _ = socket.write_all(b"hello").await;
        } else if head.starts_with("POST") {
            // It never sends what it promised.
            continue;
        }
        if random(&mut seed, 3) == 0 {
            tokio::time::sleep(Duration::from_micros(random(&mut seed, 3000))).await;
            continue;
        }
        read_until(&mut socket, "\r\n\r\n").await;
        answers += usize::from(!endless);
    }
    answers
}
