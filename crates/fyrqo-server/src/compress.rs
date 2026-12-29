//! Brotli / gzip for text responses, like `@fyrqo/serve`: streamed pages compressed chunk by
//! chunk (flushed), files compressed once and kept, hashed ones at max quality.

use crate::files::WholeFile;
use crate::options::CompressionOptions;
use bytes::Bytes;
use futures_util::future::{BoxFuture, Shared};
use futures_util::{FutureExt, StreamExt};
use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderValue, Method, header};
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::Semaphore;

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
    let mut q = HashMap::new();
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

/// Compressed copies in memory: at most `max`, and `max_bytes` together. The oldest makes room for a new one.
struct Copies {
    max: usize,
    max_bytes: usize,
    bytes: usize,
    order: VecDeque<String>,
    kept: HashMap<String, Copy>,
    /// The copies on their way: whoever asks for one meanwhile waits for it.
    making: HashMap<String, Making>,
}

/// A copy, and the file with it where a server in Duoryn in front sends it too.
struct Copy {
    bytes: Bytes,
    place: Option<PathBuf>,
}

/// Where the copies of files are for a server in Duoryn in front (RFC 0046).
struct Folder {
    /// The folder of the files.
    files: PathBuf,
    copies: PathBuf,
}

impl Folder {
    /// The place of a file's copy, by the name that the program looks for (`compiler/duoryn/server/files.duo`).
    fn place(&self, file: &WholeFile, enc: Encoding) -> Option<PathBuf> {
        let name = file.path.strip_prefix(&self.files).ok()?.to_str()?;
        // `a!b` and `a/b` would have one name.
        let name = (!name.contains('!')).then(|| name.replace('/', "!"))?;
        let tag = fyrqo::download::file_etag(file.size, file.mtime);
        let version = tag.strip_prefix("W/\"")?.strip_suffix('"')?;
        Some(self.copies.join(format!("!{name}.{version}.{}", enc.name())))
    }
}

/// Puts a file at `place`, whole or not at all. Without it, this server goes on to send the copy itself.
fn put(place: &Path, copy: &[u8]) -> std::io::Result<()> {
    if let Some(folder) = place.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut part = place.as_os_str().to_owned();
    part.push(format!(".{}", std::process::id()));
    std::fs::write(&part, copy)?;
    std::fs::rename(part, place)
}

type Store = Arc<Mutex<Copies>>;
type Making = Shared<BoxFuture<'static, Option<Bytes>>>;

fn store(max: usize) -> Store {
    // More copies may take more memory, fewer never less than the default ones: a few large files still fit.
    let number = |n: u64| usize::try_from(n).unwrap_or(usize::MAX);
    let max_bytes = max.max(number(d::COMPRESS_CACHE_ENTRIES)).saturating_mul(number(d::COMPRESS_CACHE_ENTRY_BYTES));
    let (order, kept, making) = (VecDeque::new(), HashMap::new(), HashMap::new());
    Arc::new(Mutex::new(Copies { max, max_bytes, bytes: 0, order, kept, making }))
}

fn open(store: &Mutex<Copies>) -> MutexGuard<'_, Copies> {
    store.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Copies {
    fn keep(&mut self, key: String, copy: &Bytes, place: Option<PathBuf>) {
        if self.max == 0 || copy.len() > self.max_bytes || self.kept.contains_key(&key) {
            return;
        }
        while self.kept.len() >= self.max || self.bytes + copy.len() > self.max_bytes {
            let Some(old) = self.order.pop_front().and_then(|k| self.kept.remove(&k)) else { break };
            self.bytes -= old.bytes.len();
            if let Some(place) = old.place {
                let _ = std::fs::remove_file(place);
            }
        }
        self.bytes += copy.len();
        self.order.push_back(key.clone());
        self.kept.insert(key, Copy { bytes: copy.clone(), place });
    }
}

/// Runs `work` on the blocking pool, so the async workers go on with other requests, as many at once as `permits`
/// says. `None` when it did not finish (it panicked, or the runtime stops).
async fn off_workers<T: Send + 'static>(
    permits: &Arc<Semaphore>,
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    // The permit goes with the work: a visitor who leaves does not make room for one more run.
    let permit = permits.clone().acquire_owned().await.ok()?;
    let run = move || {
        let _permit = permit;
        work()
    };
    tokio::task::spawn_blocking(run).await.ok()
}

