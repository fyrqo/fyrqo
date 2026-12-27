//! A standard stream whose reader may be slow: a pipe, as a container has it, or the socket systemd gives a service.
//! Writing to one waits when it is full, and the thread that waits serves nobody; every other one that logs waits
//! behind it. Here a line is written without waiting. What a full stream does not take is kept, up to
//! `LOG_BUFFER_BYTES`, and a thread of its own writes it. `Pipe` of `serve/log.ts` is the same on Bun.

use crate::defaults::{LOG_BUFFER_BYTES, LOG_FLUSH_MS};
use std::collections::VecDeque;
use std::fs::File;
use std::io::{Error, ErrorKind, Result, Write};
use std::os::fd::{AsFd, AsRawFd, OwnedFd};
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// `O_NONBLOCK` and `MSG_DONTWAIT` of Linux, the same on every processor this module is compiled for.
const OPEN_WITHOUT_WAITING: i32 = 0o4000;
const SEND_WITHOUT_WAITING: i32 = 0x40;
/// `MSG_NOSIGNAL`: a reader that ended is an error and no signal.
const SEND_WITHOUT_SIGNAL: i32 = 0x4000;
/// How long the thread leaves a stream alone that says it is full instead of making it wait.
const AGAIN: Duration = Duration::from_millis(5);

/// How a line is written without waiting.
enum Way {
    /// The pipe, opened a second time: whoever shares the first one sees no change.
    Pipe(File),
    Socket(OwnedFd),
}

impl Way {
    fn write(&mut self, bytes: &[u8]) -> Result<usize> {
        match self {
            Way::Pipe(pipe) => pipe.write(bytes),
            Way::Socket(socket) => send(socket, bytes),
        }
    }
}

fn send(socket: &OwnedFd, bytes: &[u8]) -> Result<usize> {
    unsafe extern "C" {
        fn send(socket: i32, bytes: *const std::ffi::c_void, length: usize, flags: i32) -> isize;
    }
    // SAFETY: `bytes` is `bytes.len()` bytes that are only read, and `socket` is open while it is borrowed.
    let sent = unsafe {
        send(socket.as_raw_fd(), bytes.as_ptr().cast(), bytes.len(), SEND_WITHOUT_WAITING | SEND_WITHOUT_SIGNAL)
    };
    usize::try_from(sent).map_err(|_| Error::last_os_error())
}

struct Kept {
    way: Way,
    lines: VecDeque<Vec<u8>>,
    /// Bytes in `lines`, and of the line the thread is writing.
    size: usize,
    /// The thread that writes them runs.
    writes: bool,
}

pub(super) struct Stream {
    kept: Mutex<Kept>,
    changed: Condvar,
    /// The stream as the process got it: here the thread waits for the reader.
    waiting: File,
    lose: fn(),
}

impl Stream {
    /// The stream behind `fd`, when its reader can be slow. A file or a terminal is none.
    pub fn of(fd: impl AsFd, lose: fn()) -> Option<Arc<Stream>> {
        let waiting = File::from(fd.as_fd().try_clone_to_owned().ok()?);
        let known = waiting.metadata().ok()?.file_type();
        let way = if known.is_fifo() {
            let path = format!("/proc/self/fd/{}", waiting.as_raw_fd());
            Way::Pipe(File::options().write(true).custom_flags(OPEN_WITHOUT_WAITING).open(path).ok()?)
        } else if known.is_socket() {
            Way::Socket(waiting.try_clone().ok()?.into())
        } else {
            return None;
        };
        let kept = Kept { way, lines: VecDeque::new(), size: 0, writes: false };
        Some(Arc::new(Stream { kept: Mutex::new(kept), changed: Condvar::new(), waiting, lose }))
    }

