//! The log: whole lines on standard output and standard error. A line that can't be written (a full disk, a pipe whose
//! reader ended) is lost and counted, and the server goes on. `serve/log.ts` is the same on Bun, Node and Deno.
//!
//! The standard `println!` and `eprintln!` panic then, which ends the request or the task that logs. The two macros
//! below take their names in this crate, and `fyrqo-server` has the same two: every line either prints goes through
//! here. An app's own code keeps the standard ones.
//!
//! On Linux a reader that is slow holds up no request ([`stream`]). Elsewhere a line waits for it.

use std::borrow::Cow;
use std::fmt::{Arguments, Write as _};
use std::sync::atomic::{AtomicU64, Ordering};

/// Linux on the processors whose numbers for it are known.
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64", target_arch = "riscv64")))]
mod stream;

/// Where a reader is always waited for.
#[cfg(not(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64", target_arch = "riscv64"))))]
#[cfg(not(target_arch = "wasm32"))]
mod stream {
    use std::sync::Arc;

    pub(super) enum Stream {}

    impl Stream {
        pub fn of<T>(_: T, _: fn()) -> Option<Arc<Stream>> {
            None
        }
        pub fn write(self: &Arc<Self>, _: Vec<u8>) {
            match **self {}
        }
        pub fn flush(&self) {
            match *self {}
        }
    }
}

macro_rules! println {
    ($($line:tt)*) => { $crate::log::out(format_args!($($line)*)) };
}
macro_rules! eprintln {
    ($($line:tt)*) => { $crate::log::err(format_args!($($line)*)) };
}

static LOST: AtomicU64 = AtomicU64::new(0);

/// The log lines this process could not write.
pub fn lost() -> u64 {
    LOST.load(Ordering::Relaxed)
}

/// Writes one line to standard output.
pub fn out(line: Arguments<'_>) {
    #[cfg(not(target_arch = "wasm32"))]
    write(line, &OUT, std::io::stdout);
    #[cfg(target_arch = "wasm32")]
    wasm::write(line, false);
}

/// Writes one line to standard error.
pub fn err(line: Arguments<'_>) {
    #[cfg(not(target_arch = "wasm32"))]
    write(line, &ERR, std::io::stderr);
    #[cfg(target_arch = "wasm32")]
    wasm::write(line, true);
}

/// `text` with its line breaks and other control characters written out: a visitor's text never begins a line.
pub(crate) fn one_line(text: &str) -> Cow<'_, str> {
    let hidden = |c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}');
    if !text.contains(hidden) {
        return text.into();
    }
    let mut out = String::with_capacity(text.len() + 16);
    for c in text.chars() {
        match c {
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if hidden(c) => {
                let _ = write!(out, "\\u{:04x}", u32::from(c));
            }
            c => out.push(c),
        }
    }
    out.into()
}

/// Standard output and standard error, once one was written to: `None` for one that is waited for.
#[cfg(not(target_arch = "wasm32"))]
type Opened = std::sync::OnceLock<Option<std::sync::Arc<stream::Stream>>>;
#[cfg(not(target_arch = "wasm32"))]
static OUT: Opened = Opened::new();
#[cfg(not(target_arch = "wasm32"))]
static ERR: Opened = Opened::new();

#[cfg(unix)]
use std::os::fd::AsFd as StandardStream;
#[cfg(windows)]
use std::os::windows::io::AsHandle as StandardStream;

#[cfg(not(target_arch = "wasm32"))]
fn lose() {
    LOST.fetch_add(1, Ordering::Relaxed);
}

/// The line and its end in one write: standard output keeps nothing of it, so a line that fails leaves no rest that
/// would be sent before the next.
#[cfg(not(target_arch = "wasm32"))]
fn write<S: std::io::Write + StandardStream>(line: Arguments<'_>, opened: &'static Opened, to: fn() -> S) {
    let line = format!("{line}\n").into_bytes();
    match opened.get_or_init(|| stream::Stream::of(to(), lose)) {
        Some(stream) => stream.write(line),
        None if to().write_all(&line).is_err() => lose(),
        None => {}
    }
}

/// Waits a moment for a slow reader to take the lines that are kept for it: before the process ends.
pub fn flush() {
    #[cfg(not(target_arch = "wasm32"))]
    for stream in [&OUT, &ERR].into_iter().filter_map(|opened| opened.get()?.as_ref()) {
        stream.flush();
    }
}

/// Wasm has no standard streams: its host registers what writes a line (`fyrqo-worker`: the Workers log).
#[cfg(target_arch = "wasm32")]
pub mod wasm {
    /// Writes a line, as an error or not.
    type Write = fn(line: &str, error: bool);
    static HOST: std::sync::OnceLock<Write> = std::sync::OnceLock::new();

    /// Registers the host's log. The first one registered stays.
    pub fn set_writer(write: Write) {
        let _ = HOST.set(write);
    }

    pub(super) fn write(line: std::fmt::Arguments<'_>, error: bool) {
        if let Some(write) = HOST.get() {
            write(&line.to_string(), error);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::one_line;

    #[test]
    fn no_text_begins_a_line_of_its_own() {
        assert_eq!(one_line("a\nb\r\n\t\u{1b}[31mred\u{85}\u{2028}"), "a\\nb\\r\\n\\t\\u001b[31mred\\u0085\\u2028");
        assert_eq!(one_line("é 日本 {\"a\":1}"), "é 日本 {\"a\":1}");
    }
}
