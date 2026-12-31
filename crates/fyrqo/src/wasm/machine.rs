//! The memory of a call, and what ends it.

use super::Code;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::Duration;

const PAGE: usize = 65_536;
/// Where Duoryn's compiler has put a program and its data, which take at most 8 MiB, and its stack below that place, in
/// a program that does not say it (before 0.21).
pub(super) const TOP: usize = 12 * 1024 * 1024;
/// The first place that such a program gets when it asks for memory.
pub(super) const HEAP: usize = TOP + PAGE;
/// The most that one call can have.
pub(super) const CEILING: usize = 256 * 1024 * 1024;
/// How often a loop turns before somebody looks at the clock.
const TURNS: u32 = 4096;

/// Why a call ended before its function came to its end.
#[derive(Debug)]
pub enum Stop {
    /// It ended itself, with a status.
    Exit(i64),
    /// It can't go on.
    Failed(&'static str),
    /// It takes longer than it may.
    Long,
}

/// What a function gives. The reason is behind a pointer, so that an answer takes little room.
pub type Answer<T> = Result<T, Box<Stop>>;

#[cold]
#[inline(never)]
pub(super) fn failed<T>(why: &'static str) -> Answer<T> {
    Err(Box::new(Stop::Failed(why)))
}

/// Code that the compiler of the language took for impossible.
#[cold]
#[must_use]
pub fn unreachable() -> Box<Stop> {
    Box::new(Stop::Failed("it came to a place that it can't come to"))
}

const OUTSIDE: &str = "it used memory outside of its own";

/// A value that memory can have.
pub trait Plain: Copy {
    const SIZE: usize;
    fn read(from: &[u8]) -> Self;
    fn write(self, to: &mut [u8]);
}

macro_rules! plain {
    ($($type:ty)*) => {$(
        impl Plain for $type {
            const SIZE: usize = size_of::<$type>();
            #[inline(always)]
            fn read(from: &[u8]) -> Self {
                let mut bytes = [0; size_of::<$type>()];
                bytes.copy_from_slice(from);
                <$type>::from_le_bytes(bytes)
            }
            #[inline(always)]
            fn write(self, to: &mut [u8]) {
                to.copy_from_slice(&self.to_le_bytes());
            }
        }
    )*};
}
plain!(i8 u8 i16 u16 i32 u32 i64 u64 u128 f32 f64);

/// The clock, as the host has it when a call begins. A host without one that goes on (a Worker) says the same time until
/// the call is over.
#[derive(Debug, Clone, Copy)]
pub(super) struct Clock {
    begun: f64,
    #[cfg(not(target_arch = "wasm32"))]
    since: std::time::Instant,
}

impl Clock {
    pub fn new(now: f64) -> Clock {
        Clock {
            begun: now,
            #[cfg(not(target_arch = "wasm32"))]
            since: std::time::Instant::now(),
        }
    }
    pub fn elapsed(&self) -> Duration {
        #[cfg(not(target_arch = "wasm32"))]
        return self.since.elapsed();
        #[cfg(target_arch = "wasm32")]
        Duration::ZERO
    }
    /// Milliseconds since 1970.
    pub fn now(&self) -> f64 {
        self.begun + self.elapsed().as_secs_f64() * 1000.0
    }
}

/// How a call may run.
#[derive(Debug, Clone)]
pub(super) struct Terms {
    pub clock: Clock,
    /// It is stopped after that.
    pub limit: Duration,
    /// When it has its thread for itself, so that it may sleep: whether nobody waits for it any more.
    pub alone: Option<Arc<AtomicBool>>,
}

impl Terms {
    /// Whether the call has to end.
    pub fn over(&self) -> bool {
        self.clock.elapsed() >= self.limit || self.alone.as_ref().is_some_and(|gone| gone.load(Relaxed))
    }
}

/// A function that is running, and holds up to so many `VALUES`. In a Worker the engine keeps calls on a stack of its own, which
/// this code cannot see, and stops the whole Worker when that is full: there each function says what it takes at most.
#[must_use]
#[derive(Debug)]
pub struct Deep<const VALUES: usize>;

#[cfg(not(target_arch = "wasm32"))]
impl<const VALUES: usize> Deep<VALUES> {
    #[inline(always)]
    fn fits() -> bool {
        true
    }
}

#[cfg(target_arch = "wasm32")]
mod engine {
    use super::Deep;
    use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

    /// What the functions that run now take of the engine's stack. A Worker has one thread.
    pub(super) static TAKEN: AtomicUsize = AtomicUsize::new(0);

    /// V8 has just under 1 MiB, and the server's own calls are on it too.
    const MOST: usize = 640 * 1024;

    impl<const VALUES: usize> Deep<VALUES> {
        /// More than measured: a function with 11 of them took 58 bytes, one with 52 took 504, and one with 200 took 577.
        const SIZE: usize = 64 + 10 * VALUES;

