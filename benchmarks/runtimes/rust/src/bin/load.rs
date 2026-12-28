//! The load tool: a fixed number of kept connections, each of which sends its next request when it has the answer to
//! the one before. Every answer has to have status 200 and the expected body, byte for byte.
//!
//!   load <port> <path> <connections> <warm-up seconds> <seconds> <threads> <file with the expected body>
//!
//! `BODY` in the environment makes each request a POST with that JSON. `OPEN` is how many further connections are open
//! meanwhile, and `OPEN_EVERY` how many milliseconds each of them waits before it asks for `/hello` once more: a server
//! closes one that is silent for long. They are not in the numbers, but one that breaks is an error.
//!
//! It prints `measuring` when the warm-up is over, `measured` when the time is over, and then one line of JSON.

use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering::Relaxed};
use std::time::{Duration, Instant};
use std::{env, error::Error, io};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;

const WARMING: u8 = 0;
const MEASURING: u8 = 1;
const OVER: u8 = 2;

struct Run {
    port: u16,
    request: Vec<u8>,
    /// Without one, any body will do.
    body: Option<Vec<u8>>,
    phase: AtomicU8,
}

#[derive(Default)]
struct Seen {
    good: u64,
    errors: u64,
    micros: Vec<u32>,
}

/// Where the body starts and how long it is, once the head is complete.
fn head(bytes: &[u8]) -> Option<io::Result<(usize, usize)>> {
    let end = bytes.windows(4).position(|four| four == b"\r\n\r\n")? + 4;
    let length = bytes[..end].split(|byte| *byte == b'\n').find_map(|line| {
        let colon = line.iter().position(|byte| *byte == b':')?;
        if !line[..colon].eq_ignore_ascii_case(b"content-length") {
            return None;
        }
        std::str::from_utf8(&line[colon + 1..]).ok()?.trim().parse().ok()
    });
    Some(length.map(|length| (end, length)).ok_or_else(|| io::Error::other("no content-length")))
}

/// Sends one request and reads its answer into `buffer`. Whether it is the expected one.
async fn ask(stream: &mut TcpStream, run: &Run, buffer: &mut Vec<u8>) -> io::Result<bool> {
    stream.write_all(&run.request).await?;
    buffer.clear();
    let mut parts = None;
    loop {
        if stream.read_buf(buffer).await? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if parts.is_none() {
            parts = head(buffer).transpose()?;
        }
        if let Some((start, length)) = parts
            && buffer.len() >= start + length
        {
            let same = run.body.as_ref().is_none_or(|body| buffer[start..] == *body);
            return Ok(buffer.starts_with(b"HTTP/1.1 200") && same);
        }
    }
}

/// One connection until the time is over. A broken one is an error, and a new one takes its place.
async fn connection(run: Arc<Run>) -> Seen {
    let mut seen = Seen::default();
    let mut buffer = Vec::with_capacity(1 << 16);
    'connect: while run.phase.load(Relaxed) != OVER {
        let Ok(mut stream) = TcpStream::connect(("127.0.0.1", run.port)).await else {
            seen.errors += 1;
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let _ = stream.set_nodelay(true);
        while run.phase.load(Relaxed) != OVER {
            let from = Instant::now();
            let answer = ask(&mut stream, &run, &mut buffer).await;
            if !matches!(answer, Ok(true)) {
                seen.errors += 1;
            } else if run.phase.load(Relaxed) == MEASURING {
                seen.good += 1;
                seen.micros.push(from.elapsed().as_micros() as u32);
            }
            if answer.is_err() {
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue 'connect;
            }
        }
    }
    seen
}

/// So many of the further connections are opened at once.
const OPENING: usize = 256;

/// One of the further connections: opened, and answered once, when this returns.
async fn opened(run: &Run) -> io::Result<TcpStream> {
    let mut stream = TcpStream::connect(("127.0.0.1", run.port)).await?;
    if ask(&mut stream, run, &mut Vec::with_capacity(1024)).await? {
        return Ok(stream);
    }
    Err(io::Error::other("a further connection got another answer than 200"))
}

