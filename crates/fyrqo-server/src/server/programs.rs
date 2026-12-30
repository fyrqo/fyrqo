//! How many processes there are of the programs beside the server (RFC 0046).

use super::{Fetch, ServeOptions, setting};
use crate::beside::{Beside, Turns};
use fyrqo::defaults as d;
use std::sync::Arc;
use std::time::Duration;

/// What runs beside the server: the JavaScript of the app, and the program with its functions of another language. Both
/// the server and each process of the JavaScript have processes of that program, so they share its limit: where the app
/// does not say one, the processors that the server does not leave free. Where it does not say how many processes run the
/// JavaScript, there is one, and more while these are busy: a processor for each that the server uses.
pub(super) fn beside_of(app: &dyn Fetch, options: &ServeOptions) -> (Option<Arc<Beside>>, Option<Arc<Turns>>) {
    let most = crate::capacity::unreserved(options.reserve);
    let program = app.program();
    let processes = app.beside_processes().unwrap_or(1).max(1);
    // Further ones would go past a limit that the app sets for the program which both call.
    let limited = program.as_ref().is_some_and(|program| program.shared && program.processes.is_some());
    let grows = app.beside_processes().is_none() && !limited;
    // An app may make its server before the runtime that it runs on.
    let threads = tokio::runtime::Handle::try_current().map_or(most, |runtime| runtime.metrics().num_workers());
    let up_to = if grows { most.min(threads).max(1) } else { processes };
    let pools = processes + usize::from(program.is_some());
    let beside = app.beside().map(|file| {
        let pause = Duration::from_millis(options.restart_delay.unwrap_or(d::WORKER_RESTART_DELAY));
        // One that is started later has one process of the program for itself.
        let shares = [format!("{most}/{pools}"), format!("{most}/{most}")];
        // Where one process has the app's state to itself, it stays the only one.
        let apart = if up_to > 1 && grows && options.aside.unwrap_or(d::SERVER_ASIDE) { up_to } else { 0 };
        Beside::new(file, setting(options, d::ENV_BUN), pause, (processes, up_to), apart, shares)
    });
    let turns = program.map(|program| {
        let most = program.processes.unwrap_or(most);
        let others = if program.shared && beside.is_some() { processes } else { 0 };
        Turns::new(program, rest(most, others))
    });
    (beside, turns)
}

/// What the server has of `most` processes when `others` have an equal share each: at least one, as they do.
fn rest(most: usize, others: usize) -> usize {
    most.saturating_sub(others * (most / (others + 1)).max(1)).max(1)
}

#[cfg(test)]
mod tests {
    use super::rest;

    #[test]
    fn the_server_and_the_javascript_together_have_the_limit() {
        for most in 1..40 {
            for others in 0..8 {
                let each = (most / (others + 1)).max(1);
                let own = rest(most, others);
                assert!(own >= 1 && own >= each.min(most));
                // Each has one, also where the limit is lower than that.
                assert_eq!(own + others * each, most.max(others + 1), "{most} with {others}");
            }
        }
    }
}
