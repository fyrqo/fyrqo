//! How many processes run the JavaScript of an app that does not say it (`backend.processes`).

use super::{Files, call, in_time, options, until};
use fyrqo::{App, defaults as d};
use fyrqo_server::Running;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

const JS: &str = r"
serveBeside({
  'a.ts#work': () => {
    const until = performance.now() + 15
    while (performance.now() < until);
    return process.pid
  },
  'a.ts#quick': () => process.pid,
  'a.ts#sometimes': (ms) => {
    // Its own time: on a full machine another program has a part of the clock's.
    const since = process.threadCpuUsage()
    const used = () => {
      const { user, system } = process.threadCpuUsage(since)
      return (user + system) / 1000
    }
    while (used() < ms);
    return process.pid
  },
  'a.ts#wait': async () => {
    await Bun.sleep(100)
    return process.pid
  },
})
";

struct Server {
    files: Files,
    running: Running,
}

impl Server {
    async fn start(name: &str, processes: Option<usize>) -> Server {
        Server::with(name, processes, serde_json::json!({ "aside": false })).await
    }

    async fn with(name: &str, processes: Option<usize>, more: serde_json::Value) -> Server {
        let files = Files::new(name, JS);
        let mut app = App::builder().beside(files.beside());
        if let Some(count) = processes {
            app = app.beside_processes(count);
        }
        let app = Arc::new(app.build().unwrap());
        let running = fyrqo_server::serve(app, options(more), Vec::new()).await.unwrap();
        Server { files, running }
    }

    fn processes(&self) -> usize {
        let found = std::process::Command::new("pgrep").args(["-f", &self.files.beside()]).output().unwrap();
        String::from_utf8_lossy(&found.stdout).split_whitespace().count()
    }

    /// `visitors` at once call `id` again and again for a while. Gives the processes that have answered.
    async fn visit(&self, id: &'static str, visitors: usize, time: Duration) -> HashSet<String> {
        let one = async || {
            let mut by = HashSet::new();
            let end = tokio::time::Instant::now() + time;
            while tokio::time::Instant::now() < end {
                by.insert(call(&self.running, id, vec![]).await.unwrap().to_js_string());
            }
            by
        };
        let all = futures_util::future::join_all((0..visitors).map(|_| one())).await;
        all.into_iter().flatten().collect()
    }
}

/// What the server lets run at most. The tests' machine can have too few processors for a second one.
fn most() -> usize {
    let cores = std::thread::available_parallelism().unwrap().get();
    ((cores * 9 + 5) / 10).min(tokio::runtime::Handle::current().metrics().num_workers()).max(1)
}

#[test]
fn a_busy_process_gets_others_beside_it() {
    in_time(Duration::from_secs(60), async || {
        let server = Server::start("by-need", None).await;
        assert_eq!(server.processes(), 1);
        let wanted = most().min(3);
        until("more run", async || {
            server.visit("a.ts#work", 12, Duration::from_millis(300)).await;
            server.processes() >= wanted
        })
        .await;
        let by = server.visit("a.ts#work", 12, Duration::from_millis(300)).await;
        assert!(by.len() >= wanted, "{} of {wanted} answered", by.len());
        assert!(server.processes() <= most(), "{} of {}", server.processes(), most());
        let beside = server.files.beside();
        server.running.stop().await;
        let left = std::process::Command::new("pgrep").args(["-f", &beside]).output().unwrap();
        assert!(left.stdout.is_empty(), "left: {}", String::from_utf8_lossy(&left.stdout));
    });
}

#[test]
fn one_visitor_and_calls_that_only_wait_need_one_process() {
    in_time(Duration::from_secs(30), async || {
        let server = Server::start("no-need", None).await;
        let by = server.visit("a.ts#work", 1, Duration::from_millis(1200)).await;
        assert_eq!((by.len(), server.processes()), (1, 1), "one visitor");
        // It may still say that it was busy with the work before: the calls below would come at that moment.
        tokio::time::sleep(Duration::from_millis(3 * d::BESIDE_BUSY_EVERY)).await;
        let by = server.visit("a.ts#wait", 40, Duration::from_millis(1200)).await;
        assert_eq!((by.len(), server.processes()), (1, 1), "calls that wait");
        server.running.stop().await;
    });
}

#[test]
fn a_number_is_kept() {
    in_time(Duration::from_secs(30), async || {
        let server = Server::start("as-said", Some(1)).await;
        let by = server.visit("a.ts#work", 12, Duration::from_millis(1200)).await;
        assert_eq!((by.len(), server.processes()), (1, 1));
        server.running.stop().await;
    });
}

