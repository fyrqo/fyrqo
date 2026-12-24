//! What an app in a window has of its own: jobs and schedules that run, an end, and a folder for its data. Its working
//! directory changes, so these tests have a process to themselves.

use fyrqo::jobs::job_fn;
use fyrqo::{App, AppBuilder, Method, Value};
use fyrqo_tauri::Handler;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A bundled `dist` with these options, and the folder it is in.
fn bundled(name: &str, options: &serde_json::Value) -> (PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!("fyrqo-{name}-{}", std::process::id()));
    let dist = root.join("dist");
    std::fs::create_dir_all(dist.join("server")).unwrap();
    std::fs::create_dir_all(dist.join("client")).unwrap();
    std::fs::write(dist.join("server").join("manifest.json"), "{}").unwrap();
    std::fs::write(dist.join("server").join("options.json"), options.to_string()).unwrap();
    (root, dist)
}

async fn get(handler: &Handler, path: &str) -> (u16, String) {
    let request = http::Request::builder().uri(format!("fyrqo://localhost{path}")).body(Vec::new()).unwrap();
    let answer = handler.respond(request).await;
    (answer.status().as_u16(), String::from_utf8_lossy(answer.body()).into_owned())
}

/// Waits for `count` to be `wanted`.
async fn reaches(what: &str, count: &AtomicU64, wanted: u64) {
    let there = async {
        while count.load(Ordering::SeqCst) != wanted {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let found = tokio::time::timeout(Duration::from_secs(10), there).await;
    assert!(found.is_ok(), "{what}: {} of {wanted}", count.load(Ordering::SeqCst));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_delayed_job_runs_in_an_open_app_and_its_hooks_in_their_order() {
    let ran = Arc::new(AtomicU64::new(0));
    let runs = ran.clone();
    let told = Arc::new(Mutex::new(Vec::new()));
    let hook = |name: &'static str, takes: u64| {
        let told = told.clone();
        move |_: Value| -> fyrqo::BoxFuture<'static, fyrqo::Result<Value>> {
            let told = told.clone();
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(takes)).await;
                told.lock().unwrap().push(name);
                Ok(Value::Undefined)
            })
        }
    };
    let app = App::builder()
        .job(
            "sync",
            job_fn(move |_, _| {
                runs.fetch_add(1, Ordering::SeqCst);
                async { Ok(Value::Undefined) }
            }),
        )
        .jobs_manifest(
            serde_json::from_value(serde_json::json!({ "jobs": { "sync": {
                "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 60_000, "concurrency": 1
            } } }))
            .unwrap(),
        )
        .api(Method::GET, "/api/later", |ctx| async move {
            let options = Value::object([("delay", Value::Number(200.0))]);
            ctx.jobs_send(&Value::str("sync"), &Value::Null, &options).await?;
            Ok(fyrqo::json(&serde_json::json!("sent")))
        })
        .on_start(Arc::new(hook("onStart", 50)))
        .init(Arc::new(hook("init", 0)))
        .on_stop(Arc::new(hook("onStop", 0)))
        .build()
        .unwrap();
    let handler = Handler::new(Arc::new(app), fyrqo_server::ServeOptions::default());
    assert_eq!(get(&handler, "/api/later").await, (200, "\"sent\"".into()));
    assert_eq!(ran.load(Ordering::SeqCst), 0, "not before its time");
    // No other request comes, and nothing else is sent.
    reaches("the job", &ran, 1).await;
    assert_eq!(*told.lock().unwrap(), ["onStart", "init"]);
    handler.stop().await;
    assert_eq!(*told.lock().unwrap(), ["onStart", "init", "onStop"]);
}

/// Counts its visits in the session, and in a file of the app.
fn counting() -> AppBuilder {
    App::builder().api(Method::GET, "/api/visits", |ctx| async move {
        let before = fyrqo::js::nullish(ctx.session_get("visits")?, || Value::Number(0.0));
        let visits = Value::Number(before.to_number() + 1.0);
        ctx.session_set("visits", &visits)?;
        ctx.files_put(&Value::str("visits.txt"), &visits, &Value::Undefined).await?;
        Ok(fyrqo::json(&visits.json_tree()?))
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_has_a_folder_for_its_data_and_a_session_key_of_its_own() {
    let options = serde_json::json!({
        "session": { "secretEnv": "APP_KEY_OF_THIS_TEST" },
        "data": { "files": { "driver": "fs", "path": "files" } },
    });
    let (root, dist) = bundled("app-data", &options);
    let data = root.join("user").join("com.example.notes");
    let key = |data: &Path| std::fs::read_to_string(data.join("session.key")).unwrap();

    let handler = Handler::load_in(counting(), &dist, &data).unwrap();
    assert_eq!(get(&handler, "/api/visits").await, (200, "1".into()));
    assert_eq!(std::fs::read_to_string(data.join("files").join("visits.txt")).unwrap(), "1");
    let first = key(&data);
    assert_eq!(first.len(), 64);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(data.join("session.key")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "only its user reads it");
    }

    // The next start has the same key, and another user has another.
    Handler::load_in(counting(), &dist, &data).unwrap();
    assert_eq!(key(&data), first);
    std::env::set_current_dir(&root).unwrap();
    Handler::load_in(counting(), Path::new("dist"), Path::new("user/com.example.notes")).unwrap();
    assert_eq!(key(&data), first, "the same folders, relative to where the app starts");
    let other = root.join("other").join("com.example.notes");
    Handler::load_in(counting(), &dist, &other).unwrap();
    assert_ne!(key(&other), first);
    // Half of a key, from a start that was cut off, is none.
    std::fs::write(data.join("session.key"), &first[..20]).unwrap();
    Handler::load_in(counting(), &dist, &data).unwrap();
    assert_eq!(key(&data).len(), 64);

    // Without sessions there is no key.
    let (plain, dist) = bundled("app-data-plain", &serde_json::json!({}));
    Handler::load_in(App::builder(), &dist, &plain.join("user")).unwrap();
    assert!(!plain.join("user").join("session.key").exists());
    std::env::set_current_dir(std::env::temp_dir()).unwrap();
    for folder in [root, plain] {
        std::fs::remove_dir_all(folder).unwrap();
    }
}
