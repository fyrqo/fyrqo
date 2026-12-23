//! Turns at writing to a file, in the order they were asked for.

use futures_util::poll;
use fyrqo::Result;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError, Weak};
use std::task::Poll;
use tokio_util::task::AbortOnDropHandle;

/// Lets one in at a time, in the order they came.
pub(crate) type Gate = tokio::sync::Mutex<()>;

/// The turn at `file`: one for everybody in this process who asks for it now.
pub(crate) fn turn_of(file: &str) -> Arc<Gate> {
    static TURNS: LazyLock<Mutex<HashMap<String, Weak<Gate>>>> = LazyLock::new(Mutex::default);
    let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(turn) = turns.get(file).and_then(Weak::upgrade) {
        return turn;
    }
    turns.retain(|_, turn| turn.strong_count() > 0);
    let turn = Arc::<Gate>::default();
    turns.insert(file.to_string(), Arc::downgrade(&turn));
    turn
}

/// Waits for `place`, a turn at a gate, and runs `work` with it, as a task of its own. A gate opens for the next one in
/// line, and a caller that is not polled just then would keep it shut for everybody: a late region of a page is polled
/// only while its visitor reads. The task ends with its caller.
pub(crate) async fn alone<G, T, W>(
    place: impl Future<Output = Result<G>> + Send + 'static,
    work: impl FnOnce(G) -> W + Send + 'static,
) -> Result<T>
where
    G: Send + 'static,
    T: Send + 'static,
    W: Future<Output = Result<T>> + Send,
{
    let mut place = Box::pin(place);
    // The caller gets in line itself: tasks can start in another order than they were made.
    let asked = poll!(place.as_mut());
    let task = async move {
        let turn = match asked {
            Poll::Ready(turn) => turn,
            Poll::Pending => place.await,
        };
        work(turn?).await
    };
    AbortOnDropHandle::new(tokio::spawn(task)).await.map_err(|e| fyrqo::other(e.to_string()))?
}
