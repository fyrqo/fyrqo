//! Brotli / gzip for text responses, like `@fyrqo/serve`: streamed pages compressed chunk by
//! chunk (flushed), hashed assets compressed once at max quality and cached.

use crate::options::CompressionOptions;
use bytes::Bytes;
use futures_util::StreamExt;
use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderValue, Method, header};
use std::collections::VecDeque;
use std::io::Write;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    Br,
    Gzip,
}

impl Encoding {
    fn name(self) -> &'static str {
        match self {
            Encoding::Br => "br",
            Encoding::Gzip => "gzip",
        }
    }
}

/// RFC 9110 §12.5.3: the first of `offered` the client accepts with q > 0.
pub fn negotiate(accept: &str, offered: &[Encoding]) -> Option<Encoding> {
    let mut q: Vec<(String, f64)> = Vec::new();
    for part in accept.split(',') {
        let mut it = part.trim().split(';');
        let name = it.next().unwrap_or("").trim().to_ascii_lowercase();
        let weight = it.map(str::trim).find_map(|p| p.strip_prefix("q=")).map_or(1.0, |v| v.parse().unwrap_or(0.0));
        q.push((name, weight));
    }
    let weight = |n: &str| q.iter().find(|(k, _)| k == n).or_else(|| q.iter().find(|(k, _)| k == "*")).map(|(_, w)| *w);
    offered.iter().copied().find(|e| weight(e.name()).is_some_and(|w| w > 0.0))
}

pub struct Compressor {
    offered: Vec<Encoding>,
    types: regex_lite::Regex,
    min_bytes: u64,
    br: (u32, u32),
    gz: (u32, u32),
    max: usize,
    cache: Mutex<(VecDeque<String>, std::collections::HashMap<String, Bytes>)>,
}

impl Compressor {
    pub fn new(o: &CompressionOptions) -> Compressor {
        let names: Vec<&str> = match &o.encodings {
            Some(list) => list.iter().map(|e| e.as_str()).collect(),
            None => d::COMPRESS_ENCODINGS.to_vec(),
        };
        let offered = names
            .into_iter()
            .filter_map(|e| match e {
                "br" => Some(Encoding::Br),
                "gzip" => Some(Encoding::Gzip),
                _ => None,
            })
            .collect();
        let level = |l: &Option<crate::options::Levels>, dy: u64, st: u64| {
            (
                l.as_ref().and_then(|l| l.dynamic).unwrap_or(u32::try_from(dy).unwrap_or(5)),
                l.as_ref().and_then(|l| l.r#static).unwrap_or(u32::try_from(st).unwrap_or(11)),
            )
        };
        Compressor {
            offered,
            types: regex_lite::Regex::new(o.types.as_deref().unwrap_or(d::COMPRESSIBLE))
                .unwrap_or_else(|_| regex_lite::Regex::new(d::COMPRESSIBLE).expect("default")),
            min_bytes: o.min_bytes.unwrap_or(d::COMPRESS_MIN_BYTES),
            br: level(&o.brotli_quality, d::BROTLI_QUALITY, d::BROTLI_QUALITY_STATIC),
            gz: level(&o.gzip_level, d::GZIP_LEVEL, d::GZIP_LEVEL_STATIC),
            max: usize::try_from(o.cache_entries.unwrap_or(d::COMPRESS_CACHE_ENTRIES)).unwrap_or(usize::MAX),
            cache: Mutex::new((VecDeque::new(), std::collections::HashMap::new())),
        }
    }

    pub async fn compress(
        &self,
        method: &Method,
        path: &str,
        req: &HeaderMap,
        mut r: Response,
        immutable_prefix: &str,
    ) -> Response {
        let h = r.headers();
        let status = r.status().as_u16();
        let get = |k: &str| h.get(k).and_then(|v| v.to_str().ok());
        if r.body().is_empty()
            || method == Method::HEAD
            || matches!(status, 206 | 204 | 304)
            || h.contains_key(header::CONTENT_ENCODING)
            || get("cache-control").is_some_and(|c| c.contains("no-transform"))
            || !self.types.is_match(get("content-type").unwrap_or(""))
        {
            return r;
        }
        let accept = req.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).unwrap_or("");
        let Some(enc) = negotiate(accept, &self.offered) else { return with_vary(r) };
        if get("content-length").and_then(|l| l.parse::<u64>().ok()).is_some_and(|l| l < self.min_bytes) {
            return with_vary(r);
        }
        let streaming = matches!(r.body(), Body::Stream(_))
            && get("content-length").is_none()
            && get("x-accel-buffering") == Some("no");
        if streaming {
            let body = std::mem::take(r.body_mut());
            let Body::Stream(s) = body else { return r };
            *r.body_mut() =
                Body::stream(stream_compress(s, enc, if enc == Encoding::Br { self.br.0 } else { self.gz.0 }));
            return encoded(r, enc);
        }
        let hashed = path.starts_with(immutable_prefix);
        let key = format!("{}:{path}", enc.name());
        if hashed && let Some(b) = self.cache.lock().ok().and_then(|c| c.1.get(&key).cloned()) {
            *r.body_mut() = Body::Full(b);
            return encoded(r, enc);
        }
        let body = std::mem::take(r.body_mut());
        let Ok(raw) = body.bytes(None).await else { return r };
        if (raw.len() as u64) < self.min_bytes {
            *r.body_mut() = Body::Full(raw);
            return with_vary(r);
        }
        let level = match (enc, hashed) {
            (Encoding::Br, true) => self.br.1,
            (Encoding::Br, false) => self.br.0,
            (Encoding::Gzip, true) => self.gz.1,
            (Encoding::Gzip, false) => self.gz.0,
        };
        let out = Bytes::from(compress_all(&raw, enc, level));
        if hashed && let Ok(mut c) = self.cache.lock() {
            if c.0.len() >= self.max
                && let Some(old) = c.0.pop_front()
            {
                c.1.remove(&old);
            }
            c.0.push_back(key.clone());
            c.1.insert(key, out.clone());
        }
        *r.body_mut() = Body::Full(out);
        encoded(r, enc)
    }
}