/// It stops while a further process gets ready.
#[test]
fn a_server_that_stops_leaves_none_behind() {
    in_time(Duration::from_secs(60), async || {
        // One more for all calls, or one for the long ones.
        for (pause, aside) in [260, 300, 340, 400].into_iter().flat_map(|pause| [(pause, false), (pause, true)]) {
            let options = serde_json::json!({ "aside": aside });
            let server = Server::with(&format!("stops-{pause}-{aside}"), None, options).await;
            server.visit("a.ts#work", 8, Duration::from_millis(pause)).await;
            let beside = server.files.beside();
            let since = std::time::Instant::now();
            server.running.stop().await;
            assert!(since.elapsed() < Duration::from_secs(5), "{:?} with {aside}", since.elapsed());
            until("none left", async || {
                let left = std::process::Command::new("pgrep").args(["-f", &beside]).output().unwrap();
                left.stdout.is_empty()
            })
            .await;
        }
    });
}

/// Which process answers `id`, and after how long.
async fn asked(server: &Server, id: &'static str, args: Vec<fyrqo::Value>) -> (String, Duration) {
    let since = std::time::Instant::now();
    let by = call(&server.running, id, args).await.unwrap().to_js_string();
    (by, since.elapsed())
}

#[test]
fn calls_that_compute_for_long_leave_the_process_of_the_others() {
    in_time(Duration::from_secs(60), async || {
        if most() < 2 {
            return;
        }
        let server = Server::with("apart", None, serde_json::json!({})).await;
        let long = || vec![fyrqo::Value::from(60.0)];
        let (first, _) = asked(&server, "a.ts#quick", vec![]).await;
        until("long calls leave it", async || {
            let calls = (0..4).map(|_| asked(&server, "a.ts#sometimes", long()));
            futures_util::future::join_all(calls).await.iter().all(|(by, _)| *by != first)
        })
        .await;
        // Quick ones are answered where they were, in no time, whatever waits. One of them may be measured first.
        let waiting = futures_util::future::join_all((0..20).map(|_| asked(&server, "a.ts#sometimes", long())));
        let quick = async {
            let (mut slowest, mut measured) = (Duration::ZERO, 0);
            for _ in 0..50 {
                let (by, took) = asked(&server, "a.ts#quick", vec![]).await;
                if by == first {
                    slowest = slowest.max(took);
                } else {
                    measured += 1;
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
            (slowest, measured)
        };
        let (_, (slowest, measured)) = tokio::join!(waiting, quick);
        assert!(slowest < Duration::from_millis(50) && measured < 2, "{slowest:?}, {measured} measured");
        // One that has become quick comes back.
        until("quick ones come back", async || {
            asked(&server, "a.ts#sometimes", vec![fyrqo::Value::from(0.0)]).await.0 == first
        })
        .await;
        let beside = server.files.beside();
        server.running.stop().await;
        let left = std::process::Command::new("pgrep").args(["-f", &beside]).output().unwrap();
        assert!(left.stdout.is_empty(), "left: {}", String::from_utf8_lossy(&left.stdout));
    });
}

#[test]
fn an_app_that_says_how_many_run_gets_none_apart() {
    in_time(Duration::from_secs(30), async || {
        let server = Server::with("one-apart", Some(1), serde_json::json!({})).await;
        let by = server.visit("a.ts#work", 12, Duration::from_millis(1200)).await;
        assert_eq!((by.len(), server.processes()), (1, 1));
        server.running.stop().await;
    });
}

/// Its processes need as long to load as this file says: a stop does not wait for one that is not there yet.
#[test]
fn a_stop_waits_for_no_process_that_still_loads() {
    in_time(Duration::from_secs(40), async || {
        if most() < 2 {
            return;
        }
        let slow = format!("if (process.env.{}) await Bun.sleep(20_000)\n{JS}", d::ENV_ASIDE);
        let files = Files::new("loads", &slow);
        let app = Arc::new(App::builder().beside(files.beside()).build().unwrap());
        let running = fyrqo_server::serve(app, options(serde_json::json!({})), Vec::new()).await.unwrap();
        let server = Server { files, running };
        until("one apart loads", async || {
            server.visit("a.ts#work", 8, Duration::from_millis(300)).await;
            server.processes() > 1
        })
        .await;
        let since = std::time::Instant::now();
        server.running.stop().await;
        assert!(since.elapsed() < Duration::from_secs(5), "{:?}", since.elapsed());
    });
}
