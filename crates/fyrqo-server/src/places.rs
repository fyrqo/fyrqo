//! The places of the routes that compute for long (RFC 0026): so many at once as the watch says, in the order in which
//! they came. One of each route always has one, so a route that never ends stops no other.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tokio::sync::oneshot;

/// A route, by the address of what is known of it.
type Route = usize;

#[derive(Default)]
struct State {
    size: usize,
    taken: usize,
    /// How many of each route compute.
    routes: HashMap<Route, usize>,
    waiting: VecDeque<(Route, oneshot::Sender<Taken>)>,
}

impl State {
    fn may(&self, route: Route) -> bool {
        self.taken < self.size || !self.routes.contains_key(&route)
    }

    fn take(&mut self, route: Route) {
        self.taken += 1;
        *self.routes.entry(route).or_default() += 1;
    }
}

pub(crate) struct Places(Mutex<State>);

/// A place. Dropped, it goes to the next one.
pub(crate) struct Taken {
    places: Arc<Places>,
    route: Route,
}

impl Drop for Taken {
    fn drop(&mut self) {
        {
            let mut state = self.places.state();
            state.taken -= 1;
            if let Some(count) = state.routes.get_mut(&self.route) {
                *count -= 1;
                if *count == 0 {
                    state.routes.remove(&self.route);
                }
            }
        }
        self.places.give();
    }
}

impl Places {
    pub fn new(size: usize) -> Arc<Places> {
        Arc::new(Places(Mutex::new(State { size, ..State::default() })))
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    pub fn size(&self) -> usize {
        self.state().size
    }

    /// So many may compute from now on. Those that do go on.
    pub fn resize(self: &Arc<Self>, size: usize) {
        self.state().size = size;
        self.give();
    }

    /// A place for `route`, at once or when it has its turn.
    pub fn ask(self: &Arc<Self>, route: Route) -> Result<Taken, oneshot::Receiver<Taken>> {
        let mut state = self.state();
        if state.may(route) {
            state.take(route);
            return Ok(Taken { places: self.clone(), route });
        }
        let (to, given) = oneshot::channel();
        state.waiting.push_back((route, to));
        Err(given)
    }

    /// Those that wait for this route go on without a place.
    pub fn let_go(&self, route: Route) {
        self.state().waiting.retain(|(waits, _)| *waits != route);
    }

    /// Gives what is free to those that wait. Who has left hands theirs back.
    fn give(self: &Arc<Self>) {
        loop {
            let (route, to) = {
                let mut state = self.state();
                state.waiting.retain(|(_, to)| !to.is_closed());
                let Some(at) = state.waiting.iter().position(|(route, _)| state.may(*route)) else { return };
                let Some((route, to)) = state.waiting.remove(at) else { return };
                state.take(route);
                (route, to)
            };
            drop(to.send(Taken { places: self.clone(), route }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn as_many_as_there_are_places_and_one_of_each_route() {
        let places = Places::new(2);
        let first = places.ask(1).ok().unwrap();
        let _second = places.ask(1).ok().unwrap();
        let (mut third, mut fourth) = (places.ask(1).err().unwrap(), places.ask(1).err().unwrap());
        // Another route has none at work yet, but no second one.
        let other = places.ask(2).ok().unwrap();
        let mut more = places.ask(2).err().unwrap();
        // Three are at work: one of them has to end before there is room.
        drop(first);
        assert!(third.try_recv().is_err());
        // There is room for the first one that waits, and the other route has none at work again.
        drop(other);
        let (third, more) = (third.try_recv().unwrap(), more.try_recv().unwrap());
        assert!(fourth.try_recv().is_err());
        places.resize(4);
        let fourth = fourth.try_recv().unwrap();
        drop((third, more));
        assert_eq!(places.state().taken, 2);
        assert_eq!(places.state().routes.len(), 1);
        drop(fourth);
    }

    #[test]
    fn who_leaves_while_it_waits_takes_no_place() {
        let places = Places::new(1);
        let first = places.ask(1).ok().unwrap();
        drop(places.ask(1).err().unwrap());
        let mut last = places.ask(1).err().unwrap();
        drop(first);
        assert!(last.try_recv().is_ok());
        assert_eq!(places.state().taken, 0);
    }
}
