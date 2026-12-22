//! One reliable WebTransport bidirectional stream per channel. Use the optional native
//! listener or supply an existing HTTP/3 host's accepted streams to [`serve`].

#![forbid(unsafe_code)]

use std::io::{self, ErrorKind};
use std::time::Duration;

use futures_util::StreamExt;
use fyrqo::realtime::{WebTransportUpgrade, WsSession};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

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

async fn write_frame(writer: &mut (impl AsyncWrite + Unpin), frame: &str, max: usize) -> io::Result<()> {
    if frame.is_empty() || frame.len() > max {
        return Err(bad_frame());
    }
    writer.write_u32(u32::try_from(frame.len()).map_err(|_| bad_frame())?).await?;
    writer.write_all(frame.as_bytes()).await?;
    writer.flush().await
}

async fn inbound(stream: &WsSession, mut reader: impl AsyncRead + Unpin) -> io::Result<()> {
    loop {
        let text = read_frame(&mut reader, stream.max_bytes).await?;
        stream.session.receive(&text, stream.max_bytes).await;
    }
}

async fn pump(
    stream: &WsSession,
    mut reader: impl AsyncRead + Unpin,
    mut writer: impl AsyncWrite + Unpin,
    timeout: Duration,
) -> io::Result<()> {
    let mut outbound = stream
        .outgoing
        .lock()
        .ok()
        .and_then(|mut o| o.take())
        .ok_or_else(|| io::Error::other("WebTransport channel already served"))?;
    if tokio::time::timeout(timeout, reader.read_u32()).await?? != 0 {
        return Err(bad_frame());
    }
    // Race the two loops, never the individual read and write operations: cancelling a partial
    // read on each outgoing notification would desynchronize the length prefix.
    tokio::select! {
        result = inbound(stream, reader) => result,
        result = async {
            while let Some(text) = outbound.next().await {
                write_frame(&mut writer, &text, stream.max_bytes).await?;
                stream.session.delivered(text.len());
            }
            writer.shutdown().await
        } => result,
    }
}

/// Mark the trusted channel GET with `fyrqo::realtime::WebTransport`, run the application and
/// pass its response here. A refused handshake never writes channel frames. The timeout bounds
/// the initial four-byte preface. Dropping this future also releases the channel.
pub async fn serve(
    response: &mut fyrqo::Response,
    reader: impl AsyncRead + Unpin,
    writer: impl AsyncWrite + Unpin,
    timeout: Duration,
) -> io::Result<()> {
    let upgrade = response
        .extensions_mut()
        .remove::<WebTransportUpgrade>()
        .ok_or_else(|| io::Error::new(ErrorKind::PermissionDenied, "WebTransport channel refused"))?;
    if response.status() != http::StatusCode::NO_CONTENT {
        return Err(io::Error::new(ErrorKind::PermissionDenied, "WebTransport channel refused"));
    }
    let result = pump(&upgrade.stream, reader, writer, timeout).await;
    upgrade.stream.session.close().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn trusted_channel_stream_runs_the_application_and_answers_ping() -> io::Result<()> {
        stream_roundtrip(1).await
    }

    #[tokio::test]
    #[ignore = "opt-in transport measurements"]
    async fn measure_webtransport() -> io::Result<()> {
        stream_roundtrip(257).await
    }

    async fn stream_roundtrip(count: usize) -> io::Result<()> {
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
                write_frame(&mut client, r#"{"t":"ping"}"#, 1024).await?;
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
            client.write_u32(0).await
        };
        let (result, frames) =
            tokio::time::timeout(deadline, async { tokio::join!(serve(&mut response, rx, tx, deadline), exchange) })
                .await?;
        frames?;
        assert_eq!(result.unwrap_err().kind(), ErrorKind::InvalidData);
        Ok(())
    }

    #[tokio::test]
    async fn frames_use_the_same_big_endian_utf8_wire_format_as_the_client() -> io::Result<()> {
        let mut bytes = Vec::new();
        write_frame(&mut bytes, "é", 2).await?;
        assert_eq!(bytes, [0, 0, 0, 2, 195, 169]);
        write_frame(&mut bytes, "{}", 2).await?;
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
