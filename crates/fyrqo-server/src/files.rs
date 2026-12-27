//! Static files, with the same rules as `@fyrqo/serve`: pretty URLs, hashed assets cached
//! forever, ETag / Last-Modified with 304, ranges with 206/416, no traversal or dotfiles.

mod kept;

pub(crate) use kept::Kept;

use crate::options::StaticOptions;
use bytes::Bytes;
use futures_util::StreamExt;
use fyrqo::defaults as d;
use fyrqo::paths::PageFile;
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

fn media_type(ext: &str) -> &'static str {
    match ext {
        ".html" | ".htm" => "text/html; charset=utf-8",
        ".js" | ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" | ".map" => "application/json",
        ".webmanifest" => "application/manifest+json",
        ".xml" => "application/xml",
        ".txt" => "text/plain; charset=utf-8",
        ".md" => "text/markdown; charset=utf-8",
        ".csv" => "text/csv; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".avif" => "image/avif",
        ".ico" => "image/x-icon",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".otf" => "font/otf",
        ".wasm" => "application/wasm",
        ".pdf" => "application/pdf",
        ".zip" => "application/zip",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mp3" => "audio/mpeg",
        ".ogg" => "audio/ogg",
        ".wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

/// The ending of a file's name, with its dot, in lower case: `.txt`.
fn extension(path: &str) -> String {
    ending(path).to_ascii_lowercase()
}

/// The same as it is written, or nothing.
fn ending(path: &str) -> &str {
    let name = path.rfind('/').map_or(path, |i| &path[i + 1..]);
    name.rfind('.').map_or("", |i| &name[i..])
}

use fyrqo::download::parse_http_date;
pub use fyrqo::download::{file_etag, http_date, if_range_holds, parse_range};

/// A whole file of the `static` folder, on its answer: what the compressor keeps one copy of (`compress.rs`).
#[derive(Clone, Debug)]
#[cfg_attr(not(feature = "compression"), allow(dead_code))]
pub(crate) struct WholeFile {
    pub path: PathBuf,
    pub size: u64,
    /// When it last changed, in milliseconds: with the size, its version.
    pub mtime: u64,
    /// Under `immutablePrefix`: its name changes with its content.
    pub hashed: bool,
}

#[cfg(feature = "compression")]
impl WholeFile {
    /// Its bytes, or `None` when the disk has another version by now.
    pub fn read(&self) -> Option<Vec<u8>> {
        let mut file = std::fs::File::open(&self.path).ok()?;
        let meta = file.metadata().ok()?;
        let mut raw = Vec::new();
        std::io::Read::read_to_end(&mut file, &mut raw).ok()?;
        (meta.len() == self.size && mtime(&meta) == self.mtime && raw.len() as u64 == self.size).then_some(raw)
    }
}

/// When a file last changed, in milliseconds since the epoch.
fn mtime(meta: &std::fs::Metadata) -> u64 {
    let since = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    since.map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0))
}

/// Whether a name on the way begins with a dot. `/.well-known/` is for what everybody may ask for (RFC 8615).
fn hidden(path: &str) -> bool {
    path.strip_prefix("/.well-known").filter(|rest| rest.starts_with('/')).unwrap_or(path).contains("/.")
}

/// The route path of a prerendered page's file: `/about.html` → `/about`, `/blog/index.html` → `/blog`.
fn page_path(file: &str, index: Option<&str>) -> String {
    let path = match index {
        Some(i) if file.ends_with(&format!("/{i}")) => &file[..file.len() - i.len()],
        _ => file,
    };
    let path = path.strip_suffix(".html").unwrap_or(path);
    let path = if path.len() > 1 { path.strip_suffix('/').unwrap_or(path) } else { path };
    if path.is_empty() { "/".to_string() } else { path.to_string() }
}

/// The names a folder held when the server started. The address of a page or of an endpoint has no ending and is seldom
/// a file's: this tells so without asking the disk at each request.
#[derive(Default)]
pub(crate) struct Names {
    names: HashMap<String, Name>,
    /// Where a name may come later (the challenge of a certificate), and folders that this does not look into: a link,
    /// and one that cannot be read.
    open: Vec<String>,
}

/// What a name is.
#[derive(Clone, Copy, Default)]
struct Name {
    /// A file's.
    file: bool,
    /// A page's without its ending: `/about` for `/about.html`.
    page: bool,
}

