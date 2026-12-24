//! `server.limits.connections` (RFC 0045): how many connections are open at once. When one more comes, the one that has
//! been idle for the longest is closed. When none is idle, the new one is told that the server is busy and closed after
//! it. `packages/fyrqo/src/serve/hosts/connections.ts` does the same on Node.
//!
//! A connection is idle while no request of it is at work: also while the next one's headers arrive, and before its first
//! one, for which it has `CONNECTION_FIRST` milliseconds. An answer that still goes out, an upload, an event stream and a
//! WebSocket keep it busy.

use crate::options::ServeOptions;
use fyrqo::defaults as d;
use std::collections::{BTreeMap, HashMap};
use std::io::{IoSlice, Result as IoResult};
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, ready};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio_util::sync::CancellationToken;

/// The open connections of the server.
pub(crate) struct Connections {
    limit: usize,
    /// `CONNECTION_FIRST`.
    first: Duration,
    open: Mutex<Open>,
}

#[derive(Default)]
struct Open {
    /// Gives each connection its name, and the idle ones their order.
    last: u64,
    all: HashMap<u64, One>,
    /// How many have [`State::Counted`].
    counted: usize,
    /// Those that count and have asked for nothing yet, the oldest first, with the time they came.
    fresh: BTreeMap<u64, Instant>,
    /// The others that count and are idle, the longest idle first.
    idle: BTreeMap<u64, u64>,
    /// Those above the limit, the oldest first: few, and only for as long as it takes to end them.
    extra: BTreeMap<u64, u64>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Counted,
    /// It came when all others were busy, so what it asks for is refused.
    Over,
    /// It was closed for another one, and its client has not gone yet.
    Leaving,
}

struct One {
    state: State,
    /// Its requests at work.
    requests: usize,
    /// Its place in `fresh` (its name), in `idle` or in `extra`.
    place: u64,
    ends: Ends,
}

/// How a connection hears that it has to end: with the protocol's own goodbye, and at once.
#[derive(Clone, Default)]
struct Ends {
    close: CancellationToken,
    cut: CancellationToken,
}

/// An open connection, until this drops.
pub(crate) struct Held {
    connections: Arc<Connections>,
    name: u64,
    ends: Ends,
}

/// A request at work on its connection, until this drops: with the end of its answer, or of its WebSocket.
pub(crate) struct Busy {
    held: Arc<Held>,
    /// The server is full: the connection ends after this answer.
    pub over: bool,
}

impl Connections {
    /// `None` without a limit.
    pub fn from_options(options: &ServeOptions) -> Option<Arc<Connections>> {
        let limit = options.limits.connections.unwrap_or(d::LIMIT_CONNECTIONS);
        let limit = usize::try_from(limit).unwrap_or(usize::MAX);
        let first = Duration::from_millis(d::CONNECTION_FIRST);
        (limit > 0).then(|| Arc::new(Connections { limit, first, open: Mutex::default() }))
    }

    fn lock(&self) -> MutexGuard<'_, Open> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new connection.
    pub fn open(self: &Arc<Self>) -> Arc<Held> {
        let ends = Ends::default();
        let mut open = self.lock();
        let place = open.next();
        open.all.insert(place, One { state: State::Over, requests: 0, place, ends: ends.clone() });
        if open.room(self) {
            open.count(place);
            open.fresh.insert(place, Instant::now());
        } else {
            open.leave(place);
        }
        Arc::new(Held { connections: self.clone(), name: place, ends })
    }
}

impl Open {
    fn next(&mut self) -> u64 {
        self.last += 1;
        self.last
    }

    fn count(&mut self, name: u64) {
        if let Some(one) = self.all.get_mut(&name) {
            one.state = State::Counted;
            self.counted += 1;
        }
    }

    /// The one that has been idle for the longest, which is so no more.
    fn pop_oldest(&mut self, first: Duration) -> Option<u64> {
        let idle = self.idle.first_key_value().map(|(place, _)| *place);
        let fresh = self.fresh.first_key_value().filter(|(_, came)| came.elapsed() >= first).map(|(place, _)| *place);
        match fresh {
            Some(fresh) if idle.is_none_or(|idle| fresh < idle) => self.fresh.remove(&fresh).map(|_| fresh),
            _ => self.idle.pop_first().map(|(_, name)| name),
        }
    }

    /// Whether one more may count, after the longest idle one has made room for it.
    fn room(&mut self, connections: &Connections) -> bool {
        if self.counted < connections.limit {
            return true;
        }
        let Some(oldest) = self.pop_oldest(connections.first) else { return false };
        self.counted -= 1;
        if let Some(one) = self.all.get_mut(&oldest) {
            one.state = State::Leaving;
            one.ends.close.cancel();
        }
        self.leave(oldest);
        true
    }

