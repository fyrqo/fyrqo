//! A channel's connection from its first moment to its last. What its client sent is handled in order, also when they
//! have left, `leave` runs once for whoever `join` let in, and neither a slow client nor a slow handler takes the
//! memory or the others' time.

use futures_channel::oneshot;
use futures_util::{FutureExt, StreamExt};
use fyrqo::realtime::{Channel, Conn, ContractSchemas, Hub, PING, Session, WsUpgrade, handler_fn, open_with};
use fyrqo::{App, AppOptions, Body, BoxFuture, Platform, Request, Response, Result, Url, Value};
use serde_json::{Value as Json, json};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

/// A host whose clock the test moves, and which keeps what goes on without a request.
#[derive(Default)]
struct Host {
    now: AtomicU64,
    timers: Mutex<Vec<(u64, oneshot::Sender<()>)>>,
    tasks: Mutex<Vec<BoxFuture<'static, ()>>>,
    /// The visitor of a request that this host does not drop.
    visitor: Mutex<Option<oneshot::Receiver<()>>>,
}

impl Platform for Host {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.tasks.lock().unwrap().push(task);
    }
    #[allow(clippy::cast_precision_loss)]
    fn now_ms(&self) -> f64 {
        self.now.load(SeqCst) as f64
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        let (due, waits) = oneshot::channel();
        self.timers.lock().unwrap().push((self.now.load(SeqCst) + ms, due));
        Box::pin(waits.map(drop))
    }
    fn gone(&self) -> BoxFuture<'static, ()> {
        match self.visitor.lock().unwrap().take() {
            Some(leaves) => Box::pin(leaves.map(drop)),
            None => Box::pin(std::future::pending()),
        }
    }
    fn request_id(&self) -> Option<String> {
        Some("r1".into())
    }
    fn can_upgrade(&self) -> bool {
        true
    }
}

impl Host {
    /// Time goes by, and all that can go on does.
    fn pass(&self, ms: u64) {
        let now = self.now.fetch_add(ms, SeqCst) + ms;
        for _ in 0..20 {
            let (due, later) =
                std::mem::take(&mut *self.timers.lock().unwrap()).into_iter().partition(|(at, _)| *at <= now);
            self.timers.lock().unwrap().extend::<Vec<_>>(later);
            Vec::into_iter(due).for_each(|(_, timer)| _ = timer.send(()));
            let mut tasks = std::mem::take(&mut *self.tasks.lock().unwrap());
            tasks.retain_mut(|task| task.now_or_never().is_none());
            let new = std::mem::replace(&mut *self.tasks.lock().unwrap(), tasks);
            self.tasks.lock().unwrap().extend(new);
        }
    }
}

type Log = Arc<Mutex<Vec<String>>>;

fn note(log: &Log, text: impl Into<String>) {
    log.lock().unwrap().push(text.into());
}
fn noted(log: &Log) -> Vec<String> {
    std::mem::take(&mut *log.lock().unwrap())
}

/// A handler that takes `ms`, and then notes `word` with what it was given.
fn slow(host: &Arc<Host>, log: &Log, ms: u64, word: &'static str) -> fyrqo::realtime::ChannelHandler {
    let (host, log) = (host.clone(), log.clone());
    handler_fn(move |_conn, data: Value| {
        let (log, pause) = (log.clone(), host.sleep(ms));
        async move {
            if ms > 0 {
                pause.await;
            }
            note(&log, format!("{word} {}", data.to_json().unwrap_or_default()).trim());
            Ok(Value::Undefined)
        }
    })
}

fn url() -> Url {
    Url::new("https", "site.test", "/_fyrqo/ch/notes")
}

fn emit(event: &str, data: &str) -> String {
    json!({ "t": "emit", "e": event, "d": data }).to_string()
}

/// A connection to `channel` in a hub of its own, and the frames its client gets.
fn open(host: &Arc<Host>, channel: Channel) -> (Arc<Session>, Arc<Mutex<Vec<Json>>>) {
    let (channel, hub) = (Arc::new(channel), Hub::new(None));
    let opening = std::pin::pin!(open_with(&channel, &hub, Value::Null, url(), None, false));
    let session = fyrqo::platform::scope(host.clone(), opening).now_or_never().expect("open at once").ok().unwrap();
    let frames = Arc::new(Mutex::new(Vec::new()));
    let got = frames.clone();
    session.attach_fn(Box::new(move |text| got.lock().unwrap().push(serde_json::from_str(&text).unwrap())));
    (session, frames)
}

