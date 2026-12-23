//! Errors loaders, actions and endpoints return: HTTP errors, redirects, anything else.

use crate::Response;
use std::fmt;

/// What a handler can fail with. `?` converts any `std::error::Error` into a 500.
pub enum Error {
    /// `error(404, 'Not found')`: renders the nearest error page with this status.
    Http { status: u16, message: String },
    /// A response returned early, e.g. `redirect('/login')`.
    Response(Response),
    /// Data took longer than the render timeout (504).
    Timeout,
    /// Anything else: logged, shown as "Something went wrong" (the message in dev).
    Other(String),
    /// A JavaScript error a built-in throws, by its `name` (`TypeError`, `TimeoutError`, `SyntaxError`): what `catch`
    /// sees as `e.name` and `e.message`, as on the TypeScript runtime. `cause`: the host's reason (a refused
    /// connection), logged, never shown.
    Thrown { name: &'static str, message: String, cause: Option<String> },
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    /// The status it answers a request with, when it was made to answer one: `error()` or a response.
    pub(crate) fn status(&self) -> Option<u16> {
        match self {
            Error::Http { status, .. } => Some(*status),
            Error::Response(r) => Some(r.status().as_u16()),
            Error::Timeout | Error::Other(_) | Error::Thrown { .. } => None,
        }
    }
}

impl<E: std::error::Error> From<E> for Error {
    fn from(e: E) -> Error {
        Error::Other(e.to_string())
    }
}

impl fmt::Debug for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Http { status, message } => write!(f, "HttpError({status}, {message:?})"),
            Error::Response(r) => write!(f, "Response({})", r.status()),
            Error::Timeout => f.write_str("Timeout"),
            Error::Other(m) => write!(f, "Error({m:?})"),
            Error::Thrown { name, message, cause } => write!(f, "{name}({message:?}, cause: {cause:?})"),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Http { message, .. } | Error::Other(message) => f.write_str(message),
            Error::Thrown { name, message, .. } => write!(f, "{name}: {message}"),
            Error::Response(r) => write!(f, "response {}", r.status()),
            Error::Timeout => f.write_str("The page took too long to load"),
        }
    }
}

/// An HTTP error to return: `return Err(error(403, "Forbidden"))`.
pub fn error(status: u16, message: impl Into<String>) -> Error {
    Error::Http { status, message: message.into() }
}

/// A 404: renders the nearest `+404` page.
pub fn not_found() -> Error {
    error(404, "Not found")
}

/// A redirect to return early. `status`: 301, 302, 303 (default for forms), 307 or 308. For an address with a line break
/// it is the error that says so (500).
pub fn redirect(location: &str, status: u16) -> Error {
    crate::response::try_redirect(location, status).map_or_else(|e| e, Error::Response)
}

/// A plain error (500) with a message.
pub fn other(message: impl Into<String>) -> Error {
    Error::Other(message.into())
}