    /// The connection is above the limit. Past `CONNECTIONS_OVER` of them the oldest has no more time.
    fn leave(&mut self, name: u64) {
        let place = self.next();
        if let Some(one) = self.all.get_mut(&name) {
            one.place = place;
            self.extra.insert(place, name);
        }
        if self.extra.len() > usize::try_from(d::CONNECTIONS_OVER).unwrap_or(usize::MAX)
            && let Some((_, oldest)) = self.extra.pop_first()
            && let Some(one) = self.all.remove(&oldest)
        {
            one.ends.close.cancel();
            one.ends.cut.cancel();
        }
    }
}

impl Held {
    /// A request has come.
    pub fn begin(self: &Arc<Self>) -> Busy {
        let mut open = self.connections.lock();
        let state = open.all.get(&self.name).map(|one| (one.state, one.place));
        if let Some((State::Over, place)) = state {
            // The one that makes room is above the limit until it is gone, and must not push this one out.
            open.extra.remove(&place);
            // The server may have had time again since the connection came.
            if open.room(&self.connections) {
                open.count(self.name);
            } else {
                open.leave(self.name);
            }
        }
        let mut over = false;
        if let Some(one) = open.all.get_mut(&self.name) {
            one.requests += 1;
            over = one.state == State::Over;
            let place = one.place;
            if one.state == State::Counted {
                open.fresh.remove(&place);
                open.idle.remove(&place);
            }
        }
        drop(open);
        Busy { held: self.clone(), over }
    }

    /// Resolves when the connection has to end, once its answers are out.
    pub async fn closed(&self) {
        self.ends.close.cancelled().await;
    }

    /// Resolves when it has no more time for that.
    pub async fn cut(&self) {
        self.ends.cut.cancelled().await;
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut open = self.connections.lock();
        let Some(one) = open.all.remove(&self.name) else { return };
        if one.state == State::Counted {
            open.counted -= 1;
            open.fresh.remove(&one.place);
            open.idle.remove(&one.place);
        } else {
            open.extra.remove(&one.place);
        }
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        if self.over {
            self.held.ends.close.cancel();
        }
        let mut open = self.held.connections.lock();
        let place = open.next();
        let Some(one) = open.all.get_mut(&self.held.name) else { return };
        one.requests -= 1;
        if one.requests == 0 && one.state == State::Counted {
            one.place = place;
            open.idle.insert(place, self.held.name);
        }
    }
}

/// The requests of an HTTP/1.1 connection whose answers hyper has as a whole. They are at work until the client has room
/// for the last byte: hyper takes a large answer at once, and it may be on its way for long.
#[derive(Clone, Default)]
pub(crate) struct Leaving(Arc<Mutex<Vec<Busy>>>);

impl Leaving {
    /// `busy` until the connection has been flushed, once this drops.
    pub fn after(&self, busy: Option<Busy>) -> AtWork {
        AtWork { busy, leaving: Some(self.clone()) }
    }

    fn flushed(&self) {
        let out = std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner));
        drop(out);
    }
}

/// A request at work until its answer is out.
#[derive(Default)]
pub(crate) struct AtWork {
    busy: Option<Busy>,
    leaving: Option<Leaving>,
}

impl From<Option<Busy>> for AtWork {
    fn from(busy: Option<Busy>) -> AtWork {
        AtWork { busy, leaving: None }
    }
}

impl Drop for AtWork {
    fn drop(&mut self) {
        if let (Some(busy), Some(leaving)) = (self.busy.take(), &self.leaving) {
            leaving.0.lock().unwrap_or_else(PoisonError::into_inner).push(busy);
        }
    }
}