impl Names {
    /// What the folder of these options holds now.
    pub(crate) fn of(options: Option<&StaticOptions>) -> Names {
        options.and_then(|options| options.dir.as_ref()).map(|dir| Names::read(dir.as_ref())).unwrap_or_default()
    }

    fn read(dir: &Path) -> Names {
        let mut all = Names { open: vec!["/.well-known/".into()], ..Names::default() };
        all.walk(dir, "/");
        all
    }

    fn walk(&mut self, dir: &Path, folder: &str) {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    self.open.push(folder.into());
                }
                return;
            }
        };
        for entry in entries.flatten() {
            let name = format!("{folder}{}", entry.file_name().to_string_lossy());
            let kind = entry.file_type();
            if kind.as_ref().is_ok_and(std::fs::FileType::is_dir) {
                self.walk(&entry.path(), &format!("{name}/"));
                continue;
            }
            if !kind.is_ok_and(|kind| kind.is_file()) {
                self.open.push(format!("{name}/"));
            }
            if let Some(page) = name.strip_suffix(".html") {
                self.names.entry(page.to_string()).or_default().page = true;
            }
            self.names.entry(name).or_default().file = true;
        }
    }

    /// Whether the folder can hold a file for this address: one of its name, or its page.
    fn answers(&self, address: &str) -> bool {
        self.names.contains_key(address) || self.comes(address)
    }

    /// Whether the folder can hold a file of this name (`/about.html`).
    fn has(&self, name: &str) -> bool {
        self.names.get(name).is_some_and(|known| known.file) || self.comes(name)
    }

    /// Whether a name like this may come later.
    fn comes(&self, name: &str) -> bool {
        self.open.iter().any(|folder| name.starts_with(folder))
    }
}

/// A file on disk.
struct Found {
    path: PathBuf,
    size: u64,
    /// When it was written, in milliseconds.
    mtime: u64,
    /// All of it, when that was asked for and it is small.
    bytes: Option<Bytes>,
    /// Which one these bytes are of.
    version: Option<kept::Version>,
}

/// Files up to this size are read at once; larger ones stream.
const SMALL: u64 = 64 * 1024;

/// The file at `path`, if there is one, and with `read` its bytes. All in one go on a thread that may wait for the disk:
/// the way there and back costs more than what is done there.
async fn find(path: PathBuf, read: bool) -> Option<Found> {
    let look = move || {
        let mut meta = std::fs::metadata(&path).ok().filter(std::fs::Metadata::is_file)?;
        let bytes = (read && (1..=SMALL).contains(&meta.len())).then(|| whole(&path)).flatten().map(|(now, bytes)| {
            meta = now;
            bytes
        });
        let version = bytes.as_ref().and_then(|_| kept::Version::of(&meta));
        Some(Found { path, size: meta.len(), mtime: mtime(&meta), bytes, version })
    };
    tokio::task::spawn_blocking(look).await.ok()?
}

/// A small file as it is now.
fn whole(path: &Path) -> Option<(std::fs::Metadata, Bytes)> {
    let mut file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok().filter(|meta| meta.is_file() && meta.len() <= SMALL)?;
    let mut bytes = vec![0; usize::try_from(meta.len()).ok()?];
    std::io::Read::read_exact(&mut file, &mut bytes).ok()?;
    Some((meta, bytes.into()))
}

/// Whether a request is for all of a file. Who has a copy, or asks for a part, seldom gets the whole.
pub(crate) fn wants_whole(method: &Method, headers: &HeaderMap) -> bool {
    use http::header::{IF_MODIFIED_SINCE, IF_NONE_MATCH, RANGE};
    method == Method::GET && ![RANGE, IF_NONE_MATCH, IF_MODIFIED_SINCE].iter().any(|name| headers.contains_key(name))
}

/// Serves a file for this request, or `None` for the app to handle. `path` is the request's, still encoded; `search`
/// its query string (`?a=1`, or empty).
pub async fn serve_static(
    method: &Method,
    path: &str,
    search: &str,
    headers: &HeaderMap,
    options: &StaticOptions,
    served: &(dyn Fn(&str) -> bool + Sync),
) -> Option<Response> {
    let page = |address: &str| served(address).then(|| PageFile { path: address.to_string(), ..PageFile::default() });
    serve_file(method, path, search, headers, (options, None), &page).await
}

/// `server.static.index`: the file that answers for its folder, unless that is off.
fn index_file(options: &StaticOptions) -> Option<String> {
    match &options.index {
        Some(fyrqo::spec::Toggle::Off) => None,
        Some(fyrqo::spec::Toggle::On(name)) => Some(name.clone()),
        None => Some(d::INDEX_FILE.to_string()),
    }
}

