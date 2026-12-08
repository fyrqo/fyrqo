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
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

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
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Http { message, .. } | Error::Other(message) => f.write_str(message),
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

/// A redirect to return early. `status`: 301, 302, 303 (default for forms), 307 or 308.
pub fn redirect(location: &str, status: u16) -> Error {
    Error::Response(crate::response::redirect(location, status))
}

/// A plain error (500) with a message.
pub fn other(message: impl Into<String>) -> Error {
    Error::Other(message.into())
}