    /// Nothing below panics with the lock held; a log goes on in any case.
    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn write(self: &Arc<Self>, line: Vec<u8>) {
        let mut kept = self.lock();
        if kept.size > 0 {
            // A reader that stopped reading: its lines are not kept without end.
            if kept.size as u64 > LOG_BUFFER_BYTES {
                (self.lose)();
            } else {
                kept.size += line.len();
                kept.lines.push_back(line);
                self.changed.notify_all();
            }
            return;
        }
        let mut done = 0;
        while done < line.len() {
            match kept.way.write(&line[done..]) {
                Ok(written) => done += written,
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    kept.size = line.len() - done;
                    kept.lines.push_back(line[done..].to_vec());
                    return self.write_later(kept);
                }
                Err(_) => return (self.lose)(),
            }
        }
    }

    fn write_later(self: &Arc<Self>, mut kept: MutexGuard<'_, Kept>) {
        if kept.writes {
            return self.changed.notify_all();
        }
        let stream = self.clone();
        let started = std::thread::Builder::new().name("fyrqo-log".into()).spawn(move || stream.write_kept());
        kept.writes = started.is_ok();
        if !kept.writes {
            kept.lines.clear();
            kept.size = 0;
            (self.lose)();
        }
    }

    /// The thread: writes what is kept, line after line, and waits for the reader and for more.
    fn write_kept(&self) {
        loop {
            let mut kept = self.lock();
            let line = loop {
                match kept.lines.pop_front() {
                    Some(line) => break line,
                    None => kept = self.changed.wait(kept).unwrap_or_else(PoisonError::into_inner),
                }
            };
            drop(kept);
            if write_whole(&self.waiting, &line).is_err() {
                (self.lose)();
            }
            // Only now: until then the lines of others come after this one.
            self.lock().size -= line.len();
            self.changed.notify_all();
        }
    }

    /// Waits until what is kept is written, for as long as the reader takes a line every `LOG_FLUSH_MS`. What is left
    /// then is lost with the process.
    pub fn flush(&self) {
        let limit = Duration::from_millis(LOG_FLUSH_MS);
        let mut kept = self.lock();
        while kept.size > 0 {
            let before = kept.size;
            let same = |kept: &mut Kept| kept.size >= before;
            let (now, waited) =
                self.changed.wait_timeout_while(kept, limit, same).unwrap_or_else(PoisonError::into_inner);
            if waited.timed_out() {
                return;
            }
            kept = now;
        }
    }
}

/// Whoever shares the stream may have told it not to wait: then this waits.
fn write_whole(mut to: &File, mut line: &[u8]) -> Result<()> {
    while !line.is_empty() {
        match to.write(line) {
            Ok(written) => line = &line[written..],
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) if e.kind() == ErrorKind::WouldBlock => std::thread::sleep(AGAIN),
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::net::UnixStream;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Instant;

    const LINE: usize = 1000;

    fn line(n: usize) -> Vec<u8> {
        format!("{n:0width$}\n", width = LINE - 1).into_bytes()
    }

    /// Writes far more than fits, then reads: each line is there, whole and in its order.
    fn keeps_every_line(to: impl AsFd, mut reader: impl Read, lose: fn()) {
        let stream = Stream::of(to, lose).unwrap();
        let start = Instant::now();
        for n in 0..5000 {
            stream.write(line(n));
        }
        assert!(start.elapsed() < Duration::from_secs(2), "{:?}", start.elapsed());
        assert!(stream.lock().size > 0);
        let mut read = vec![0; 5000 * LINE];
        reader.read_exact(&mut read).unwrap();
        for (n, got) in read.chunks(LINE).enumerate() {
            assert_eq!(got, line(n));
        }
        stream.flush();
        assert_eq!(stream.lock().size, 0);
        stream.write(line(7));
        reader.read_exact(&mut read[..LINE]).unwrap();
        assert_eq!(read[..LINE], line(7));
    }

    #[test]
    fn nobody_waits_for_the_reader_of_a_pipe_or_a_socket() {
        let none = || panic!("no line is lost");
        let (reader, writer) = std::io::pipe().unwrap();
        keeps_every_line(writer, reader, none);
        let (reader, writer) = UnixStream::pair().unwrap();
        keeps_every_line(writer, reader, none);
    }

    #[test]
    fn a_reader_that_never_reads_costs_no_more_memory_than_the_limit() {
        static LOST: AtomicUsize = AtomicUsize::new(0);
        let (_reader, writer) = std::io::pipe().unwrap();
        let stream = Stream::of(writer, || {
            LOST.fetch_add(1, Ordering::Relaxed);
        })
        .unwrap();
        let most = usize::try_from(LOG_BUFFER_BYTES).unwrap();
        for n in 0..most / LINE + 1000 {
            stream.write(line(n));
        }
        assert!(LOST.load(Ordering::Relaxed) > 800);
        assert!(stream.lock().size <= most + LINE);
        // The end of the process does not wait for it either.
        let start = Instant::now();
        stream.flush();
        assert!(start.elapsed() < Duration::from_millis(LOG_FLUSH_MS * 3));
    }

    #[test]
    fn a_file_is_written_as_it_is() {
        assert!(Stream::of(File::open("/dev/null").unwrap(), || {}).is_none());
    }
}