/// The files that may answer a request.
struct Candidates<'a> {
    /// Their names from the folder on, the best first.
    names: Vec<String>,
    /// The address as the app reads it, where the request escapes some of it.
    address: Option<String>,
    index: Option<String>,
    /// A page is found by its address without `.html`.
    pretty: bool,
    /// A page asked for here is at the address with a slash.
    add_slash: bool,
    /// The names the folder held, when they can tell of this request.
    held: Option<&'a Names>,
}

/// The files that may answer `method path`; `None` for most requests, which are none of the folder's.
fn candidates<'a>(
    method: &Method,
    path: &str,
    options: &StaticOptions,
    held: Option<&'a Names>,
) -> Option<Candidates<'a>> {
    if method != Method::GET && method != Method::HEAD {
        return None;
    }
    let mut pathname = if path.contains('%') {
        Cow::Owned(fyrqo::router::decode_uri_component(path).ok()?)
    } else {
        Cow::Borrowed(path)
    };
    if pathname.contains("//") || pathname.contains('\0') || pathname.contains('\\') {
        return None;
    }
    // `app.trailingSlash`: a slash the app redirects goes to it; `always` and `ignore` find `/about/`'s page by
    // `/about`, and `always` sends a page asked for without its slash to the URL with it.
    let mode = fyrqo::paths::slash_mode(options.trailing_slash);
    let slash = fyrqo::paths::trailing_slash(&pathname, mode);
    let slashed = match &slash {
        Some(fyrqo::paths::Slash::Redirect(_)) if pathname.ends_with('/') => return None,
        Some(fyrqo::paths::Slash::Path(p)) => {
            pathname = Cow::Owned(p.clone());
            true
        }
        _ => false,
    };
    let add_slash = matches!(slash, Some(fyrqo::paths::Slash::Redirect(_)));
    if !options.dotfiles.unwrap_or(d::STATIC_DOTFILES) && hidden(&pathname) {
        return None;
    }
    // A name with an ending is a file's: the disk says whether it is there now.
    let ending = !self::ending(&pathname).is_empty();
    let held = held.filter(|_| !ending);
    // Most requests are none of the folder's: they end here, with nothing made for them.
    if pathname != "/" && !path.contains('%') && held.is_some_and(|names| !names.answers(&pathname)) {
        return None;
    }
    let index = index_file(options);
    let pretty = !ending && options.html_extension.unwrap_or(d::STATIC_HTML_EXTENSION);
    let mut names: Vec<String> = match (pathname.as_ref(), pretty, slashed) {
        ("/", ..) => index.iter().map(|i| format!("/{i}")).collect(),
        (_, false, true) => Vec::new(),
        (_, false, false) => vec![pathname.to_string()],
        (_, true, true) => vec![format!("{pathname}.html")],
        (_, true, false) => vec![format!("{pathname}.html"), pathname.to_string()],
    };
    // The address as the app reads it. The build keeps some characters escaped in a file name (`/a%3Ab` →
    // `a%3Ab.html`): that file comes before one with the character itself.
    let address = path.contains('%').then(|| fyrqo::paths::canonical_path(path, mode));
    if let Some(address) = &address {
        for ending in [(!slashed).then_some(false), pretty.then_some(true)].into_iter().flatten() {
            let built = format!("/{}", fyrqo::router::file_for(address, ending));
            if !names.contains(&built) {
                names.insert(0, built);
            }
        }
    }
    Some(Candidates { names, address, index, pretty, add_slash, held })
}

/// Whether a file may be the answer at `path`.
pub(crate) fn may_answer(path: &str, options: &StaticOptions, names: &Names) -> bool {
    let found = candidates(&Method::GET, path, options, Some(names));
    found.is_some_and(|found| found.held.is_none() || found.names.iter().any(|name| names.has(name)))
}

/// [`serve_static`], where `page` is what the app knows of the prerendered page at an address (`Fetch::page`), with the
/// names of the folder: without them, the disk is asked for each.
pub(crate) async fn serve_file(
    method: &Method,
    path: &str,
    search: &str,
    headers: &HeaderMap,
    (options, held): (&StaticOptions, Option<&Names>),
    page: &(dyn Fn(&str) -> Option<PageFile> + Sync),
) -> Option<Response> {
    let candidates = candidates(method, path, options, held)?;
    // In a box of its own: every request would carry the room for it.
    Box::pin(first_of(candidates, method, (path, search), headers, options, page)).await
}