/// Keeps one of them open until the time is over. `first`: when it asks, so that they do not all ask together.
async fn kept(mut stream: TcpStream, run: Arc<Run>, first: Duration, every: Duration) -> u64 {
    let mut buffer = Vec::with_capacity(1024);
    let mut wait = first;
    loop {
        tokio::time::sleep(wait).await;
        if run.phase.load(Relaxed) == OVER {
            return 0;
        }
        if !matches!(ask(&mut stream, &run, &mut buffer).await, Ok(true)) {
            return 1;
        }
        wait = every;
    }
}

/// Opens `count` further connections and keeps them.
async fn further(count: usize, every: Duration, run: &Arc<Run>) -> Result<Vec<JoinHandle<u64>>, Box<dyn Error>> {
    let mut streams = Vec::with_capacity(count);
    while streams.len() < count {
        let some = (count - streams.len()).min(OPENING);
        let opening: Vec<_> = (0..some)
            .map(|_| {
                tokio::spawn({
                    let run = run.clone();
                    async move { opened(&run).await }
                })
            })
            .collect();
        for stream in opening {
            streams.push(stream.await??);
        }
    }
    let keep = |(i, stream)| tokio::spawn(kept(stream, run.clone(), every.mul_f64(i as f64 / count as f64), every));
    Ok(streams.into_iter().enumerate().map(keep).collect())
}

fn number(name: &str) -> Result<usize, Box<dyn Error>> {
    Ok(env::var(name).ok().map(|value| value.parse()).transpose()?.unwrap_or(0))
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    let [port, path, connections, warm_up, seconds, threads, expected] = args.as_slice() else {
        return Err("load <port> <path> <connections> <warm-up seconds> <seconds> <threads> <expected body>".into());
    };
    let start = format!("{path} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\naccept: */*\r\n");
    let request = match env::var("BODY") {
        Ok(body) => {
            let length = body.len();
            format!("POST {start}content-type: application/json\r\ncontent-length: {length}\r\n\r\n{body}")
        }
        Err(_) => format!("GET {start}\r\n"),
    };
    let run = Arc::new(Run {
        port: port.parse()?,
        request: request.into_bytes(),
        body: Some(std::fs::read(expected)?),
        phase: AtomicU8::new(WARMING),
    });
    let small = Arc::new(Run {
        port: run.port,
        request: format!("GET /hello HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\n\r\n").into_bytes(),
        body: None,
        phase: AtomicU8::new(WARMING),
    });
    let (open, every) = (number("OPEN")?, Duration::from_millis(number("OPEN_EVERY")? as u64));
    let (warm_up, seconds): (f64, f64) = (warm_up.parse()?, seconds.parse()?);
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(threads.parse()?).enable_all().build()?;
    runtime.block_on(async {
        let others = further(open, every, &small).await?;
        let tasks: Vec<_> = (0..connections.parse()?).map(|_| tokio::spawn(connection(run.clone()))).collect();
        tokio::time::sleep(Duration::from_secs_f64(warm_up)).await;
        println!("measuring");
        run.phase.store(MEASURING, Relaxed);
        let from = Instant::now();
        tokio::time::sleep(Duration::from_secs_f64(seconds)).await;
        run.phase.store(OVER, Relaxed);
        small.phase.store(OVER, Relaxed);
        let took = from.elapsed().as_secs_f64();
        println!("measured");
        let mut all = Seen::default();
        for task in tasks {
            let mut seen = task.await?;
            all.good += seen.good;
            all.errors += seen.errors;
            all.micros.append(&mut seen.micros);
        }
        for other in others {
            // One that waits still has not broken.
            if other.is_finished() {
                all.errors += other.await?;
            }
        }
        all.micros.sort_unstable();
        let at = |part: f64| {
            let place = (all.micros.len() as f64 * part) as usize;
            f64::from(all.micros.get(place).copied().unwrap_or(0)) / 1000.0
        };
        println!(
            r#"{{"rps":{:.0},"p50":{},"p99":{},"p999":{},"errors":{}}}"#,
            all.good as f64 / took,
            at(0.5),
            at(0.99),
            at(0.999),
            all.errors
        );
        Ok(())
    })
}
