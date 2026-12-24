//! The pub/sub messages (RFC 0016), shared with the TS tests (`packages/fyrqo/test/spec/fixtures/pubsub.json`):
//! the Rust runtime writes and reads the same bytes. And what goes through a broker: the in-process one passes the
//! conformance checks, and a channel's rooms reach the connections of another instance.

use futures_executor::block_on;
use fyrqo::App;
use fyrqo::js::Value;
use fyrqo::pubsub::{MemoryPubSub, PubSub, RelayMessage, Stamp, StoreMessage};
use fyrqo::realtime::{Channel, Conn, connect, handler_fn};
use std::sync::Arc;

fn fixtures() -> serde_json::Value {
    serde_json::from_str(include_str!("../../../packages/fyrqo/test/spec/fixtures/pubsub.json")).unwrap()
}

#[test]
fn store_changes_are_the_fixtures_bytes() {
    let mut checked = 0;
    for case in fixtures()["store"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let text = case["text"].as_str().unwrap();
        let m = StoreMessage {
            stamp: Stamp { t: case["t"].as_f64().unwrap(), i: case["i"].as_str().unwrap().into() },
            v: case["v"].as_f64().unwrap(),
            d: Value::from(case["d"].clone()),
        };
        assert_eq!(m.encode().unwrap(), text, "{name}");
        let back = StoreMessage::decode(text).unwrap_or_else(|| panic!("{name}: not read"));
        assert_eq!(back.encode().unwrap(), text, "{name}");
        assert_eq!(back.stamp, m.stamp, "{name}");
        checked += 1;
    }
    assert_eq!(checked, 3);
    assert_eq!(fyrqo::defaults::PUBSUB_STORE_TOPIC, "fyrqo:store:");
}

#[test]
fn channel_frames_are_the_fixtures_bytes() {
    let mut checked = 0;
    for case in fixtures()["relay"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let m = RelayMessage {
            i: case["i"].as_str().unwrap().into(),
            r: case["r"].as_str().map(str::to_string),
            m: case["m"].as_str().unwrap().into(),
        };
        assert_eq!(m.encode(), case["text"].as_str().unwrap(), "{name}");
        assert_eq!(RelayMessage::decode(case["text"].as_str().unwrap()), Some(m), "{name}");
        checked += 1;
    }
    assert_eq!(checked, 4);
}