        #[inline(always)]
        pub(super) fn fits() -> bool {
            let taken = TAKEN.load(Relaxed) + Self::SIZE;
            // Without a guard to give it back when it does not fit.
            let fits = taken <= MOST;
            if fits {
                TAKEN.store(taken, Relaxed);
            }
            fits
        }
    }

    impl<const VALUES: usize> Drop for Deep<VALUES> {
        #[inline(always)]
        fn drop(&mut self) {
            TAKEN.store(TAKEN.load(Relaxed) - Self::SIZE, Relaxed);
        }
    }
}

/// One instance of a library: its memory, and its input and output.
#[derive(Debug)]
pub struct Machine {
    memory: Vec<u8>,
    /// The first place that is not the program's from the start.
    heap: usize,
    /// It has answered a call.
    begun: bool,
    /// The memory that nobody has, in the order of its places.
    free: Vec<(usize, usize)>,
    /// The address that the stack of this thread may not grow down to.
    lowest: usize,
    /// Until somebody looks at the clock.
    turns: u32,
    pub(super) terms: Terms,
    pub(super) input: Vec<u8>,
    /// How much of the input was read.
    pub(super) read: usize,
    pub(super) output: Vec<u8>,
    pub(super) errors: Vec<u8>,
}

impl Machine {
    pub(super) fn new(code: &Code, terms: Terms) -> Machine {
        let (top, heap) = (code.top, code.heap);
        let mut memory = vec![0; heap];
        for (at, bytes) in code.data {
            memory[*at..at + bytes.len()].copy_from_slice(bytes);
        }
        // What a program finds on its stack when it starts: how many arguments it has, and where they are. It has its name.
        let name = top + 40;
        1_u64.write(&mut memory[top..top + 8]);
        (name as u64).write(&mut memory[top + 8..top + 16]);
        memory[name..name + 7].copy_from_slice(b"library");
        Machine {
            memory,
            heap,
            begun: false,
            free: vec![(heap, CEILING)],
            lowest: usize::MAX,
            turns: TURNS,
            terms,
            input: Vec::new(),
            read: 0,
            output: Vec::new(),
            errors: Vec::new(),
        }
    }

    /// Runs the library for one call, on the stack of this thread.
    pub(super) fn run(&mut self, code: &Code, terms: Terms, input: &[u8]) -> Answer<()> {
        self.terms = terms;
        self.lowest = crate::stack::lowest();
        // Of a call that ended with a panic, which gives nothing back.
        #[cfg(target_arch = "wasm32")]
        engine::TAKEN.store(0, std::sync::atomic::Ordering::Relaxed);
        self.turns = TURNS;
        self.input.clear();
        self.input.extend_from_slice(input);
        self.read = 0;
        self.output.clear();
        self.errors.clear();
        let run = if std::mem::replace(&mut self.begun, true) { code.again } else { code.main };
        #[allow(clippy::cast_possible_wrap)]
        run(self, code.top as i64)
    }

    /// The first line of each function, which holds up to so many `VALUES`: whether the stack has room for it.
    #[inline(always)]
    pub fn deeper<const VALUES: usize>(&self) -> Answer<Deep<VALUES>> {
        if crate::stack::here() > self.lowest && Deep::<VALUES>::fits() { Ok(Deep) } else { failed("stack overflow") }
    }

    /// The first line of each turn of a loop.
    #[inline(always)]
    pub fn turn(&mut self) -> Answer<()> {
        self.turns -= 1;
        if self.turns == 0 { self.look() } else { Ok(()) }
    }

    #[cold]
    #[inline(never)]
    fn look(&mut self) -> Answer<()> {
        self.turns = TURNS;
        if self.terms.over() { Err(Box::new(Stop::Long)) } else { Ok(()) }
    }

    /// The places of `size` bytes from the address `at` and `offset` on. Where a place has 32 bits, those of an address past
    /// 4 GB don't fit, and must not begin again at 0.
    #[inline(always)]
    fn places(at: i32, offset: usize, size: usize) -> std::ops::Range<usize> {
        let at = at.cast_unsigned() as usize;
        if cfg!(target_pointer_width = "64") {
            at + offset..at + offset + size
        } else {
            at.saturating_add(offset)..at.saturating_add(offset).saturating_add(size)
        }
    }

    /// The part of the memory from the address `at` and `offset` on.
    #[inline(always)]
    pub(super) fn part(&self, at: i32, offset: usize, size: usize) -> Answer<&[u8]> {
        match self.memory.get(Self::places(at, offset, size)) {
            Some(part) => Ok(part),
            None => failed(OUTSIDE),
        }
    }

