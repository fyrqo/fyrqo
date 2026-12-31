//! What the functions of a library ask their system for, and how a call of one runs. The operations have the numbers of
//! Linux: that is what the compiler of the language writes for. `portable/host.ts` of Duoryn does the same in JavaScript.

use super::machine::{Answer, CEILING, Clock, Machine, Plain, Stop, Terms, failed};
use super::{Code, Library};
use crate::program::{Function, why};
use crate::{Error, Platform, Result, defaults as d};
use futures_channel::oneshot;
use sha2::block_api::{compress256, compress512};
use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, PoisonError};
use std::time::Duration;

/// How much memory a machine may have when its thread keeps it for the next call. A new one is made in a fraction of the
/// time that a call takes which has used more.
const KEPT: usize = 16 * 1024 * 1024;
/// The stack that a program believes to have.
const STACK: u64 = 3 * 1024 * 1024;
/// How long a pause goes on after its visitor has left, or its server was told to stop.
const NAP: Duration = Duration::from_millis(50);
/// The most random bytes at once.
const RANDOM: i64 = 65_536;
/// Where a program has its own cells, which are at the start of the memory, and where it works on more than one thing at
/// once. It asks for them when it needs them.
const CELLS: i64 = 0x1000_0000;
const WORKSPACE: i64 = 0x2100_0000;
/// From this number on operations are those of ciphers and digests.
const CIPHERS: i64 = 0x1_0000;

/// What Linux says to who asks for too much memory.
const NO_MEMORY: i64 = -12;

const NOT_HERE: &str = "it needs something that only a program of its own has, such as files or a network connection";

/// The place in the memory that an address stands for.
#[allow(clippy::cast_possible_truncation)]
fn place(address: i64) -> i32 {
    (address & (CEILING as i64 - 1)) as i32
}

/// `size` bytes that a program says it means.
fn size(size: i64) -> Option<usize> {
    usize::try_from(size).ok().filter(|size| *size <= CEILING)
}

/// One operation of the system.
///
/// # Errors
/// The end of the call: the program wants it, or needs something that is not here.
#[allow(clippy::cast_possible_wrap, clippy::too_many_arguments)] // The program gives them all.
pub fn sys(m: &mut Machine, op: i64, a: i64, b: i64, c: i64, e: i64, _: i64, _: i64) -> Answer<i64> {
    let given = |place: Option<usize>| place.map_or(-1, |place| place as i64);
    Ok(match op {
        0 if a == 0 => read(m, b, c)?,
        1 if a == 1 || a == 2 => {
            let Some(size) = size(c) else { return Ok(-1) };
            let said = m.part(place(b), 0, size)?.to_vec();
            if a == 1 { &mut m.output } else { &mut m.errors }.extend_from_slice(&said);
            c
        }
        // Which of the three standard streams are closed.
        7 if b == 3 && c == 0 => 0,
        // All of the input is there.
        7 if b == 1 && m.load::<i32>(place(a), 0)? == 0 => {
            m.store::<i16>(place(a), 6, 1)?;
            1
        }
        // Since Duoryn 0.12 a program asks for the place of its cells when it starts.
        9 if a == CELLS || a == WORKSPACE => m.claim(place(a), b).map_or(NO_MEMORY, |()| a),
        // Private memory.
        9 if a == 0 && c == 3 && e & 0x7fff == 34 => given(m.map(b)),
        11 => m.unmap(a, b).map_or(-1, |()| 0),
        // No signal ever comes here, and no advice about memory is needed.
        13 | 14 | 28 => 0,
        25 if b > 0 && c > b => {
            let Some(to) = m.map(c) else { return Ok(-1) };
            let (Ok(from), Ok(size)) = (i32::try_from(a), i32::try_from(b)) else { return Ok(-1) };
            m.copy(place(to as i64), from, size)?;
            if m.unmap(a, b).is_some() { to as i64 } else { -1 }
        }
        35 => sleep(m, a)?,
        60 => return Err(Box::new(Stop::Exit(a))),
        97 if a == 3 => {
            m.store(place(b), 0, STACK)?;
            m.store(place(b), 8, STACK)?;
            0
        }
        228 if a == 0 || a == 1 => {
            let now = m.terms.clock.now();
            #[allow(clippy::cast_possible_truncation)]
            m.store(place(b), 0, (now / 1000.0).floor() as i64)?;
            #[allow(clippy::cast_possible_truncation)]
            m.store(place(b), 8, (now % 1000.0 * 1e6) as i64)?;
            0
        }
        318 if (0..=RANDOM).contains(&b) => {
            let size = size(b).unwrap_or_default();
            if !crate::random::fill(m.part_mut(place(a), 0, size)?) {
                return failed("this host has no random bytes");
            }
            b
        }
        op if op > CIPHERS => cipher(m, op - CIPHERS, place(a))?,
        _ => return failed(NOT_HERE),
    })
}