#[test]
fn messages_of_another_format_are_not_read() {
    assert!(StoreMessage::decode(r#"{"f":2,"i":"a","t":1,"v":1,"d":[{}]}"#).is_none());
    assert!(StoreMessage::decode(r#"{"f":1,"i":"a","t":1,"v":1,"d":["not an object"]}"#).is_none());
    assert!(StoreMessage::decode("not json").is_none());
    assert!(RelayMessage::decode(r#"{"f":1,"i":"a","r":1,"m":"{}"}"#).is_none());
}

#[test]
fn the_in_process_broker_passes_the_conformance_checks() {
    let ps: Arc<dyn PubSub> = Arc::new(MemoryPubSub::new());
    let make = move || ps.clone();
    // It delivers while `publish` runs: nothing to wait for.
    let options = fyrqo::data::conformance::PubSubOptions { timeout: 0, settle: 0 };
    let failures = block_on(fyrqo::data::conformance::pubsub(&make, options));
    assert!(failures.is_empty(), "{failures:#?}");
}

/// An app with the `chat` channel: `say` sends to `room`, `shout` to everyone and `whisper` to one connection.
fn chat(ps: Arc<dyn PubSub>) -> App {
    let channel = Channel::new("chat")
        .handler(
            "join",
            handler_fn(|c: Conn, _: Value| async move {
                if c.query(&Value::str("room")).to_js_string() == "room" {
                    c.join(&Value::str("room"));
                }
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "say",
            handler_fn(|c: Conn, d: Value| async move {
                c.to(&Value::str("room")).emit(&Value::str("said"), &d);
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "shout",
            handler_fn(|c: Conn, d: Value| async move {
                c.broadcast(&Value::str("shouted"), &d);
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "whisper",
            handler_fn(|c: Conn, d: Value| async move {
                c.to(&Value::str(format!("conn:{}", d.to_js_string()))).emit(&Value::str("whispered"), &d);
                Ok(Value::Undefined)
            }),
        );
    App::builder().pubsub(ps).channel(channel).build().unwrap()
}

/// The frames a connection got so far.
fn drain(rx: &mut futures_channel::mpsc::UnboundedReceiver<String>) -> Vec<String> {
    let mut out = Vec::new();
    while let Ok(frame) = rx.try_recv() {
        out.push(frame);
    }
    out
}

#[test]
fn rooms_and_broadcasts_reach_the_connections_of_another_instance() {
    let ps: Arc<dyn PubSub> = Arc::new(MemoryPubSub::new());
    let (one, two) = (chat(ps.clone()), chat(ps));
    let open = |app: &App, url: &str| {
        let url = fyrqo::Url::parse(url).unwrap();
        block_on(connect(&app.channel("chat").unwrap(), url, Value::object(std::iter::empty::<(&str, Value)>()), 0.0))
            .ok()
            .unwrap()
    };
    let (a, mut a_rx) = open(&one, "http://localhost/_fyrqo/ch/chat?room=room");
    let (b, mut b_rx) = open(&two, "http://localhost/_fyrqo/ch/chat?room=room");
    // Not in the room: it hears broadcasts only.
    let (_lone, mut lone_rx) = open(&two, "http://localhost/_fyrqo/ch/chat");
    for rx in [&mut a_rx, &mut b_rx, &mut lone_rx] {
        drain(rx);
    }
    block_on(b.receive(r#"{"t":"emit","e":"say","d":"hi"}"#, 1024));
    let said = r#"{"t":"emit","e":"said","d":"hi"}"#;
    // Once on each instance: its own connection, and the other's through the broker (never echoed back).
    assert_eq!(drain(&mut a_rx), [said]);
    assert_eq!(drain(&mut b_rx), [said]);
    assert!(drain(&mut lone_rx).is_empty());
    block_on(a.receive(r#"{"t":"emit","e":"shout","d":"all"}"#, 1024));
    let shouted = r#"{"t":"emit","e":"shouted","d":"all"}"#;
    assert_eq!(drain(&mut a_rx), [shouted]);
    assert_eq!(drain(&mut b_rx), [shouted]);
    assert_eq!(drain(&mut lone_rx), [shouted]);
    // A connection's own room finds it on the other instance.
    let id = b.id().to_string();
    block_on(a.receive(&format!(r#"{{"t":"emit","e":"whisper","d":"{id}"}}"#), 1024));
    assert_eq!(drain(&mut b_rx), [format!(r#"{{"t":"emit","e":"whispered","d":"{id}"}}"#)]);
    assert!(drain(&mut a_rx).is_empty());
}

#[test]
fn url_is_not_a_room_grant_and_pending_joins_detach_when_cancelled() {
    use futures_util::FutureExt;
    use fyrqo::realtime::{Hub, open_in};
    let hub = Hub::new(None);
    let url = || fyrqo::Url::parse("http://localhost/_fyrqo/ch/room?room=private").unwrap();
    let channel = Arc::new(Channel::new("room"));
    let s = block_on(open_in(&channel, &hub, Value::Null, url(), 0.0)).ok().unwrap();
    let sent = Arc::new(std::sync::Mutex::new(Vec::new()));
    let frames = sent.clone();
    s.attach_fn(Box::new(move |msg| frames.lock().unwrap().push(msg)));
    hub.to_room("private", "private");
    assert_eq!(sent.lock().unwrap().len(), 1);
    block_on(s.close());
    let pending = Arc::new(Channel::new("room").handler("join", handler_fn(|_, _| std::future::pending())));
    assert!(open_in(&pending, &hub, Value::Null, url(), 0.0).now_or_never().is_none());
    assert!(hub.is_empty());
}
