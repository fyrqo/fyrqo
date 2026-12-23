use fyrqo::{App, Method, Value};
use fyrqo_tauri::{Bridge, Handler};
use std::sync::{Arc, Mutex};

fn app() -> App {
    let chat = fyrqo::realtime::Channel::new("chat")
        .handler(
            "join",
            fyrqo::realtime::handler_fn(|conn, _| async move {
                if conn.query(&Value::str("blocked")).truthy() {
                    return Err(fyrqo::error(403, "Not allowed"));
                }
                conn.join(&Value::str("lobby"));
                Ok(Value::Undefined)
            }),
        )
        .handler("echo", fyrqo::realtime::handler_fn(|_conn, data| async move { Ok(data) }))
        .handler("who", fyrqo::realtime::handler_fn(|conn, room| async move { Ok(conn.presence(&room)) }))
        .handler(
            "env",
            fyrqo::realtime::handler_fn(|_conn, _| async move {
                Ok(Value::Bool(fyrqo::platform::current().is_some_and(|host| host.env("PATH").is_some())))
            }),
        );
    App::builder()
        .api(
            Method::GET,
            "/api/hi",
            |ctx| async move { Ok(fyrqo::json(&serde_json::json!({ "hi": ctx.query("name") }))) },
        )
        .channel(chat)
        .build()
        .expect("app")
}

fn handler(dir: &std::path::Path) -> Handler {
    let options = fyrqo_server::ServeOptions::from_json(
        &serde_json::json!({ "static": { "dir": dir.to_string_lossy() }, "compression": false }).to_string(),
    )
    .expect("options");
    Handler::new(Arc::new(app()), options)
}

#[tokio::test]
async fn serves_static_files_and_routes_over_the_custom_scheme() {
    let dir = std::env::temp_dir().join(format!("fyrqo-tauri-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("hello.txt"), "static").unwrap();
    let h = handler(&dir);
    let get = |uri: &str| http::Request::builder().uri(uri).body(Vec::new()).unwrap();
    let r = h.respond(get("fyrqo://localhost/hello.txt")).await;
    assert_eq!((r.status().as_u16(), r.body().as_slice()), (200, b"static".as_slice()));
    let r = h.respond(get("http://fyrqo.localhost/api/hi?name=Ada")).await;
    assert_eq!(r.status().as_u16(), 200);
    assert_eq!(String::from_utf8_lossy(r.body()), r#"{"hi":"Ada"}"#);
}

#[tokio::test]
async fn bridges_channels_in_process() {
    // What code outside every request runs on: here one without an environment.
    fyrqo::platform::set_current(Arc::new(fyrqo::TestPlatform::default()));
    let h = handler(&std::env::temp_dir());
    let bridge = Bridge::new();
    let frames = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = frames.clone();
    let id = bridge
        .open(&h, "chat", "fyrqo://localhost/_fyrqo/ch/chat", move |f| sink.lock().unwrap().push(f))
        .await
        .expect("open");
    bridge.message(&h, id, r#"{"t":"rpc","id":1,"m":"echo","d":{"x":1}}"#).await;
    bridge.message(&h, id, r#"{"t":"rpc","id":2,"m":"env"}"#).await;
    for _ in 0..50 {
        if frames.lock().unwrap().len() >= 3 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let got = frames.lock().unwrap().clone();
    assert!(got[0].starts_with(r#"{"t":"hello""#), "{got:?}");
    assert_eq!(got[1], r#"{"t":"rpc","id":1,"d":{"x":1}}"#);
    assert_eq!(got[2], r#"{"t":"rpc","id":2,"d":true}"#, "a handler runs on the platform of its server");
    bridge.close(id).await;

    let refused = bridge.open(&h, "chat", "fyrqo://localhost/_fyrqo/ch/chat?blocked=1", |_| {}).await;
    assert_eq!(refused.as_ref().map_err(|r| r.status), Err(403));
    assert!(refused.unwrap_err().problem.contains("Not allowed"));
    assert_eq!(bridge.open(&h, "nope", "fyrqo://localhost/", |_| {}).await.map_err(|r| r.status), Err(404));
}

#[tokio::test]
async fn a_room_in_the_url_needs_channel_authorization() {
    let h = handler(&std::env::temp_dir());
    let bridge = Bridge::new();
    let frames = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = frames.clone();
    let id = bridge
        .open(&h, "chat", "fyrqo://localhost/_fyrqo/ch/chat?room=red", move |f| sink.lock().unwrap().push(f))
        .await
        .expect("open");
    bridge.message(&h, id, r#"{"t":"rpc","id":1,"m":"who","d":"red"}"#).await;
    for _ in 0..50 {
        if frames.lock().unwrap().len() >= 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(frames.lock().unwrap()[1], r#"{"t":"rpc","id":1,"d":[]}"#);
    bridge.close(id).await;
}
