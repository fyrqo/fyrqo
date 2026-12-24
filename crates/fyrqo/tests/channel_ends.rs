//! The app closes connections, and sends to a channel from outside of it. The TypeScript runtime has the same cases in
//! `ended.test.ts` and `senders.test.ts`.

use futures_channel::mpsc::UnboundedReceiver;
use futures_executor::block_on;
use fyrqo::pubsub::{MemoryPubSub, PubSub};
use fyrqo::realtime::{Channel, Conn, Hub, Session, connect, handler_fn, open_in};
use fyrqo::{App, Body, BoxFuture, Ctx, Error, Platform, Url, Value, error};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

type Log = Arc<Mutex<Vec<String>>>;

thread_local! {
    /// What goes on after the handler that began it.
    static LATER: RefCell<Vec<BoxFuture<'static, ()>>> = const { RefCell::new(Vec::new()) };
}

struct Host;

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        LATER.with_borrow_mut(|all| all.push(task));
    }
    fn now_ms(&self) -> f64 {
        0.0
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
}

const END: &str = r#"{"t":"error","problem":{"type":"about:blank","title":"Unauthorized","status":401,"detail":"Signed out"},"end":true}"#;

fn signed_out() -> Error {
    error(401, "Signed out")
}

/// `out` closes the sender's own connection, `empty` those of a room. Who opens it is in the room `everybody`.
fn channel(log: &Log) -> Channel {
    let (said, left) = (log.clone(), log.clone());
    Channel::new("chat")
        .handler(
            "join",
            handler_fn(|conn: Conn, _| async move {
                conn.join(&Value::str("everybody"));
                conn.join(&conn.query(&Value::str("room")));
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "say",
            handler_fn(move |_, text| {
                said.lock().unwrap().push(text.to_js_string());
                async { Ok(Value::Undefined) }
            }),
        )
        .handler(
            "out",
            handler_fn(|conn: Conn, _| async move {
                conn.close(&signed_out());
                // The connection is over: nobody hears this, and a second reason counts for nothing.
                conn.emit(&Value::str("news"), &Value::Null);
                conn.close(&error(403, "Again"));
                Ok(Value::str("no answer"))
            }),
        )
        .handler(
            "empty",
            handler_fn(|conn: Conn, room| async move {
                conn.to(&room).close(&signed_out());
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "leave",
            handler_fn(move |conn: Conn, _| {
                let there = conn.presence(&Value::str("everybody")).get("length").to_js_string();
                left.lock().unwrap().push(format!("left, {there} there"));
                async { Ok(Value::Undefined) }
            }),
        )
}

fn app(log: &Log, broker: Option<Arc<dyn PubSub>>) -> App {
    let builder = App::builder().channel(channel(log));
    match broker {
        Some(broker) => builder.pubsub(broker),
        None => builder,
    }
    .build()
    .unwrap()
}

fn visit(app: &App, room: &str) -> (Arc<Session>, UnboundedReceiver<String>) {
    let url = Url::parse(&format!("http://localhost/_fyrqo/ch/chat?room={room}")).unwrap();
    let channel = app.channel("chat").unwrap();
    let opening = std::pin::pin!(connect(&channel, url, Value::Undefined, 0.0));
    let (session, mut frames) = block_on(fyrqo::platform::scope(Arc::new(Host), opening)).ok().unwrap();
    assert!(frames.try_recv().unwrap().contains("hello"));
    (session, frames)
}

/// What came, and whether that was all there will be.
fn heard(frames: &mut UnboundedReceiver<String>) -> (Vec<String>, bool) {
    let mut all = Vec::new();
    loop {
        match frames.try_recv() {
            Ok(text) => all.push(text),
            Err(end) => return (all, end.is_closed()),
        }
    }
}

/// What the channel saw, once all that goes on is done.
fn noted(log: &Log) -> Vec<String> {
    LATER.take().into_iter().for_each(block_on);
    std::mem::take(&mut *log.lock().unwrap())
}

fn send(session: &Arc<Session>, event: &str, data: &str) {
    block_on(session.receive(&format!(r#"{{"t":"emit","e":"{event}","d":"{data}"}}"#), 1024));
}

#[test]
fn a_handler_closes_its_connection_and_leave_runs_once() {
    let log = Log::default();
    let app = app(&log, None);
    let (session, mut frames) = visit(&app, "a");
    block_on(session.receive(r#"{"t":"rpc","id":1,"m":"out"}"#, 1024));
    send(&session, "say", "late");
    assert_eq!(heard(&mut frames), (vec![END.to_string()], true));
    assert!(session.refused() && !session.is_open());
    block_on(session.left());
    assert_eq!(noted(&log), ["left, 0 there"]);
}

#[test]
fn a_close_reaches_a_room_on_another_instance_and_leave_sees_nobody_of_it() {
    let (one, two) = (Log::default(), Log::default());
    let broker: Arc<dyn PubSub> = Arc::new(MemoryPubSub::new());
    let (here, there) = (app(&one, Some(broker.clone())), app(&two, Some(broker)));
    let (a, mut a_frames) = visit(&here, "x");
    let [(_b, mut b_frames), (_c, mut c_frames), (_d, mut d_frames)] =
        [visit(&there, "x"), visit(&there, "x"), visit(&there, "y")];
    send(&a, "empty", "x");
    for frames in [&mut a_frames, &mut b_frames, &mut c_frames] {
        assert_eq!(heard(frames), (vec![END.to_string()], true));
    }
    assert_eq!(heard(&mut d_frames), (vec![], false));
    assert_eq!(noted(&one), ["left, 0 there"]);
    assert_eq!(noted(&two), ["left, 1 there", "left, 1 there"]);
}

#[test]
fn a_connection_closed_in_join_is_refused_with_that_problem() {
    let log = Log::default();
    let left = log.clone();
    let channel = Channel::new("chat")
        .handler(
            "join",
            handler_fn(|conn: Conn, _| async move {
                conn.close(&error(403, "Not today"));
                Ok(Value::Undefined)
            }),
        )
        .handler(
            "leave",
            handler_fn(move |_, _| {
                left.lock().unwrap().push("left".into());
                async { Ok(Value::Undefined) }
            }),
        );
    let url = Url::parse("http://localhost/_fyrqo/ch/chat").unwrap();
    let answer = block_on(open_in(&Arc::new(channel), &Hub::new(None), Value::Undefined, url, 0.0)).err().unwrap();
    assert_eq!(
        (answer.status().as_u16(), &answer.headers()["content-type"]),
        (403, &"application/problem+json".parse().unwrap())
    );
    let body = block_on(answer.into_body().bytes(None)).unwrap();
    assert_eq!(body, r#"{"type":"about:blank","title":"Forbidden","status":403,"detail":"Not today"}"#);
    assert_eq!(noted(&log), ["left"]);
}

#[test]
fn a_connection_closed_before_its_transport_is_there_is_told_once_that_is() {
    let log = Log::default();
    let (channel, hub) = (Arc::new(channel(&log)), Hub::new(None));
    let url = Url::parse("http://localhost/_fyrqo/ch/chat").unwrap();
    let session = block_on(open_in(&channel, &hub, Value::Undefined, url, 0.0)).ok().unwrap();
    hub.to_room("everybody", END);
    assert!(hub.is_empty());
    let (told, ends) = (log.clone(), log.clone());
    session.attach_socket(
        Box::new(move |text| told.lock().unwrap().push(text)),
        Box::new(move || ends.lock().unwrap().push("hung up".into())),
    );
    assert_eq!(noted(&log)[1..], [END, "hung up"]);
}

fn context(app: &App) -> Ctx {
    let chat = app.channel("chat").map(|channel| HashMap::from([("chat".to_string(), channel)]));
    let (parts, ()) = http::Request::new(()).into_parts();
    let url = Url::new("http", "localhost", "/");
    let mut ctx = Ctx::new(parts, url, Body::Empty, Arc::new(Host));
    ctx.channels = chat.map(Arc::new);
    ctx
}

#[test]
fn the_server_sends_to_a_channel_from_anywhere() {
    let log = Log::default();
    let app = app(&log, None);
    let [(_a, mut a), (_b, mut b)] = [visit(&app, "user:1"), visit(&app, "user:2")];
    let ctx = context(&app);
    let sender = ctx.channel("chat").unwrap();
    let user = Value::str("user:1");
    sender.to(&user).unwrap().emit(&Value::str("status"), &Value::object([("state", Value::str("shipped"))]));
    sender.broadcast(&Value::str("notice"), &Value::Undefined);
    sender.to(&user).unwrap().close(&signed_out());
    let notice = r#"{"t":"emit","e":"notice","d":null}"#;
    let status = r#"{"t":"emit","e":"status","d":{"state":"shipped"}}"#;
    assert_eq!(heard(&mut a), (vec![status.into(), notice.into(), END.into()], true));
    assert_eq!(heard(&mut b), (vec![notice.into()], false));
    assert_eq!(noted(&log), ["left, 1 there"]);
}

#[test]
fn where_a_channel_does_not_run_a_call_fails_with_the_reason() {
    let why = |ctx: &Ctx, name: &str| ctx.channel(name).err().unwrap().to_string();
    let log = Log::default();
    assert_eq!(
        why(&context(&app(&log, None)), "order"),
        "[fyrqo] ctx.channels.order: this server does not serve that channel"
    );
    assert_eq!(
        why(&context(&App::builder().build().unwrap()), "chat"),
        "[fyrqo] ctx.channels.chat: this server serves no channels (a module in src/channels/)"
    );
}
