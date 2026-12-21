//! Deterministic boundary cases and opt-in, single-flight transport measurements.
#![forbid(unsafe_code)]

use std::sync::Arc;
use std::time::Instant;

use futures_util::StreamExt;
use fyrqo::realtime::{Channel, connect};
use fyrqo::rpc::UnaryRpc;
use fyrqo::{Body, Ctx, TestPlatform, Url, Value};
use serde::Deserialize;
use serde_json::Value as Json;

#[derive(Deserialize)]
struct Fixture {
    descriptor: UnaryRpc,
    packed: Vec<u8>,
    value: Json,
}

fn cases() -> (UnaryRpc, [(&'static str, Vec<u8>); 3]) {
    let example: Fixture = serde_json::from_str(include_str!("../../fyrqo/tests/fixtures/rpc.json")).unwrap();
    let mut grpc = vec![0];
    grpc.extend_from_slice(&u32::try_from(example.packed.len()).unwrap().to_be_bytes());
    grpc.extend_from_slice(&example.packed);
    (
        example.descriptor,
        [
            ("application/json", serde_json::to_vec(&example.value).unwrap()),
            ("application/proto", example.packed),
            ("application/grpc", grpc),
        ],
    )
}

async fn echo(rpc: &UnaryRpc, media: &str, payload: &[u8]) -> fyrqo::Response {
    let (parts, body) = http::Request::builder()
        .method("POST")
        .uri(rpc.path.as_str())
        .header("content-type", media)
        .header("connect-protocol-version", "1")
        .body(Body::from(payload.to_vec()))
        .unwrap()
        .into_parts();
    let ctx = Ctx::new(parts, Url::new("https", "site.test", &rpc.path), body, Arc::new(TestPlatform::default()));
    rpc.handle(&ctx, |msg: Json| async move { Ok(msg) }).await
}

#[tokio::test]
async fn every_truncation_of_a_valid_rpc_is_rejected() {
    let (rpc, cases) = cases();
    for (media, payload) in cases {
        for size in 0..=payload.len() {
            let response = echo(&rpc, media, &payload[..size]).await;
            let accepted = response.status().is_success() && !response.headers().contains_key("grpc-status");
            assert_eq!(accepted, size == payload.len(), "{media} prefix of {size} bytes");
        }
    }
}

async fn channel_frames(measure: bool) {
    let channel = Arc::new(Channel::new("test"));
    let url = Url::new("https", "site.test", "/_fyrqo/ch/test");
    let (session, mut frames) = connect(&channel, url, Value::Undefined, 0.0).await.unwrap();
    assert!(frames.next().await.unwrap().contains(r#""hello""#));
    let ping = r#"{"t":"ping"}"#;
    for i in 0..ping.len() {
        session.receive(&ping[..i], 64).await;
        let message: Json = serde_json::from_str(&frames.next().await.unwrap()).unwrap();
        assert_eq!(message["problem"]["status"], 400);
    }
    let mut times = Vec::new();
    for _ in 0..if measure { 257 } else { 1 } {
        let start = Instant::now();
        session.receive(ping, 64).await;
        assert_eq!(frames.next().await.unwrap(), r#"{"t":"pong"}"#);
        times.push(start.elapsed().as_nanos());
    }
    session.close().await;
    if measure {
        report("channel JSON (WebSocket/SSE)", &mut times[1..]);
    }
}

#[tokio::test]
async fn truncated_channel_messages_do_not_poison_the_following_frame() {
    channel_frames(false).await;
}

fn report(name: &str, times: &mut [u128]) {
    times.sort_unstable();
    let peak = std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find_map(|line| line.strip_prefix("VmHWM:").map(|n| n.trim().to_owned())));
    println!(
        "{name} p50={}ns p99={}ns process peak RSS={}",
        times[times.len() / 2 - 1],
        times[(times.len() * 99).div_ceil(100) - 1],
        peak.as_deref().unwrap_or("unavailable")
    );
}

#[tokio::test]
#[ignore = "opt-in transport measurements"]
async fn measure_transports() {
    let (rpc, cases) = cases();
    for (media, payload) in cases {
        let mut times = Vec::new();
        for _ in 0..257 {
            let start = Instant::now();
            let response = echo(&rpc, media, &payload).await;
            assert!(response.status().is_success());
            assert!(!response.into_body().bytes(Some(2048)).await.unwrap().is_empty());
            times.push(start.elapsed().as_nanos());
        }
        report(media, &mut times[1..]);
    }
    channel_frames(true).await;
}
