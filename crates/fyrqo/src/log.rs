//! The log: whole lines on standard output and standard error. A line that can't be written (a full disk, a pipe whose
//! reader ended) is lost and counted, and the server goes on. `serve/log.ts` is the same on Bun, Node and Deno.
//!
//! The standard `println!` and `eprintln!` panic then, which ends the request or the task that logs. The two macros
//! below take their names in this crate, and `fyrqo-server` has the same two: every line either prints goes through
//! here. An app's own code keeps the standard ones.

use std::fmt::Arguments;
use std::sync::atomic::{AtomicU64, Ordering};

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
    write(line, |text| std::io::Write::write_all(&mut std::io::stdout(), text));
    #[cfg(target_arch = "wasm32")]
    wasm::write(line, false);
}

/// Writes one line to standard error.
pub fn err(line: Arguments<'_>) {
    #[cfg(not(target_arch = "wasm32"))]
    write(line, |text| std::io::Write::write_all(&mut std::io::stderr(), text));
    #[cfg(target_arch = "wasm32")]
    wasm::write(line, true);
}

/// The line and its end in one write: standard output keeps nothing of it, so a line that fails leaves no rest that
/// would be sent before the next.
#[cfg(not(target_arch = "wasm32"))]
fn write(line: Arguments<'_>, to: impl FnOnce(&[u8]) -> std::io::Result<()>) {
    if to(format!("{line}\n").as_bytes()).is_err() {
        LOST.fetch_add(1, Ordering::Relaxed);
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
