//! The server's side of an HTTP/3 connection that carries one WebTransport session (RFC 9114, RFC 9220 and
//! draft-ietf-webtrans-http3). quinn does QUIC and TLS, wtransport's protocol crate the frames and headers. All of it
//! runs in the connection's own task: when that one ends, nothing else keeps the connection open.

use futures_util::stream::{FuturesUnordered, StreamExt};
use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};
use wtransport::proto::bytes::AsyncRead;
use wtransport::proto::frame::{Frame, FrameKind};
use wtransport::proto::headers::Headers;
use wtransport::proto::session::{SessionRequest, SessionResponse};
use wtransport::proto::settings::Settings;
use wtransport::proto::stream::biremote::StreamBiRemoteQuic;
use wtransport::proto::stream_header::{StreamHeader, StreamKind};
use wtransport::proto::varint::VarInt;
use wtransport::quinn::{Connection, RecvStream, SendStream};

/// The streams a client may have open at once, in both directions: its CONNECT, the channel's, and one too many,
/// which ends the session.
pub(super) const BIDI_STREAMS: u32 = 3;
/// In one direction: the control stream, the two of QPACK, and one more, which a server has to ignore or which ends
/// the session.
pub(super) const UNI_STREAMS: u32 = 4;
/// A channel takes no datagrams, but a browser wants a server that could: room for one, which ends the session.
pub(super) const DATAGRAM_BYTES: usize = 1_500;

/// The protocol crate reads through a trait of its own.
struct Reader<'a>(&'a mut RecvStream);

impl AsyncRead for Reader<'_> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut [u8]) -> Poll<io::Result<usize>> {
        self.0.poll_read(cx, buf).map_err(io::Error::from)
    }
}

/// The first frame of a stream that says something: RFC 9114 §7.2.8 reserves types that do not.
async fn first_frame(stream: &mut RecvStream) -> Option<Frame<'static>> {
    let mut frames = StreamBiRemoteQuic::accept_bi().upgrade();
    loop {
        let frame = frames.read_frame_async(&mut Reader(stream)).await.ok()?;
        if !matches!(frame.kind(), FrameKind::Exercise(_)) {
            return Some(frame);
        }
    }
}

/// Reads a stream to its end and keeps nothing of it.
async fn discard(stream: &mut RecvStream) {
    while let Ok(Some(_)) = stream.read_chunk(usize::MAX, true).await {}
}

/// Takes what a client's HTTP/3 sends beside the session, which needs no answer. Resolves when the client sends what
/// a channel does not have, a one-way stream or a datagram of the session, or when the connection is over.
pub(super) async fn beside(connection: &Connection) {
    let mut open = FuturesUnordered::new();
    loop {
        tokio::select! {
            stream = connection.accept_uni() => match stream {
                Ok(mut stream) => open.push(async move {
                    let header = StreamHeader::read_async(&mut Reader(&mut stream)).await;
                    let of_session = header.is_ok_and(|header| matches!(header.kind(), StreamKind::WebTransport));
                    if !of_session {
                        discard(&mut stream).await;
                    }
                    of_session
                }),
                Err(_) => return,
            },
            Some(of_session) = open.next() => if of_session {
                return;
            },
            _ = connection.read_datagram() => return,
        }
    }
}

/// A client's session, from its CONNECT on.
pub(super) struct Session {
    pub request: SessionRequest,
    send: SendStream,
    recv: RecvStream,
    /// Open as long as the connection: a client takes its end for an error.
    _control: SendStream,
}

impl Session {
    /// Sends the settings a browser waits for, then reads its CONNECT. `None`: it wants something else, or left.
    pub async fn accept(connection: &Connection) -> Option<Self> {
        let settings = Settings::builder()
            .qpack_max_table_capacity(VarInt::from_u32(0))
            .qpack_blocked_streams(VarInt::from_u32(0))
            .enable_connect_protocol()
            .enable_webtransport()
            .enable_h3_datagrams()
            .webtransport_max_sessions(VarInt::from_u32(1))
            .build();
        let mut hello = Vec::new();
        StreamHeader::new_control().write(&mut hello).ok()?;
        settings.generate_frame().write(&mut hello).ok()?;
        let mut control = connection.open_uni().await.ok()?;
        control.write_all(&hello).await.ok()?;

        let (send, mut recv) = connection.accept_bi().await.ok()?;
        let frame = first_frame(&mut recv).await.filter(|frame| matches!(frame.kind(), FrameKind::Headers))?;
        let request = SessionRequest::try_from(Headers::with_frame(&frame).ok()?).ok()?;
        Some(Self { request, send, recv, _control: control })
    }

    pub async fn answer(&mut self, response: SessionResponse) -> Option<()> {
        let mut head = Vec::new();
        response.headers().generate_frame().write(&mut head).ok()?;
        self.send.write_all(&head).await.ok()
    }

    /// Refuses the client and waits until it knows: what is still on its way is lost with the connection.
    pub async fn refuse(mut self, response: SessionResponse) {
        if self.answer(response).await.is_some() && self.send.finish().is_ok() {
            let _ = self.send.stopped().await;
        }
    }

    /// The channel's stream: the next one the client opens.
    pub async fn stream(&self, connection: &Connection) -> Option<(SendStream, RecvStream)> {
        let (send, mut recv) = connection.accept_bi().await.ok()?;
        let session = first_frame(&mut recv).await?.session_id()?;
        (session.into_u64() == u64::from(self.recv.id())).then_some((send, recv))
    }

    /// Resolves when the client ends the session, which ends the stream of its CONNECT.
    pub async fn ended(&mut self) {
        discard(&mut self.recv).await;
    }
}
