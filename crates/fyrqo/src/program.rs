//! Functions of another language that the server runs as a program beside itself (RFC 0046), such as Duoryn. The program is
//! made by `packages/fyrqo/src/cli/duo-program.ts`, and a JavaScript server calls it with
//! `packages/fyrqo/src/serve/program.ts`: a call gives the same result and the same errors on both.

use crate::js::{as_it_is, json_parse, number_to_string, thrown};
use crate::wasm::Library;
use crate::{Error, Result, Value, defaults as d};
use std::time::Duration;

/// The program of an app, as the build gives it ([`AppBuilder::program`](crate::AppBuilder::program)).
#[derive(Debug, Clone, Copy)]
pub struct Program {
    /// Its file, next to the server's.
    pub file: &'static str,
    /// Its language, for messages: `Duoryn`.
    pub language: &'static str,
    /// The key of its settings in the config: `duoryn`.
    pub settings: &'static str,
    /// The most processes of it, in the whole server. Without: the processors, less the part that the server leaves free.
    pub processes: Option<usize>,
    /// Whether the JavaScript beside the server calls it too, with processes of its own.
    pub shared: bool,
    /// Milliseconds a call may take, 0 for no limit.
    pub time_limit: u64,
}

/// One function of a program.
#[derive(Debug, Clone, Copy)]
pub struct Function {
    /// The language it is in, for messages: `Duoryn`.
    pub language: &'static str,
    /// What its errors are called: `DuorynError`.
    pub error: &'static str,
    /// Its name in the program: `lib/prices.total`.
    pub unit: &'static str,
    /// Its name in the app, for messages.
    pub name: &'static str,
    /// How many arguments it takes. JavaScript gives a callback more than that: those are left out.
    pub takes: usize,
    /// Where it is when it is a part of the server itself. Else it is in the app's [`Program`].
    pub library: Option<Library>,
}

impl Function {
    /// Why the function stopped, for its caller. `ended`: how its process ended, for the log.
    #[must_use]
    pub fn stopped(&self, message: String, ended: String) -> Error {
        Error::Thrown { name: self.error, message, cause: Some(ended) }
    }

    /// The error of a call that took longer than `limit`, which `settings` (`duoryn`) says.
    #[must_use]
    pub fn late(&self, limit: Duration, settings: &str) -> Error {
        let limit = limit.as_millis();
        crate::other(format!("{} did not end within {limit} ms, and was stopped (`{settings}.timeLimit`)", self.name))
    }

    /// The error of a call that does not even wait, with `most` at the same time.
    #[must_use]
    pub fn full(&self, most: usize, settings: &str) -> Error {
        crate::other(format!(
            "{}: {} calls of {} functions wait already, with at most {most} at the same time (`{settings}.processes`)",
            self.name,
            d::DUORYN_QUEUE,
            self.language
        ))
    }
}

/// The first byte of an answer that is the function's result. Else it is the reason of its error.
const OK: u8 = b'=';

/// Calls `function` with `args`, which cross as JSON.
///
/// # Errors
/// What the function gave back as its error, or why it stopped. A `TypeError` for an argument that JSON has no form for,
/// and a `RangeError` for one that is too large and for a result with a number that JavaScript would round.
pub async fn call(function: Function, args: &[Value]) -> Result<Value> {
    let Some(platform) = crate::platform::current() else { return Err(no_program(&function)) };
    let request = request(&function, args)?;
    let answer = match function.library {
        Some(library) => crate::wasm::call(platform, function, library, request).await?,
        None => platform.program(function, request).await?,
    };
    let unread = || crate::other(format!("{}: the answer can't be read", function.name));
    let (&how, json) = answer.split_first().ok_or_else(unread)?;
    let json = std::str::from_utf8(json).map_err(|_| unread())?;
    if how != OK {
        let Value::String(reason) = json_parse(json)? else { return Err(unread()) };
        return Err(Error::Thrown { name: function.error, message: reason.to_string(), cause: None });
    }
    exact(json)?;
    json_parse(json)
}

/// What a function said before it stopped, without the lines that are not the app's (`own`).
#[doc(hidden)]
#[must_use]
pub fn why(said: &str, own: impl Fn(&str) -> bool) -> Option<String> {
    let said = said.lines().filter(|line| own(line)).collect::<Vec<_>>().join("\n");
    let said = said.trim_end();
    (!said.is_empty()).then(|| said.to_string())
}

/// What a host without programs says of a call ([`Platform::program`](crate::Platform::program)).
#[doc(hidden)]
pub fn no_program(function: &Function) -> Error {
    crate::other(format!(
        "{} is a {} function, and this server runs no program beside itself: only fyrqo-server on Linux and macOS does",
        function.name, function.language
    ))
}

