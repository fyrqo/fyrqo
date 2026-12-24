//! One reliable WebTransport bidirectional stream per channel. Use the optional native
//! listener or supply an existing HTTP/3 host's accepted streams to [`serve`].

#![forbid(unsafe_code)]

use std::io::{self, ErrorKind};
use std::pin::pin;
use std::time::Duration;

use futures_util::{Stream, StreamExt};
use fyrqo::realtime::{WebTransportUpgrade, WsSession};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::Notify;

#[cfg(feature = "webtransport")]
mod http3;
#[cfg(feature = "webtransport")]
mod native;
#[cfg(feature = "webtransport")]
pub use native::{Identity, Listener, Policy};

fn bad_frame() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "invalid WebTransport channel frame")
}

async fn read_frame(reader: &mut (impl AsyncRead + Unpin), max: usize) -> io::Result<String> {
    let size = usize::try_from(reader.read_u32().await?).map_err(|_| bad_frame())?;
    if size == 0 || size > max {
        return Err(bad_frame());
    }
    let mut payload = vec![0; size];
    reader.read_exact(&mut payload).await?;
    String::from_utf8(payload).map_err(|_| bad_frame())
}

/// Of any size: a server limits what waits and not one frame, as on every transport.
async fn write_frame(writer: &mut (impl AsyncWrite + Unpin), frame: &str) -> io::Result<()> {
    if frame.is_empty() {
        return Err(bad_frame());
    }
    writer.write_u32(u32::try_from(frame.len()).map_err(|_| bad_frame())?).await?;
    writer.write_all(frame.as_bytes()).await?;
    writer.flush().await
}

/// Hands the client's messages to the channel, until the client has ended its stream and all are handled, or `stop`.
/// While more wait than may, the client waits too.
async fn inbound(stream: &WsSession, mut reader: impl AsyncRead + Unpin, stop: &Notify) -> io::Result<()> {
    let session = &stream.session;
    loop {
        let next = async {
            session.room().await;
            read_frame(&mut reader, stream.max_bytes).await
        };
        let frame = tokio::select! {
            frame = next => frame,
            () = stop.notified() => return Ok(()),
        };
        match frame {
            Ok(text) => session.accept(&text, stream.max_bytes),
            Err(error) if error.kind() == ErrorKind::UnexpectedEof => {
                session.settled().await;
                return Ok(());
            }
            Err(error) => return Err(error),
        }
    }
}

/// Writes what the channel sends, until that ends or, after `stop`, nothing waits. Then it ends the server's side.
async fn outbound(
    stream: &WsSession,
    mut frames: impl Stream<Item = String> + Unpin,
    mut writer: impl AsyncWrite + Unpin,
    stop: &Notify,
) -> io::Result<()> {
    loop {
        let frame = tokio::select! {
            biased;
            frame = frames.next() => frame,
            () = stop.notified() => None,
        };
        let Some(text) = frame else { return writer.shutdown().await };
        write_frame(&mut writer, &text).await?;
        stream.session.delivered(text.len());
    }
}

async fn pump(
    stream: &WsSession,
    mut reader: impl AsyncRead + Unpin,
    writer: impl AsyncWrite + Unpin,
    timeout: Duration,
) -> io::Result<()> {
    let frames = stream
        .outgoing
        .lock()
        .ok()
        .and_then(|mut o| o.take())
        .ok_or_else(|| io::Error::other("WebTransport channel already served"))?;
    if tokio::time::timeout(timeout, reader.read_u32()).await?? != 0 {
        return Err(bad_frame());
    }
    let (stop_reading, stop_writing) = (Notify::new(), Notify::new());
    let mut reading = pin!(inbound(stream, reader, &stop_reading));
    let mut writing = pin!(outbound(stream, frames, writer, &stop_writing));
    // Race the two loops, never the individual read and write operations: cancelling a partial
    // read on each outgoing notification would desynchronize the length prefix.
    tokio::select! {
        result = &mut reading => {
            if result.is_ok() {
                // The client sends no more. It still gets what waits for it, the answers to its last calls.
                stop_writing.notify_one();
                let _ = tokio::time::timeout(timeout, writing).await;
            }
            result
        }
        result = &mut writing => {
            // The client takes nothing any more, so none of its messages waits for that.
            stream.session.attach_fn(Box::new(drop));
            // A client that is gone: the reader hears that itself, after the messages that have arrived.
            if result.err().is_none_or(|error| error.kind() == ErrorKind::InvalidData) {
                stop_reading.notify_one();
            }
            tokio::time::timeout(timeout, reading).await?
        }
    }
}