    #[inline(always)]
    pub(super) fn part_mut(&mut self, at: i32, offset: usize, size: usize) -> Answer<&mut [u8]> {
        match self.memory.get_mut(Self::places(at, offset, size)) {
            Some(part) => Ok(part),
            None => failed(OUTSIDE),
        }
    }

    #[inline(always)]
    pub fn load<T: Plain>(&self, at: i32, offset: usize) -> Answer<T> {
        Ok(T::read(self.part(at, offset, T::SIZE)?))
    }

    #[inline(always)]
    pub fn store<T: Plain>(&mut self, at: i32, offset: usize, value: T) -> Answer<()> {
        value.write(self.part_mut(at, offset, T::SIZE)?);
        Ok(())
    }

    /// `memory.copy`: the two parts may overlap.
    pub fn copy(&mut self, to: i32, from: i32, size: i32) -> Answer<()> {
        let size = size.cast_unsigned() as usize;
        self.part(from, 0, size)?;
        self.part(to, 0, size)?;
        let from = from.cast_unsigned() as usize;
        self.memory.copy_within(from..from + size, to.cast_unsigned() as usize);
        Ok(())
    }

    /// `memory.fill`
    pub fn fill(&mut self, at: i32, value: i32, size: i32) -> Answer<()> {
        self.part_mut(at, 0, size.cast_unsigned() as usize)?.fill(value.to_le_bytes()[0]);
        Ok(())
    }

    /// `memory.size`
    #[must_use]
    pub fn pages(&self) -> i32 {
        i32::try_from(self.size() / PAGE).unwrap_or(i32::MAX)
    }

    pub(super) fn size(&self) -> usize {
        self.memory.len()
    }

    /// Gives the program `size` bytes, all zero, or nothing when it has all that one call can have.
    pub(super) fn map(&mut self, size: i64) -> Option<usize> {
        let size = usize::try_from(size).ok().filter(|size| (1..=CEILING).contains(size))?.next_multiple_of(4096);
        let i = self.free.iter().position(|(from, to)| to - from >= size)?;
        let (from, to) = self.free[i];
        let end = from + size;
        if end == to {
            self.free.remove(i);
        } else {
            self.free[i].0 = end;
        }
        let used = self.memory.len();
        if from < used {
            self.memory[from..end.min(used)].fill(0);
        }
        if end > used {
            self.memory.resize(end.next_multiple_of(PAGE), 0);
        }
        Some(from)
    }

    /// Gives the program `size` bytes from a place that it names, with what is there, or nothing when that is too much.
    pub(super) fn claim(&mut self, from: i32, size: i64) -> Option<()> {
        let from = from.cast_unsigned() as usize;
        let size = usize::try_from(size).ok().filter(|size| (1..=CEILING).contains(size))?.next_multiple_of(4096);
        let end = Some(from + size).filter(|end| *end <= CEILING)?;
        if end > self.memory.len() {
            self.memory.resize(end.next_multiple_of(PAGE), 0);
        }
        // Nobody else gets it: what is free before and behind it stays free.
        let free = std::mem::take(&mut self.free);
        self.free = free
            .into_iter()
            .flat_map(|(start, to)| [(start, to.min(from)), (start.max(end), to)])
            .filter(|(start, to)| start < to)
            .collect();
        Some(())
    }

