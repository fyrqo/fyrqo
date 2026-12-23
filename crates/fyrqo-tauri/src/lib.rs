//! Serves a [Fyrqo](https://www.fyrqo.com) app inside a Tauri 2 app, in-process and offline:
//!
//! - [`Handler`]: answers a custom URI scheme (`fyrqo://localhost/...`) with the same stack as
//!   `fyrqo-server`: static files from the bundled `client/` dir, pages, API routes, the response cache.
//! - [`Bridge`]: realtime channels over Tauri IPC (commands in, a Tauri `Channel` out), since a
//!   custom protocol cannot stream.
//!
//! The crate does not depend on `tauri`; `fyrqo tauri init` writes the few lines of glue into
//! `src-tauri/src/lib.rs`.

use futures_util::StreamExt;
use fyrqo::{App, AppBuilder, Value};
use fyrqo_server::{ServeOptions, Server};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// The scheme the app is served on (`fyrqo://localhost`; `http://fyrqo.localhost` on Windows
/// and Android, where WebViews map custom schemes that way).
pub const SCHEME: &str = "fyrqo";

/// The URL the main window opens.
pub fn start_url() -> &'static str {
    if cfg!(any(windows, target_os = "android")) { "http://fyrqo.localhost/" } else { "fyrqo://localhost/" }
}

/// Answers custom-protocol requests for one app.
pub struct Handler {
    app: Arc<App>,
    server: Server,
}

impl Handler {
    /// Loads the app from a bundled `dist` copy (`server/*.json` + `client/`), as resources.
    pub fn load(builder: AppBuilder, dist: &Path) -> std::io::Result<Handler> {
        let app = Arc::new(fyrqo_server::start::load(builder, dist)?);
        let mut options = fyrqo_server::start::serve_options(dist)?;
        // In-process: nothing to compress, no proxies, no request ids.
        options.compression = Some(serde_json::Value::Bool(false));
        Ok(Handler::new(app, options))
    }

    pub fn new(app: Arc<App>, options: ServeOptions) -> Handler {
        let server = Server::new(app.clone(), options);
        Handler { app, server }
    }

    pub fn app(&self) -> &Arc<App> {
        &self.app
    }

    /// One request from the WebView; the body is buffered (custom protocols don't stream).
    pub async fn respond(&self, request: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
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

    /// Ends a session (runs the channel's `leave`).
    pub async fn close(&self, id: u64) {
        let session = self.sessions.lock().ok().and_then(|mut s| s.remove(&id));
        if let Some(s) = session {
            s.close().await;
        }
    }
}

/// Where `fyrqo build` puts the bundled copy, relative to Tauri's resource dir.
pub fn dist_in(resource_dir: &Path) -> PathBuf {
    resource_dir.join("fyrqo")
}
