//! A response body of the native `fetch` client: decoded as `fetch` decodes it (`Content-Encoding` gzip, deflate,
//! br), and capped on the decoded bytes, so a small compressed body can't fill memory.

use bytes::Bytes;
use fyrqo::BoxFuture;
use fyrqo::fetch::BodyError;
use http_body_util::BodyExt;
use std::io::Write;

enum Coding {
    Identity,
    Gzip,
    Deflate,
    Brotli,
}

/// The body, read when the code asks for it.
pub(crate) struct Decoded {
    body: hyper::body::Incoming,
    coding: Coding,
}

impl Decoded {
    pub(crate) fn new(body: hyper::body::Incoming, headers: &http::HeaderMap) -> Decoded {
        let coding = match headers.get(http::header::CONTENT_ENCODING).map(|v| v.as_bytes().to_ascii_lowercase()) {
            Some(c) if c == b"gzip" || c == b"x-gzip" => Coding::Gzip,
            Some(c) if c == b"deflate" => Coding::Deflate,
            Some(c) if c == b"br" => Coding::Brotli,
            // Another coding is left as it is, as `fetch` leaves it.
            _ => Coding::Identity,
        };
        Decoded { body, coding }
    }
}

/// Bytes up to a limit; past it a write fails, and `over` says why.
struct Capped {
    bytes: Vec<u8>,
    limit: usize,
    over: bool,
}

impl Write for Capped {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.bytes.len() + buf.len() > self.limit {
            self.over = true;
            return Err(std::io::Error::other("over the limit"));
        }
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Where the body's frames go: as they are, or through their decoder.
enum Sink {
    Identity(Capped),
    Gzip(flate2::write::GzDecoder<Capped>),
    Deflate(flate2::write::ZlibDecoder<Capped>),
    Brotli(Box<brotli::DecompressorWriter<Capped>>),
}

impl Sink {
    fn new(coding: &Coding, limit: usize) -> Sink {
        let out = Capped { bytes: Vec::new(), limit, over: false };
        match coding {
            Coding::Identity => Sink::Identity(out),
            Coding::Gzip => Sink::Gzip(flate2::write::GzDecoder::new(out)),
            Coding::Deflate => Sink::Deflate(flate2::write::ZlibDecoder::new(out)),
            Coding::Brotli => Sink::Brotli(Box::new(brotli::DecompressorWriter::new(out, 4096))),
        }
    }

    fn capped(&self) -> &Capped {
        match self {
            Sink::Identity(c) => c,
            Sink::Gzip(d) => d.get_ref(),
            Sink::Deflate(d) => d.get_ref(),
            Sink::Brotli(d) => d.get_ref(),
        }
    }

    /// Why a write or the end failed: the cap, or a body that doesn't decode.
    fn error(&self, e: &std::io::Error) -> BodyError {
        if self.capped().over { BodyError::TooLarge } else { BodyError::Failed(format!("decoding the body: {e}")) }
    }

    fn write(&mut self, data: &[u8]) -> Result<(), BodyError> {
        let written = match self {
            Sink::Identity(c) => c.write_all(data),
            Sink::Gzip(d) => d.write_all(data),
            Sink::Deflate(d) => d.write_all(data),
            Sink::Brotli(d) => d.write_all(data),
        };
        written.map_err(|e| self.error(&e))
    }

    fn finish(self) -> Result<Vec<u8>, BodyError> {
        let truncated = || BodyError::Failed("decoding the body: it ends early".into());
        let over = |c: &Capped| if c.over { BodyError::TooLarge } else { truncated() };
        match self {
            Sink::Identity(c) => Ok(c.bytes),
            Sink::Gzip(mut d) => match d.try_finish() {
                Ok(()) => d.finish().map(|c| c.bytes).map_err(|_| truncated()),
                Err(_) => Err(over(d.get_ref())),
            },
            Sink::Deflate(mut d) => match d.try_finish() {
                Ok(()) => d.finish().map(|c| c.bytes).map_err(|_| truncated()),
                Err(_) => Err(over(d.get_ref())),
            },
            Sink::Brotli(mut d) => {
                if d.flush().is_err() {
                    return Err(over(d.get_ref()));
                }
                d.into_inner().map(|c| c.bytes).map_err(|c| over(&c))
            }
        }
    }
}

impl fyrqo::fetch::Body for Decoded {
    fn read(self: Box<Self>, limit: usize) -> BoxFuture<'static, Result<Bytes, BodyError>> {
        Box::pin(async move {
            let Decoded { mut body, coding } = *self;
            let mut sink = Sink::new(&coding, limit);
            let mut empty = true;
            while let Some(frame) = body.frame().await {
                let frame = frame.map_err(|e| BodyError::Failed(e.to_string()))?;
                if let Ok(data) = frame.into_data() {
                    empty &= data.is_empty();
                    sink.write(&data)?;
                }
            }
            // No body at all (`HEAD`, 204), whatever its `Content-Encoding` says: nothing to decode.
            if empty {
                return Ok(Bytes::new());
            }
            sink.finish().map(Bytes::from)
        })
    }
}