    /// Takes memory back. `None` when the program did not have it.
    pub(super) fn unmap(&mut self, from: i64, size: i64) -> Option<()> {
        let from = usize::try_from(from).ok().filter(|from| *from >= self.heap && from.is_multiple_of(4096))?;
        let size = usize::try_from(size).ok().filter(|size| (1..=CEILING).contains(size))?.next_multiple_of(4096);
        let to = from + size;
        if to > self.memory.len() {
            return None;
        }
        let i = self.free.partition_point(|part| part.0 < from);
        let before = i.checked_sub(1).map(|i| self.free[i]);
        let after = self.free.get(i).copied();
        if before.is_some_and(|part| part.1 > from) || after.is_some_and(|part| part.0 < to) {
            return None;
        }
        match (before.is_some_and(|part| part.1 == from), after.filter(|part| part.0 == to)) {
            (true, Some(after)) => {
                self.free[i - 1].1 = after.1;
                self.free.remove(i);
            }
            (true, None) => self.free[i - 1].1 = to,
            (false, Some(_)) => self.free[i].0 = from,
            (false, None) => self.free.insert(i, (from, to)),
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNIT: usize = 4096;
    static NOTHING: Code = Code::new(&[(1024, b"data")], |_, _| Ok(()));

    fn machine() -> Machine {
        let clock = Clock::new(0.0);
        Machine::new(&NOTHING, Terms { clock, limit: Duration::from_secs(1), alone: None })
    }

    #[allow(clippy::cast_possible_wrap)]
    fn back(m: &mut Machine, from: usize, size: usize) -> Option<()> {
        m.unmap(from as i64, size as i64)
    }

    #[test]
    fn memory_that_came_back_is_given_again_and_is_empty() {
        let mut m = machine();
        let all: Vec<usize> = (0..4).map(|_| m.map(10_000).unwrap()).collect();
        assert_eq!(all, [0, 3, 6, 9].map(|units| HEAP + units * UNIT));
        m.store::<i64>(i32::try_from(all[1]).unwrap(), 0, -1).unwrap();
        // In every order, so that a part joins the one before it, the one after it, both and none.
        for i in [1, 3, 0, 2] {
            back(&mut m, all[i], 10_000).unwrap();
        }
        assert_eq!(m.free, [(HEAP, CEILING)]);
        assert_eq!(m.map(12 * 4096), Some(HEAP));
        assert_eq!(m.load::<i64>(i32::try_from(all[1]).unwrap(), 0).unwrap(), 0);
    }

    #[test]
    fn memory_that_a_program_does_not_have_is_not_taken_back() {
        let mut m = machine();
        let from = m.map(3 * 4096).unwrap();
        for (from, size) in [
            (from - UNIT, UNIT),
            (from + 1, UNIT),
            (from, 0),
            (from, CEILING),
            (from + 2 * UNIT, 2 * UNIT + CEILING / 2),
            (usize::MAX >> 1, UNIT),
        ] {
            assert_eq!(back(&mut m, from, size), None, "{from} {size}");
        }
        assert_eq!(m.unmap(-1, -1), None);
        back(&mut m, from + UNIT, UNIT).unwrap();
        assert_eq!(back(&mut m, from + UNIT, UNIT), None);
        assert_eq!(back(&mut m, from, 3 * UNIT), None);
    }

    #[test]
    fn a_program_gets_no_more_than_a_call_can_have() {
        let mut m = machine();
        for size in [0, -1, i64::MIN, i64::MAX, 1 << 40] {
            assert_eq!(m.map(size), None, "{size}");
        }
        assert_eq!(m.map(i64::try_from(CEILING).unwrap()), None);
        assert_eq!(m.size(), HEAP);
    }

    #[test]
    fn a_place_that_a_program_names_is_its_own_with_what_is_there() {
        let mut m = machine();
        // Between what others get: they go around it.
        let at = HEAP + 4 * UNIT;
        let from = i32::try_from(at).unwrap();
        m.claim(from, 5000).unwrap();
        assert_eq!(m.free, [(HEAP, at), (at + 2 * UNIT, CEILING)]);
        assert_eq!(m.map(8 * 4096), Some(at + 2 * UNIT));
        m.store::<i64>(from, 0, 7).unwrap();
        m.claim(from, 5000).unwrap();
        assert_eq!(m.load::<i64>(from, 0).unwrap(), 7);
        for (from, size) in [(from, 0), (from, -1), (from, i64::MAX), (i32::MAX, 4096)] {
            assert_eq!(m.claim(from, size), None, "{from} {size}");
        }
    }

    #[test]
    fn a_program_goes_on_where_it_has_answered_a_call() {
        static LIBRARY: Code = Code::own(&[], |m, _| m.store(0, 0, 1_i64), |m, _| m.store(0, 8, 2_i64), 1024, 4096);
        let clock = Clock::new(0.0);
        let terms = Terms { clock, limit: Duration::from_secs(1), alone: None };
        let mut m = Machine::new(&LIBRARY, terms.clone());
        assert_eq!((m.size(), m.map(1)), (4096, Some(4096)));
        for _ in 0..2 {
            m.run(&LIBRARY, terms.clone(), b"").unwrap();
        }
        assert_eq!([0, 8].map(|at| m.load::<i64>(at, 0).unwrap()), [1, 2]);
    }

    #[test]
    fn nothing_outside_of_the_memory_is_read_or_written() {
        let mut m = machine();
        let end = i32::try_from(HEAP).unwrap();
        assert!(m.load::<i64>(end - 8, 0).is_ok());
        for (at, offset) in
            [(end - 7, 0), (end, 0), (end - 8, 1), (-1, 0), (-1, usize::try_from(u32::MAX).unwrap()), (0, HEAP)]
        {
            assert!(m.load::<i64>(at, offset).is_err(), "{at} {offset}");
            assert!(m.store::<i64>(at, offset, 1).is_err(), "{at} {offset}");
        }
        assert!(m.copy(0, end - 4, 5).is_err());
        assert!(m.copy(end - 4, 0, 5).is_err());
        assert!(m.copy(0, 0, -1).is_err());
        assert!(m.fill(end - 4, 1, 5).is_err());
        m.copy(1026, 1024, 4).unwrap();
        assert_eq!(&m.memory[1024..1030], b"dadata");
    }
}
