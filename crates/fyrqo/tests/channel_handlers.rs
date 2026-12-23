//! A channel's handlers are the app's code. One that panics fails its own message, as one that throws does in
//! TypeScript, on every transport: the connection, its rooms and the other visitors go on.

use futures_executor::block_on;
use futures_util::StreamExt;
use fyrqo::realtime::{Channel, Conn, connect, handler_fn};
use fyrqo::{Result, Url, Value};
use serde_json::{Value as Json, json};
use std::sync::Arc;

fn boom() -> Result<Value> {
    panic!("a handler panicked, as this test wants")
}

fn problem(id: Option<u32>) -> Json {
    let problem = json!({ "type": "about:blank", "title": "Internal Server Error", "status": 500 });
    match id {
        Some(id) => json!({ "t": "error", "id": id, "problem": problem }),
        None => json!({ "t": "error", "problem": problem }),
    }
}

/// `join` puts the visitor in the lobby (and panics for `?boom=join`), `leave` panics for `?boom=leave`.
fn channel() -> Arc<Channel> {
    let asked = |conn: &Conn, what: &str| conn.query(&Value::str("boom")).to_js_string() == what;
    let present = |conn: Conn, _| async move { Ok(conn.presence(&Value::str("lobby"))) };
    Arc::new(
        Channel::new("room")
            .handler(
                "join",
                handler_fn(move |conn: Conn, _| async move {
                    conn.join(&Value::str("lobby"));
                    if asked(&conn, "join") { boom() } else { Ok(Value::Undefined) }
                }),
            )
            .handler(
                "leave",
                handler_fn(move |conn: Conn, _| async move {
                    if asked(&conn, "leave") { boom() } else { Ok(Value::Undefined) }
                }),
            )
            // One panics while its future is made, one while the future runs.
            .handler(
                "early",
                Arc::new(|_, _| {
                    let out = boom();
                    Box::pin(async { out })
                }),
            )
            .handler("late", handler_fn(|_, _| async { boom() }))
            .handler("present", handler_fn(present)),
    )
}

fn url(query: &str) -> Url {
    Url::new("https", "site.test", &format!("/_fyrqo/ch/room{query}"))
}

#[test]
fn a_handler_that_panics_fails_only_its_own_message() {
    let channel = channel();
    let (session, mut frames) = block_on(connect(&channel, url(""), Value::Undefined, 0.0)).unwrap();
    let mut next = || serde_json::from_str::<Json>(&block_on(frames.next()).unwrap()).unwrap();
    assert_eq!(next()["t"], "hello");
    for (text, answer) in [
        (r#"{"t":"rpc","id":1,"m":"late","d":null}"#, problem(Some(1))),
        (r#"{"t":"rpc","id":2,"m":"early","d":null}"#, problem(Some(2))),
        (r#"{"t":"emit","e":"late","d":null}"#, problem(None)),
        (r#"{"t":"ping"}"#, json!({ "t": "pong" })),
        (r#"{"t":"rpc","id":3,"m":"present","d":null}"#, json!({ "t": "rpc", "id": 3, "d": [null] })),
    ] {
        block_on(session.receive(text, 1024));
        assert_eq!(next(), answer, "{text}");
    }
    block_on(session.close());
}

#[test]
fn a_join_that_panics_refuses_the_connection_and_a_leave_that_panics_still_ends_it() {
    let channel = channel();
    let refused = block_on(connect(&channel, url("?boom=join"), Value::Undefined, 0.0)).err().unwrap();
    assert_eq!(refused.status(), 500);
    let (leaving, _) = block_on(connect(&channel, url("?boom=leave"), Value::Undefined, 0.0)).unwrap();
    block_on(leaving.close());
    // Neither is in the lobby: only the visitor who asks.
    let (session, mut frames) = block_on(connect(&channel, url(""), Value::Undefined, 0.0)).unwrap();
    block_on(session.receive(r#"{"t":"rpc","id":1,"m":"present","d":null}"#, 1024));
    block_on(frames.next()).unwrap();
    assert_eq!(block_on(frames.next()).unwrap(), r#"{"t":"rpc","id":1,"d":[null]}"#);
}