/// A connection that tells when all that was written to it is out.
pub(crate) struct Flushed<S> {
    pub stream: S,
    /// `None` without a limit.
    pub leaving: Option<Leaving>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Flushed<S> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<IoResult<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Flushed<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<IoResult<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, buf)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[IoSlice<'_>],
    ) -> Poll<IoResult<usize>> {
        Pin::new(&mut self.stream).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.stream.is_write_vectored()
    }

    /// hyper asks for it once it has nothing left to write.
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<IoResult<()>> {
        let flushed = ready!(Pin::new(&mut self.stream).poll_flush(cx));
        if let Some(leaving) = &self.leaving {
            leaving.flushed();
        }
        Poll::Ready(flushed)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<IoResult<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

/// `work` of a connection that opens. `None` when it has to end meanwhile.
pub(crate) async fn unless_closed<T>(held: Option<&Arc<Held>>, work: impl Future<Output = T>) -> Option<T> {
    let Some(held) = held else { return Some(work.await) };
    tokio::select! {
        done = work => Some(done),
        () = held.closed() => None,
    }
}

/// Resolves when the connection has to end; never without a limit.
pub(crate) async fn to_close(held: Option<&Arc<Held>>) {
    match held {
        Some(held) => held.closed().await,
        None => std::future::pending().await,
    }
}

/// Resolves when it has no more time; never without a limit.
pub(crate) async fn to_cut(held: Option<&Arc<Held>>) {
    match held {
        Some(held) => held.cut().await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limited(limit: usize) -> Arc<Connections> {
        Arc::new(Connections { limit, first: Duration::ZERO, open: Mutex::default() })
    }

    /// Which of `held` have to end.
    fn ending(held: &[&Arc<Held>]) -> Vec<bool> {
        held.iter().map(|h| h.ends.close.is_cancelled()).collect()
    }

    #[test]
    fn the_longest_idle_one_makes_room_and_a_busy_one_is_left_alone() {
        let all = limited(3);
        let [a, b, c] = std::array::from_fn(|_| all.open());
        let at_work = b.begin();
        drop(a.begin());
        let d = all.open();
        assert_eq!(ending(&[&a, &b, &c, &d]), [false, false, true, false]);
        let e = all.open();
        assert_eq!(ending(&[&a, &b, &d, &e]), [true, false, false, false]);
        // Two requests at once, over HTTP/2: idle after both.
        let other = b.begin();
        drop(at_work);
        let f = all.open();
        assert_eq!(ending(&[&b, &d, &e, &f]), [false, true, false, false]);
        drop(other);
        let g = all.open();
        let h = all.open();
        assert_eq!(ending(&[&b, &e, &f, &g, &h]), [false, true, true, false, false]);
        assert_eq!(all.lock().counted, 3);
    }

    #[test]
    fn above_the_limit_it_is_refused_unless_there_is_room_by_the_time_of_the_request() {
        let all = limited(1);
        let a = all.open();
        let at_work = a.begin();
        assert!(!at_work.over);
        let (b, c) = (all.open(), all.open());
        let refused = b.begin();
        assert!(refused.over);
        assert_eq!(ending(&[&b]), [false], "not before its answer");
        drop(refused);
        assert_eq!(ending(&[&b, &c]), [true, false]);
        drop(at_work);
        assert!(!c.begin().over);
        assert_eq!(ending(&[&a]), [true]);
        drop((a, b, c));
        let open = all.lock();
        assert_eq!((open.all.len(), open.counted, open.idle.len(), open.extra.len()), (0, 0, 0, 0));
    }

    #[test]
    fn one_that_finds_room_for_its_request_is_not_the_one_that_is_cut_off_for_it() {
        let all = limited(1);
        let a = all.open();
        let at_work = a.begin();
        let over = usize::try_from(d::CONNECTIONS_OVER).unwrap();
        let more: Vec<_> = (0..over).map(|_| all.open()).collect();
        drop(at_work);
        let request = more[0].begin();
        assert!(!request.over);
        assert!(!more.iter().any(|h| h.ends.cut.is_cancelled()));
        assert_eq!(ending(&[&a, &more[0]]), [true, false]);
        drop(request);
        drop((a, more));
        let open = all.lock();
        assert_eq!((open.all.len(), open.counted, open.idle.len(), open.extra.len()), (0, 0, 0, 0));
    }

    #[test]
    fn one_that_has_just_come_has_time_for_its_first_request() {
        let all = Arc::new(Connections { limit: 2, first: Duration::from_millis(50), open: Mutex::default() });
        let (a, b) = (all.open(), all.open());
        let c = all.open();
        assert!(c.begin().over);
        // One that has had an answer has no such time, also when it came later.
        drop(b.begin());
        let e = all.open();
        assert!(!e.begin().over);
        assert_eq!(ending(&[&a, &b]), [false, true]);
        std::thread::sleep(Duration::from_millis(60));
        let _f = all.open();
        assert_eq!(ending(&[&a, &e]), [true, false]);
        drop(a);
        assert!(all.lock().fresh.len() <= 1);
    }

    #[test]
    fn those_that_are_told_to_go_are_few() {
        let all = limited(1);
        let busy = all.open();
        let _at_work = busy.begin();
        let over = usize::try_from(d::CONNECTIONS_OVER).unwrap();
        let more: Vec<_> = (0..over + 2).map(|_| all.open()).collect();
        let cut = more.iter().filter(|h| h.ends.cut.is_cancelled()).count();
        assert_eq!((cut, more[1].ends.cut.is_cancelled()), (2, true));
        assert!(!busy.ends.close.is_cancelled());
    }
}