#[allow(clippy::cast_possible_wrap)]
fn read(m: &mut Machine, to: i64, most: i64) -> Answer<i64> {
    let Some(most) = size(most) else { return Ok(-1) };
    let from = m.read;
    let size = most.min(m.input.len() - from);
    // The input is no part of the memory, so both can be used at once when it is taken out for that.
    let input = std::mem::take(&mut m.input);
    let done = m.part_mut(place(to), 0, size).map(|part| part.copy_from_slice(&input[from..from + size]));
    m.input = input;
    done?;
    m.read += size;
    Ok(size as i64)
}

/// A pause of the program holds its thread.
fn sleep(m: &mut Machine, time: i64) -> Answer<i64> {
    let (seconds, nanos) = (m.load::<i64>(place(time), 0)?, m.load::<i64>(place(time), 8)?);
    let pause = Duration::from_secs(u64::try_from(seconds).unwrap_or(0))
        .saturating_add(Duration::from_nanos(u64::try_from(nanos).unwrap_or(0)));
    if cfg!(target_arch = "wasm32") {
        return failed("a pause needs a server with threads");
    }
    if m.terms.alone.is_none() {
        return Err(Box::new(Stop::Long));
    }
    let begun = m.terms.clock.elapsed();
    loop {
        if m.terms.over() {
            return Err(Box::new(Stop::Long));
        }
        let now = m.terms.clock.elapsed();
        let left = pause.saturating_sub(now.saturating_sub(begun));
        if left.is_zero() {
            return Ok(0);
        }
        // In parts, so that it notices when nobody waits any more.
        std::thread::sleep(left.min(m.terms.limit.saturating_sub(now)).min(NAP));
    }
}

/// Digests. They have their arguments in memory, from `at` on.
fn cipher(m: &mut Machine, op: i64, at: i32) -> Answer<i64> {
    let word = |i: usize| m.load::<i64>(at, 8 * i);
    match op {
        // How much the processor can do itself: nothing that the program should use.
        1 => {
            let to = place(word(0)?);
            m.store::<u128>(to, 0, 0)?;
        }
        3 => {
            let (blocks, data, state) = (word(0)?, place(word(1)?), place(word(2)?));
            blocks_of::<u32, 64>(m, state, data, blocks, compress256)?;
        }
        4 => {
            let (blocks, data, state) = (word(0)?, place(word(1)?), place(word(2)?));
            blocks_of::<u64, 128>(m, state, data, blocks, compress512)?;
        }
        5 => {
            let (to, bits) = (place(word(0)?), word(1)?);
            for i in 0..8 {
                match bits {
                    256 => m.store::<u32>(to, 4 * i, START_256[i])?,
                    384 => m.store::<u64>(to, 8 * i, START_384[i])?,
                    _ => m.store::<u64>(to, 8 * i, START_512[i])?,
                }
            }
        }
        // The bytes of each word the other way round.
        6 => {
            let (Some(each), Some(count)) = (size(word(0)?), size(word(1)?)) else { return failed(NOT_HERE) };
            let (to, from) = (place(word(2)?), place(word(3)?));
            let mut bytes = m.part(from, 0, each.saturating_mul(count))?.to_vec();
            if each > 0 {
                bytes.chunks_exact_mut(each).for_each(<[u8]>::reverse);
            }
            m.part_mut(to, 0, bytes.len())?.copy_from_slice(&bytes);
        }
        _ => return failed("ciphers and signatures need a program of its own"),
    }
    Ok(0)
}