pub struct Compressor {
    offered: Vec<Encoding>,
    types: regex_lite::Regex,
    min_bytes: u64,
    br: (u32, u32),
    gz: (u32, u32),
    /// Copies of files, by their version on the disk.
    files: Store,
    /// Copies of pages and other answers many visitors get the same bytes of, by digest. Apart from the files:
    /// however many different pages are asked for, a file's copy stays.
    answers: Store,
    file_runs: Arc<Semaphore>,
    answer_runs: Arc<Semaphore>,
    /// How long a request waits for a file's copy.
    wait: Duration,
    folder: Option<Folder>,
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
        let max = usize::try_from(o.cache_entries.unwrap_or(d::COMPRESS_CACHE_ENTRIES)).unwrap_or(usize::MAX);
        let cores = crate::capacity::cores();
        Compressor {
            offered,
            types: regex_lite::Regex::new(o.types.as_deref().unwrap_or(d::COMPRESSIBLE))
                .unwrap_or_else(|_| regex_lite::Regex::new(d::COMPRESSIBLE).expect("default")),
            min_bytes: o.min_bytes.unwrap_or(d::COMPRESS_MIN_BYTES),
            br: level(&o.brotli_quality, d::BROTLI_QUALITY, d::BROTLI_QUALITY_STATIC),
            gz: level(&o.gzip_level, d::GZIP_LEVEL, d::GZIP_LEVEL_STATIC),
            files: store(max),
            answers: store(max),
            // The best quality takes long: half of the cores stay with the requests.
            file_runs: Arc::new(Semaphore::new((cores / 2).max(1))),
            answer_runs: Arc::new(Semaphore::new(cores)),
            wait: Duration::from_millis(d::COMPRESS_COPY_WAIT),
            folder: None,
        }
    }

    /// Puts the copies of the files in `files` into the folder `copies` too.
    pub(crate) fn share(&mut self, files: PathBuf, copies: PathBuf) {
        self.folder = Some(Folder { files, copies });
    }

    /// The level for this encoding: the best one for a hashed file, whose copy is kept, or the quick one.
    fn level(&self, enc: Encoding, hashed: bool) -> u32 {
        let (dynamic, best) = if enc == Encoding::Br { self.br } else { self.gz };
        if hashed { best } else { dynamic }
    }

    pub async fn compress(&self, method: &Method, req: &HeaderMap, mut r: Response) -> Response {
        let file = r.extensions_mut().remove::<WholeFile>();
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
        if let Some(file) = &file
            && let Some(copy) = self.copy_of(file, enc).await
        {
            *r.body_mut() = Body::Full(copy);
            return encoded(r, enc);
        }
        let level = self.level(enc, false);
        let raw = match std::mem::take(r.body_mut()) {
            // A stream is never collected first, however long it says it is.
            Body::Stream(s) => {
                *r.body_mut() = Body::stream(stream_compress(s, enc, level));
                return encoded(r, enc);
            }
            body => body.bytes(None).await.unwrap_or_default(),
        };
        if (raw.len() as u64) >= self.min_bytes
            && let Some(out) = self.answer(&raw, enc, level, file.is_none() && shareable(method, &r)).await
        {
            *r.body_mut() = Body::Full(out);
            return encoded(r, enc);
        }
        *r.body_mut() = Body::Full(raw);
        with_vary(r)
    }

    /// The compressed copy of a file, made once for each version of it. `None` when none is kept or it is not there
    /// in time: the file is then compressed for this visitor alone, as any answer.
    async fn copy_of(&self, file: &WholeFile, enc: Encoding) -> Option<Bytes> {
        if file.size > d::COMPRESS_COPY_BYTES {
            return None;
        }
        let making = {
            let mut files = open(&self.files);
            if files.max == 0 {
                return None;
            }
            // The file, not the URL: a query or another spelling of the path is the same file.
            let key = format!("{}:{}-{}:{}", enc.name(), file.size, file.mtime, file.path.display());
            if let Some(copy) = files.kept.get(&key) {
                return Some(copy.bytes.clone());
            }
            files.making.entry(key.clone()).or_insert_with(|| self.make(key, file.clone(), enc)).clone()
        };
        tokio::time::timeout(self.wait, making).await.ok().flatten()
    }

    /// Makes a file's copy in its own task: it is for the next visitors too, whether or not this one stays.
    fn make(&self, key: String, file: WholeFile, enc: Encoding) -> Making {
        let (files, runs, level) = (Arc::downgrade(&self.files), self.file_runs.clone(), self.level(enc, file.hashed));
        let place = self.folder.as_ref().and_then(|folder| folder.place(&file, enc));
        let made = tokio::spawn(async move {
            // Once the server is gone, nobody asks for the copy: the run ends, and does not hold the process.
            let server = files.clone();
            let run = move || {
                let copy = compress_while(&file.read()?, enc, level, || server.strong_count() > 0).map(Bytes::from)?;
                let place = place.filter(|place| put(place, &copy).is_ok());
                Some((copy, place))
            };
            let (copy, place) = off_workers(&runs, run).await.flatten().unzip();
            let files = files.upgrade()?;
            let mut files = open(&files);
            files.making.remove(&key);
            if let Some(copy) = &copy {
                files.keep(key, copy, place.flatten());
            }
            copy
        });
        async { made.await.ok().flatten() }.boxed().shared()
    }

    /// An answer's compressed bytes. What many visitors get (`keep`) is compressed once, not on every request: each
    /// brotli run allocates about 1 MB of tables (measured with the `memory-profile` build, RFC 0017). The key is a
    /// SHA-256 of the bytes, so a hit can only stand for the very same body; private answers are never kept.
    async fn answer(&self, raw: &Bytes, enc: Encoding, level: u32, keep: bool) -> Option<Bytes> {
        let (answers, body) = (self.answers.clone(), raw.clone());
        let work = move || {
            let key = (keep && open(&answers).max > 0).then(|| content_key(enc, level, &body));
            if let Some(copy) = key.as_ref().and_then(|k| open(&answers).kept.get(k).map(|copy| copy.bytes.clone())) {
                return copy;
            }
            let out = Bytes::from(compress_all(&body, enc, level));
            if let Some(key) = key {
                open(&answers).keep(key, &out, None);
            }
            out
        };
        // A small one is done in a fraction of a millisecond.
        if raw.len() as u64 <= d::COMPRESS_INLINE_BYTES {
            return Some(work());
        }
        off_workers(&self.answer_runs, work).await
    }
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
    fyrqo::http_rules::add_vary(h, "accept-encoding");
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