/// Its client leaves.
fn leave(host: &Host, session: &Arc<Session>) {
    let session = session.clone();
    host.wait_until(Box::pin(async move { session.left().await }));
    host.pass(0);
}

#[test]
fn what_the_client_sent_is_handled_in_its_order_before_leave_runs() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let channel = Channel::new("notes")
        .handler("save", slow(&host, &log, 20, "saved"))
        .handler("mark", slow(&host, &log, 0, "marked"))
        .handler("leave", slow(&host, &log, 0, "left"));
    let (session, _) = open(&host, channel);
    for text in [emit("save", "one"), emit("mark", "two"), emit("save", "three"), emit("mark", "four")] {
        session.accept(&text, 1024);
    }
    // The host reads on: nothing waited for the first handler.
    assert_eq!(noted(&log), Vec::<String>::new());
    leave(&host, &session);
    host.pass(20);
    assert_eq!(noted(&log), [r#"saved "one""#, r#"marked "two""#]);
    host.pass(20);
    assert_eq!(noted(&log), [r#"saved "three""#, r#"marked "four""#, "left"]);
    assert!(!session.is_open());
    // Nobody tells it a second time.
    leave(&host, &session);
    session.accept(&emit("mark", "late"), 1024);
    assert_eq!(noted(&log), Vec::<String>::new());
}

#[test]
fn a_handler_that_never_ends_keeps_nobody_online_and_is_not_broken_off() {
    struct Runs(Arc<AtomicBool>);
    impl Drop for Runs {
        fn drop(&mut self) {
            self.0.store(true, SeqCst);
        }
    }
    let (host, log, broken) = (Arc::new(Host::default()), Log::default(), Arc::new(AtomicBool::new(false)));
    let runs = broken.clone();
    let channel = Channel::new("notes")
        .handler(
            "ask",
            handler_fn(move |_, _| {
                let runs = Runs(runs.clone());
                async move {
                    std::future::pending::<()>().await;
                    drop(runs);
                    Ok(Value::Undefined)
                }
            }),
        )
        .handler("save", slow(&host, &log, 0, "saved"))
        .handler("leave", slow(&host, &log, 0, "left"));
    let (session, _) = open(&host, channel);
    session.accept(&emit("ask", ""), 1024);
    session.accept(&emit("save", "never"), 1024);
    leave(&host, &session);
    host.pass(fyrqo::defaults::REALTIME_CLOSE_TIMEOUT - 1);
    assert_eq!(noted(&log), Vec::<String>::new());
    host.pass(1);
    assert_eq!(noted(&log), ["left"]);
    drop(session);
    assert!(!broken.load(SeqCst), "the handler was dropped in the middle");
}

#[test]
fn a_visitor_who_leaves_while_join_runs_is_told_to_leave() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let channel = || {
        let (host, log) = (&host, &log);
        let channel = Channel::new("notes").handler("join", slow(host, log, 30, "joined"));
        Arc::new(channel.handler("leave", slow(host, log, 0, "left")))
    };
    // The host drops the request with its visitor.
    let (first, hub) = (channel(), Hub::new(None));
    let mut opening = Box::pin(open_with(&first, &hub, Value::Null, url(), None, true));
    assert!(fyrqo::platform::scope(host.clone(), opening.as_mut()).now_or_never().is_none());
    assert!(!hub.is_empty());
    drop(fyrqo::platform::scope(host.clone(), opening));
    // Nobody reaches them any more, and the app hears of both.
    assert!(hub.is_empty());
    host.pass(30);
    assert_eq!(noted(&log), ["joined", "left"]);

    // The host goes on with the request, and says that its visitor left.
    let (leaves, visitor) = oneshot::channel();
    *host.visitor.lock().unwrap() = Some(visitor);
    let second = channel();
    let mut opening = Box::pin(open_with(&second, &hub, Value::Null, url(), None, true));
    let mut look = || fyrqo::platform::scope(host.clone(), opening.as_mut()).now_or_never();
    assert!(look().is_none());
    leaves.send(()).unwrap();
    assert!(look().is_none());
    assert!(hub.is_empty());
    host.pass(30);
    let refused = look().unwrap().err().unwrap();
    assert_eq!(refused.status(), 503);
    assert_eq!(noted(&log), ["joined", "left"]);
}

#[test]
fn a_refused_connection_never_leaves() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let refuse = handler_fn(|_, _| async { Err(fyrqo::error(401, "Sign in")) });
    let channel = Channel::new("notes").handler("join", refuse).handler("leave", slow(&host, &log, 0, "left"));
    let (channel, hub) = (Arc::new(channel), Hub::new(None));
    let refused = open_with(&channel, &hub, Value::Null, url(), None, false).now_or_never().unwrap().err().unwrap();
    assert_eq!(refused.status(), 401);
    assert!(hub.is_empty());
    host.pass(10);
    assert_eq!(noted(&log), Vec::<String>::new());
}

#[test]
fn a_refusal_without_a_message_is_the_one_of_the_javascript_runtime() {
    let refuse = handler_fn(|_, _| async { Err(fyrqo::error(403, "")) });
    let (channel, hub) = (Arc::new(Channel::new("notes").handler("join", refuse)), Hub::new(None));
    let refused = open_with(&channel, &hub, Value::Null, url(), None, false).now_or_never().unwrap().err().unwrap();
    let body = refused.into_body().bytes(None).now_or_never().unwrap().unwrap();
    assert_eq!(body, r#"{"type":"about:blank","title":"Forbidden","status":403,"detail":""}"#);
}

#[test]
fn a_ping_is_answered_while_a_handler_works() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let (session, frames) = open(&host, Channel::new("notes").handler("save", slow(&host, &log, 50, "saved")));
    session.accept(&emit("save", "one"), 1024);
    session.accept(PING, 1024);
    assert_eq!(frames.lock().unwrap().last().unwrap(), &json!({ "t": "pong" }));
    assert_eq!(noted(&log), Vec::<String>::new());
}

#[test]
fn a_hub_of_its_own_says_who_is_in_a_room() {
    let host = Arc::new(Host::default());
    let join = handler_fn(|conn: Conn, _| async move {
        conn.set(&Value::str("ada"));
        conn.join(&Value::str("lobby"));
        Ok(Value::Undefined)
    });
    let who = handler_fn(|conn: Conn, _| async move { Ok(conn.presence(&Value::str("lobby"))) });
    let (session, frames) = open(&host, Channel::new("notes").handler("join", join).handler("who", who));
    session.accept(r#"{"t":"rpc","id":1,"m":"who"}"#, 1024);
    assert_eq!(frames.lock().unwrap().last().unwrap(), &json!({ "t": "rpc", "id": 1, "d": ["ada"] }));
}

#[test]
fn an_input_that_may_be_left_out_may_be_left_out_a_default_is_filled_in_and_null_is_nothing() {
    let schemas: ContractSchemas = serde_json::from_value(json!({
        "client": { "ask": { "type": "string" } },
        "rpc": {
            "page": { "type": "integer", "default": 5 },
            "name": { "type": "string" },
            "refresh": { "type": "null" },
        },
        "clientOptional": ["ask"],
        "rpcOptional": ["page"],
    }))
    .unwrap();
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let echo = || handler_fn(|_, data| async { Ok(data) });
    let channel = Channel::new("notes")
        .schemas(schemas)
        .handler("ask", slow(&host, &log, 0, "asked"))
        .handler("page", echo())
        .handler("name", echo())
        .handler("refresh", handler_fn(|_, data| async move { Ok(Value::Bool(matches!(data, Value::Null))) }));
    let (session, frames) = open(&host, channel);
    let answer = |text: &str| {
        session.accept(text, 1024);
        let last = frames.lock().unwrap().last().cloned().unwrap();
        (last["d"].clone(), last["problem"]["status"].clone())
    };
    assert_eq!(answer(r#"{"t":"rpc","id":1,"m":"page"}"#), (json!(5), Json::Null));
    assert_eq!(answer(r#"{"t":"rpc","id":2,"m":"page","d":7}"#), (json!(7), Json::Null));
    assert_eq!(answer(r#"{"t":"rpc","id":3,"m":"page","d":"seven"}"#), (Json::Null, json!(400)));
    assert_eq!(answer(r#"{"t":"rpc","id":4,"m":"name"}"#), (Json::Null, json!(400)));
    assert_eq!(answer(r#"{"t":"rpc","id":5,"m":"refresh"}"#), (json!(true), Json::Null));
    assert_eq!(answer(r#"{"t":"rpc","id":6,"m":"refresh","d":null}"#), (json!(true), Json::Null));
    session.accept(r#"{"t":"emit","e":"ask"}"#, 1024);
    assert_eq!(noted(&log), ["asked"]);
}

fn request(method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Request {
    let mut request = fyrqo::http::Request::builder().method(method).uri(format!("https://site.test/_fyrqo/ch/{path}"));
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request.body(if body.is_empty() { Body::Empty } else { Body::from(body.to_string()) }).unwrap()
}

fn app(channel: Channel, options: Json) -> App {
    let options = AppOptions::from_json(&options.to_string()).unwrap();
    App::builder().channel(channel).options(options).build().unwrap()
}

fn ask(app: &App, host: &Arc<Host>, request: Request) -> Response {
    app.fetch(request, host.clone()).now_or_never().expect("answered at once")
}

/// What an SSE client can read now, and whether the stream has ended.
fn read(events: &mut fyrqo::Body) -> (Vec<Json>, bool) {
    let Body::Stream(events) = events else { panic!("no event stream") };
    let mut frames = Vec::new();
    loop {
        match events.next().now_or_never() {
            Some(Some(chunk)) => {
                let chunk = chunk.unwrap();
                if let Some(frame) = chunk.strip_prefix(b"data: ") {
                    frames.push(serde_json::from_slice(frame).unwrap());
                }
            }
            Some(None) => return (frames, true),
            None => return (frames, false),
        }
    }
}

/// An SSE client of the channel: its stream, the frames it got at first, and how it sends messages.
fn listen<'a>(app: &'a App, host: &'a Arc<Host>) -> (Body, Vec<Json>, impl Fn(&str) -> u16 + 'a) {
    let mut events = ask(app, host, request("GET", "notes", &[], "")).into_body();
    let frames = read(&mut events).0;
    let (id, token) = (frames[0]["id"].as_str().unwrap(), frames[0]["token"].as_str().unwrap().to_string());
    let path = format!("notes?sid={id}");
    let say = move |body: &str| {
        let headers = [(fyrqo::defaults::CHANNEL_TOKEN_HEADER, &*token), ("origin", "https://site.test")];
        ask(app, host, request("POST", &path, &headers, body)).status().as_u16()
    };
    (events, frames, say)
}

#[test]
fn a_visitor_whose_websocket_never_opens_is_told_to_leave() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let channel = Channel::new("notes")
        .handler("join", slow(&host, &log, 0, "joined"))
        .handler("leave", slow(&host, &log, 0, "left"));
    let app = app(channel, json!({}));
    let headers = [("upgrade", "websocket"), ("origin", "https://site.test")];
    let answer = ask(&app, &host, request("GET", "notes", &headers, ""));
    host.pass(0);
    assert_eq!((answer.status().as_u16(), noted(&log)), (101, vec!["joined".to_string()]));
    // The visitor leaves before the host has it, or the app gives another answer in its place.
    drop(answer);
    host.pass(0);
    assert_eq!(noted(&log), ["left"]);
}

#[test]
fn a_client_gets_one_frame_larger_than_what_may_wait_and_is_let_go_when_it_takes_nothing() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let board = "x".repeat(5000);
    let send = {
        let board = board.clone();
        handler_fn(move |conn: Conn, _| {
            conn.broadcast(&Value::str("board"), &Value::str(board.as_str()));
            async { Ok(Value::Undefined) }
        })
    };
    let channel = Channel::new("notes")
        .handler("join", send.clone())
        .handler("send", send)
        .handler("leave", slow(&host, &log, 0, "left"));
    let app = app(channel, json!({ "realtime": { "maxQueuedBytes": 1000, "heartbeat": 7000 } }));
    let (mut events, frames, say) = listen(&app, &host);
    assert_eq!(frames.len(), 2);
    // The client watches the stream: `heartbeat` says how often it shows a sign.
    assert_eq!(frames[0]["heartbeat"], 7000);
    assert_eq!(frames[1]["d"], board);

    let one = r#"{"t":"emit","e":"send"}"#;
    // It reads, and gets each.
    assert_eq!(say(one), 204);
    assert_eq!((read(&mut events).0.len(), noted(&log).len()), (1, 0));
    // It reads nothing: its own messages wait then, and those of others are too much.
    assert_eq!(say(&format!("{one}\n{one}\n{one}")), 204);
    host.pass(0);
    assert_eq!(noted(&log).len(), 0);
    let (_others, _, tell) = listen(&app, &host);
    host.pass(0);
    assert_eq!((noted(&log), say(one), tell(one)), (vec!["left".to_string()], 404, 204));
    let (frames, ended) = read(&mut events);
    assert_eq!((frames.len(), ended), (1, true));
}

/// Large answers to many calls at once, over SSE and over a stream whose host says what it has sent.
#[test]
fn a_call_waits_while_its_client_has_too_much_to_take() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let file = {
        let log = log.clone();
        handler_fn(move |_, _| {
            note(&log, "file");
            async { Ok(Value::str("x".repeat(2000))) }
        })
    };
    let channel = Channel::new("notes").handler("file", file).handler("leave", slow(&host, &log, 0, "left"));
    // Three answers are more than half of that.
    let app = app(channel, json!({ "realtime": { "maxQueuedBytes": 10_000 } }));
    let calls: Vec<_> = (0..40).map(|id| json!({ "t": "rpc", "id": id, "m": "file" }).to_string()).collect();
    let ids = |frames: &[Json]| frames.iter().filter_map(|frame| frame["id"].as_u64()).collect::<Vec<_>>();
    let all: Vec<_> = (0..40).collect();

    let (mut events, _, say) = listen(&app, &host);
    assert_eq!(say(&calls.join("\n")), 204);
    host.pass(0);
    let mut answered = Vec::new();
    while answered.len() < calls.len() {
        assert!((1..=3).contains(&noted(&log).len()));
        let (frames, ended) = read(&mut events);
        assert!(!ended && !frames.is_empty(), "after {} answers", answered.len());
        answered.extend(ids(&frames));
        host.pass(0);
    }
    assert_eq!(answered, all);
    // Whoever left takes nothing, so the calls wait for nothing.
    assert_eq!(say(&calls.join("\n")), 204);
    host.pass(0);
    assert_eq!(noted(&log).len(), 3);
    drop(events);
    host.pass(0);
    assert_eq!((noted(&log).len(), say(&calls[0])), (37 + 1, 404));

    let headers = [("upgrade", "websocket"), ("origin", "https://site.test")];
    let mut answer = ask(&app, &host, request("GET", "notes", &headers, ""));
    let ws = answer.extensions_mut().remove::<WsUpgrade>().unwrap().0;
    let mut outgoing = ws.outgoing.lock().unwrap().take().unwrap();
    calls.iter().for_each(|call| ws.session.accept(call, 1024));
    let mut answered = Vec::new();
    while let Some(Some(text)) = outgoing.next().now_or_never() {
        assert!(noted(&log).len() <= 3);
        ws.session.delivered(text.len());
        host.pass(0);
        answered.push(serde_json::from_str(&text).unwrap());
    }
    // The first is `hello`, whose id is a text.
    assert_eq!((ids(&answered), ws.session.is_open()), (all, true));
}

#[test]
fn leave_waits_for_the_handler_that_works_when_the_server_ends_the_connection() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let tells = {
        let work = slow(&host, &log, 20, "told");
        handler_fn(move |conn: Conn, data| {
            for _ in 0..3 {
                conn.emit(&Value::str("board"), &Value::str("x".repeat(5000)));
            }
            work(conn, data)
        })
    };
    let channel = Channel::new("notes")
        .handler("save", slow(&host, &log, 20, "saved"))
        .handler("tell", tells)
        .handler("leave", slow(&host, &log, 0, "left"));
    let app = app(channel, json!({ "realtime": { "maxQueuedBytes": 1000 } }));
    let headers = [("upgrade", "websocket"), ("origin", "https://site.test")];

    // The host ends it, for its client sent more than may wait.
    let mut answer = ask(&app, &host, request("GET", "notes", &headers, ""));
    let ws = answer.extensions_mut().remove::<WsUpgrade>().unwrap().0;
    for text in [emit("save", "one"), emit("save", "two")] {
        ws.session.accept(&text, 1024);
    }
    let session = ws.session.clone();
    host.wait_until(Box::pin(async move { session.close().await }));
    host.pass(0);
    assert_eq!((noted(&log), ws.session.is_open()), (vec![], false));
    host.pass(20);
    assert_eq!(noted(&log), [r#"saved "one""#, "left"]);

    // Its client reads less than comes.
    let mut answer = ask(&app, &host, request("GET", "notes", &headers, ""));
    let ws = answer.extensions_mut().remove::<WsUpgrade>().unwrap().0;
    ws.session.accept(&emit("tell", "all"), 1024);
    host.pass(0);
    assert_eq!((noted(&log), ws.session.is_open()), (vec![], false));
    host.pass(20);
    assert_eq!(noted(&log), [r#"told "all""#, "left"]);
}

#[test]
fn more_messages_than_may_wait_are_refused() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let channel = Channel::new("notes").handler("save", slow(&host, &log, 50, "saved"));
    let app = app(channel, json!({ "realtime": { "maxQueuedBytes": 250 } }));
    let (_events, _, say) = listen(&app, &host);
    // The answer waits for no handler.
    assert_eq!([say(&emit("save", "one")), say(&emit("save", "two")), say(&emit("save", "three"))], [204; 3]);
    assert_eq!(say(&emit("save", "four")), 429);
    for _ in 0..3 {
        host.pass(50);
    }
    assert_eq!(noted(&log), [r#"saved "one""#, r#"saved "two""#, r#"saved "three""#]);
    // On its own, a message larger than that may come.
    assert_eq!(say(&emit("save", &"x".repeat(400))), 204);
}

#[test]
fn a_join_that_refuses_with_a_status_that_no_answer_can_have_is_a_mistake_of_the_code() {
    for (status, closes) in [99, 101, 600, 999].into_iter().flat_map(|status| [(status, false), (status, true)]) {
        let (host, log) = (Arc::new(Host::default()), Log::default());
        let told = log.clone();
        let join = handler_fn(move |conn: Conn, _| async move {
            if closes {
                conn.close(&fyrqo::error(status, "words"));
                return Ok(Value::Undefined);
            }
            Result::<Value>::Err(fyrqo::error(status, "words"))
        });
        let hear = Arc::new(move |input: Value| {
            note(&told, input.get("error").get("message").to_js_string());
            Box::pin(async { Ok(Value::Undefined) }) as BoxFuture<'static, _>
        });
        let app = App::builder().channel(Channel::new("notes").handler("join", join)).on_error(hear).build().unwrap();
        let refused = ask(&app, &host, request("GET", "notes", &[], ""));
        host.pass(0);
        assert_eq!(refused.status(), 500, "{status}");
        let body = futures_executor::block_on(refused.into_body().bytes(None)).unwrap();
        assert_eq!(body, r#"{"type":"about:blank","title":"Internal Server Error","status":500}"#);
        let why = format!("RangeError: The status of a response is 200 to 599, not {status}");
        assert_eq!(noted(&log), [why]);
    }
}

#[test]
fn the_app_hears_of_the_errors_of_a_channels_functions() {
    let (host, log) = (Arc::new(Host::default()), Log::default());
    let told = log.clone();
    let fail = |word: &'static str| handler_fn(move |_, _| async move { Result::<Value>::Err(fyrqo::other(word)) });
    let channel = |join: bool| {
        let channel = Channel::new("notes").handler("save", fail("disk full")).handler("leave", fail("too late"));
        if join { channel.handler("join", fail("no database")) } else { channel }
    };
    let app = |join| {
        let told = told.clone();
        let hear = Arc::new(move |input: Value| {
            let of = |name: &str| input.get(name).to_js_string();
            let error = input.get("error").get("message").to_js_string();
            note(
                &told,
                format!(
                    "{} {} {error} {}",
                    of("where"),
                    of("status"),
                    input.get("ctx").get("requestId").to_js_string()
                ),
            );
            Box::pin(async { Ok(Value::Undefined) }) as BoxFuture<'static, _>
        });
        App::builder().channel(channel(join)).on_error(hear).build().unwrap()
    };
    let refused = ask(&app(true), &host, request("GET", "notes", &[], ""));
    host.pass(0);
    assert_eq!((refused.status().as_u16(), noted(&log)), (500, vec!["channel 500 no database r1".to_string()]));

    let app = app(false);
    let mut events = ask(&app, &host, request("GET", "notes", &[], "")).into_body();
    let hello = read(&mut events).0.remove(0);
    let headers =
        [(fyrqo::defaults::CHANNEL_TOKEN_HEADER, hello["token"].as_str().unwrap()), ("origin", "https://site.test")];
    let path = format!("notes?sid={}", hello["id"].as_str().unwrap());
    assert_eq!(ask(&app, &host, request("POST", &path, &headers, &emit("save", "x"))).status(), 204);
    drop(events);
    host.pass(0);
    assert_eq!(noted(&log), ["channel 500 disk full r1", "channel 500 too late r1"]);
}

#[test]
fn the_pages_of_the_trusted_origins_read_a_channels_answers() {
    let host = Arc::new(Host::default());
    let app = |options: Json| app(Channel::new("notes"), options);
    let trusting = json!({ "trustedOrigins": ["https://app.test"], "cors": { "origins": ["https://other.test"] } });
    let (shared, own) = (app(trusting), app(json!({})));
    let allowed = |app: &App, method: &str, origin: &str| {
        let mut headers = vec![("origin", origin)];
        if method == "OPTIONS" {
            headers.push(("access-control-request-method", "POST"));
            headers.push(("access-control-request-headers", "x-fyrqo-channel-token"));
        }
        let response = ask(app, &host, request(method, "notes", &headers, ""));
        let header = |name: &str| response.headers().get(name).map(|v| v.to_str().unwrap().to_string());
        (header("access-control-allow-origin"), header("access-control-allow-credentials"))
    };
    let yes = |origin: &str| (Some(origin.to_string()), Some("true".to_string()));
    for method in ["GET", "OPTIONS"] {
        for origin in ["https://app.test", "https://other.test"] {
            assert_eq!(allowed(&shared, method, origin), yes(origin), "{method} {origin}");
        }
        assert_eq!(allowed(&shared, method, "https://evil.test").0, None, "{method}");
        assert_eq!(allowed(&own, method, "https://app.test").0, None, "{method}");
    }
}

#[test]
fn the_sites_own_pages_connect_through_a_proxy_that_hides_their_address() {
    let host = Arc::new(Host::default());
    let app = app(Channel::new("notes"), json!({}));
    let status = |site: &str| {
        let headers = [("origin", "https://app.test"), ("sec-fetch-site", site)];
        ask(&app, &host, request("GET", "notes", &headers, "")).status().as_u16()
    };
    assert_eq!((status("same-origin"), status("cross-site")), (200, 403));
}

#[test]
fn a_reply_that_breaks_the_contract_fails_its_call_where_that_is_checked() {
    let host = Arc::new(Host::default());
    let answers = |sent: Json| {
        let list = json!({ "type": "array", "items": { "type": "integer" } });
        let sent = if sent == json!(true) { json!({ "events": {}, "replies": { "list": list } }) } else { Json::Null };
        let schemas: ContractSchemas =
            serde_json::from_value(json!({ "client": {}, "rpc": { "list": {} }, "sent": sent })).unwrap();
        let handler = handler_fn(|_conn, _data| async { Ok(Value::from(json!([1, "two"]))) });
        let (session, frames) = open(&host, Channel::new("notes").handler("list", handler).schemas(schemas));
        session.accept(&json!({ "t": "rpc", "id": 7, "m": "list" }).to_string(), 1024);
        frames.lock().unwrap().pop().unwrap()
    };
    let problem = &answers(json!(true))["problem"];
    assert_eq!(problem["status"], 500);
    assert_eq!(problem["detail"], "The reply to \"list\" of channel notes does not match its schema.");
    assert_eq!(problem["errors"], json!([{ "path": "/1", "message": "Expected integer" }]));
    assert_eq!(answers(json!(false)), json!({ "t": "rpc", "id": 7, "d": [1, "two"] }));
}
