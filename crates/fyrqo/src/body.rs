//! Request and response bodies: empty, a whole buffer, or a stream of chunks.

use crate::MaybeSend;
use bytes::Bytes;
use futures_util::{FutureExt, Stream, StreamExt};
use std::pin::Pin;
use std::task::{Context, Poll};

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

#[cfg(not(target_arch = "wasm32"))]
type ChunkStream = Pin<Box<dyn Stream<Item = Result<Bytes, BoxError>> + Send>>;
#[cfg(target_arch = "wasm32")]
type ChunkStream = Pin<Box<dyn Stream<Item = Result<Bytes, BoxError>>>>;

/// The chunks of a [`Body::Stream`], and how many bytes are still to come, where that is known.
pub struct Chunks {
    chunks: ChunkStream,
    left: Option<u64>,
}

impl Stream for Chunks {
    type Item = Result<Bytes, BoxError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let next = self.chunks.as_mut().poll_next(cx);
        if let (Poll::Ready(Some(Ok(chunk))), Some(left)) = (&next, &mut self.left) {
            *left = left.saturating_sub(chunk.len() as u64);
        }
        next
    }
}

/// A body (the `BodyInit` of a WinterTC `Response`).
#[derive(Default)]
pub enum Body {
    #[default]
    Empty,
    Full(Bytes),
    /// Made with [`Body::stream`] or [`Body::sized`].
    Stream(Chunks),
    /// A buffered payload followed by HTTP/2 trailers, as used by unary gRPC.
    Trailers(Box<(Bytes, http::HeaderMap)>),
}

impl std::fmt::Debug for Body {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Body::Empty => f.write_str("Body::Empty"),
            Body::Full(b) => write!(f, "Body::Full({} bytes)", b.len()),
            Body::Stream(_) => f.write_str("Body::Stream"),
            Body::Trailers(_) => f.write_str("Body::Trailers"),
        }
    }
}

/// What [`Body::bytes`] fails with past its limit.
pub const TOO_LARGE: &str = "body too large";
/// What a host's body fails with when it has not arrived within `server.limits.requestTimeout`.
pub const TOO_SLOW: &str = "request timeout";
/// What a host's body fails with when the bytes are no body: a chunk without its size, say. Its visitor is still there.
pub const MALFORMED: &str = "malformed body";

/// Why the body of a request could not be read, as the error of that request: a 413 past its limit, a 408 when it was
/// too slow, a 400 when it was malformed, and the `AbortError` of a visitor who left while sending it.
pub(crate) fn unread(error: &BoxError, limited: bool, platform: &dyn crate::Platform) -> crate::Error {
    let reason = error.to_string();
    match reason.as_str() {
        TOO_LARGE if limited => crate::error(413, "Payload Too Large"),
        TOO_SLOW => crate::error(408, "Request Timeout"),
        MALFORMED => crate::error(400, "Bad Request"),
        _ if platform.gone().now_or_never().is_some() => {
            crate::Error::Thrown { name: "AbortError", message: "The connection was closed.".into(), cause: None }
        }
        _ => crate::Error::Other(reason),
    }
}

impl Body {
    pub fn stream<S>(s: S) -> Body
    where
        S: Stream<Item = Result<Bytes, BoxError>> + MaybeSend + 'static,
    {
        Body::Stream(Chunks { chunks: Box::pin(s), left: None })
    }

    /// A stream of `size` bytes: a server says that length before it sends them. One that gives another number of bytes
    /// breaks off.
    pub fn sized<S>(size: u64, s: S) -> Body
    where
        S: Stream<Item = Result<Bytes, BoxError>> + MaybeSend + 'static,
    {
        Body::Stream(Chunks { chunks: Box::pin(s), left: Some(size) })
    }

    /// The body with its stream inside another one that gives the same bytes, so its length stays known.
    #[doc(hidden)]
    pub fn through<S>(self, wrap: impl FnOnce(Chunks) -> S) -> Body
    where
        S: Stream<Item = Result<Bytes, BoxError>> + MaybeSend + 'static,
    {
        match self {
            Body::Stream(chunks) => {
                let left = chunks.left;
                Body::Stream(Chunks { chunks: Box::pin(wrap(chunks)), left })
            }
            whole => whole,
        }
    }

    /// The whole body, read to the end. `limit`: fail past this many bytes.
    /// The body, at most `limit` bytes (past it, [`TOO_LARGE`]).
    pub async fn bytes(self, limit: Option<usize>) -> Result<Bytes, BoxError> {
        self.bytes_while(limit, |_| true).await
    }

