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

fn quality(value: &str) -> f64 {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    if !matches!(whole, "0" | "1") || fraction.len() > 3 || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return 0.0;
    }
    value.parse().ok().filter(|v: &f64| *v <= 1.0).unwrap_or(0.0)
}

/// RFC 9110 §12.5.3: highest client weight, breaking ties in server preference order.
pub fn negotiate(accept: &str, offered: &[Encoding]) -> Option<Encoding> {
    let mut q = std::collections::HashMap::new();
    for part in accept.split(',') {
        let mut it = part.trim().split(';');
        let name = it.next().unwrap_or("").trim().to_ascii_lowercase();
        let weight =
            it.map(str::trim).find_map(|p| p.strip_prefix("q=").or_else(|| p.strip_prefix("Q="))).map_or(1.0, quality);
        q.insert(name, weight);
    }
    let mut best = None;
    let mut highest = 0.0;
    for enc in offered {
        let weight = q.get(enc.name()).or_else(|| q.get("*")).copied().unwrap_or(0.0);
        if weight > highest {
            best = Some(*enc);
            highest = weight;
        }
    }
    if highest < q.get("identity").copied().unwrap_or(0.0) { None } else { best }
}

fn no_transform(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::CACHE_CONTROL)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|d| d.trim().eq_ignore_ascii_case("no-transform"))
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
        if matches!(status, 206 | 204)
            || h.contains_key(header::CONTENT_ENCODING)
            || no_transform(h)
            || no_transform(req)
            || !self.types.is_match(get("content-type").unwrap_or(""))
        {
            return r;
        }
        let accept = req.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).unwrap_or("");
        let Some(enc) = negotiate(accept, &self.offered) else { return with_vary(r) };
        if get("content-length").and_then(|l| l.parse::<u64>().ok()).is_some_and(|l| l < self.min_bytes) {
            return with_vary(r);
        }
        if *method == Method::HEAD || status == 304 {
            *r.body_mut() = Body::default();
            return encoded(r, enc);
        }
        if r.body().is_empty() {
            return r;
        }
        let streaming = matches!(r.body(), Body::Stream(_)) && get("content-length").is_none();
        if streaming {
            let body = std::mem::take(r.body_mut());
            let Body::Stream(s) = body else { return r };
            *r.body_mut() =
                Body::stream(stream_compress(s, enc, if enc == Encoding::Br { self.br.0 } else { self.gz.0 }));
            return encoded(r, enc);
        }
        // A shareable copy of a file (the static server's: a GET, 200, with an ETag naming its bytes) is cached
        // under that ETag; any other shareable answer under a digest of its bytes, below.
        let file = path.starts_with(immutable_prefix);
        let key = if file { cache_key(method, &r, enc, path) } else { None };
        if let Some(key) = &key
            && let Some(b) = self.cache.lock().ok().and_then(|c| c.1.get(key).cloned())
        {
            *r.body_mut() = Body::Full(b);
            return encoded(r, enc);
        }
        let body = std::mem::take(r.body_mut());
        let Ok(raw) = body.bytes(None).await else { return r };
        if (raw.len() as u64) < self.min_bytes {
            *r.body_mut() = Body::Full(raw);
            return with_vary(r);
        }
        let level = match (enc, key.is_some()) {
            (Encoding::Br, true) => self.br.1,
            (Encoding::Br, false) => self.br.0,
            (Encoding::Gzip, true) => self.gz.1,
            (Encoding::Gzip, false) => self.gz.0,
        };
        // A page many visitors get the same bytes of is compressed once, not on every request: each brotli run
        // allocates about 1 MB of tables (measured with the `memory-profile` build, RFC 0017). The key is a
        // SHA-256 of the bytes, so a hit can only stand for the very same body; private answers are never kept.
        let key = match key {
            Some(k) => Some(k),
            None if self.max > 0 && !file && shareable(method, &r) => Some(content_key(enc, level, &raw)),
            None => None,
        };
        if !file
            && let Some(k) = &key
            && let Some(b) = self.cache.lock().ok().and_then(|c| c.1.get(k).cloned())
        {
            *r.body_mut() = Body::Full(b);
            return encoded(r, enc);
        }
        let out = Bytes::from(compress_all(&raw, enc, level));
        if self.max > 0
            && let Some(key) = key
            && let Ok(mut c) = self.cache.lock()
        {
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

/// The cache key of a response that may be shared, or `None`: a GET answered 200 with an ETag, and
/// nothing private to one client (no `Set-Cookie`, no `no-store` or `private`).
fn cache_key(method: &Method, r: &Response, enc: Encoding, path: &str) -> Option<String> {
    let tag = r.headers().get(header::ETAG).and_then(|v| v.to_str().ok()).or_else(|| {
        let policy = r.headers().get(header::CACHE_CONTROL)?.to_str().ok()?;
        policy.split(',').any(|part| part.trim().eq_ignore_ascii_case("immutable")).then_some("")
    })?;
    shareable(method, r).then(|| format!("{}:{path}:{tag}", enc.name()))
}

/// A GET answered 200 with nothing private to one client: no `Set-Cookie`, no `no-store` or `private`. An answer from
/// the page cache is everybody's whatever it tells other caches (`private` behind a guard).
fn shareable(method: &Method, r: &Response) -> bool {
    let h = r.headers();
    let private = !h.contains_key(fyrqo::defaults::CACHE_STATE_HEADER)
        && h.get_all(header::CACHE_CONTROL).iter().filter_map(|v| v.to_str().ok()).any(|v| {
            v.split(',')
                .map(|d| d.trim().to_ascii_lowercase())
                .any(|d| d == "no-store" || d == "private" || d.starts_with("private="))
        });
    *method == Method::GET && r.status() == http::StatusCode::OK && !h.contains_key(header::SET_COOKIE) && !private
}

/// The cache key of a body's compressed form: its encoding, level and SHA-256.
fn content_key(enc: Encoding, level: u32, raw: &[u8]) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(raw);
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}:{level}:sha256:{hex}", enc.name())
}

