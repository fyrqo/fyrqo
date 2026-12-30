//! Errors loaders, actions and endpoints return: HTTP errors, redirects, anything else.

use crate::Response;
pub use crate::own_error::OwnError;
use futures_util::FutureExt;
use std::fmt;
use std::panic::AssertUnwindSafe;
use std::sync::Arc;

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
    /// The error of a Duoryn function has one when the function stopped, and none when it gave the error back
    /// ([`Error::failed`]).
    Thrown { name: &'static str, message: String, cause: Option<String> },
    /// An error of a class of the app, `class NotFound extends Error`: what `catch` sees with its fields.
    Own(Arc<OwnError>),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl Error {
    /// The status it answers a request with, when it was made to answer one: `error()` or a response.
    pub(crate) fn status(&self) -> Option<u16> {
        match self {
            Error::Http { status, .. } => Some(*status),
            Error::Response(r) => Some(r.status().as_u16()),
            Error::Timeout | Error::Other(_) | Error::Thrown { .. } | Error::Own(_) => None,
        }
    }

    /// Whether the function of a `.duo` file stopped (at a mistake in it, for example), for its `DuorynError`: `e.failed`
    /// in TypeScript. `false` when it gave the error back, and `None` for every other error.
    #[must_use]
    pub fn failed(&self) -> Option<bool> {
        match self {
            Error::Thrown { name: crate::defaults::DUORYN_ERROR, cause, .. } => Some(cause.is_some()),
            _ => None,
        }
    }

    /// The error a request is answered with. An `error(99)` is a mistake in the code, as `new Response` says of it.
    pub(crate) fn answerable(self) -> Error {
        match self {
            Error::Http { status, .. } if !(200..600).contains(&status) => no_status(&status.to_string()),
            e => e,
        }
    }
}

/// The `RangeError` for a status that no answer can have: it is 200 to 599.
pub(crate) fn no_status(given: &str) -> Error {
    let message = format!("The status of a response is 200 to 599, not {given}");
    Error::Thrown { name: "RangeError", message, cause: None }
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
            Error::Own(own) => write!(f, "{}({:?})", own.name(), own.message()),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Http { message, .. } | Error::Other(message) => f.write_str(message),
            Error::Thrown { name, message, .. } => write!(f, "{name}: {message}"),
            Error::Own(own) => write!(f, "{}: {}", own.name(), own.message()),
            Error::Response(r) => write!(f, "response {}", r.status()),
            Error::Timeout => f.write_str("The page took too long to load"),
        }
    }
}

/// An HTTP error to return: `return Err(error(403, "Forbidden"))`. `status`: 200 to 599. A request that fails with any
/// other is answered with a 500, as after an unexpected error.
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

/// Runs code of the app, `what` it is. When it panics, while it makes its future or while the future runs, it fails like
/// code that throws on the TypeScript runtime: for its own caller alone.
///
/// Not an `async fn`, which would keep `run` twice: as its argument and as what it waits for. Every request is made of
/// such futures, one in the other, and each would double the memory to allocate and copy.
pub(crate) fn unless_panic<T>(what: &str, run: impl Future<Output = Result<T>>) -> impl Future<Output = Result<T>> {
    AssertUnwindSafe(run).catch_unwind().map(move |ran| {
        ran.unwrap_or_else(|panic| {
            let text = panic.downcast_ref::<String>().map(String::as_str);
            let why = text.or_else(|| panic.downcast_ref::<&str>().copied()).unwrap_or("no message");
            Err(other(format!("{what} panicked: {why}")))
        })
    })
}
