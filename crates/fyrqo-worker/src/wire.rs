//! Headers on their way into the Worker and out of it. Workers give and take them as text, whose bytes are UTF-8. The
//! `worker` crate's own conversions fail for one character outside ASCII (`city=Zürich` in a cookie,
//! `filename="café.pdf"` in an answer), and the request with them.

use http::{HeaderMap, HeaderName, HeaderValue};
use worker::{FromRequest, HttpRequest, HttpResponse, web_sys};

/// A request as [`fetch`](crate::fetch) takes it, for the handler of `#[worker::event(fetch)]`.
pub struct Incoming(pub(crate) HttpRequest);

impl From<HttpRequest> for Incoming {
    fn from(request: HttpRequest) -> Self {
        Incoming(request)
    }
}

impl FromRequest for Incoming {
    fn from_raw(raw: web_sys::Request) -> Result<Self, impl Into<Box<dyn std::error::Error>>> {
        request(&raw).map(Incoming)
    }
}

/// The headers as the app reads them. One that holds a control character is no header, and left out.
fn read(headers: web_sys::Headers) -> HeaderMap {
    let mut read = HeaderMap::new();
    for (name, value) in worker::Headers(headers).entries() {
        if let (Ok(name), Ok(value)) =
            (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_bytes(value.as_bytes()))
        {
            read.append(name, value);
        }
    }
    read
}

fn converted(raw: web_sys::Request) -> worker::Result<HttpRequest> {
    HttpRequest::from_raw(raw).map_err(|e| worker::Error::RustError(e.into().to_string()))
}

/// The request with all its headers.
pub(crate) fn request(raw: &web_sys::Request) -> worker::Result<HttpRequest> {
    // The object again, not its `clone()`, which would read the body twice. The headers come first there, so a
    // conversion that fails has left the body alone.
    if let Ok(request) = converted(Clone::clone(raw)) {
        return Ok(request);
    }
    // Converted without them.
    let init = web_sys::RequestInit::new();
    init.set_headers(web_sys::Headers::new()?.as_ref());
    let mut request = converted(web_sys::Request::new_with_request_and_init(raw, &init)?)?;
    *request.headers_mut() = read(raw.headers());
    Ok(request)
}

/// The answer of a Durable Object with all its headers.
pub(crate) fn response(mut raw: worker::Response) -> worker::Result<HttpResponse> {
    let headers = std::mem::take(raw.headers_mut());
    let mut response = HttpResponse::try_from(raw)?;
    *response.headers_mut() = read(headers.0);
    Ok(response)
}

/// The answer with headers that Workers take. In JavaScript a header has a character for each byte: such a value, which
/// is no UTF-8, goes out as the text it is there.
pub(crate) fn outgoing(mut response: fyrqo::Response) -> fyrqo::Response {
    for value in response.headers_mut().values_mut() {
        if std::str::from_utf8(value.as_bytes()).is_err()
            && let Ok(text) = HeaderValue::from_bytes(latin1(value.as_bytes()).as_bytes())
        {
            *value = text;
        }
    }
    response
}

/// Bytes as a JavaScript ByteString holds them: each byte a character.
pub(crate) fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}
