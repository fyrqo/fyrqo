//! The `main` of a compiled Fyrqo app: reads the build's JSON files, then serves the app or
//! prerenders its static pages (`app prerender`).

use crate::platform::Host;
use crate::{ServeOptions, ServerPlatform};
use fyrqo::defaults::PRERENDER_ORIGIN;
use fyrqo::{AppBuilder, AppOptions, ClientManifest, Platform};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

/// How `main` ends after [`start`] or [`crate::run`]: what kept a server from its start is told in its own words, and the
/// exit code is 1. A `main` that returns the error itself prints it as Rust writes a value.
pub fn exit_code(result: std::io::Result<()>) -> ExitCode {
    let code = if let Err(e) = result {
        let said = e.to_string();
        eprintln!("{}{said}", if said.starts_with("[fyrqo]") { "" } else { "[fyrqo] " });
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    };
    fyrqo::log::flush();
    code
}

/// The build output directory: `FYRQO_DIST`, else the parent of the binary's directory
/// (`dist/server/app` → `dist`).
pub fn dist_dir() -> PathBuf {
    if let Ok(d) = std::env::var("FYRQO_DIST") {
        return d.into();
    }
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent()?.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("dist"))
}

fn read(dist: &Path, file: &str) -> std::io::Result<String> {
    std::fs::read_to_string(dist.join("server").join(file))
        .map_err(|e| std::io::Error::new(e.kind(), format!("{}: {e}", dist.join("server").join(file).display())))
}

fn invalid(file: &str, e: impl std::fmt::Display) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, format!("{file}: {e}"))
}

/// Builds the app with the manifest and options `fyrqo build` wrote.
pub fn load(builder: AppBuilder, dist: &Path) -> std::io::Result<fyrqo::App> {
    let manifest: ClientManifest =
        serde_json::from_str(&read(dist, "manifest.json")?).map_err(|e| invalid("manifest.json", e))?;
    let options = AppOptions::from_json(&read(dist, "options.json")?).map_err(|e| invalid("options.json", e))?;
    let mut builder = with_data(builder, options.data.clone().unwrap_or_default())?;
    // Channel contracts, when the app has channels.
    if dist.join("server").join("channels.json").exists() {
        let ch = serde_json::from_str(&read(dist, "channels.json")?).map_err(|e| invalid("channels.json", e))?;
        builder = builder.channel_schemas(ch);
    }
    // `route()` input schemas, when the app has any.
    if dist.join("server").join("operations.json").exists() {
        let ops = serde_json::from_str(&read(dist, "operations.json")?).map_err(|e| invalid("operations.json", e))?;
        builder = builder.operations(ops);
    }
    // The jobs' options and the schedules' zones, when the app has jobs.
    if dist.join("server").join("jobs.json").exists() {
        let jobs = serde_json::from_str(&read(dist, "jobs.json")?).map_err(|e| invalid("jobs.json", e))?;
        builder = builder.jobs_manifest(jobs);
    }
    // The copies the build rendered of routes with `prerender` and `revalidate`: the cache starts with them.
    if dist.join("server").join("seed.json").exists() {
        let seed = serde_json::from_str(&read(dist, "seed.json")?).map_err(|e| invalid("seed.json", e))?;
        builder = builder.seed(seed);
    }
    builder.manifest(manifest).options(options).build().map_err(|e| invalid("app", e))
}

/// A KV store of the `data` options: `None` for the in-memory default (and for Workers KV, which runs on Workers).
fn kv_store(o: &fyrqo::data::DriverOptions, what: &str) -> std::io::Result<Option<Arc<dyn fyrqo::data::KvStore>>> {
    use fyrqo::data::Driver;
    match o.driver {
        Driver::Memory => Ok(None),
        #[cfg(feature = "sqlite")]
        Driver::Sqlite => {
            let path = o.path.clone().unwrap_or_else(|| fyrqo::defaults::SQLITE_PATH.into());
            Ok(Some(Arc::new(crate::sqlite::SqliteKv::open(&path).map_err(|e| invalid(what, e))?)))
        }
        // Workers bindings: the native binary (here, prerendering) runs without them.
        Driver::CloudflareKv => {
            eprintln!("[fyrqo] {what}: cloudflare-kv runs on Workers only; memory KV here");
            Ok(None)
        }
        other => Err(invalid(what, format!("the {} driver is not available for kv", other.as_str()))),
    }
}