/// The answer with the first of these files that is there.
async fn first_of(
    Candidates { names: candidates, address, index, pretty, add_slash, held }: Candidates<'_>,
    method: &Method,
    (path, search): (&str, &str),
    headers: &HeaderMap,
    options: &StaticOptions,
    page: &(dyn Fn(&str) -> Option<PageFile> + Sync),
) -> Option<Response> {
    let asked = address.as_deref().map(|address| page_path(address, index.as_deref()));
    let root = PathBuf::from(options.dir.as_deref().filter(|d| !d.is_empty())?);
    let read = wants_whole(method, headers);
    for (at, candidate) in candidates.into_iter().enumerate() {
        if held.is_some_and(|names| !names.has(&candidate)) {
            continue;
        }
        let rel = Path::new(candidate.trim_start_matches('/'));
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            return None;
        }
        // Its parts, not its text: `a/./b` is `a/b`.
        let Some(mut file) = find(root.join(rel.components().collect::<PathBuf>()), read).await else { continue };
        // A prerendered endpoint's file, whatever it is called: a route, with the headers of its answer.
        let endpoint = options.endpoints.as_ref().and_then(|all| all.get(&candidate));
        let is_page = endpoint.is_none() && candidate.ends_with(".html");
        let name = if is_page { page_path(&candidate, index.as_deref()) } else { candidate };
        let own = address.as_ref().map(|_| fyrqo::paths::built_address(&name));
        // A prerendered page is a route: one the deployment's lists leave out is not served (the app answers 404),
        // however its address is spelled.
        let known = if is_page || pretty || endpoint.is_some() {
            let own = own.as_deref().unwrap_or(&name);
            if asked.as_deref().is_some_and(|asked| asked != own && page(asked).is_none()) {
                return None;
            }
            Some(page(own)?)
        } else {
            None
        };
        // `always`: a page asked for without its slash goes to the URL with it (files stay where they are), the path
        // as the request wrote it (still encoded).
        if add_slash && is_page {
            return Some(with_slash(path, search));
        }
        // A page's file in the reader's language, beside its own (`about.es.html`). One the build did not write is the
        // app's to render.
        let (locale, vary, no_store) = match &known {
            Some(page) if is_page => (page.locale.as_deref(), page.vary.as_slice(), page.no_store),
            _ => (None, &[][..], false),
        };
        if let Some(locale) = locale {
            file = find(file.path.with_extension(format!("{locale}.html")), read).await?;
        }
        // A header rule names a file as it is called, by its address, or by its page's path.
        let mut names = vec![name.as_str()];
        names.extend(own.as_deref().filter(|own| *own != name));
        names.extend(known.as_ref().map(|page| page.path.as_str()).filter(|path| *path != name));
        // A plain file, before which no other could come: the same for everybody who asks for it.
        let keep = file.version.filter(|_| at == 0 && known.is_none()).map(kept::Keep);
        let mut response = respond(method, file, Said { locale, endpoint }, &names, headers, options).await;
        if let Some(keep) = keep {
            response.extensions_mut().insert(keep);
        }
        for field in vary {
            response.headers_mut().append(http::header::VARY, HeaderValue::from_static(field));
        }
        if no_store {
            response.headers_mut().insert(http::header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
        }
        return Some(response);
    }
    None
}

/// Leads to `path` with a slash at its end.
fn with_slash(path: &str, search: &str) -> Response {
    let mut r = http::Response::new(Body::Empty);
    *r.status_mut() = StatusCode::PERMANENT_REDIRECT;
    let to = format!("{}/{search}", fyrqo::url::local_path(path));
    if let Ok(v) = HeaderValue::from_str(&to) {
        r.headers_mut().insert(http::header::LOCATION, v);
    }
    r
}

/// What is known of a file besides itself: the reader's language it is in, and the headers of the answer of a
/// prerendered endpoint.
#[derive(Clone, Copy)]
struct Said<'a> {
    locale: Option<&'a str>,
    endpoint: Option<&'a HashMap<String, String>>,
}