fn add_vary(h: &mut HeaderMap) {
    let vary = h.get(header::VARY).and_then(|v| v.to_str().ok()).map(str::to_string);
    if vary.as_deref().is_some_and(|v| v.to_ascii_lowercase().contains("accept-encoding")) {
        return;
    }
    let v = vary.map_or_else(|| "accept-encoding".to_string(), |v| format!("{v}, accept-encoding"));
    if let Ok(v) = HeaderValue::from_str(&v) {
        h.insert(header::VARY, v);
    }
}

fn with_vary(mut r: Response) -> Response {
    add_vary(r.headers_mut());
    r
}

fn encoded(mut r: Response, enc: Encoding) -> Response {
    let h = r.headers_mut();
    h.insert(header::CONTENT_ENCODING, HeaderValue::from_static(enc.name()));
    h.remove(header::CONTENT_LENGTH);
    // A strong ETag names exact bytes; the encoded body is different bytes.
    if let Some(tag) =
        h.get(header::ETAG).and_then(|v| v.to_str().ok()).filter(|t| !t.starts_with("W/")).map(str::to_string)
        && let Ok(v) = HeaderValue::from_str(&format!("W/{tag}"))
    {
        h.insert(header::ETAG, v);
    }
    add_vary(h);
    r
}

pub fn compress_all(raw: &[u8], enc: Encoding, level: u32) -> Vec<u8> {
    match enc {
        Encoding::Br => {
            let mut out = Vec::new();
            {
                let mut w = brotli::CompressorWriter::new(&mut out, 4096, level, 22);
                let _ = w.write_all(raw);
            }
            out
        }
        Encoding::Gzip => {
            let mut w = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(level));
            let _ = w.write_all(raw);
            w.finish().unwrap_or_default()
        }
    }
}

enum Encoder {
    Br(Box<brotli::CompressorWriter<Vec<u8>>>),
    Gz(flate2::write::GzEncoder<Vec<u8>>),
}

impl Encoder {
    fn write_flush(&mut self, data: &[u8]) -> Bytes {
        match self {
            Encoder::Br(w) => {
                let _ = w.write_all(data);
                let _ = w.flush();
                Bytes::from(std::mem::take(w.get_mut()))
            }
            Encoder::Gz(w) => {
                let _ = w.write_all(data);
                let _ = w.flush();
                Bytes::from(std::mem::take(w.get_mut()))
            }
        }
    }
    fn finish(self) -> Bytes {
        match self {
            Encoder::Br(w) => Bytes::from(w.into_inner()),
            Encoder::Gz(w) => Bytes::from(w.finish().unwrap_or_default()),
        }
    }
}

type Chunks = std::pin::Pin<Box<dyn futures_util::Stream<Item = Result<Bytes, fyrqo::body::BoxError>> + Send>>;

/// Compresses a stream chunk by chunk, flushing each one so the browser gets it right away.
pub fn stream_compress(
    source: Chunks,
    enc: Encoding,
    level: u32,
) -> impl futures_util::Stream<Item = Result<Bytes, fyrqo::body::BoxError>> + Send {
    let encoder = match enc {
        Encoding::Br => Encoder::Br(Box::new(brotli::CompressorWriter::new(Vec::new(), 4096, level, 22))),
        Encoding::Gzip => Encoder::Gz(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(level))),
    };
    futures_util::stream::unfold((source, Some(encoder)), |(mut source, encoder)| async move {
        let mut encoder = encoder?;
        match source.next().await {
            Some(Ok(chunk)) => {
                let out = encoder.write_flush(&chunk);
                Some((Ok(out), (source, Some(encoder))))
            }
            Some(Err(e)) => Some((Err(e), (source, None))),
            None => Some((Ok(encoder.finish()), (source, None))),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn negotiation() {
        let both = [Encoding::Br, Encoding::Gzip];
        assert_eq!(negotiate("gzip, br", &both), Some(Encoding::Br));
        assert_eq!(negotiate("br;q=0, gzip", &both), Some(Encoding::Gzip));
        assert_eq!(negotiate("*", &both), Some(Encoding::Br));
        assert_eq!(negotiate("*;q=0", &both), None);
        assert_eq!(negotiate("identity", &both), None);
        assert_eq!(negotiate("br, gzip", &[Encoding::Gzip]), Some(Encoding::Gzip));
    }
    #[test]
    fn round_trips() {
        let text = "hello fyrqo ".repeat(200);
        let gz = compress_all(text.as_bytes(), Encoding::Gzip, 6);
        let mut d = flate2::read::GzDecoder::new(&gz[..]);
        let mut s = String::new();
        std::io::Read::read_to_string(&mut d, &mut s).unwrap();
        assert_eq!(s, text);
        let br = compress_all(text.as_bytes(), Encoding::Br, 5);
        let mut out = Vec::new();
        brotli::BrotliDecompress(&mut &br[..], &mut out).unwrap();
        assert_eq!(out, text.as_bytes());
    }
}
