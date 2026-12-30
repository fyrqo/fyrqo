//! Errors and answers as values: what `error()`, `notFound()`, `redirect()` and `new Error()` give in portable code,
//! and what `catch (e)` binds. An answer counts the same returned or thrown, in every place that takes a value back
//! from the app, as on the TypeScript runtime (`packages/fyrqo/src/router/answers.ts`).

pub use crate::own_error::{extended, is_error, is_own, made, own};
use crate::{Body, Error, Response, Result, Value};
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};

/// How a function of the app ends without a value for its caller.
#[derive(Debug)]
pub enum Exit {
    /// With an error: the nearest `catch` around the call gets it.
    Thrown(Error),
    /// With an answer it returned (`return error(403)`): the functions that called it end with it too, and no `catch`
    /// on the way gets it, as none gets a returned value.
    Returned(Error),
}

impl From<Error> for Exit {
    fn from(error: Error) -> Exit {
        Exit::Thrown(error)
    }
}

/// `?` on any error, as for [`Error`].
impl<E: std::error::Error> From<E> for Exit {
    fn from(error: E) -> Exit {
        Exit::Thrown(error.into())
    }
}

impl From<Exit> for Error {
    fn from(exit: Exit) -> Error {
        match exit {
            Exit::Thrown(error) | Exit::Returned(error) => error,
        }
    }
}

/// An error or a response as a value ([`Value::Error`]): its fields read as in JavaScript, and the error itself is
/// kept for whoever throws it.
#[derive(Debug)]
pub struct ErrorValue {
    /// An error's `name` and `message`; `None` for a response.
    text: Option<(&'static str, String)>,
    /// What it answers with: the status of `error()` or of the response. `None` for any other error.
    status: Option<u16>,
    /// Whether the function of another language stopped, for its error.
    failed: Option<bool>,
    error: Mutex<Option<Error>>,
}

impl From<Error> for ErrorValue {
    fn from(error: Error) -> ErrorValue {
        let text = match &error {
            Error::Response(_) => None,
            Error::Thrown { name, message, .. } => Some((*name, message.clone())),
            Error::Own(own) => Some((own.name(), own.message().into())),
            Error::Http { .. } | Error::Timeout | Error::Other(_) => Some(("Error", error.to_string())),
        };
        ErrorValue { text, status: error.status(), failed: error.failed(), error: Mutex::new(Some(error)) }
    }
}

/// `String(e)`.
impl fmt::Display for ErrorValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = self.owned(|own| own.field("name").map(Value::to_js_string));
        match &self.text {
            Some((_, message)) if let Some(name) = &name => match (name.as_str(), message.as_str()) {
                (name, "") => f.write_str(name),
                ("", message) => f.write_str(message),
                (name, message) => write!(f, "{name}: {message}"),
            },
            Some((name, message)) if message.is_empty() => f.write_str(name),
            Some((name, message)) => write!(f, "{name}: {message}"),
            None => f.write_str("[object Response]"),
        }
    }
}

impl ErrorValue {
    /// Whether it is a response (`redirect()`), not an error.
    pub(crate) fn is_response(&self) -> bool {
        self.text.is_none()
    }

    /// The error of a class of the app that it is.
    fn owned<T>(&self, read: impl FnOnce(&crate::error::OwnError) -> Option<T>) -> Option<T> {
        match &*self.error.lock().unwrap_or_else(PoisonError::into_inner) {
            Some(Error::Own(own)) => read(own),
            _ => None,
        }
    }

    /// Whether both are the one error of a class of the app, which was thrown and caught in between.
    pub(crate) fn is_same(&self, other: &ErrorValue) -> bool {
        let own = |e: &ErrorValue| match &*e.error.lock().unwrap_or_else(PoisonError::into_inner) {
            Some(Error::Own(own)) => Some(own.clone()),
            _ => None,
        };
        own(self).zip(own(other)).is_some_and(|(a, b)| Arc::ptr_eq(&a, &b))
    }

    /// Whether it is of the class that `mark` stands for ([`is_own`]).
    pub(crate) fn is_of(&self, mark: &str) -> bool {
        match &*self.error.lock().unwrap_or_else(PoisonError::into_inner) {
            Some(Error::Own(own)) => own.is_of(mark),
            Some(Error::Thrown { name, .. }) => *name == mark,
            Some(Error::Http { .. } | Error::Timeout) => mark.is_empty(),
            _ => false,
        }
    }