/// A database of the `data` options: `None` for D1, which runs on Workers.
fn database(o: &fyrqo::data::DriverOptions, what: &str) -> std::io::Result<Option<Arc<dyn fyrqo::data::Database>>> {
    use fyrqo::data::Driver;
    match o.driver {
        #[cfg(feature = "sqlite")]
        Driver::Sqlite => {
            let path = o.path.clone().unwrap_or_else(|| fyrqo::defaults::SQLITE_PATH.into());
            Ok(Some(Arc::new(crate::sqlite::Sqlite::open(&path).map_err(|e| invalid(what, e))?)))
        }
        Driver::D1 => {
            eprintln!("[fyrqo] {what}: d1 runs on Workers only; it is off here");
            Ok(None)
        }
        other => Err(invalid(what, format!("the {} driver is not available for db", other.as_str()))),
    }
}

/// Sets up `ctx.kv`, `ctx.db`, `ctx.files` and the named stores from the `data` options.
pub fn with_data(mut builder: AppBuilder, data: fyrqo::data::DataOptions) -> std::io::Result<AppBuilder> {
    use fyrqo::data::Driver;
    if let Some(kv) = data.kv.as_ref().map(|o| kv_store(o, "data.kv")).transpose()?.flatten() {
        builder = builder.kv(kv);
    }
    if let Some(db) = data.db.as_ref().map(|o| database(o, "data.db")).transpose()?.flatten() {
        builder = builder.db(db);
    }
    for (name, o) in data.kvs.iter().flatten() {
        // A named store is always there: the in-memory one where the driver gives none here.
        let kv = kv_store(o, &format!("data.kvs.{name}"))?;
        builder = builder.named_kv(name.clone(), kv.unwrap_or_else(|| Arc::new(fyrqo::data::MemoryKv::new())));
    }
    for (name, o) in data.dbs.iter().flatten() {
        if let Some(db) = database(o, &format!("data.dbs.{name}"))? {
            builder = builder.named_db(name.clone(), db);
        }
    }
    if let Some(files) = &data.files {
        match files.driver {
            Driver::Fs => {
                let dir = files.path.clone().unwrap_or_else(|| fyrqo::defaults::DATA_FILES_DIR.into());
                builder = builder.files(Arc::new(crate::file_store::FsFiles::new(dir)));
            }
            Driver::R2 => eprintln!("[fyrqo] data.files: r2 runs on Workers only; ctx.files is off here"),
            other => {
                return Err(invalid("data.files", format!("the {} driver is not available for files", other.as_str())));
            }
        }
    }
    Ok(builder)
}

/// Server options from `serve.json`, serving `dist/client` unless static files are off.
pub fn serve_options(dist: &Path) -> std::io::Result<ServeOptions> {
    let mut v: serde_json::Value = match read(dist, "serve.json") {
        Ok(s) => serde_json::from_str(&s).map_err(|e| invalid("serve.json", e))?,
        Err(_) => serde_json::json!({}),
    };
    if let Some(o) = v.as_object_mut() {
        match o.get_mut("static") {
            Some(serde_json::Value::Bool(false)) => {
                o.remove("static");
            }
            Some(serde_json::Value::Object(s)) => {
                s.entry("dir").or_insert_with(|| dist.join("client").to_string_lossy().into_owned().into());
            }
            _ => {
                o.insert("static".into(), serde_json::json!({ "dir": dist.join("client").to_string_lossy() }));
            }
        }
    }
    serde_json::from_value(v).map_err(|e| invalid("serve.json", e))
}

/// Runs `render` on the platform of build-time rendering: no `env` bindings, its own HTTP client for the pages' `fetch`,
/// and what runs beside the app, until `render` is done.
async fn at_build<T>(
    app: &fyrqo::App,
    render: impl AsyncFnOnce(Arc<ServerPlatform>) -> std::io::Result<T>,
) -> std::io::Result<T> {
    let host = Host::new(
        Arc::new(HashMap::new()),
        tokio_util::task::TaskTracker::new(),
        Arc::new(crate::outbound::Client::new(None)),
    );
    // Pages are written one after the other: one process of each does it.
    let program = app.program().map(|program| crate::beside::Turns::new(program, 1));
    if let Some(program) = &program {
        program.start().await.map_err(std::io::Error::other)?;
    }
    let beside = app.beside().map(|file| {
        let bun = std::env::var(fyrqo::defaults::ENV_BUN).ok().filter(|bun| !bun.is_empty());
        let pause = Duration::from_millis(fyrqo::defaults::WORKER_RESTART_DELAY);
        crate::beside::Beside::new(file, bun, pause, (1, 1), 0, ["1/1".into(), "1/1".into()])
    });
    if let Some(beside) = &beside {
        beside.start().await.map_err(std::io::Error::other)?;
    }
    let host = Host { beside: beside.clone(), program: program.clone(), ..host };
    let done = render(Arc::new(ServerPlatform::of(Arc::new(host)))).await;
    let deadline = tokio::time::Instant::now() + Duration::from_millis(fyrqo::defaults::SHUTDOWN_TIMEOUT);
    if let Some(beside) = beside {
        beside.stop(deadline).await;
    }
    if let Some(program) = program {
        program.stop(deadline).await;
    }
    done
}

