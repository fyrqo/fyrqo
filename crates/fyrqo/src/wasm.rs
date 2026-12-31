//! What the WebAssembly of another language needs once it is Rust (RFC 0046): `packages/fyrqo/src/compiler/wasm` writes a
//! module like it for each library of an app, which then is a part of the server's own program. A call has a memory of its
//! own and reaches nothing but that, the clock and random bytes. So one that stops harms nobody, and one that takes long
//! can be stopped and made again where it holds up no request.

mod bytes;
mod host;
mod machine;
mod numbers;

pub use bytes::{add_bytes, bitmask, equal_bytes, greater_bytes, min_bytes};
pub use host::{call, output, sys};
pub use machine::{Answer, Deep, Machine, Stop, unreachable};
pub use numbers::{
    add_floats, div, div_floats, div_u, fourfold, half, max, min, mul_floats, promote, quarter, rem, rem_u, shuffle,
    sub_floats, twice, whole, with_half,
};

use std::sync::Mutex;
use std::sync::atomic::AtomicBool;

/// The parts of a memory that are there from the start, and where they begin.
type Data = &'static [(usize, &'static [u8])];

/// The program of a library: it reads one call from its input, and writes the answer to its output.
type Main = fn(&mut Machine, i64) -> Answer<()>;

/// One library, compiled into the server.
#[derive(Debug)]
pub struct Code {
    data: Data,
    main: Main,
    /// What a program that has answered a call goes on with.
    again: Main,
    /// Where its stack ends, and the first place that it gets when it asks for memory.
    top: usize,
    heap: usize,
    /// The functions whose last call took long.
    slow: Mutex<Vec<&'static str>>,
    any_slow: AtomicBool,
}

impl Code {
    #[must_use]
    pub const fn new(data: Data, main: Main) -> Code {
        Code::own(data, main, main, machine::TOP, machine::HEAP)
    }

    /// A program that says how large its memory is at first, and where in it its stack ends.
    #[must_use]
    pub const fn own(data: Data, main: Main, again: Main, top: usize, heap: usize) -> Code {
        Code { data, main, again, top, heap, slow: Mutex::new(Vec::new()), any_slow: AtomicBool::new(false) }
    }
}

/// A library as its calls name it, with what the config says of them.
#[derive(Debug, Clone, Copy)]
pub struct Library {
    pub code: &'static Code,
    /// The lines of its source. Those after them are of its compiler.
    pub lines: usize,
    /// The key of its settings in the config: `duoryn`.
    pub settings: &'static str,
    /// The most calls at once that take long, in the whole server. Without: the processors, less the part that the server
    /// leaves free.
    pub processes: Option<usize>,
    /// Milliseconds a call may take, 0 for no limit.
    pub time_limit: u64,
}
