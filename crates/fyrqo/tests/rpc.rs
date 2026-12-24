//! Shared wire vectors also exercised by the TypeScript tests.
#![forbid(unsafe_code)]
use futures_executor::block_on;
use fyrqo::{
    Body, Ctx, TestPlatform, Url,
    rpc::{Fault, UnaryRpc},
};
use http_body::Body as _;
use serde::{Deserialize, Serialize};
use std::{future::poll_fn, pin::Pin, sync::Arc};

#[derive(Deserialize)]
struct Example {
    descriptor: UnaryRpc,
    packed: Vec<u8>,
    unpacked: Vec<u8>,
    value: Message,
    malformed: Vec<Vec<u8>>,
    refusals: Vec<Refusal>,
}

/// A handler's own answer, and what the caller gets for it.
#[derive(Deserialize)]
struct Refusal {
    status: u16,
    message: String,
    http: u16,
    wire: String,
    header: String,
    body: String,
}

#[derive(Deserialize, Serialize, PartialEq, Debug)]
struct Message {
    text: String,
    flag: bool,
    scores: Vec<i32>,
    child: Child,
}

#[derive(Deserialize, Serialize, PartialEq, Debug)]
struct Child {
    scale: f64,
}

fn example() -> Example {
    serde_json::from_str(include_str!("fixtures/rpc.json")).unwrap()
}

fn request(data: Vec<u8>, media: &str) -> Ctx {
    let (parts, body) = http::Request::builder()
        .method("POST")
        .uri("/test.Echo/Send")
        .header("content-type", media)
        .header("connect-protocol-version", "1")
        .body(Body::from(data))
        .unwrap()
        .into_parts();
    Ctx::new(parts, Url::new("http", "localhost", "/test.Echo/Send"), body, Arc::new(TestPlatform::default()))
}

fn frame(data: &[u8]) -> Vec<u8> {
    let mut result = vec![0];
    result.extend_from_slice(&u32::try_from(data.len()).unwrap().to_be_bytes());
    result.extend_from_slice(data);
    result
}

#[test]
fn typed_connect_round_trips_and_skips_unknown_fields() {
    block_on(async {
        let Example { descriptor, mut packed, unpacked, value, .. } = example();
        packed.extend_from_slice(&[
            34, 0, 91, 99, 8, 1, 100, 92, 88, 1, 98, 1, 0, 105, 0, 0, 0, 0, 0, 0, 0, 0, 117, 0, 0, 0, 0,
        ]);
        let ctx = request(packed, "application/proto");
        let answer = descriptor
            .handle(&ctx, |msg: Message| async {
                assert_eq!(msg, value);
                Ok(msg)
            })
            .await;
        assert_eq!(answer.status(), 200);
        assert_eq!(answer.into_body().bytes(None).await.unwrap(), unpacked);
        let mut without_scores = serde_json::to_value(&value).unwrap();
        without_scores.as_object_mut().unwrap().remove("scores");
        let omitted = request(serde_json::to_vec(&without_scores).unwrap(), "application/json");
        let answer = descriptor
            .handle(&omitted, |msg: Message| async move {
                assert!(msg.scores.is_empty());
                Ok(msg)
            })
            .await;
        assert_eq!(answer.status(), 200);
        let bytes = serde_json::to_vec(&value).unwrap();
        let ctx = request(bytes.clone(), "application/json; charset=utf-8");
        let answer = descriptor.handle(&ctx, |msg: Message| async move { Ok(msg) }).await;
        assert_eq!(answer.into_body().bytes(None).await.unwrap(), bytes);
    });
}

#[test]
fn grpc_sends_data_then_trailers() {
    block_on(async {
        let Example { descriptor, packed, unpacked, .. } = example();
        let ctx = request(frame(&packed), "application/grpc+proto");
        let answer = descriptor.handle(&ctx, |msg: Message| async move { Ok(msg) }).await;
        assert_eq!(answer.status(), 200);
        assert!(!answer.headers().contains_key("grpc-status"));
        let mut body = answer.into_body();
        let data = poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await.unwrap().unwrap();
        assert_eq!(data.into_data().unwrap(), frame(&unpacked));
        assert!(!body.is_end_stream());
        let trailers = poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await.unwrap().unwrap();
        assert_eq!(trailers.into_trailers().unwrap()["grpc-status"], "0");
        assert!(body.is_end_stream());
    });
}