    /// `e.name`, `e.message`, `e.status`, `e.failed`, and the fields of a class of the app.
    pub fn get(&self, key: &str) -> Value {
        if let Some(value) = self.owned(|own| own.field(key).cloned()) {
            return value;
        }
        match (key, &self.text) {
            ("name", Some((name, _))) => Value::str(*name),
            ("message", Some((_, message))) => Value::str(message.as_str()),
            ("status", _) => Value::from(self.status),
            ("failed", _) => Value::from(self.failed),
            _ => Value::Undefined,
        }
    }

    /// The fields `Object.keys(e)`, `{ ...e }` and `JSON.stringify(e)` see: the status of `error()`, no message.
    pub fn own(&self) -> Value {
        if let Some(fields) = self.owned(|own| Some(own.fields())) {
            return fields;
        }
        if let (Some(failed), Some((name, _))) = (self.failed, &self.text) {
            return Value::object([("failed", Value::from(failed)), ("name", Value::str(*name))]);
        }
        Value::object(self.status.filter(|_| self.text.is_some()).map(|status| ("status", Value::from(status))))
    }

    /// The error, to throw. A copy stays for the next time, except of a response whose body streams: it is sent once.
    pub fn error(&self) -> Error {
        let mut kept = self.error.lock().unwrap_or_else(PoisonError::into_inner);
        let error = kept.take().unwrap_or_else(|| crate::other("This response has been sent already"));
        *kept = copy(&error);
        error
    }
}

fn copy(error: &Error) -> Option<Error> {
    Some(match error {
        Error::Http { status, message } => Error::Http { status: *status, message: message.clone() },
        Error::Response(r) => Error::Response(copy_response(r)?),
        Error::Timeout => Error::Timeout,
        Error::Other(message) => Error::Other(message.clone()),
        Error::Thrown { name, message, cause } => {
            Error::Thrown { name, message: message.clone(), cause: cause.clone() }
        }
        Error::Own(own) => Error::Own(own.clone()),
    })
}

fn copy_response(r: &Response) -> Option<Response> {
    let body = match r.body() {
        Body::Empty => Body::Empty,
        Body::Full(bytes) => Body::Full(bytes.clone()),
        Body::Trailers(both) => Body::Trailers(both.clone()),
        Body::Stream(_) => return None,
    };
    let mut out = Response::new(body);
    *out.status_mut() = r.status();
    *out.headers_mut() = r.headers().clone();
    *out.extensions_mut() = r.extensions().clone();
    Some(out)
}

/// What `catch (e)` binds, and `error()`, `notFound()`, `redirect()` and `new Error()` where they are not thrown.
pub fn caught(error: Error) -> Value {
    Value::Error(Arc::new(ErrorValue::from(error)))
}

/// `throw v`: the error `v` is, or one that says it (`throw 'text'`).
pub fn thrown(v: &Value) -> Error {
    match v {
        Value::Error(e) => e.error(),
        v => crate::other(v.to_js_string()),
    }
}

/// Throws an error the app returned where it decides what happens next: a hook, a job, a start hook. Any error counts,
/// so that one returned by mistake never means "go on".
///
/// # Errors
/// The error `v` is.
pub fn unless_error(v: Value) -> Result<Value> {
    match &v {
        Value::Error(e) if e.text.is_some() => Err(e.error()),
        _ => Ok(v),
    }
}

/// What a function of the app gives its caller: a value, or the answer that ends the caller too, so that a check
/// refuses even when nobody looks at its result. An error that answers nothing (`new Error()`) is a value.
///
/// # Errors
/// The answer `v` is.
pub fn given(v: Value) -> Result<Value, Exit> {
    match &v {
        Value::Error(e) if e.status.is_some() => Err(Exit::Returned(e.error())),
        _ => Ok(v),
    }
}

/// `throw f()`: what a function of the app gave, thrown. Its answer is an error like any other then.
pub fn raised(given: Result<Value, Exit>) -> Error {
    given.map_or_else(Error::from, |v| thrown(&v))
}

/// Throws an answer the app returned where it gives data: a loader, an action, a component.
///
/// # Errors
/// The answer `v` is; a 500 for the response of a `fetch`, whose body has not been read.
pub fn data_of(v: Value) -> Result<Value> {
    if matches!(v, Value::Response(_)) {
        return Err(crate::other(
            "The response of a fetch() is no answer in portable code: read it (`await res.json()`), or answer with `error()`",
        ));
    }
    Ok(given(v)?)
}

/// What a guard, a `before` hook or `join` decided, once settled: any error or answer it returned is thrown.
///
/// # Errors
/// The error or answer `v` is.
pub async fn decision(v: Value) -> Result<Value> {
    data_of(unless_error(crate::js::settle(v).await?)?)
}