/// Renders `paths` to HTML files in `client_dir` (`/about` → `about.html`), once per locale
/// with `i18n` (`/es/about.html`…); returns the root-relative paths of the files written.
pub async fn prerender(app: &fyrqo::App, paths: &[&str], client_dir: &Path) -> std::io::Result<Vec<String>> {
    at_build(app, async |platform| prerender_on(app, paths, client_dir, &(platform as Arc<dyn Platform>)).await).await
}

async fn prerender_on(
    app: &fyrqo::App,
    paths: &[&str],
    client_dir: &Path,
    platform: &Arc<dyn Platform>,
) -> std::io::Result<Vec<String>> {
    let mut done = Vec::new();
    for path in paths {
        for page in app.static_pages(path) {
            let url =
                if page.url.starts_with("http") { page.url.clone() } else { format!("{PRERENDER_ORIGIN}{}", page.url) };
            let (status, res) = app.render_static_with(&url, &page.headers, platform.clone()).await;
            if status != 200 {
                return Err(std::io::Error::other(format!("Prerendering {} returned {status}", page.url)));
            }
            let body = res.into_body().bytes(None).await.map_err(|e| std::io::Error::other(e.to_string()))?;
            let file = client_dir.join(&page.file);
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir)?;
            }
            std::fs::write(file, body)?;
            let bare = page.url.split('?').next().unwrap_or("");
            if page.url.starts_with('/') && page.file == fyrqo::router::file_for(bare, true) {
                done.push(page.url);
            }
        }
    }
    Ok(done)
}

/// A page or file for [`render`]: the URL path and the file it is written to (under `out`).
#[derive(serde::Deserialize)]
pub struct RenderJob {
    pub path: String,
    pub file: String,
    /// Request it as a page (`accept: text/html`).
    #[serde(default)]
    pub page: bool,
    /// The 404 page: any status is fine, and no route answers.
    #[serde(default)]
    pub any_status: bool,
    /// Request headers (`i18n` with `none` routing: the locale's cookie or `Accept-Language`).
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

/// Renders `jobs` to files under `out` (static site generation): complete HTML, streamed
/// regions included.
pub async fn render(app: &fyrqo::App, jobs: &[RenderJob], out: &Path) -> std::io::Result<usize> {
    render_answers(app, jobs, out).await?;
    Ok(jobs.len())
}

/// The headers of each endpoint's answer, by the job's file: a file keeps none of them.
type Answers = BTreeMap<String, Vec<(String, String)>>;

async fn render_answers(app: &fyrqo::App, jobs: &[RenderJob], out: &Path) -> std::io::Result<Answers> {
    at_build(app, async |platform| render_answers_on(app, jobs, out, &platform).await).await
}

async fn render_answers_on(
    app: &fyrqo::App,
    jobs: &[RenderJob],
    out: &Path,
    platform: &Arc<ServerPlatform>,
) -> std::io::Result<Answers> {
    let mut answers = Answers::new();
    for job in jobs {
        // An absolute URL: the address of the site, or a locale's domain (`i18n` with `domain` routing).
        let url =
            if job.path.starts_with("http") { job.path.clone() } else { format!("{PRERENDER_ORIGIN}{}", job.path) };
        let mut req = http::Request::builder()
            .uri(url)
            .extension(fyrqo::ctx::Prerender)
            .header("accept", if job.page { "text/html" } else { "*/*" });
        for (k, v) in &job.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let req = req.body(fyrqo::Body::Empty).map_err(|e| std::io::Error::other(e.to_string()))?;
        // Also in an app whose `/[year]` would answer there.
        let address = req.uri().path().trim_end_matches('/');
        let platform = if job.any_status { Arc::new(platform.without(address)) } else { platform.clone() };
        let res = app.fetch(req, platform).await;
        if res.status() != 200 && !job.any_status {
            return Err(std::io::Error::other(format!("Prerender {} returned {}", job.path, res.status())));
        }
        if !job.page {
            let said = res.headers().iter().filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string())));
            answers.insert(job.file.clone(), said.collect());
        }
        let body = res.into_body().bytes(None).await.map_err(|e| std::io::Error::other(e.to_string()))?;
        let file = out.join(&job.file);
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(file, body)?;
    }
    Ok(answers)
}