/// The name of the function and its arguments, each on a line of its own.
fn request(function: &Function, args: &[Value]) -> Result<Vec<u8>> {
    let args = &args[..args.len().min(function.takes)];
    crate::js::assert_plain(function.name, args, function.language)?;
    let mut out = function.unit.to_string();
    for i in 0..function.takes {
        out.push('\n');
        // JSON has no line break of its own: one in a text is written as `\n`.
        out.push_str(&args.get(i).and_then(Value::to_json).unwrap_or_else(|| "null".into()));
    }
    if out.len() as u64 > d::BESIDE_FRAME_BYTES {
        let (name, size, most) = (function.name, out.len(), d::BESIDE_FRAME_BYTES);
        let message = format!("{name}: the call takes {size} bytes as JSON, and one call can have {most}");
        return Err(thrown("RangeError", message));
    }
    Ok(out.into_bytes())
}

/// A number that JavaScript would round is an error, as it is on every other server.
fn exact(json: &str) -> Result<()> {
    let bytes = json.as_bytes();
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        let from = at;
        at += 1;
        if byte == b'"' {
            loop {
                at += as_it_is(&bytes[at.min(bytes.len())..]);
                match bytes.get(at) {
                    Some(b'\\') => at += 2,
                    Some(b'"') | None => break,
                    Some(_) => at += 1,
                }
            }
            at += 1;
        } else if byte == b'-' || byte.is_ascii_digit() {
            while bytes.get(at).is_some_and(|b| b.is_ascii_digit() || b".eE+-".contains(b)) {
                at += 1;
            }
            // Up to 15 digits are always exact.
            if at - from > 15 {
                exact_number(&json[from..at])?;
            }
        }
    }
    Ok(())
}

fn exact_number(text: &str) -> Result<()> {
    let number: f64 = text.parse().unwrap_or(f64::NAN);
    let rounded = |kind: &str, instead: &str| {
        let message =
            format!("the {kind} {text} does not fit into a number of JavaScript, let the function return {instead}");
        Err(thrown("RangeError", message))
    };
    if !text.contains(['.', 'e', 'E']) {
        #[allow(clippy::cast_possible_truncation)]
        let same = text.parse::<i128>().is_ok_and(|int| number as i128 == int);
        return if same { Ok(()) } else { rounded("Int", "it as a Text") };
    }
    if !text.contains(['e', 'E']) && digits(text).len() > 15 && digits(&number_to_string(number)) != digits(text) {
        return rounded("Decimal", "its decimalText()");
    }
    Ok(())
}

/// The digits of a number that say something, without its sign, point and exponent.
fn digits(text: &str) -> String {
    let whole = text.split(['e', 'E']).next().unwrap_or_default();
    let all: String = whole.chars().filter(char::is_ascii_digit).collect();
    all.trim_matches('0').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ECHO: Function = Function {
        language: "Duoryn",
        error: "DuorynError",
        unit: "lib/a.echo",
        name: "echo",
        takes: 3,
        library: None,
    };

    #[test]
    fn a_call_has_one_line_for_each_argument() {
        let text = |args: &[Value]| String::from_utf8(request(&ECHO, args).unwrap()).unwrap();
        let long = json_parse("1152921504606846976").unwrap();
        assert_eq!(text(&[Value::str("a\nb"), long]), "lib/a.echo\n\"a\\nb\"\n1152921504606847000\nnull");
        assert_eq!(text(&[1.into(), Value::Undefined, 3.into(), 4.into()]), "lib/a.echo\n1\nnull\n3");
    }

    #[test]
    fn what_json_has_no_form_for_is_no_argument() {
        let error = request(&ECHO, &[1.into(), Value::Number(f64::NAN)]).unwrap_err().to_string();
        assert_eq!(error, "TypeError: echo: argument 2 is NaN and cannot go to Duoryn: pass plain data");
    }

    #[test]
    fn a_number_that_would_be_rounded_is_an_error() {
        for json in [
            "9007199254740992",
            "[\"9007199254740993\\\"\",1]",
            "0.1",
            "-123456789012345",
            "1e300",
            "0.30000000000000004",
        ] {
            exact(json).unwrap_or_else(|e| panic!("{json}: {e}"));
        }
        for (json, kind) in [("[9007199254740993]", "Int"), ("{\"a\":-0.12345678901234567891}", "Decimal")] {
            let error = exact(json).unwrap_err().to_string();
            assert!(error.starts_with(&format!("RangeError: the {kind} ")), "{error}");
        }
    }
}
