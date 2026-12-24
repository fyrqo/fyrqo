//! Serves a [Fyrqo](https://www.fyrqo.com) app inside a Tauri 2 app, in-process and offline:
//!
//! - [`Handler`]: answers a custom URI scheme (`fyrqo://localhost/...`) with the same stack as
//!   `fyrqo-server`: static files from the bundled `client/` dir, pages, API routes, the response cache. It runs the
//!   app's jobs and schedules, too.
//! - [`Bridge`]: realtime channels over Tauri IPC (commands in, a Tauri `Channel` out), since a
//!   custom protocol cannot stream.
//!
//! The crate does not depend on `tauri`; `fyrqo tauri init` writes the few lines of glue into
//! `src-tauri/src/lib.rs`.

use futures_util::StreamExt;
use fyrqo::{App, AppBuilder, Value};
use fyrqo_server::jobs::Jobs;
use fyrqo_server::spec::JobsMode;
use fyrqo_server::{ServeOptions, Server};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// The scheme the app is served on (`fyrqo://localhost`; `http://fyrqo.localhost` on Windows
/// and Android, where WebViews map custom schemes that way).
pub const SCHEME: &str = "fyrqo";

/// The URL the main window opens.
pub fn start_url() -> &'static str {
    if cfg!(any(windows, target_os = "android")) { "http://fyrqo.localhost/" } else { "fyrqo://localhost/" }
}

/// Answers custom-protocol requests for one app, and runs its jobs and schedules from the first one on.
pub struct Handler {
    app: Arc<App>,
    server: Arc<Server>,
    jobs: Arc<Jobs>,
    jobs_mode: JobsMode,
    started: AtomicBool,
}

impl Handler {
    /// Loads the app from a bundled `dist` copy (`server/*.json` + `client/`), as resources.
    pub fn load(builder: AppBuilder, dist: &Path) -> std::io::Result<Handler> {
        Handler::loaded(builder, dist, HashMap::new())
    }

    /// [`Handler::load`] for an app that keeps data. `data` is a folder of this user's (Tauri's `app_data_dir()`), made
    /// when it is missing. It becomes the working directory: there the relative paths of the app's stores and files
    /// start, as they do on a server. The key of the app's sessions is made there once, unless the environment has it.
    pub fn load_in(builder: AppBuilder, dist: &Path, data: &Path) -> std::io::Result<Handler> {
        // Relative ones start where the app does, not in the new working directory.
        let (dist, data) = (std::path::absolute(dist)?, std::path::absolute(data)?);
        std::fs::create_dir_all(&data)?;
        std::env::set_current_dir(&data)?;
        let mut env = HashMap::new();
        if let Some(name) = session_variable(&dist)?
            && std::env::var_os(&name).is_none_or(|key| key.is_empty())
        {
            env.insert(name, session_key(&data.join(SESSION_KEY))?);
        }
        Handler::loaded(builder, &dist, env)
    }

    fn loaded(builder: AppBuilder, dist: &Path, env: HashMap<String, String>) -> std::io::Result<Handler> {
        let app = Arc::new(fyrqo_server::start::load(builder, dist)?);
        let mut options = fyrqo_server::start::serve_options(dist)?;
        // In-process: nothing to compress, no proxies, no request ids.
        options.compression = Some(serde_json::Value::Bool(false));
        options.env.extend(env);
        Ok(Handler::new(app, options))
    }

    pub fn new(app: Arc<App>, options: ServeOptions) -> Handler {
        let jobs_mode = options.jobs.unwrap_or(JobsMode::On);
        let server = Arc::new(Server::new(app.clone(), options));
        Handler { app, server, jobs: Arc::default(), jobs_mode, started: AtomicBool::new(false) }
    }

    pub fn app(&self) -> &Arc<App> {
        &self.app
    }