/// Brotli's window for `len` bytes: at the best quality its tables are as large as the window, so a small body does
/// not get the largest. Under 17 the encoder takes other, larger tables.
fn window(len: usize) -> u32 {
    (len.max(1).ilog2() + 1).clamp(17, 22)
}

/// The window of a stream, whose length is not known: 3 MB for each one that is open, not the 9 MB of the largest.
const STREAM_WINDOW: u32 = 20;

pub fn compress_all(raw: &[u8], enc: Encoding, level: u32) -> Vec<u8> {
    compress_while(raw, enc, level, || true).unwrap_or_default()
}

/// Compresses `raw` as long as `wanted` says so: at the best quality a large file takes many seconds.
fn compress_while(raw: &[u8], enc: Encoding, level: u32, wanted: impl Fn() -> bool) -> Option<Vec<u8>> {
    let mut encoder = Encoder::new(enc, level, window(raw.len()));
    for part in raw.chunks(usize::try_from(d::COMPRESS_COPY_PIECE).unwrap_or(usize::MAX)) {
        if !wanted() {
            return None;
        }
        encoder.write(part);
    }
    Some(encoder.finish())
}

enum Encoder {
    Br(Box<brotli::CompressorWriter<Vec<u8>>>),
    // Boxed like `Br`: zlib-rs keeps its state inline, which would make every `Encoder` that large.
    Gz(Box<flate2::write::GzEncoder<Vec<u8>>>),
}

impl Encoder {
    fn new(enc: Encoding, level: u32, window: u32) -> Encoder {
        match enc {
            Encoding::Br => Encoder::Br(Box::new(brotli::CompressorWriter::new(Vec::new(), 4096, level, window))),
            Encoding::Gzip => {
                Encoder::Gz(Box::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(level))))
            }
        }
    }
    fn write(&mut self, data: &[u8]) {
        let _ = match self {
            Encoder::Br(w) => w.write_all(data),
            Encoder::Gz(w) => w.write_all(data),
        };
    }
    fn write_flush(&mut self, data: &[u8]) -> Bytes {
        self.write(data);
        match self {
            Encoder::Br(w) => {
                let _ = w.flush();
                Bytes::from(std::mem::take(w.get_mut()))
            }
            Encoder::Gz(w) => {
                let _ = w.flush();
                Bytes::from(std::mem::take(w.get_mut()))
            }
        }
    }
    fn finish(self) -> Vec<u8> {
        match self {
            Encoder::Br(w) => w.into_inner(),
            Encoder::Gz(w) => w.finish().unwrap_or_default(),
        }
    }
}