    /// Inspect each newly extended prefix before polling upstream again. False stops the read.
    pub(crate) async fn bytes_while(
        self,
        limit: Option<usize>,
        mut inspect: impl FnMut(&[u8]) -> bool,
    ) -> Result<Bytes, BoxError> {
        match self {
            Body::Empty => Ok(Bytes::new()),
            Body::Full(b) => {
                if limit.is_some_and(|l| b.len() > l) {
                    return Err(TOO_LARGE.into());
                }
                inspect(&b);
                Ok(b)
            }
            Body::Trailers(pair) => {
                let (data, _) = *pair;
                if limit.is_some_and(|l| data.len() > l) {
                    return Err(TOO_LARGE.into());
                }
                inspect(&data);
                Ok(data)
            }
            Body::Stream(mut s) => {
                let mut out = Vec::new();
                while let Some(chunk) = s.next().await {
                    let chunk = chunk?;
                    if limit.is_some_and(|l| out.len().saturating_add(chunk.len()) > l) {
                        return Err(TOO_LARGE.into());
                    }
                    out.extend_from_slice(&chunk);
                    if !inspect(&out) {
                        break;
                    }
                }
                Ok(Bytes::from(out))
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        matches!(self, Body::Empty) || matches!(self, Body::Full(b) if b.is_empty())
    }
}

/// "UTF-8 decode", as Fetch reads a body into a string (`request.text()`, `Blob.text()`): one leading
/// byte-order mark is dropped, and bytes that are not UTF-8 become U+FFFD.
pub fn utf8(bytes: &[u8]) -> String {
    text(bytes).into_owned()
}

/// The same without a copy, where the bytes are UTF-8.
pub(crate) fn text(bytes: &[u8]) -> std::borrow::Cow<'_, str> {
    let bytes = without_bom(bytes);
    // Quicker than the other for a text of ASCII letters.
    std::str::from_utf8(bytes).map_or_else(|_| String::from_utf8_lossy(bytes), Into::into)
}

/// `bytes` without the UTF-8 byte-order mark they may start with.
pub fn without_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)
}

impl From<String> for Body {
    fn from(s: String) -> Body {
        Body::Full(Bytes::from(s))
    }
}
impl From<&'static str> for Body {
    fn from(s: &'static str) -> Body {
        Body::Full(Bytes::from_static(s.as_bytes()))
    }
}
impl From<Bytes> for Body {
    fn from(b: Bytes) -> Body {
        Body::Full(b)
    }
}
impl From<Vec<u8>> for Body {
    fn from(b: Vec<u8>) -> Body {
        Body::Full(Bytes::from(b))
    }
}
impl From<()> for Body {
    fn from((): ()) -> Body {
        Body::Empty
    }
}

impl http_body::Body for Body {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<http_body::Frame<Bytes>, BoxError>>> {
        let this = self.get_mut();
        match this {
            Body::Empty => Poll::Ready(None),
            Body::Full(b) => {
                let data = std::mem::take(b);
                *this = Body::Empty;
                if data.is_empty() { Poll::Ready(None) } else { Poll::Ready(Some(Ok(http_body::Frame::data(data)))) }
            }
            Body::Trailers(pair) if !pair.0.is_empty() => {
                Poll::Ready(Some(Ok(http_body::Frame::data(std::mem::take(&mut pair.0)))))
            }
            Body::Trailers(pair) => {
                let trailers = std::mem::take(&mut pair.1);
                *this = Body::Empty;
                Poll::Ready(Some(Ok(http_body::Frame::trailers(trailers))))
            }
            Body::Stream(s) => Pin::new(s).poll_next(cx).map(|o| o.map(|r| r.map(http_body::Frame::data))),
        }
    }

    fn is_end_stream(&self) -> bool {
        match self {
            Body::Empty => true,
            Body::Full(b) => b.is_empty(),
            Body::Stream(_) | Body::Trailers(_) => false,
        }
    }

    fn size_hint(&self) -> http_body::SizeHint {
        match self {
            Body::Empty => http_body::SizeHint::with_exact(0),
            Body::Full(b) => http_body::SizeHint::with_exact(b.len() as u64),
            Body::Stream(s) => s.left.map_or_else(http_body::SizeHint::default, http_body::SizeHint::with_exact),
            Body::Trailers(_) => http_body::SizeHint::default(),
        }
    }
}