fn add_vary(h: &mut HeaderMap) {
    let vary = h.get(header::VARY).and_then(|v| v.to_str().ok());
    if let Some(v) = fyrqo::http_rules::vary_with(vary, "accept-encoding")
        && let Ok(v) = HeaderValue::from_str(&v)
    {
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
    // Boxed like `Br`: zlib-rs keeps its state inline, which would make every `Encoder` that large.
    Gz(Box<flate2::write::GzEncoder<Vec<u8>>>),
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
        Encoding::Gzip => {
            Encoder::Gz(Box::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(level))))
        }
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
        assert_eq!(negotiate("br;q=0.3, gzip", &both), Some(Encoding::Gzip));
        assert_eq!(negotiate("br;Q=0, *;q=0.5", &both), Some(Encoding::Gzip));
        assert_eq!(negotiate("br;q=0.2, gzip;q=0.4, identity;q=0.8", &both), None);
        assert_eq!(negotiate("br;q=1.5, gzip;q=0.4", &both), Some(Encoding::Gzip));
        assert_eq!(negotiate("br;q=0.1, *;q=0.8", &both), Some(Encoding::Gzip));
        assert_eq!(negotiate("gzip;q=0.5, br;q=0.5", &both), Some(Encoding::Br));
        assert_eq!(negotiate("*", &both), Some(Encoding::Br));
        assert_eq!(negotiate("*;q=0", &both), None);
        assert_eq!(negotiate("identity", &both), None);
        assert_eq!(negotiate("br, gzip", &[Encoding::Gzip]), Some(Encoding::Gzip));
    }
    fn gunzip(r: Response) -> String {
        let Body::Full(b) = r.into_body() else { panic!("a full body") };
        let mut s = String::new();
        std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&b[..]), &mut s).unwrap();
        s
    }

    #[tokio::test]
    async fn a_page_is_compressed_once_per_body_and_a_private_one_never_kept() {
        let c = Compressor::new(&CompressionOptions::default());
        let mut req = HeaderMap::new();
        req.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("gzip"));
        let page = |body: &str, headers: &[(&str, &str)]| {
            let mut r = fyrqo::text(body.to_string(), 200);
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html"));
            for (k, v) in headers {
                r.headers_mut()
                    .append(http::HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v).unwrap());
            }
            r
        };
        let size = |c: &Compressor| c.cache.lock().unwrap().1.len();
        let a = format!("<p>a</p>{}", "x".repeat(2000));
        let disabled = Compressor::new(&CompressionOptions { cache_entries: Some(0), ..Default::default() });
        let _ = disabled.compress(&Method::GET, "/page", &req, page(&a, &[]), "/_fyrqo/").await;
        assert_eq!(size(&disabled), 0);
        let original = page(&a, &[("cache-control", "private, No-Transform")]);
        let plain = c.compress(&Method::GET, "/page", &req, original, "/_fyrqo/").await;
        assert!(!plain.headers().contains_key(header::CONTENT_ENCODING));
        let b = format!("<p>b</p>{}", "x".repeat(2000));
        for _ in 0..3 {
            assert_eq!(gunzip(c.compress(&Method::GET, "/", &req, page(&a, &[]), "/_fyrqo/").await), a);
        }
        assert_eq!(size(&c), 1);
        // Other bytes on the same path are their own entry, never the first page's.
        assert_eq!(gunzip(c.compress(&Method::GET, "/", &req, page(&b, &[]), "/_fyrqo/").await), b);
        assert_eq!(size(&c), 2);
        for private in [&[("set-cookie", "s=1")][..], &[("cache-control", "private")]] {
            let secret = format!("<p>alice</p>{}", "x".repeat(2000));
            assert_eq!(gunzip(c.compress(&Method::GET, "/me", &req, page(&secret, private), "/_fyrqo/").await), secret);
        }
        assert_eq!(size(&c), 2);
        // Behind a guard the page cache says `private` to other caches: the page is the same for all it lets in.
        let guarded = &[("cache-control", "private, no-cache"), ("x-fyrqo-cache", "HIT")];
        let members = format!("<p>members</p>{}", "x".repeat(2000));
        assert_eq!(gunzip(c.compress(&Method::GET, "/club", &req, page(&members, guarded), "/_fyrqo/").await), members);
        assert_eq!(size(&c), 3);
    }

    #[tokio::test]
    async fn the_cache_holds_only_shareable_get_200s_keyed_by_etag() {
        let c = Compressor::new(&CompressionOptions::default());
        let mut req = HeaderMap::new();
        req.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("gzip"));
        let resp = |body: String, status: u16, headers: &[(&str, &str)]| {
            let mut r = fyrqo::text(body, status);
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/javascript"));
            for (k, v) in headers {
                r.headers_mut()
                    .append(http::HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v).unwrap());
            }
            r
        };
        let path = "/_fyrqo/app.js";
        let not_found = format!("<h1>Not found</h1>{}", "x".repeat(2000));
        let asset = format!("console.log(1){}", "/*pad*/".repeat(200));
        // Neither a POST's 404, nor a GET's, nor a private or cookie-setting 200 is kept for the path.
        c.compress(&Method::POST, path, &req, resp(not_found.clone(), 404, &[]), "/_fyrqo/").await;
        c.compress(&Method::GET, path, &req, resp(not_found.clone(), 404, &[]), "/_fyrqo/").await;
        for extra in [
            &[("etag", "\"a\""), ("set-cookie", "session=alice")][..],
            &[("etag", "\"a\""), ("cache-control", "private, max-age=60")],
            &[("etag", "\"a\""), ("cache-control", "no-store")],
            &[],
        ] {
            c.compress(&Method::GET, path, &req, resp(format!("alice {not_found}"), 200, extra), "/_fyrqo/").await;
        }
        let real =
            c.compress(&Method::GET, path, &req, resp(asset.clone(), 200, &[("etag", "\"a\"")]), "/_fyrqo/").await;
        assert_eq!(gunzip(real), asset);
        // Cached now; a new build of the file (another ETag) is never answered with the old bytes.
        let again = c
            .compress(&Method::GET, path, &req, resp("ignored".repeat(300), 200, &[("etag", "\"a\"")]), "/_fyrqo/")
            .await;
        assert_eq!(gunzip(again), asset);
        let next = c
            .compress(&Method::GET, path, &req, resp(format!("{asset}2"), 200, &[("etag", "\"b\"")]), "/_fyrqo/")
            .await;
        assert_eq!(gunzip(next), format!("{asset}2"));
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