/// Mark the trusted channel GET with `fyrqo::realtime::WebTransport`, run the application and
/// pass its response here. A refused handshake never writes channel frames. The timeout bounds
/// the initial four-byte preface, and what is left to do when one side of the stream has ended.
/// `Ok`: the stream has ended. The client ends the session when it has read the rest of it.
/// Dropping this future also releases the channel. After the end of a connection give it some
/// time first: messages that have arrived are still handled.
pub async fn serve(
    response: &mut fyrqo::Response,
    reader: impl AsyncRead + Unpin,
    writer: impl AsyncWrite + Unpin,
    timeout: Duration,
) -> io::Result<()> {
    serve_until(response, reader, writer, timeout, std::future::pending()).await
}

/// [`serve`] for a host that knows when the connection is `over`. The handlers have `timeout` from then on, so that
/// one that never ends does not keep the session. `leave` runs to its end.
async fn serve_until(
    response: &mut fyrqo::Response,
    reader: impl AsyncRead + Unpin,
    writer: impl AsyncWrite + Unpin,
    timeout: Duration,
    over: impl Future<Output = ()>,
) -> io::Result<()> {
    let upgrade = response
        .extensions_mut()
        .remove::<WebTransportUpgrade>()
        .ok_or_else(|| io::Error::new(ErrorKind::PermissionDenied, "WebTransport channel refused"))?;
    if response.status() != http::StatusCode::NO_CONTENT {
        return Err(io::Error::new(ErrorKind::PermissionDenied, "WebTransport channel refused"));
    }
    let late = async {
        over.await;
        tokio::time::sleep(timeout).await;
    };
    let result = tokio::select! {
        result = pump(&upgrade.stream, reader, writer, timeout) => result,
        () = late => Err(ErrorKind::TimedOut.into()),
    };
    upgrade.stream.session.left().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn trusted_channel_stream_runs_the_application_and_answers_ping() -> io::Result<()> {
        stream_roundtrip(1, false).await?;
        stream_roundtrip(1, true).await
    }

    #[tokio::test]
    #[ignore = "opt-in transport measurements"]
    async fn measure_webtransport() -> io::Result<()> {
        stream_roundtrip(257, true).await
    }

    /// `finish`: the client ends its stream behind its last message. It breaks the protocol otherwise.
    async fn stream_roundtrip(count: usize, finish: bool) -> io::Result<()> {
        use fyrqo::realtime::{Channel, RealtimeOptions, Transport, WebTransport};
        use std::sync::Arc;

        let app = fyrqo::App::builder()
            .options(fyrqo::AppOptions {
                realtime: Some(RealtimeOptions {
                    transports: Some(vec![Transport::Webtransport]),
                    ..Default::default()
                }),
                ..Default::default()
            })
            .channel(Channel::new("chat"))
            .build()
            .unwrap();
        let mut req =
            http::Request::builder().uri("https://site.test/_fyrqo/ch/chat").body(fyrqo::Body::Empty).unwrap();
        req.extensions_mut().insert(WebTransport);
        let mut response = app.fetch(req, Arc::new(fyrqo::TestPlatform::default())).await;
        assert_eq!(response.status(), 204);
        let (mut client, server) = tokio::io::duplex(1024);
        let (rx, tx) = tokio::io::split(server);
        let deadline = Duration::from_secs(3);
        let exchange = async {
            client.write_u32(0).await?;
            let hello = read_frame(&mut client, 1024).await?;
            assert!(hello.contains(r#""hello""#));
            let mut times = Vec::new();
            for i in 0..count {
                let started = std::time::Instant::now();
                write_frame(&mut client, r#"{"t":"ping"}"#).await?;
                assert_eq!(read_frame(&mut client, 1024).await?, r#"{"t":"pong"}"#);
                if i > 0 {
                    times.push(started.elapsed().as_nanos());
                }
            }
            if !times.is_empty() {
                times.sort_unstable();
                let peak = std::fs::read_to_string("/proc/self/status")
                    .ok()
                    .and_then(|s| s.lines().find_map(|line| line.strip_prefix("VmHWM:").map(|n| n.trim().to_owned())));
                println!(
                    "WebTransport p50={}ns p99={}ns process peak RSS={}",
                    times[times.len() / 2 - 1],
                    times[(times.len() * 99).div_ceil(100) - 1],
                    peak.as_deref().unwrap_or("unavailable")
                );
            }
            if !finish {
                return client.write_u32(0).await;
            }
            write_frame(&mut client, r#"{"t":"ping"}"#).await?;
            client.shutdown().await?;
            assert_eq!(read_frame(&mut client, 1024).await?, r#"{"t":"pong"}"#);
            assert_eq!(client.read(&mut [0]).await?, 0);
            Ok(())
        };
        let (result, frames) =
            tokio::time::timeout(deadline, async { tokio::join!(serve(&mut response, rx, tx, deadline), exchange) })
                .await?;
        frames?;
        assert_eq!(result.map_err(|error| error.kind()), if finish { Ok(()) } else { Err(ErrorKind::InvalidData) });
        Ok(())
    }

    #[tokio::test(start_paused = true)]
    async fn the_calls_of_a_client_that_is_gone_wait_for_nothing() {
        use fyrqo::realtime::{Channel, WebTransport, handler_fn};
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

        let (handled, count) = (Arc::new(AtomicUsize::new(0)), 40);
        let calls = handled.clone();
        let file = handler_fn(move |_, _| {
            calls.fetch_add(1, SeqCst);
            async { Ok(fyrqo::Value::str("x".repeat(2000))) }
        });
        let options = r#"{"realtime":{"maxQueuedBytes":10000,"transports":["webtransport"]}}"#;
        let app = fyrqo::App::builder()
            .options(fyrqo::AppOptions::from_json(options).unwrap())
            .channel(Channel::new("chat").handler("file", file))
            .build()
            .unwrap();
        let mut request = http::Request::get("https://site.test/_fyrqo/ch/chat").body(fyrqo::Body::Empty).unwrap();
        request.extensions_mut().insert(WebTransport);
        let mut response = app.fetch(request, Arc::new(fyrqo::TestPlatform::default())).await;
        let (mut client, server) = tokio::io::duplex(8000);
        let (rx, tx) = tokio::io::split(server);
        let timeout = Duration::from_secs(3);
        let asks = async {
            client.write_u32(0).await.unwrap();
            for id in 0..count {
                write_frame(&mut client, &format!(r#"{{"t":"rpc","id":{id},"m":"file"}}"#)).await.unwrap();
            }
            tokio::time::sleep(timeout).await;
            let waited = handled.load(SeqCst);
            drop(client);
            (waited, tokio::time::Instant::now())
        };
        let (_, (waited, left)) = tokio::join!(serve(&mut response, rx, tx, timeout), asks);
        assert!(waited < count / 2, "{waited} calls were handled while the client took nothing");
        assert_eq!(handled.load(SeqCst), count);
        assert!(left.elapsed() < timeout, "{:?}", left.elapsed());
    }

    #[tokio::test]
    async fn frames_use_the_same_big_endian_utf8_wire_format_as_the_client() -> io::Result<()> {
        let mut bytes = Vec::new();
        write_frame(&mut bytes, "é").await?;
        assert_eq!(bytes, [0, 0, 0, 2, 195, 169]);
        write_frame(&mut bytes, "{}").await?;
        for i in 0..6 {
            let mut partial = &bytes[..i];
            assert!(read_frame(&mut partial, 2).await.is_err());
        }
        let mut input = bytes.as_slice();
        assert_eq!(read_frame(&mut input, 2).await?, "é");
        assert_eq!(read_frame(&mut input, 2).await?, "{}");
        assert!(input.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn rejects_zero_oversized_truncated_and_non_utf8_frames() {
        for bytes in [&[0, 0, 0, 0][..], &[255, 255, 255, 255], &[0, 0, 0, 2, 1], &[0, 0, 0, 1, 255]] {
            let mut input = bytes;
            assert!(read_frame(&mut input, 2).await.is_err());
        }
    }
}