/// Works `blocks` blocks of data into the eight words of a digest.
fn blocks_of<T: Plain + Default, const SIZE: usize>(
    m: &mut Machine,
    state: i32,
    data: i32,
    blocks: i64,
    compress: fn(&mut [T; 8], &[[u8; SIZE]]),
) -> Answer<()> {
    let Some(blocks) = size(blocks) else { return failed(NOT_HERE) };
    let mut words = [T::default(); 8];
    for (i, word) in words.iter_mut().enumerate() {
        *word = m.load(state, T::SIZE * i)?;
    }
    compress(&mut words, m.part(data, 0, blocks.saturating_mul(SIZE))?.as_chunks().0);
    for (i, word) in words.into_iter().enumerate() {
        m.store(state, T::SIZE * i, word)?;
    }
    Ok(())
}

/// What the digests begin with (FIPS 180-4 §5.3).
#[rustfmt::skip]
const START_256: [u32; 8] = [
    0x6a09_e667, 0xbb67_ae85, 0x3c6e_f372, 0xa54f_f53a, 0x510e_527f, 0x9b05_688c, 0x1f83_d9ab, 0x5be0_cd19,
];
#[rustfmt::skip]
const START_384: [u64; 8] = [
    0xcbbb_9d5d_c105_9ed8, 0x629a_292a_367c_d507, 0x9159_015a_3070_dd17, 0x152f_ecd8_f70e_5939,
    0x6733_2667_ffc0_0b31, 0x8eb4_4a87_6858_1511, 0xdb0c_2e0d_64f9_8fa7, 0x47b5_481d_befa_4fa4,
];
#[rustfmt::skip]
const START_512: [u64; 8] = [
    0x6a09_e667_f3bc_c908, 0xbb67_ae85_84ca_a73b, 0x3c6e_f372_fe94_f82b, 0xa54f_f53a_5f1d_36f1,
    0x510e_527f_ade6_82d1, 0x9b05_688c_2b3e_6c1f, 0x1f83_d9ab_fb41_bd6b, 0x5be0_cd19_137e_2179,
];