#[test]
fn rejection_is_bounded_and_never_reaches_the_service() {
    block_on(async {
        let Example { descriptor, malformed, .. } = example();
        for data in malformed {
            let ctx = request(data, "application/proto");
            let answer = descriptor.handle(&ctx, |msg: Message| async move { Ok(msg) }).await;
            assert_eq!(answer.status(), 400);
        }
        for (data, status) in [
            (vec![0, 0, 0, 0, 5], "3"),
            (vec![2, 0, 0, 0, 0], "3"),
            (vec![1, 0, 0, 0, 0], "12"),
            (frame(&vec![0; 1025]), "8"),
            (frame(&[26, 32].into_iter().chain([1; 32]).collect::<Vec<_>>()), "8"),
        ] {
            let ctx = request(data, "application/grpc");
            let answer = descriptor.handle(&ctx, |msg: Message| async move { Ok(msg) }).await;
            assert_eq!(answer.status(), 200);
            assert_eq!(answer.headers()["grpc-status"], status);
            assert!(answer.body().is_empty());
        }
    });
}

#[test]
fn a_refusal_of_the_handler_answers_with_a_code_and_its_message() {
    block_on(async {
        let Example { descriptor, packed, refusals, .. } = example();
        for r in refusals {
            let refuse = |_: Message| async { Err::<Message, _>(Fault::Refused(r.status, r.message.clone())) };
            let connect = descriptor.handle(&request(packed.clone(), "application/proto"), refuse).await;
            assert_eq!(connect.status(), r.http);
            assert_eq!(connect.into_body().bytes(None).await.unwrap(), r.body);
            let grpc = descriptor.handle(&request(frame(&packed), "application/grpc"), refuse).await;
            assert_eq!(grpc.headers()["grpc-status"], r.wire.as_str());
            assert_eq!(grpc.headers()["grpc-message"], r.header.as_str());
            assert!(grpc.body().is_empty());
        }
    });
}

#[test]
fn route_dispatch_serves_the_same_payload_without_html() {
    let Example { descriptor, packed, unpacked, .. } = example();
    let path = descriptor.path.clone();
    let rpc = Arc::new(descriptor);
    let app = fyrqo::App::builder()
        .api(http::Method::POST, &path, move |ctx| {
            let rpc = rpc.clone();
            async move { Ok(rpc.handle(&ctx, |input: Message| async move { Ok(input) }).await) }
        })
        .build()
        .unwrap();
    let request = http::Request::builder()
        .method("POST")
        .uri(path.as_str())
        .header("content-type", "application/proto")
        .header("connect-protocol-version", "1")
        .body(Body::from(packed))
        .unwrap();
    let platform = Arc::new(TestPlatform::default());
    let response = block_on(app.fetch(request, platform.clone()));
    assert_eq!(response.status(), 200);
    assert_eq!(block_on(response.into_body().bytes(None)).unwrap(), unpacked);
    #[cfg(not(feature = "renderer"))]
    {
        let missing =
            http::Request::builder().uri("/not-found").header("accept", "text/html").body(Body::Empty).unwrap();
        let response = block_on(app.fetch(missing, platform));
        assert_eq!(response.status(), 404);
        assert!(response.headers()["content-type"].to_str().unwrap().starts_with("application/json"));
    }
}

#[test]
fn extra_service_fields_cannot_escape_through_connect_json() {
    let Example { descriptor, value, .. } = example();
    let ctx = request(serde_json::to_vec(&value).unwrap(), "application/json");
    let answer = block_on(descriptor.handle(&ctx, |mut message: serde_json::Value| async move {
        message["privateNote"] = serde_json::json!("secret");
        Ok(message)
    }));
    assert_eq!(answer.status(), 500);
}
