//! The bare server in Rust, with the same answers as the others.

use benchmark_runtimes::{JSON, answer, serve};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Full};
use hyper::body::Incoming;
use hyper::header::HeaderValue;
use hyper::{Request, Response, StatusCode, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::env;
use std::fmt::Write;
use std::sync::Arc;

const HTML: HeaderValue = HeaderValue::from_static("text/html; charset=utf-8");
const TEXT: HeaderValue = HeaderValue::from_static("text/plain; charset=utf-8");

#[derive(Deserialize)]
struct Line {
    #[serde(rename = "sku")]
    _sku: String,
    count: i64,
    price: f64,
}

#[derive(Deserialize)]
struct Order {
    customer: String,
    lines: Vec<Line>,
}

#[derive(Serialize)]
struct Done {
    customer: String,
    total: serde_json::Number,
}

#[derive(Serialize)]
struct Hello {
    hello: &'static str,
}

struct App {
    head: String,
    notes: String,
    upstream: Uri,
    client: Client<HttpConnector, Empty<Bytes>>,
}

/// A number as JavaScript writes it: `3`, not `3.0`.
fn plain(value: f64) -> Option<serde_json::Number> {
    if value.fract() == 0.0 && value.abs() < 9e15 {
        Some((value as i64).into())
    } else {
        serde_json::Number::from_f64(value)
    }
}

/// The answer to a body, or nothing when it is no order.
fn order(body: &[u8]) -> Option<Vec<u8>> {
    let Order { customer, lines } = serde_json::from_slice(body).ok()?;
    if customer.is_empty() || lines.iter().any(|line| line.count < 1) {
        return None;
    }
    let total = plain(lines.iter().map(|line| line.count as f64 * line.price).sum())?;
    serde_json::to_vec(&Done { customer, total }).ok()
}

/// A text as it may stand in a page.
fn escaped(text: &str) -> Cow<'_, str> {
    if !text.contains(['&', '<', '>', '"']) {
        return text.into();
    }
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").into()
}

/// The page with 50 rows, whose texts are escaped as a page has to.
fn rows(head: &str) -> String {
    let mut html = String::with_capacity(4096);
    html.push_str(head);
    html.push_str("<main><h1>Rows</h1><ul>");
    for i in 0..50 {
        let (id, name) = (format!("r{i}"), format!("row {i}"));
        let price = f64::from(i) * 0.5;
        let _ = write!(html, "<li id=\"{}\"><b>{}</b> <span>{price}</span></li>", escaped(&id), escaped(&name));
    }
    html.push_str("</ul></main></body></html>");
    html
}

/// What the upstream says, read as JSON and written again.
async fn upstream(app: &App) -> Option<Vec<u8>> {
    let answer = app.client.get(app.upstream.clone()).await.ok()?;
    let body = answer.into_body().collect().await.ok()?.to_bytes();
    let value: serde_json::Value = serde_json::from_slice(&body).ok()?;
    serde_json::to_vec(&value).ok()
}

fn hello(hello: &'static str) -> Response<Full<Bytes>> {
    json(serde_json::to_vec(&Hello { hello }).ok(), StatusCode::INTERNAL_SERVER_ERROR)
}

fn json(body: Option<Vec<u8>>, otherwise: StatusCode) -> Response<Full<Bytes>> {
    match body {
        Some(body) => answer(StatusCode::OK, JSON, body),
        None => answer(otherwise, JSON, "\"failed\""),
    }
}

async fn handle(app: Arc<App>, request: Request<Incoming>) -> Response<Full<Bytes>> {
    match request.uri().path() {
        "/hello" => hello("world"),
        "/orders" => {
            let body = request.into_body().collect().await.map(|body| body.to_bytes());
            json(body.ok().and_then(|body| order(&body)), StatusCode::BAD_REQUEST)
        }
        "/rows" => answer(StatusCode::OK, HTML, rows(&app.head)),
        // A small file is in the system's memory: to read it here is quicker than on another thread.
        "/notes.txt" => match std::fs::read(&app.notes) {
            Ok(bytes) => answer(StatusCode::OK, TEXT, bytes),
            Err(_) => json(None, StatusCode::INTERNAL_SERVER_ERROR),
        },
        "/upstream" => json(upstream(&app).await, StatusCode::BAD_GATEWAY),
        "/script" => hello("script"),
        _ => answer(StatusCode::NOT_FOUND, JSON, "{}"),
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut connector = HttpConnector::new();
    connector.set_nodelay(true);
    let app = Arc::new(App {
        head: std::fs::read_to_string(env::var("ROWS_HEAD")?)?,
        notes: env::var("NOTES")?,
        upstream: env::var("UPSTREAM_URL")?.parse()?,
        client: Client::builder(TokioExecutor::new()).build(connector),
    });
    serve(move |request| handle(app.clone(), request))?;
    Ok(())
}
