//! JavaScript beside a Rust program (RFC 0046 §4): code of the app that does not compile to Rust runs in Bun next to
//! the server, and compiled code calls it here. Plain data crosses as it is; anything else is an error that names it.
//! The host carries the bytes ([`Platform::beside`](crate::Platform::beside)); the other side is
//! `packages/fyrqo/src/serve/beside.ts`.

mod head;
mod route;
mod state;
mod values;

#[doc(hidden)]
pub use route::none as no_route;
pub use route::{Carrier, Feed, Frames, Line, endpoint, load};
pub(crate) use route::{OnceSent, Sent};

use crate::js::Fault;
use crate::{Error, Result, Value, answers};
use http::StatusCode;
use values::{Reader, Unread};

/// What the first byte of an answer says of the rest, as `serve/beside.ts` writes it.
mod answered {
    pub const VALUE: u8 = 0;
    /// `error()`, `notFound()` or `redirect()`, returned.
    pub const RETURNED: u8 = 1;
    /// The same, thrown.
    pub const THROWN: u8 = 2;
    /// Any other error: its name and message, and `failed` when it has that.
    pub const FAILED: u8 = 3;
}

/// Calls the JavaScript function `id` (`src/lib/slug.ts#slug`, as the build names it) with `args`. An `error()`,
/// `notFound()` or `redirect()` that it returned is a [`Value::Error`], for [`answers::given`]: only a thrown one is an
/// `Err`, which a `catch` around the call gets.
///
/// # Errors
/// What the function threw. A `TypeError` for an argument or a result that is not plain data, and for an argument that
/// the function changed. A 503 while the JavaScript is started again, and an error when it ends before it answers or
/// when this host runs none.
pub async fn call(id: &'static str, args: Vec<Value>) -> Result<Value> {
    let Some(platform) = crate::platform::current() else { return Err(no_javascript(id)) };
    let request = values::request(id, &args)?;
    drop(args);
    let answer = platform.beside(id, request).await?;
    read(&answer).unwrap_or_else(|why| {
        Err(match why {
            Unread::Deep => {
                let message = format!("{} returned a value that is nested too deep", name(id));
                Fault::new("RangeError", message).into()
            }
            Unread::Broken => crate::other(format!("{id}: the answer can't be read")),
        })
    })
}

/// What a host without JavaScript says of a call of `id` ([`Platform::beside`](crate::Platform::beside)).
#[doc(hidden)]
pub fn none(id: &'static str) -> crate::BoxFuture<'static, Result<Vec<u8>>> {
    Box::pin(async move { Err(no_javascript(id)) })
}

fn no_javascript(id: &str) -> Error {
    crate::other(format!("{id} is JavaScript, and this server runs none: only fyrqo-server on Linux and macOS does"))
}

/// `src/lib/slug.ts#slug` as errors name it: `slug()`. An expression has a number there, which says nothing: its file does.
fn name(id: &str) -> String {
    match id.split_once('#') {
        Some((file, n)) if n.bytes().all(|b| b.is_ascii_digit()) => format!("the JavaScript of {file}"),
        Some((_, name)) => format!("{name}()"),
        None => format!("{id}()"),
    }
}

/// What an answer says.
fn read(answer: &[u8]) -> std::result::Result<Result<Value>, Unread> {
    let (&how, rest) = answer.split_first().ok_or(Unread::Broken)?;
    let value = Reader::new(rest).whole()?;
    Ok(match how {
        answered::VALUE => Ok(value),
        answered::RETURNED => Ok(answers::caught(http_answer(&value))),
        answered::THROWN => Err(http_answer(&value)),
        answered::FAILED => Err(failed(&value)),
        _ => return Err(Unread::Broken),
    })
}

/// `error(status, message)`, or a response without a body: `{ status, headers }`.
fn http_answer(said: &Value) -> Error {
    let status = said.get("status");
    match said.get("message") {
        Value::Undefined => response(&status, said.get("headers").items()).unwrap_or_else(|e| e),
        message => crate::js::error(&status, message.to_js_string()),
    }
}

fn response(status: &Value, headers: &[Value]) -> Result<Error> {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let known = StatusCode::from_u16(status.to_number() as u16).ok().filter(|s| s.as_u16() >= 200);
    let mut response = crate::response::empty(200);
    *response.status_mut() = known.ok_or_else(|| crate::error::no_status(&status.to_js_string()))?;
    for pair in headers {
        let [name, value] = pair.items() else { continue };
        let (name, value) = crate::response::header(&name.to_js_string(), &value.to_js_string())?;
        response.headers_mut().append(name, value);
    }
    Ok(Error::Response(response))
}

/// An error of the JavaScript, with its name and message, and with `failed` when it comes from a function in another
/// language.
fn failed(said: &Value) -> Error {
    let message = said.get("message").to_js_string();
    let cause = matches!(said.get("failed"), Value::Bool(true)).then(|| "the function stopped".to_string());
    match said.get("name").to_js_string().as_str() {
        "Error" => crate::other(message),
        name => Error::Thrown { name: names::kept(name), message, cause },
    }
}

/// The names of errors: text of the program in [`Error::Thrown`], and here text that comes from outside.
mod names {
    use crate::defaults::BESIDE_ERROR_NAMES;
    use std::collections::HashSet;
    use std::sync::{Mutex, PoisonError};

    /// The bytes one of them has at most.
    const LONGEST: usize = 100;

    static KEPT: Mutex<Option<HashSet<&'static str>>> = Mutex::new(None);

    /// `name` for as long as the program runs; `Error` for one too many, which only names made at run time can reach.
    pub fn kept(name: &str) -> &'static str {
        let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
        let kept = kept.get_or_insert_default();
        if let Some(known) = kept.get(name) {
            return known;
        }
        if kept.len() as u64 >= BESIDE_ERROR_NAMES || name.len() > LONGEST {
            return "Error";
        }
        let name: &'static str = Box::leak(name.into());
        kept.insert(name);
        name
    }
}

#[cfg(test)]
mod tests;