/// `main` for a compiled app. `app prerender` writes the prerendered pages and prints their
/// paths as JSON; `app render <dir> [<answers>]` renders the pages listed on stdin (static sites)
/// and writes the headers of the endpoints among them to `<answers>`, as JSON;
/// anything else serves the app (`--port`, `--host`, `--mode` apply).
pub fn start(builder: AppBuilder, prerender_paths: &[&str]) -> std::io::Result<()> {
    let dist = dist_dir();
    let app = load(builder, &dist)?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let build_rt = || crate::capacity::threads().build();
    if args.first().map(String::as_str) == Some("prerender") {
        let rt = build_rt()?;
        let out = args.get(1).map_or_else(|| dist.join("client"), PathBuf::from);
        let done = rt.block_on(prerender(&app, prerender_paths, &out))?;
        // The build reads this answer: one that can't be written is an error, not a lost log line.
        return writeln!(std::io::stdout(), "{}", serde_json::to_string(&done)?);
    }
    if args.first().map(String::as_str) == Some("render") {
        let rt = build_rt()?;
        let out = args.get(1).map_or_else(|| dist.join("static"), PathBuf::from);
        let mut input = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut input)?;
        let jobs: Vec<RenderJob> = serde_json::from_str(&input).map_err(|e| invalid("render jobs", e))?;
        let answers = rt.block_on(render_answers(&app, &jobs, &out))?;
        // In a file: the app may print too.
        if let Some(file) = args.get(2) {
            std::fs::write(file, serde_json::to_string(&answers)?)?;
        }
        return writeln!(std::io::stdout(), "{}", jobs.len());
    }
    let options = serve_options(&dist)?;
    // `workers` threads (RFC 0026): known before the runtime starts.
    let rt = crate::capacity::runtime(&options, &args)?;
    // A profiling build (`server.profile: { heap: true }`): the heap profile is written beside the binary when the
    // server stops, and served at the profile endpoint on request.
    #[cfg(feature = "memory-profile")]
    crate::profile::heap::start(dist.join("server").join("memory-profile.json"));
    rt.block_on(async move {
        let front = crate::beside::front::program(&dist);
        crate::host::serve_behind(front, Arc::new(app), options, args).await?.run().await;
        #[cfg(feature = "memory-profile")]
        crate::profile::heap::stop();
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Server;
    use fyrqo::app::handler_fn;
    use fyrqo::{Body, EndpointModule, Route};
    use http::HeaderValue;
    use serde_json::json;

    /// An endpoint that answers with these headers.
    fn endpoint(path: &str, headers: &'static [(&'static str, &'static str)]) -> Route {
        let mut module = EndpointModule::default();
        let answer = handler_fn(move |_| async move {
            let mut response = http::Response::new(Body::from("said"));
            for (name, value) in headers {
                response.headers_mut().append(*name, HeaderValue::from_static(value));
            }
            Ok(response)
        });
        module.handlers.insert("GET".into(), answer);
        let mut route = Route::new(path);
        route.endpoint = Some(module);
        route
    }

    /// The build's own side of it: `packages/fyrqo/test/cli/prerender.test.ts`.
    #[tokio::test]
    async fn the_file_of_an_endpoint_comes_with_the_headers_of_its_answer() {
        let feed = &[("content-type", "application/rss+xml"), ("cache-control", "public, max-age=600"), ("x-own", "1")];
        let options = json!({ "routes": { "exclude": [{ "path": "/internal" }] } });
        let app = |options: &str| {
            let app = AppBuilder::default().options(AppOptions::from_json(options).unwrap());
            let app =
                app.route(endpoint("/feed", feed)).route(endpoint("/plans.html", &[("content-type", "text/csv")]));
            app.route(endpoint("/internal/data.json", &[("link", "</a>"), ("link", "</b>")])).build().unwrap()
        };
        let dir = std::env::temp_dir().join(format!("fyrqo-answers-{}", std::process::id()));
        let jobs = ["feed", "plans.html", "internal/data.json"]
            .map(|file| json!({ "path": format!("/{file}"), "file": file, "page": false }));
        let jobs: Vec<RenderJob> = serde_json::from_value(json!(jobs)).unwrap();
        let answers = render_answers(&app("{}"), &jobs, &dir).await.unwrap();
        let said = |file: &str| -> Vec<(&str, &str)> {
            answers[file].iter().map(|(name, value)| (name.as_str(), value.as_str())).collect()
        };
        assert_eq!(said("feed"), feed);
        assert_eq!(said("internal/data.json"), [("link", "</a>"), ("link", "</b>")]);

        // As the build notes them for the server.
        let endpoints: HashMap<String, HashMap<String, String>> =
            answers.into_iter().map(|(file, said)| (format!("/{file}"), said.into_iter().collect())).collect();
        let rules = json!([{ "path": "/", "set": { "x-rule": "1", "cache-control": "no-cache" } }]);
        let files = json!({ "dir": dir.to_string_lossy(), "endpoints": endpoints, "headers": rules });
        let serve = ServeOptions::from_json(&json!({ "static": files }).to_string()).unwrap();
        let server = Server::new(Arc::new(app(&options.to_string())), serve);
        for (path, status, headers) in [
            ("/feed", 200, ["application/rss+xml", "public, max-age=600", "1", "1"]),
            // The rule counts where the endpoint says nothing itself.
            ("/plans.html", 200, ["text/csv", "no-cache", "", "1"]),
            // A route the deployment leaves out, and no file of the app's own.
            ("/internal/data.json", 404, ["", "", "", ""]),
            ("/internal/%64ata.json", 404, ["", "", "", ""]),
        ] {
            let request = http::Request::builder().uri(path).header("host", "acme.test").body(Body::Empty).unwrap();
            let response = server.fetch(request, None).await;
            assert_eq!((path, response.status().as_u16()), (path, status));
            let of = |name: &str| response.headers().get(name).map_or("", |value| value.to_str().unwrap());
            let sent = ["content-type", "cache-control", "x-own", "x-rule"].map(of);
            assert!(status == 404 || sent == headers, "{path}: {sent:?}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A prerendered page reads where the site runs, if the build says so.
    #[tokio::test]
    async fn a_job_with_an_absolute_address_is_asked_there() {
        let mut module = EndpointModule::default();
        module.handlers.insert("GET".into(), handler_fn(|ctx| async move { Ok(fyrqo::text(ctx.url.href(), 200)) }));
        let mut route = Route::new("/share");
        route.endpoint = Some(module);
        let app = AppBuilder::default().route(route).build().unwrap();
        let dir = std::env::temp_dir().join(format!("fyrqo-address-{}", std::process::id()));
        for (path, href) in [("https://acme.dev/share", "https://acme.dev/share"), ("/share", "http://localhost/share")]
        {
            let job = json!([{ "path": path, "file": "share" }]);
            let jobs: Vec<RenderJob> = serde_json::from_value(job).unwrap();
            assert_eq!(render(&app, &jobs, &dir).await.unwrap(), 1);
            assert_eq!(std::fs::read_to_string(dir.join("share")).unwrap(), href);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The build's own side of it: `packages/fyrqo/test/adapters/static/build.test.ts`.
    #[tokio::test]
    async fn no_route_answers_for_the_404_page() {
        let mut module = EndpointModule::default();
        module.handlers.insert("GET".into(), handler_fn(|_| async move { Ok(fyrqo::text("a year", 200)) }));
        let mut route = Route::new("/[year]");
        route.endpoint = Some(module);
        let app = AppBuilder::default().route(route).build().unwrap();
        let dir = std::env::temp_dir().join(format!("fyrqo-missing-{}", std::process::id()));
        for path in ["/404", "/404/", "https://acme.dev/404"] {
            let jobs = json!([
                { "path": path, "file": "404.html", "any_status": true },
                { "path": "/1999", "file": "1999" },
            ]);
            let jobs: Vec<RenderJob> = serde_json::from_value(jobs).unwrap();
            render(&app, &jobs, &dir).await.unwrap();
            let text = |file: &str| std::fs::read_to_string(dir.join(file)).unwrap();
            assert_eq!(text("1999"), "a year");
            assert_ne!(text("404.html"), "a year", "{path}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