thread_local! {
    /// The machines that this thread keeps for the next calls, each with its library.
    static MACHINES: RefCell<Vec<(&'static Code, Machine)>> = const { RefCell::new(Vec::new()) };
}

/// How a call ended.
enum Done {
    /// The bytes that [`crate::program::call`] reads.
    Answer(Vec<u8>),
    /// Why it stopped, and the status it ended with.
    Stopped(String, String),
    Long,
}

/// What a program writes for an input, or `None` when it stops: for the tests, which have programs of their own.
#[doc(hidden)]
pub fn output(code: &'static Code, input: &[u8]) -> Option<Vec<u8>> {
    let terms = Terms { clock: Clock::new(0.0), limit: Duration::from_secs(60), alone: None };
    let mut m = Machine::new(code, terms.clone());
    m.run(code, terms, input).ok()?;
    Some(m.output)
}

/// Runs one call on this thread.
fn run(library: Library, function: Function, input: &[u8], terms: Terms) -> Done {
    let code = library.code;
    let kept = MACHINES.with_borrow_mut(|all| {
        let i = all.iter().position(|(of, _)| std::ptr::eq(*of, code))?;
        Some(all.swap_remove(i).1)
    });
    let mut m = kept.unwrap_or_else(|| Machine::new(code, terms.clone()));
    let ended = match m.run(code, terms, input).map_err(|stop| *stop) {
        Err(Stop::Long) => return Done::Long,
        // One that has stopped is of no more use: nobody has released what it had.
        Ok(()) | Err(Stop::Exit(0)) => None,
        Err(Stop::Exit(status)) => {
            Some((format!("{} ended with the status {status}", function.name), status.to_string()))
        }
        Err(Stop::Failed(why)) => Some((format!("{} stopped: {why}", function.name), "no status".into())),
    };
    let said = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    if let Some((reason, status)) = ended {
        show(&said(&m.output), false);
        // The lines after the last one of the file are those that the compiler has added to it.
        let own = |line: &str| !added(line, library.lines);
        return Done::Stopped(why(&said(&m.errors), own).unwrap_or(reason), status);
    }
    // The answer is the last line of the output.
    let output = m.output.strip_suffix(b"\n").unwrap_or(&m.output);
    let from = output.iter().rposition(|&byte| byte == b'\n').map_or(0, |end| end + 1);
    let answer = output[from..].to_vec();
    if from > 0 {
        show(&said(&output[..from]), false);
    }
    if !m.errors.is_empty() {
        show(&said(&m.errors), true);
    }
    if m.size() <= KEPT {
        MACHINES.with_borrow_mut(|all| all.push((code, m)));
    }
    Done::Answer(answer)
}

/// Whether a line of a message names one that the app does not have: `  called from prices.duo:812`.
fn added(line: &str, lines: usize) -> bool {
    let at = line.strip_prefix("  called from ").and_then(|at| at.rsplit_once(':'));
    at.and_then(|(_, line)| line.parse::<usize>().ok()).is_some_and(|line| line > lines)
}

/// Shows what a function has printed.
fn show(text: &str, error: bool) {
    let text = text.strip_suffix('\n').unwrap_or(text);
    if text.is_empty() {
        return;
    }
    if error {
        crate::log::err(format_args!("{text}"));
    } else {
        crate::log::out(format_args!("{text}"));
    }
}

/// Calls `function`. A short call is over before another thread would have it, so it runs where its request does, at most
/// for a moment. One that takes longer is stopped, and begins again on a thread for such: nobody has seen anything of it
/// by then, because a library has no way to change something outside of its memory.
///
/// # Errors
/// Why it stopped, or that too many wait.
pub async fn call(
    platform: Arc<dyn Platform>,
    function: Function,
    library: Library,
    mut input: Vec<u8>,
) -> Result<Vec<u8>> {
    input.push(b'\n');
    let limit = if library.time_limit == 0 { d::DUORYN_LONGEST } else { library.time_limit };
    let limit = Duration::from_millis(limit);
    let moment = Duration::from_millis(d::DUORYN_MOMENT);
    let name = function.unit;
    if !library.code.is_slow(name) {
        let terms = Terms { clock: Clock::new(platform.now_ms()), limit: limit.min(moment), alone: None };
        match run(library, function, &input, terms) {
            Done::Long => library.code.now(name, true),
            done => return ended(done, function, library, limit),
        }
    }
    let (to, done) = oneshot::channel();
    let now = platform.now_ms();
    // Gone with this future: the visitor has left, or the server stops. A thread can't be ended from outside.
    let gone = Gone::default();
    let alone = Some(gone.0.clone());
    let work = move || {
        let clock = Clock::new(now);
        let done = run(library, function, &input, Terms { clock, limit, alone });
        if clock.elapsed() < moment / 2 {
            library.code.now(name, false);
        }
        let _ = to.send(done);
    };
    platform.apart(library.processes, Box::new(work)).await;
    let done = done.await.map_err(|_| crate::other(format!("{} was ended with the server", function.name)))?;
    ended(done, function, library, limit)
}

/// Says that nobody waits for a call any more, when it is dropped.
#[derive(Default)]
struct Gone(Arc<AtomicBool>);

impl Drop for Gone {
    fn drop(&mut self) {
        self.0.store(true, Relaxed);
    }
}

fn ended(done: Done, function: Function, library: Library, limit: Duration) -> Result<Vec<u8>, Error> {
    match done {
        Done::Answer(answer) => Ok(answer),
        Done::Stopped(why, status) => Err(function.stopped(why, status)),
        Done::Long => Err(function.late(limit, library.settings)),
    }
}

impl Code {
    fn is_slow(&self, name: &str) -> bool {
        self.any_slow.load(Relaxed) && self.slow.lock().unwrap_or_else(PoisonError::into_inner).contains(&name)
    }

    /// Notes whether a function takes long.
    fn now(&self, name: &'static str, slow: bool) {
        let mut all = self.slow.lock().unwrap_or_else(PoisonError::into_inner);
        all.retain(|known| *known != name);
        if slow {
            all.push(name);
        }
        self.any_slow.store(!all.is_empty(), Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    static NOTHING: Code = Code::new(&[(1024, b"data")], |_, _| Ok(()));

    #[test]
    fn a_program_gets_the_place_of_its_cells_with_what_is_there() {
        let clock = Clock::new(0.0);
        let mut m = Machine::new(&NOTHING, Terms { clock, limit: Duration::from_secs(1), alone: None });
        let mut ask = |size: i64| sys(&mut m, 9, CELLS, size, 3, 0x10_0022, -1, 0).ok();
        assert_eq!(ask(1024 * 1024), Some(CELLS));
        // More than a call can have.
        assert_eq!(ask(1024 * 1024 * 1024), Some(NO_MEMORY));
        assert_eq!(m.part(place(CELLS + 1024), 0, 4).ok(), Some(&b"data"[..]));
    }
}