/// Compresses a stream chunk by chunk, flushing each one so the browser gets it right away.
pub fn stream_compress(
    source: fyrqo::body::Chunks,
    enc: Encoding,
    level: u32,
) -> impl futures_util::Stream<Item = Result<Bytes, fyrqo::body::BoxError>> + Send {
    let encoder = Encoder::new(enc, level, STREAM_WINDOW);
    futures_util::stream::unfold((source, Some(encoder)), |(mut source, encoder)| async move {
        let mut encoder = encoder?;
        match source.next().await {
            Some(Ok(chunk)) => {
                let out = encoder.write_flush(&chunk);
                Some((Ok(out), (source, Some(encoder))))
            }
            Some(Err(e)) => Some((Err(e), (source, None))),
            None => Some((Ok(Bytes::from(encoder.finish())), (source, None))),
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
    fn text_of(encoded: &[u8]) -> String {
        let mut s = String::new();
        std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(encoded), &mut s).unwrap();
        s
    }
    fn full(r: Response) -> Bytes {
        assert_eq!(r.headers()[header::CONTENT_ENCODING], "gzip");
        let Body::Full(b) = r.into_body() else { panic!("a full body") };
        b
    }
    fn gunzip(r: Response) -> String {
        text_of(&full(r))
    }
    fn asks(encoding: &'static str) -> HeaderMap {
        HeaderMap::from_iter([(header::ACCEPT_ENCODING, HeaderValue::from_static(encoding))])
    }
    fn page(body: &str, headers: &[(&'static str, &str)]) -> Response {
        let mut r = fyrqo::text(body.to_string(), 200);
        r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html"));
        for (k, v) in headers {
            r.headers_mut().append(*k, HeaderValue::from_str(v).unwrap());
        }
        r
    }

    #[tokio::test]
    async fn a_page_is_compressed_once_per_body_and_a_private_one_never_kept() {
        let c = Compressor::new(&CompressionOptions::default());
        let req = asks("gzip");
        let size = |c: &Compressor| open(&c.answers).kept.len();
        let a = format!("<p>a</p>{}", "x".repeat(2000));
        let disabled = Compressor::new(&CompressionOptions { cache_entries: Some(0), ..Default::default() });
        let _ = disabled.compress(&Method::GET, &req, page(&a, &[])).await;
        assert_eq!(size(&disabled), 0);
        let original = page(&a, &[("cache-control", "private, No-Transform")]);
        let plain = c.compress(&Method::GET, &req, original).await;
        assert!(!plain.headers().contains_key(header::CONTENT_ENCODING));
        let b = format!("<p>b</p>{}", "x".repeat(2000));
        for _ in 0..3 {
            assert_eq!(gunzip(c.compress(&Method::GET, &req, page(&a, &[])).await), a);
        }
        assert_eq!(size(&c), 1);
        // Other bytes are their own entry, never the first page's.
        assert_eq!(gunzip(c.compress(&Method::GET, &req, page(&b, &[])).await), b);
        assert_eq!(size(&c), 2);
        let secret = format!("<p>alice</p>{}", "x".repeat(2000));
        for private in [("set-cookie", "s=1"), ("cache-control", "private"), ("cache-control", "no-store")] {
            assert_eq!(gunzip(c.compress(&Method::GET, &req, page(&secret, &[private])).await), secret);
        }
        let _ = c.compress(&Method::POST, &req, page(&secret, &[])).await;
        assert_eq!(size(&c), 2);
        // Behind a guard the page cache says `private` to other caches: the page is the same for all it lets in.
        let guarded = &[("cache-control", "private, no-cache"), ("x-fyrqo-cache", "HIT")];
        let members = format!("<p>members</p>{}", "x".repeat(2000));
        assert_eq!(gunzip(c.compress(&Method::GET, &req, page(&members, guarded)).await), members);
        assert_eq!(size(&c), 3);
    }

    #[tokio::test]
    async fn a_large_body_is_compressed_beside_the_requests_and_a_stream_is_never_collected() {
        let c = Compressor::new(&CompressionOptions::default());
        let req = asks("gzip");
        let (small, large) = ("x".repeat(2000), "x".repeat(40_000));
        assert!(c.compress(&Method::GET, &req, page(&small, &[])).now_or_never().is_some());
        // Not done on this thread: the future waits for another one.
        let mut asked = Box::pin(c.compress(&Method::GET, &req, page(&large, &[])));
        assert!((&mut asked).now_or_never().is_none());
        assert_eq!(gunzip(asked.await), large);
        // The answer starts before the source has given anything, also when it says how long it is.
        let mut r = page("", &[("content-length", "40000")]);
        let (send, chunks) = tokio::sync::mpsc::unbounded_channel::<Bytes>();
        *r.body_mut() = Body::stream(futures_util::stream::unfold(chunks, |mut chunks| async move {
            chunks.recv().await.map(|c| (Ok(c), chunks))
        }));
        let r = c.compress(&Method::GET, &req, r).now_or_never().expect("an answer at once");
        for part in large.as_bytes().chunks(7000) {
            send.send(Bytes::copy_from_slice(part)).unwrap();
        }
        drop(send);
        assert!(!r.headers().contains_key(header::CONTENT_LENGTH));
        assert_eq!(text_of(&r.into_body().bytes(None).await.unwrap()), large);
    }

    /// A folder with one hashed script in it, and how the static server answers for it.
    struct Site(std::path::PathBuf);
    impl Site {
        fn new(name: &str, script: &str) -> Site {
            let dir = std::env::temp_dir().join(format!("fyrqo-compress-{name}-{}", std::process::id()));
            std::fs::create_dir_all(dir.join("_fyrqo")).unwrap();
            let site = Site(dir);
            site.write(script);
            site
        }
        fn write(&self, script: &str) {
            std::fs::write(self.0.join("_fyrqo/app-1.js"), script).unwrap();
        }
        async fn script(&self) -> Response {
            let options =
                serde_json::from_value(serde_json::json!({ "dir": self.0.to_string_lossy(), "types": {} })).unwrap();
            let none = HeaderMap::new();
            crate::files::serve_static(&Method::GET, "/_fyrqo/app-1.js", "", &none, &options, &|_| true).await.unwrap()
        }
    }
    impl Drop for Site {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    async fn until(what: impl Fn() -> bool) {
        for _ in 0..500 {
            if what() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("not in time");
    }

    #[tokio::test]
    async fn a_server_in_front_finds_the_copies_by_the_version_of_the_file() {
        let site = Site::new("front", &"console.log(1)//".repeat(600));
        let copies = site.0.join("copies");
        let mut c = Compressor::new(&CompressionOptions { cache_entries: Some(1), ..Default::default() });
        c.share(site.0.clone(), copies.clone());
        let there = || {
            let mut names: Vec<_> = std::fs::read_dir(&copies).unwrap().map(|e| e.unwrap().file_name()).collect();
            names.sort();
            names
        };
        let file = site.script().await.extensions_mut().remove::<WholeFile>().unwrap();
        let version = |enc: &str| {
            let tag = fyrqo::download::file_etag(file.size, file.mtime);
            format!("!_fyrqo!app-1.js.{}.{enc}", tag.trim_start_matches("W/").trim_matches('"'))
        };
        let sent = full(c.compress(&Method::GET, &asks("gzip"), site.script().await).await);
        assert_eq!(there(), [version("gzip").as_str()]);
        assert_eq!(std::fs::read(copies.join(version("gzip"))).unwrap(), sent);
        // One that makes room takes its file along.
        c.compress(&Method::GET, &asks("br"), site.script().await).await;
        assert_eq!(there(), [version("br").as_str()]);
        // Two files never have one name.
        let folder = Folder { files: "/site".into(), copies };
        let place = |path: &str| {
            let file = WholeFile { path: path.into(), size: file.size, mtime: file.mtime, hashed: false };
            folder
                .place(&file, Encoding::Br)
                .map(|p| p.file_name().unwrap().to_str().unwrap().split('.').next().unwrap().to_string())
        };
        assert_eq!((place("/site/a/b"), place("/site/a!b")), (Some("!a!b".into()), None));
    }

    #[tokio::test]
    async fn requests_for_a_file_share_one_run_and_one_copy_for_each_version() {
        let first = "console.log(1)//".repeat(600);
        let site = Site::new("once", &first);
        let c = Compressor::new(&CompressionOptions::default());
        let req = asks("gzip");
        let ask = || async { full(c.compress(&Method::GET, &req, site.script().await).await) };
        let answers = futures_util::future::join_all((0..8).map(|_| ask())).await;
        assert_eq!(text_of(&answers[0]), first);
        // The very same bytes in memory, so nobody compressed them again.
        assert!(answers.iter().all(|a| a.as_ptr() == answers[0].as_ptr()));
        assert_eq!(ask().await.as_ptr(), answers[0].as_ptr());
        // A new build of the file is never answered with the old copy.
        let second = format!("{first}2");
        site.write(&second);
        assert_eq!(text_of(&ask().await), second);
        assert_eq!(open(&c.files).kept.len(), 2);
        assert_eq!(open(&c.files).making.len(), 0);
    }

    #[tokio::test]
    async fn a_copy_is_made_for_a_visitor_who_left_and_not_waited_for_too_long() {
        let script = "console.log(1)//".repeat(600);
        let site = Site::new("wait", &script);
        let mut c = Compressor::new(&CompressionOptions::default());
        c.gz = (1, 9);
        c.wait = Duration::from_millis(20);
        let busy = c.file_runs.clone().acquire_many_owned(u32::try_from(c.file_runs.available_permits()).unwrap());
        let busy = busy.await.unwrap();
        let req = asks("gzip");
        // No run is free: this visitor gets the file at the dynamic level, and it is not kept as an answer either.
        let own = full(c.compress(&Method::GET, &req, site.script().await).await);
        assert_eq!(own, compress_all(script.as_bytes(), Encoding::Gzip, 1));
        assert_eq!(open(&c.answers).kept.len(), 0);
        // This one leaves at once. Both asked for the same copy.
        drop(c.compress(&Method::GET, &req, site.script().await).now_or_never());
        assert_eq!(open(&c.files).making.len(), 1);
        drop(busy);
        until(|| open(&c.files).kept.len() == 1).await;
        c.wait = Duration::ZERO;
        let copy = full(c.compress(&Method::GET, &req, site.script().await).await);
        assert_eq!(copy, compress_all(script.as_bytes(), Encoding::Gzip, 9));
        assert!(compress_while(script.as_bytes(), Encoding::Gzip, 9, || false).is_none());
    }

    #[test]
    fn copies_stay_within_their_number_and_their_memory() {
        let files = store(3);
        let mut c = open(&files);
        assert_eq!(c.max_bytes as u64, d::COMPRESS_CACHE_ENTRIES * d::COMPRESS_CACHE_ENTRY_BYTES);
        c.max_bytes = 10;
        let names = |c: &Copies| c.order.iter().map(String::as_str).collect::<Vec<_>>().join(" ");
        for (name, size) in [("a", 2), ("b", 2), ("c", 2)] {
            c.keep(name.into(), &Bytes::from(vec![0; size]), None);
        }
        assert_eq!((names(&c).as_str(), c.bytes), ("a b c", 6));
        c.keep("c".into(), &Bytes::from(vec![0; 2]), None);
        assert_eq!((names(&c).as_str(), c.bytes), ("a b c", 6));
        // One more than three: the oldest goes.
        c.keep("d".into(), &Bytes::from(vec![0; 2]), None);
        assert_eq!((names(&c).as_str(), c.bytes), ("b c d", 6));
        // Too much memory together: as many as it takes.
        c.keep("e".into(), &Bytes::from(vec![0; 7]), None);
        assert_eq!((names(&c).as_str(), c.bytes), ("d e", 9));
        // Larger than all of it: not kept, and nothing goes for it.
        c.keep("f".into(), &Bytes::from(vec![0; 11]), None);
        assert_eq!((names(&c).as_str(), c.bytes, c.kept.len()), ("d e", 9, 2));
        assert_eq!(open(&store(5000)).max_bytes as u64, 5000 * d::COMPRESS_CACHE_ENTRY_BYTES);
    }

    #[test]
    fn round_trips() {
        let text = "hello fyrqo ".repeat(200);
        let gz = compress_all(text.as_bytes(), Encoding::Gzip, 6);
        let mut d = flate2::read::GzDecoder::new(&gz[..]);
        let mut s = String::new();
        std::io::Read::read_to_string(&mut d, &mut s).unwrap();
        assert_eq!(s, text);
        // Around the sizes where the window grows.
        for size in [1, 2400, 65_535, 65_536, 131_072] {
            let text = text.repeat(size / text.len() + 1);
            let br = compress_all(&text.as_bytes()[..size], Encoding::Br, 5);
            let mut out = Vec::new();
            brotli::BrotliDecompress(&mut &br[..], &mut out).unwrap();
            assert_eq!(out, &text.as_bytes()[..size]);
        }
    }
}