    /// Runs `onStart`, then `init`, then the jobs and schedules, as a server does. Requests wait for `onStart`. When it
    /// fails, the request at hand tries again and logs why, and so does the next one.
    async fn start(&self) {
        if self.started.load(Ordering::SeqCst) {
            return;
        }
        // In a task of its own it goes on when the window waits no longer.
        let server = self.server.clone();
        let ran = tokio::spawn(async move { server.on_start().await }).await;
        if matches!(ran, Ok(Ok(()))) && !self.started.swap(true, Ordering::SeqCst) {
            fyrqo_server::host::start_init(&self.server, self.jobs.clone(), self.jobs_mode);
        }
    }

    /// The app closes: running jobs and what goes on after an answer may end (`server.shutdown.timeout`), then `onStop`
    /// runs.
    pub async fn stop(&self) {
        fyrqo_server::host::stop_work(&self.server, &self.jobs).await;
    }

    /// One request from the WebView; the body is buffered (custom protocols don't stream). On Android a request that
    /// sends data answers 501: its body never gets here.
    pub async fn respond(&self, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
        // The first request comes with the window, on the runtime that the jobs need.
        self.start().await;
        if cfg!(target_os = "android") && lost_body(&request) {
            return refuse_body();
        }
        let (mut parts, body) = request.into_parts();
        // Windows/Android requests arrive as http://fyrqo.localhost: the app sees one origin.
        if parts.headers.get(http::header::HOST).is_none()
            && let Some(host) = parts.uri.host().map(str::to_string)
            && let Ok(v) = http::HeaderValue::from_str(&host)
        {
            parts.headers.insert(http::header::HOST, v);
        }
        let request = http::Request::from_parts(parts, fyrqo::Body::from(body));
        let response = self.server.fetch(request, None).await;
        let (parts, body) = response.into_parts();
        let bytes = body.bytes(None).await.map(|b| b.to_vec()).unwrap_or_default();
        http::Response::from_parts(parts, bytes)
    }
}

/// The file of a user's session key, in the app's data folder.
const SESSION_KEY: &str = "session.key";

/// The variable that holds the app's session keys. None for an app without sessions.
fn session_variable(dist: &Path) -> std::io::Result<Option<String>> {
    let options = std::fs::read_to_string(dist.join("server").join("options.json"))?;
    let options = fyrqo::AppOptions::from_json(&options).map_err(std::io::Error::other)?;
    Ok(options.session.map(|s| s.secret_env.unwrap_or_else(|| fyrqo::defaults::SESSION_SECRET_ENV.to_string())))
}

/// The key in `file`. The app's first start on this computer makes it, readable for its user alone.
fn session_key(file: &Path) -> std::io::Result<String> {
    const BYTES: usize = 32;
    if let Ok(key) = std::fs::read_to_string(file)
        && key.len() == 2 * BYTES
    {
        return Ok(key);
    }
    let key = fyrqo::random::hex(BYTES).ok_or_else(|| std::io::Error::other("this system gives no random numbers"))?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file)?.write_all(key.as_bytes())?;
    Ok(key)
}

/// Whether a request announces a body that is not there: Android's WebView hands requests over without their bodies.
fn lost_body(request: &http::Request<Vec<u8>>) -> bool {
    let headers = request.headers();
    request.body().is_empty()
        && !matches!(*request.method(), http::Method::GET | http::Method::HEAD)
        && (headers.contains_key(http::header::CONTENT_TYPE)
            || headers.get(http::header::CONTENT_LENGTH).is_some_and(|length| length != "0"))
}

/// The answer to it. Run without its data, the route would store an empty record or blame the visitor.
fn refuse_body() -> http::Response<Vec<u8>> {
    let mut refused = http::Response::new(fyrqo::defaults::TAURI_ANDROID_BODY.as_bytes().to_vec());
    *refused.status_mut() = http::StatusCode::NOT_IMPLEMENTED;
    let text = http::HeaderValue::from_static("text/plain; charset=utf-8");
    refused.headers_mut().insert(http::header::CONTENT_TYPE, text);
    refused
}

/// Realtime channels over IPC: `open` → frames to `send_frame`; `message` with client frames;
/// `close` when the page goes away.
#[derive(Default)]
pub struct Bridge {
    sessions: Mutex<HashMap<u64, Arc<fyrqo::realtime::Session>>>,
    next: AtomicU64,
}

