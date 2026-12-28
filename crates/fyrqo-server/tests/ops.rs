//! Readiness, `init`, metrics and the profile endpoint: the same cases as `packages/fyrqo/test/serve/ops.test.ts`.

use fyrqo::{App, Body, PageModule, Request, Response, Route, Value};
use fyrqo_server::{ServeOptions, Server};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

fn page(text: &'static str) -> PageModule {
    PageModule::new(Arc::new(move |_r, _p| Box::pin(async move { Ok(Value::html(text.to_string())) })))
}

fn server(app: App, options: serde_json::Value) -> Arc<Server> {
    Arc::new(Server::new(Arc::new(app), ServeOptions::from_json(&options.to_string()).unwrap()))
}

fn get(target: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = http::Request::builder().method("GET").uri(target).header("host", "x").header("accept", "text/html");
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

async fn text(r: Response) -> String {
    String::from_utf8_lossy(&r.into_body().bytes(None).await.unwrap()).into_owned()
}

fn with_page(b: fyrqo::AppBuilder) -> fyrqo::AppBuilder {
    let mut r = Route::new("/page");
    r.page = Some(page("PAGE"));
    b.route(r)
}

/// `env` in `init` has the variables of the process under the server's own, as on the TypeScript server.
#[tokio::test]
async fn init_gets_the_variables_of_the_process_under_the_servers_own() {
    // Cargo sets it for every test.
    let set = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    for own in [serde_json::json!({ "DB": "one" }), serde_json::json!({ "DB": "one", "CARGO_MANIFEST_DIR": "mine" })] {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let kept = seen.clone();
        let app = with_page(App::builder())
            .init(Arc::new(move |input: Value| {
                let env = input.get("env");
                kept.lock().unwrap().extend(["DB", "CARGO_MANIFEST_DIR"].map(|name| env.get(name).to_js_string()));
                Box::pin(async { Ok(Value::Undefined) })
            }))
            .build()
            .unwrap();
        let expected = own.get("CARGO_MANIFEST_DIR").and_then(|v| v.as_str()).unwrap_or(&set).to_string();
        let s = server(app, serde_json::json!({ "env": own }));
        assert!(text(s.fetch(get("/page", &[]), None).await).await.contains("PAGE"));
        assert_eq!(*seen.lock().unwrap(), ["one".to_string(), expected]);
    }
}

#[tokio::test]
async fn ready_waits_for_init_and_liveness_does_not() {
    let gate = Arc::new(tokio::sync::Notify::new());
    let runs = Arc::new(AtomicUsize::new(0));
    let (g, n) = (gate.clone(), runs.clone());
    let app = with_page(App::builder())
        .init(Arc::new(move |input: Value| {
            let (g, n) = (g.clone(), n.clone());
            Box::pin(async move {
                assert_eq!(input.get("env").get("DB").to_js_string(), "one");
                n.fetch_add(1, Ordering::SeqCst);
                g.notified().await;
                Ok(Value::Undefined)
            })
        }))
        .build()
        .unwrap();
    let s = server(app, serde_json::json!({ "health": true, "env": { "DB": "one" } }));
    let r = s.fetch(get("/_fyrqo/ready", &[]), None).await;
    assert_eq!(r.status(), 503);
    assert_eq!(text(r).await, r#"{"status":"starting"}"#);
    assert_eq!(s.fetch(get("/_fyrqo/health", &[]), None).await.status(), 200);
    // A request that comes in while init runs waits for it.
    let waiting = tokio::spawn({
        let s = s.clone();
        async move { text(s.fetch(get("/page", &[]), None).await).await }
    });
    tokio::task::yield_now().await;
    while runs.load(Ordering::SeqCst) == 0 {
        tokio::task::yield_now().await;
    }
    gate.notify_one();
    assert!(waiting.await.unwrap().contains("PAGE"));
    let r = s.fetch(get("/_fyrqo/ready", &[]), None).await;
    assert_eq!(r.status(), 200);
    assert_eq!(text(r).await, r#"{"status":"ready"}"#);
    assert_eq!(runs.load(Ordering::SeqCst), 1);
    s.drain();
    assert_eq!(text(s.fetch(get("/_fyrqo/ready", &[]), None).await).await, r#"{"status":"draining"}"#);
}

#[tokio::test]
async fn ready_at_once_without_init_and_a_custom_path() {
    let s = server(App::builder().build().unwrap(), serde_json::json!({ "health": { "readyPath": "/readyz" } }));
    assert_eq!(s.fetch(get("/readyz", &[]), None).await.status(), 200);
}

#[tokio::test]
async fn an_init_that_fails_keeps_the_instance_out_of_rotation() {
    let app = with_page(App::builder())
        .init(Arc::new(|_| Box::pin(async { Err(fyrqo::Error::Other("no database".into())) })))
        .build()
        .unwrap();
    let s = server(app, serde_json::json!({ "health": true }));
    assert!(!s.start().await);
    let r = s.fetch(get("/_fyrqo/ready", &[]), None).await;
    assert_eq!(r.status(), 503);
    assert_eq!(text(r).await, r#"{"status":"failed"}"#);
    assert_eq!(s.fetch(get("/page", &[]), None).await.status(), 503);
}

#[tokio::test]
async fn metrics_count_by_method_and_status_with_durations_and_isr_states() {
    let s = server(with_page(App::builder()).build().unwrap(), serde_json::json!({ "metrics": true, "health": true }));
    s.fetch(get("/page", &[]), None).await;
    s.fetch(get("/page", &[]), None).await;
    s.fetch(get("/missing", &[]), None).await;
    s.fetch(get("/_fyrqo/health", &[]), None).await;
    let r = s.fetch(get("/_fyrqo/metrics", &[]), None).await;
    assert_eq!(r.headers()["content-type"], "text/plain; version=0.0.4; charset=utf-8");
    let t = text(r).await;
    assert!(t.contains("fyrqo_requests_total{method=\"GET\",route=\"/page\",status=\"200\"} 2\n"), "{t}");
    assert!(t.contains("fyrqo_requests_total{method=\"GET\",route=\"\",status=\"404\"} 1\n"), "{t}");
    assert!(t.contains("fyrqo_request_duration_seconds_bucket{le=\"+Inf\"} 3\n"), "{t}");
    assert!(t.contains("fyrqo_request_duration_seconds_bucket{le=\"10\"} 3\n"), "{t}");
    assert!(t.contains("fyrqo_request_duration_seconds_count 3\n"), "{t}");
    assert!(t.contains("fyrqo_isr_total{state=\"MISS\"} 0\n"), "{t}");
    // The scrape itself doesn't count.
    assert!(t.contains("fyrqo_requests_in_flight 0\n"), "{t}");
}

#[tokio::test]
async fn metrics_are_off_by_default_and_want_the_token_when_one_is_set() {
    let off = server(with_page(App::builder()).build().unwrap(), serde_json::json!({}));
    assert_eq!(off.fetch(get("/_fyrqo/metrics", &[]), None).await.status(), 404);
    let custom =
        server(App::builder().build().unwrap(), serde_json::json!({ "metrics": { "path": "/m", "buckets": [0.5] } }));
    let t = text(custom.fetch(get("/m", &[]), None).await).await;
    assert!(t.contains("fyrqo_request_duration_seconds_bucket{le=\"0.5\"} 0\n"), "{t}");
    assert!(!t.contains("le=\"10\""));
    let locked = server(
        App::builder().build().unwrap(),
        serde_json::json!({ "metrics": true, "env": { "FYRQO_METRICS_TOKEN": "s3cret" } }),
    );
    assert_eq!(locked.fetch(get("/_fyrqo/metrics", &[]), None).await.status(), 404);
    assert_eq!(locked.fetch(get("/_fyrqo/metrics", &[("authorization", "Bearer nope!!")]), None).await.status(), 404);
    assert_eq!(locked.fetch(get("/_fyrqo/metrics", &[("authorization", "Bearer s3cret")]), None).await.status(), 200);
}

#[tokio::test]
async fn profile_is_off_by_default_and_serves_readings_and_heap_profiles_only_with_the_token() {
    let off = server(App::builder().build().unwrap(), serde_json::json!({}));
    assert_eq!(off.fetch(get("/_fyrqo/profile", &[]), None).await.status(), 404);
    let open = server(App::builder().build().unwrap(), serde_json::json!({ "profile": true, "metrics": true }));
    let r = open.fetch(get("/_fyrqo/profile", &[]), None).await;
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v: serde_json::Value = serde_json::from_str(&text(r).await).unwrap();
    assert_eq!(v["runtime"], "rust");
    #[cfg(target_os = "linux")]
    assert!(v["rss"].as_u64().unwrap() > 0 && v["peakRss"].as_u64().unwrap() >= v["rss"].as_u64().unwrap(), "{v}");
    // The profile is not traffic.
    let scrape = text(open.fetch(get("/_fyrqo/metrics", &[]), None).await).await;
    assert!(!scrape.contains("status=\"200\""), "{scrape}");
    // No token in production: no heap profile (it would hold the heap's contents).
    assert_eq!(open.fetch(get("/_fyrqo/profile?heap", &[]), None).await.status(), 404);
    let locked = server(
        App::builder().build().unwrap(),
        serde_json::json!({ "profile": { "path": "/p" }, "env": { "FYRQO_PROFILE_TOKEN": "s3cret" } }),
    );
    assert_eq!(locked.fetch(get("/p", &[]), None).await.status(), 404);
    assert_eq!(locked.fetch(get("/p?heap", &[("authorization", "Bearer nope!!")]), None).await.status(), 404);
    assert_eq!(locked.fetch(get("/p", &[("authorization", "Bearer s3cret")]), None).await.status(), 200);
    // A build without the heap profiler says how to get one (the profiling build is `a_profiling_build_…`).
    #[cfg(not(feature = "memory-profile"))]
    {
        let heap = locked.fetch(get("/p?heap", &[("authorization", "Bearer s3cret")]), None).await;
        assert_eq!(heap.status(), 404);
        assert!(text(heap).await.contains("server.profile.heap"));
    }
}

/// The two profilers don't get on, and they are the process's: one test at a time.
#[cfg(any(feature = "memory-profile", feature = "cpu-profile"))]
static PROFILERS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A `memory-profile` build: dhat counts allocations, and each heap profile covers the time since the last.
#[cfg(feature = "memory-profile")]
#[tokio::test]
async fn a_profiling_build_serves_dhat_profiles() {
    let _alone = PROFILERS.lock().await;
    let file = std::env::temp_dir().join(format!("fyrqo-dhat-{}.json", std::process::id()));
    fyrqo_server::profile::heap::start(file.clone());
    let s = server(
        with_page(App::builder()).build().unwrap(),
        serde_json::json!({ "profile": true, "env": { "FYRQO_PROFILE_TOKEN": "t" } }),
    );
    s.fetch(get("/page", &[]), None).await;
    let auth = [("authorization", "Bearer t")];
    let v: serde_json::Value =
        serde_json::from_str(&text(s.fetch(get("/_fyrqo/profile", &auth), None).await).await).unwrap();
    assert!(v["heap"]["totalBlocks"].as_u64().unwrap() > 0, "{v}");
    let r = s.fetch(get("/_fyrqo/profile?heap", &auth), None).await;
    assert_eq!(r.status(), 200);
    assert!(r.headers()["content-disposition"].to_str().unwrap().ends_with(".dhat.json\""));
    let profile: serde_json::Value = serde_json::from_str(&text(r).await).unwrap();
    assert_eq!(profile["dhatFileVersion"], 2);
    // With both profilers a CPU profile could stop the whole server.
    #[cfg(feature = "cpu-profile")]
    {
        let r = s.fetch(get("/_fyrqo/profile?cpu=0.05", &auth), None).await;
        assert_eq!(r.status(), 501);
        assert!(text(r).await.contains("server.profile.heap"));
    }
    fyrqo_server::profile::heap::stop();
    let _ = std::fs::remove_file(file);
}

/// CPU profiles (`?cpu=<seconds>`): the same cases as `packages/fyrqo/test/serve/cpu-profile.test.ts`.
#[tokio::test]
async fn cpu_profiles_want_the_token_and_bounded_seconds() {
    let env = serde_json::json!({ "FYRQO_PROFILE_TOKEN": "s3cret" });
    let auth = [("authorization", "Bearer s3cret")];
    // `profile` off: nothing answers at the path.
    let off = server(App::builder().build().unwrap(), serde_json::json!({}));
    assert_eq!(off.fetch(get("/_fyrqo/profile?cpu=1", &auth), None).await.status(), 404);
    // With the token set, the whole endpoint wants it.
    let locked = server(App::builder().build().unwrap(), serde_json::json!({ "profile": true, "env": env }));
    assert_eq!(locked.fetch(get("/_fyrqo/profile?cpu=1", &[]), None).await.status(), 404);
    let wrong = [("authorization", "Bearer nope!!")];
    assert_eq!(locked.fetch(get("/_fyrqo/profile?cpu=1", &wrong), None).await.status(), 404);
    // No token in production: the readings yes, CPU profiles (the app's code paths) no.
    let open = server(App::builder().build().unwrap(), serde_json::json!({ "profile": true }));
    let none = open.fetch(get("/_fyrqo/profile?cpu=1", &[]), None).await;
    assert_eq!(none.status(), 404);
    assert_eq!(text(none).await, "CPU profiles need FYRQO_PROFILE_TOKEN outside dev.");
    // The seconds are bounded, by the same rule as `fyrqo/serve`.
    // Encoded, a bad value is still bad: ` 5`, `-1`, `1e1`.
    for bad in ["0", "-1", "abc", "1e1", "%205", "%2D1", "1%651", "5.", "61", "inf", "NaN"] {
        let r = locked.fetch(get(&format!("/_fyrqo/profile?cpu={bad}"), &auth), None).await;
        assert_eq!(r.status(), 400, "{bad}");
        assert!(text(r).await.contains("at most 60"), "{bad}");
    }
    assert_eq!(fyrqo_server::profile::cpu_seconds("", 60), Some(5.0));
    assert_eq!(fyrqo_server::profile::cpu_seconds("0.25", 60), Some(0.25));
    assert_eq!(fyrqo_server::profile::cpu_seconds("60", 60), Some(60.0));
    assert_eq!(fyrqo_server::profile::cpu_seconds("60.5", 60), None);
    // `profile.cpuMaxSeconds` sets the bound.
    let short =
        server(App::builder().build().unwrap(), serde_json::json!({ "profile": { "cpuMaxSeconds": 2 }, "env": env }));
    let r = short.fetch(get("/_fyrqo/profile?cpu=3", &auth), None).await;
    assert_eq!(r.status(), 400);
    assert_eq!(text(r).await, "?cpu takes the seconds to sample: more than 0 and at most 2.");
    assert_eq!(fyrqo_server::profile::cpu_seconds("2.5", 2), None);
    // The query is percent-decoded, as `URLSearchParams` does: `?cpu=%35` is 5 seconds, and `?cpu=%30.%35` 0.5.
    // Past the bounds check either way: without the profiler 501, with it a profile (the 409 test runs one).
    #[cfg(not(feature = "cpu-profile"))]
    for encoded in ["%35", "%30.%35", "0%2E5"] {
        let r = locked.fetch(get(&format!("/_fyrqo/profile?cpu={encoded}"), &auth), None).await;
        assert_eq!(r.status(), 501, "{encoded}");
    }
    // A build without the CPU profiler says how to get one (the profiling build is `a_cpu_profiling_build_…`).
    #[cfg(not(feature = "cpu-profile"))]
    {
        let r = locked.fetch(get("/_fyrqo/profile?cpu=1", &auth), None).await;
        assert_eq!(r.status(), 501);
        assert_eq!(r.headers()["cache-control"], "no-store");
        assert!(text(r).await.contains("server.profile.cpu"));
    }
}

/// A `cpu-profile` build: pprof samples the process for the seconds asked, one profile at a time.
#[cfg(feature = "cpu-profile")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cpu_profiling_build_serves_pprof_profiles_one_at_a_time() {
    use std::io::Read;
    let _alone = PROFILERS.lock().await;
    let s = server(
        App::builder().build().unwrap(),
        serde_json::json!({ "profile": true, "env": { "FYRQO_PROFILE_TOKEN": "t" } }),
    );
    let auth = [("authorization", "Bearer t")];
    let busy = std::thread::spawn(|| {
        // Something to sample: half of the time in this code and half in the system's library, however fast either is.
        let part = std::time::Duration::from_millis(5);
        let end = std::time::Instant::now() + std::time::Duration::from_millis(400);
        let (mut x, from, mut to) = (0f64, vec![1u8; 1 << 20], vec![0u8; 1 << 20]);
        while std::time::Instant::now() < end {
            let began = std::time::Instant::now();
            while began.elapsed() < part {
                for _ in 0..10_000 {
                    x = std::hint::black_box((x + 1.0).sqrt());
                }
            }
            let began = std::time::Instant::now();
            while began.elapsed() < part {
                std::hint::black_box(&mut to).copy_from_slice(std::hint::black_box(&from));
            }
        }
        x
    });
    let (first, second) = tokio::join!(s.fetch(get("/_fyrqo/profile?cpu=0.5", &auth), None), async {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        s.fetch(get("/_fyrqo/profile?cpu=1", &auth), None).await
    });
    let _ = busy.join();
    assert_eq!(second.status(), 409);
    assert_eq!(text(second).await, "A CPU profile is already running; ask again when it ends.");
    assert_eq!(first.status(), 200);
    assert_eq!(first.headers()["content-type"], "application/octet-stream");
    assert_eq!(first.headers()["cache-control"], "no-store");
    let disposition = first.headers()["content-disposition"].to_str().unwrap().to_string();
    assert!(disposition.starts_with("attachment; filename=\"fyrqo-rust-") && disposition.ends_with(".pb.gz\""));
    let gz = first.into_body().bytes(None).await.unwrap();
    let mut proto = Vec::new();
    flate2::read::GzDecoder::new(&gz[..]).read_to_end(&mut proto).unwrap();
    // pprof's sample types are in the profile's string table.
    let has = |needle: &[u8]| proto.windows(needle.len()).any(|w| w == needle);
    assert!(has(b"samples") && has(b"nanoseconds"), "{} bytes", proto.len());
    // The samples in the system's library are there too: without them every other share is too large.
    #[cfg(all(target_os = "linux", target_env = "gnu", any(target_arch = "x86_64", target_arch = "aarch64")))]
    assert!(has(b"libc.so.6") && has(b"all threads"));
    // Once it ended, the next one runs; its seconds percent-encoded (`0.05`) read as `URLSearchParams` reads them.
    assert_eq!(s.fetch(get("/_fyrqo/profile?cpu=0%2E05", &auth), None).await.status(), 200);
}