async fn respond(
    method: &Method,
    file: Found,
    Said { locale, endpoint }: Said<'_>,
    names: &[&str],
    req: &HeaderMap,
    o: &StaticOptions,
) -> Response {
    let Found { path, size, mtime, bytes, .. } = file;
    let ext = extension(&path.to_string_lossy());
    let prefix = o.immutable_prefix.as_deref().unwrap_or(d::ASSETS_PREFIX);
    // Each validator can be turned off (`server.static.etag`, `lastModified`): then its header is not sent and its
    // request header is not answered.
    let tag = o.etag.unwrap_or(d::STATIC_ETAG).then(|| file_etag(size, mtime));
    // One address, a file per language: two of them can have the same size and date.
    let tag = tag.map(|tag| match locale {
        Some(locale) => format!("{}-{locale}\"", tag.trim_end_matches('"')),
        None => tag,
    });
    let dated = o.last_modified.unwrap_or(d::STATIC_LAST_MODIFIED);
    let mut h = HeaderMap::new();
    let set = |h: &mut HeaderMap, k: &'static str, v: &str| {
        if let Ok(v) = HeaderValue::from_str(v) {
            h.insert(k, v);
        }
    };
    set(&mut h, "content-type", o.types.get(&ext).map_or(media_type(&ext), String::as_str));
    let hashed = names.first().is_some_and(|name| name.starts_with(prefix));
    let cc = if hashed {
        o.immutable_cache_control.as_deref().unwrap_or(d::CACHE_IMMUTABLE)
    } else {
        o.cache_control.as_deref().unwrap_or(d::CACHE_REVALIDATE)
    };
    set(&mut h, "cache-control", cc);
    if let Some(tag) = &tag {
        set(&mut h, "etag", tag);
    }
    if dated {
        set(&mut h, "last-modified", &http_date(mtime / 1000));
    }
    let mut defaults = &["cache-control"][..];
    for (name, value) in endpoint.into_iter().flatten() {
        if let (Ok(name), Ok(value)) = (HeaderName::try_from(name), HeaderValue::from_str(value)) {
            if name == http::header::CACHE_CONTROL {
                defaults = &[];
            }
            h.insert(name, value);
        }
    }
    // `security` and `headers` from the config; the cache-control above is a default they may replace.
    if let Some(rules) = &o.headers {
        fyrqo::headers::apply_file_rules(&mut h, names, rules, defaults);
    }
    let get = |k: &str| req.get(k).and_then(|v| v.to_str().ok());
    let inm = tag.as_deref().and_then(|t| get("if-none-match").map(|inm| (inm, t)));
    let unchanged = match (inm, get("if-modified-since").filter(|_| dated)) {
        (Some((inm, tag)), _) => fyrqo::http_rules::none_match(Some(inm), tag),
        (None, Some(ims)) => parse_http_date(ims).is_some_and(|since| mtime / 1000 <= since),
        _ => false,
    };
    let build = |status: u16, body: Body, h: HeaderMap| {
        let mut r = http::Response::new(body);
        *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
        *r.headers_mut() = h;
        r
    };
    if unchanged {
        return build(304, Body::Empty, h);
    }
    let ranges = o.ranges.unwrap_or(d::STATIC_RANGES);
    if ranges {
        set(&mut h, "accept-ranges", "bytes");
    }
    // Ranges are for GET only (RFC 9110 §14.2): HEAD describes the whole file.
    let range_header = if ranges && method == Method::GET { get("range") } else { None };
    // If-Range: only honour the range when the client's copy is this version.
    let if_range = get("if-range");
    // Against the validators that are on: one that is off never holds, so the whole file is sent.
    let holds = |ir: &str| {
        let v = ir.trim_start();
        if v.starts_with("W/") || v.starts_with('"') {
            tag.as_deref().is_some_and(|t| if_range_holds(ir, t, mtime))
        } else {
            dated && if_range_holds(ir, "", mtime)
        }
    };
    let range = match range_header {
        Some(r) if if_range.is_none_or(holds) => parse_range(r, size),
        _ => Ok(None),
    };
    let Ok(range) = range else {
        set(&mut h, "content-range", &format!("bytes */{size}"));
        return build(416, Body::Empty, h);
    };
    let (start, end) = range.unwrap_or((0, size.saturating_sub(1)));
    let len = if size == 0 { 0 } else { end - start + 1 };
    set(&mut h, "content-length", &len.to_string());
    if range.is_some() {
        set(&mut h, "content-range", &format!("bytes {start}-{end}/{size}"));
    }
    let status = if range.is_some() { 206 } else { 200 };
    if method == Method::HEAD || len == 0 {
        return build(status, Body::Empty, h);
    }
    let body = match bytes.filter(|bytes| bytes.len() as u64 == len) {
        Some(bytes) => Body::Full(bytes),
        None => file_body(&path, start, len).await,
    };
    let mut r = build(status, body, h);
    if range.is_none() {
        r.extensions_mut().insert(WholeFile { path, size, mtime, hashed });
    }
    r
}