/// What `open` reports when the channel refuses the connection or does not exist.
#[derive(Debug, Clone, PartialEq)]
pub struct Refused {
    pub status: u16,
    /// The RFC 9457 problem body (JSON).
    pub problem: String,
}

impl Bridge {
    pub fn new() -> Bridge {
        Bridge::default()
    }

    /// Opens channel `name` for `url` (the page's URL with the channel query); every frame for
    /// the client goes to `send_frame` (a Tauri `Channel<String>` in the glue).
    pub async fn open(
        &self,
        handler: &Handler,
        name: &str,
        url: &str,
        send_frame: impl Fn(String) + Send + 'static,
    ) -> Result<u64, Refused> {
        let Some(channel) = handler.app.channel(name) else {
            let problem = Value::object([
                ("type", Value::str("about:blank")),
                ("title", Value::str("Not Found")),
                ("status", Value::Number(404.0)),
            ]);
            return Err(Refused { status: 404, problem: problem.to_json().unwrap_or_default() });
        };
        let url = fyrqo::Url::parse(url).unwrap_or_else(|| fyrqo::Url::new("fyrqo", "localhost", "/"));
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
        let locals = Value::Object(Arc::new(fyrqo::js::Object::new()));
        // On the server's platform (its `env`, time and `fetch`) for the whole connection.
        let opening = std::pin::pin!(fyrqo::realtime::connect(&channel, url, locals, now));
        match fyrqo::platform::scope(handler.server.platform(), opening).await {
            Ok((session, mut frames)) => {
                let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
                if let Ok(mut all) = self.sessions.lock() {
                    all.insert(id, session);
                }
                tokio::spawn(async move {
                    while let Some(frame) = frames.next().await {
                        send_frame(frame);
                    }
                });
                Ok(id)
            }
            Err(response) => {
                let status = response.status().as_u16();
                let body = response.into_body().bytes(None).await.unwrap_or_default();
                Err(Refused { status, problem: String::from_utf8_lossy(&body).into_owned() })
            }
        }
    }

    /// A frame from the client.
    pub async fn message(&self, handler: &Handler, id: u64, frame: &str) {
        let session = self.sessions.lock().ok().and_then(|s| s.get(&id).cloned());
        if let Some(s) = session {
            let max = fyrqo::realtime::max_message_bytes(handler.app.realtime_options());
            s.receive(frame, max).await;
        }
    }

    /// Ends a session: what its page sent is handled, then the channel's `leave` runs.
    pub async fn close(&self, id: u64) {
        let session = self.sessions.lock().ok().and_then(|mut s| s.remove(&id));
        if let Some(s) = session {
            s.left().await;
        }
    }
}

/// Where `fyrqo build` puts the bundled copy, relative to Tauri's resource dir.
pub fn dist_in(resource_dir: &Path) -> PathBuf {
    resource_dir.join("fyrqo")
}

#[cfg(test)]
mod tests {
    use super::{lost_body, refuse_body};

    #[test]
    fn a_request_that_lost_its_body_is_refused() {
        let request = |method: &str, header: Option<(&str, &str)>, body: &[u8]| {
            let mut r = http::Request::builder().method(method).uri("http://fyrqo.localhost/notes");
            if let Some((name, value)) = header {
                r = r.header(name, value);
            }
            r.body(body.to_vec()).unwrap()
        };
        let form = Some(("content-type", "application/x-www-form-urlencoded"));
        assert!(lost_body(&request("POST", form, b"")));
        assert!(lost_body(&request("PUT", Some(("content-type", "application/json")), b"")));
        assert!(lost_body(&request("POST", Some(("content-length", "12")), b"")));
        // Nothing to lose: no body was sent, or it is there.
        assert!(!lost_body(&request("POST", None, b"")));
        assert!(!lost_body(&request("DELETE", Some(("content-length", "0")), b"")));
        assert!(!lost_body(&request("GET", form, b"")));
        assert!(!lost_body(&request("POST", form, b"title=Milk")));

        let refused = refuse_body();
        assert_eq!(refused.status(), 501);
        assert!(String::from_utf8_lossy(refused.body()).starts_with("Android's WebView does not pass on the body"));
    }
}
