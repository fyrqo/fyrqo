//! What ends the server: a stop of its caller, or a signal of the system.

use crate::options::ServeOptions;
use fyrqo::defaults as d;
use fyrqo::spec::Toggle;
use std::time::Duration;
use tokio::task::JoinSet;

/// The names of the signals that end the server.
pub(crate) fn named(options: &ServeOptions) -> Vec<String> {
    match &options.shutdown.signals {
        Some(Toggle::Off) => Vec::new(),
        Some(Toggle::On(list)) => list.clone(),
        None => d::SHUTDOWN_SIGNALS.iter().map(|s| (*s).to_string()).collect(),
    }
}

/// Waits for a stop or one of `signals`. A signal that comes again changes nothing: a service manager sends it to every
/// process of a group, and tokio's handlers stay. Only a second Ctrl+C at a terminal ends the process at once, for as
/// long as the caller keeps what this returns.
pub(crate) async fn stop_or_signal(stop: &mut tokio::sync::watch::Receiver<bool>, signals: &[String]) -> JoinSet<()> {
    let pressed = tokio::select! {
        _ = stop.changed() => None,
        pressed = wait_signal(signals) => pressed,
    };
    let mut interrupts = JoinSet::new();
    if signals.iter().any(|s| s == "SIGINT") {
        interrupts.spawn(end_on_interrupt(pressed));
    }
    interrupts
}

/// Ends the process on a Ctrl+C that comes after the first one, `pressed`. Sooner than `SHUTDOWN_AGAIN` it is the same
/// key press: a process gets it from the terminal and from the command that started it.
async fn end_on_interrupt(mut pressed: Option<std::time::Instant>) {
    use std::io::IsTerminal;
    while tokio::signal::ctrl_c().await.is_ok() {
        let again = pressed.get_or_insert_with(std::time::Instant::now).elapsed();
        let at_terminal = std::io::stdin().is_terminal() || std::io::stdout().is_terminal();
        if again > Duration::from_millis(d::SHUTDOWN_AGAIN) && (at_terminal || std::io::stderr().is_terminal()) {
            std::process::exit(130);
        }
    }
}

/// Waits for one of `signals`. When it was Ctrl+C: since when.
async fn wait_signal(signals: &[String]) -> Option<std::time::Instant> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut streams = Vec::new();
        for s in signals {
            let kind = match s.as_str() {
                "SIGTERM" => SignalKind::terminate(),
                "SIGINT" => SignalKind::interrupt(),
                "SIGHUP" => SignalKind::hangup(),
                "SIGQUIT" => SignalKind::quit(),
                _ => continue,
            };
            if let Ok(st) = signal(kind) {
                streams.push((st, kind == SignalKind::interrupt()));
            }
        }
        if !streams.is_empty() {
            let waits = streams.iter_mut().map(|(st, interrupt)| {
                Box::pin(async move {
                    st.recv().await;
                    *interrupt
                })
            });
            let (interrupt, ..) = futures_util::future::select_all(waits).await;
            return interrupt.then(std::time::Instant::now);
        }
    }
    #[cfg(not(unix))]
    if !signals.is_empty() && tokio::signal::ctrl_c().await.is_ok() {
        return Some(std::time::Instant::now());
    }
    futures_util::future::pending().await
}
