//! The server that `/upstream` asks: it waits `DELAY_MS` and answers with a small JSON text.

use benchmark_runtimes::{JSON, answer, number, serve};
use hyper::StatusCode;
use std::time::Duration;

fn main() -> std::io::Result<()> {
    let delay = Duration::from_millis(number("DELAY_MS", 5) as u64);
    serve(move |_| async move {
        tokio::time::sleep(delay).await;
        answer(StatusCode::OK, JSON, r#"{"items":[1,2,3]}"#)
    })
}