/// `len` bytes of a file from `start`.
async fn file_body(path: &Path, start: u64, len: u64) -> Body {
    let Ok(mut file) = tokio::fs::File::open(path).await else { return Body::Empty };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return Body::Empty;
    }
    if len <= SMALL {
        let mut buf = vec![0; usize::try_from(len).unwrap_or(0)];
        return match file.read_exact(&mut buf).await {
            Ok(_) => Body::Full(Bytes::from(buf)),
            Err(_) => Body::Empty,
        };
    }
    let stream =
        tokio_util::io::ReaderStream::new(file.take(len)).map(|r| r.map_err(|e| Box::new(e) as fyrqo::body::BoxError));
    Body::stream(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn if_range_compares_strongly_or_by_exact_date() {
        let tag = file_etag(10, 1_700_000_000_123);
        assert!(!if_range_holds(&tag, &tag, 1_700_000_000_123));
        assert!(!if_range_holds("\"abc\"", &tag, 1_700_000_000_123));
        assert!(if_range_holds("\"abc\"", "\"abc\"", 0));
        let lm = http_date(1_700_000_000);
        assert!(if_range_holds(&lm, &tag, 1_700_000_000_123));
        assert!(!if_range_holds(&http_date(1_699_999_999), &tag, 1_700_000_000_123));
        assert!(!if_range_holds("yesterday", &tag, 1_700_000_000_123));
    }

    #[tokio::test]
    async fn a_small_file_comes_with_its_bytes_when_they_are_asked_for() {
        let dir = std::env::temp_dir().join(format!("fyrqo-files-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, size: usize| {
            std::fs::write(dir.join(name), vec![b'x'; size]).unwrap();
            dir.join(name)
        };
        let found = async |path: PathBuf, read| find(path, read).await.map(|f| (f.size, f.bytes.map(|b| b.len())));
        assert_eq!(found(file("small", 3), true).await, Some((3, Some(3))));
        assert_eq!(found(file("small", 3), false).await, Some((3, None)));
        assert_eq!(found(file("empty", 0), true).await, Some((0, None)));
        assert_eq!(found(file("large", 70_000), true).await, Some((70_000, None)));
        assert_eq!(found(dir.clone(), true).await, None, "a folder");
        assert_eq!(found(dir.join("none"), true).await, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn helpers_match_the_ts_server() {
        assert_eq!(file_etag(10, 1000), "W/\"a-rs\"");
        assert_eq!(parse_range("bytes=-0", 10), Err(()));
        assert_eq!(parse_range("bytes=-1", 0), Err(()));
        assert_eq!(parse_range("bytes=5-2", 10), Err(()));
        assert_eq!(parse_range("bytes=-", 10), Ok(None));
        assert_eq!(parse_range("items=0-1", 10), Ok(None));
        assert_eq!(parse_range("bytes=-20", 10), Ok(Some((0, 9))));
        assert_eq!(parse_range("bytes=2-5", 10), Ok(Some((2, 5))));
        assert_eq!(parse_range("bytes=0-1,4-5", 10), Ok(None));
        // Past u64: past any file, clamped as in TS (it was a 416).
        assert_eq!(parse_range("bytes=2-99999999999999999999999", 10), Ok(Some((2, 9))));
        assert_eq!(parse_range("bytes=-99999999999999999999999", 10), Ok(Some((0, 9))));
        assert_eq!(parse_range("bytes=99999999999999999999999-", 10), Err(()));
        assert_eq!(http_date(1_767_225_600), "Thu, 01 Jan 2026 00:00:00 GMT");
        assert_eq!(parse_http_date("Thu, 01 Jan 2026 00:00:00 GMT"), Some(1_767_225_600));
        // Out of range parts are not a date (they overflowed in debug builds).
        assert_eq!(parse_http_date("Thu, 99999999999999999 Jan 2026 00:00:00 GMT"), None);
        assert_eq!(parse_http_date("Thu, 01 Jan 2026 99999999999999999:00:00 GMT"), None);
        assert_eq!(parse_http_date("Thu, 01 Jan 9223372036854775807 00:00:00 GMT"), None);
    }
}
