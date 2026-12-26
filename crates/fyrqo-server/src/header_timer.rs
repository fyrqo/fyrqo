//! How long a connection may take to send the head of a request, and how long it may stay silent between two.

use hyper::rt::{Sleep, Timer};
use hyper_util::rt::TokioTimer;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

/// Hyper asks for a new deadline with each request. A timer belongs to one connection, so another client never inherits
/// the shorter deadline of an already-used socket.
#[derive(Debug)]
pub(crate) struct HeaderTimer {
    reused: AtomicBool,
    keep_alive: Duration,
}

impl HeaderTimer {
    pub fn new(keep_alive: Duration) -> HeaderTimer {
        HeaderTimer { reused: AtomicBool::new(false), keep_alive }
    }

    /// A silent client and half of a request take the same place: both have the time between two requests.
    fn until(&self, first: Instant) -> Instant {
        if self.reused.swap(true, Ordering::Relaxed) { Instant::now() + self.keep_alive } else { first }
    }
}

impl Timer for HeaderTimer {
    fn sleep(&self, duration: Duration) -> Pin<Box<dyn Sleep>> {
        TokioTimer::new().sleep(duration)
    }
    fn sleep_until(&self, deadline: Instant) -> Pin<Box<dyn Sleep>> {
        let until = self.until(deadline).into();
        Box::pin(Deadline { until, timer: Box::pin(tokio::time::sleep_until(until)) })
    }
    fn reset(&self, sleep: &mut Pin<Box<dyn Sleep>>, deadline: Instant) {
        match sleep.as_mut().downcast_mut_pin::<Deadline>() {
            Some(sleep) => sleep.get_mut().set(self.until(deadline).into()),
            None => *sleep = self.sleep_until(deadline),
        }
    }
}

/// A deadline that moves with each request. The runtime's timer is set again only when it goes off too early, or would
/// too late: to set it takes a lock that all connections share.
struct Deadline {
    until: tokio::time::Instant,
    timer: Pin<Box<tokio::time::Sleep>>,
}

impl Deadline {
    fn set(&mut self, until: tokio::time::Instant) {
        self.until = until;
        if until < self.timer.deadline() {
            self.timer.as_mut().reset(until);
        }
    }
}

impl Sleep for Deadline {}

impl Future for Deadline {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        loop {
            if self.timer.as_mut().poll(cx).is_pending() {
                return Poll::Pending;
            }
            let until = self.until;
            if until <= tokio::time::Instant::now() {
                return Poll::Ready(());
            }
            self.timer.as_mut().reset(until);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_deadline_that_moves_is_kept_to_the_millisecond() {
        let start = tokio::time::Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let mut deadline = Deadline { until: at(1000), timer: Box::pin(tokio::time::sleep_until(at(1000))) };
        // Later: the timer goes off at the first time, and goes on to the new one.
        deadline.set(at(5000));
        let early = tokio::time::timeout(Duration::from_millis(4990), &mut deadline).await;
        assert!(early.is_err());
        (&mut deadline).await;
        assert_eq!(start.elapsed().as_millis(), 5000);
        // Used again after it ended, then earlier than it was set to.
        deadline.set(at(9000));
        deadline.set(at(6000));
        (&mut deadline).await;
        assert_eq!(start.elapsed().as_millis(), 6000);
    }

    #[test]
    fn the_first_request_has_its_own_time_and_the_next_ones_that_between_requests() {
        let timer = HeaderTimer::new(Duration::from_secs(5));
        let first = Instant::now() + Duration::from_secs(60);
        assert_eq!(timer.until(first), first);
        assert!(timer.until(first) < Instant::now() + Duration::from_secs(6));
    }
}
