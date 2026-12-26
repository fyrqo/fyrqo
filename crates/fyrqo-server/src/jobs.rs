//! Jobs in the native server (RFC 0023): the runner starts once `init` has run, unless this server is HTTP only
//! (`--jobs off`), and stops when the server drains (running jobs get nearly all of the shutdown timeout, then go back
//! to the queue). `--jobs only` runs the jobs and schedules with no HTTP. The same as `@fyrqo/serve`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use fyrqo::defaults as d;
use fyrqo::jobs::Runner;

use crate::args::Args;
use crate::options::ServeOptions;
use crate::server::{Server, ServerPlatform};
use crate::spec::JobsMode;

/// Where jobs run: `--jobs`, then `FYRQO_JOBS`, then `server.jobs`, then `on`. A variable that is no mode is said,
/// and skipped.
pub fn mode(args: &Args, options: &ServeOptions) -> JobsMode {
    if let Some(m) = args.jobs {
        return m;
    }
    if let Ok(raw) = std::env::var(d::ENV_JOBS)
        && !raw.is_empty()
    {
        match parse(&raw) {
            Some(m) => return m,
            None => eprintln!("[fyrqo] {}=\"{raw}\" is not on, off or only: ignored", d::ENV_JOBS),
        }
    }
    options.jobs.unwrap_or(JobsMode::On)
}

/// `on`, `off` or `only`.
pub fn parse(text: &str) -> Option<JobsMode> {
    match text {
        "on" => Some(JobsMode::On),
        "off" => Some(JobsMode::Off),
        "only" => Some(JobsMode::Only),
        _ => None,
    }
}

/// The runner of this server, once started.
#[derive(Default)]
pub struct Jobs {
    running: Mutex<Option<(Runner, tokio::task::JoinHandle<()>)>>,
}

impl Jobs {
    /// Starts the app's runner (after `init`), or with `--jobs off` makes this server one that only queues.
    pub fn start(&self, server: &Server, mode: JobsMode) {
        let Some(jobs) = server.app_jobs() else {
            if mode == JobsMode::Only {
                eprintln!("[fyrqo] --jobs only: this app has no jobs (src/jobs), so there is nothing to run");
            }
            return;
        };
        if server.draining() {
            return;
        }
        // Under `fyrqo/test`, no runner: what is sent waits for the test's `runJobs()` (`Server::new` set that up).
        #[cfg(feature = "test")]
        if server.test_key().is_some() {
            return;
        }
        server.count_jobs();
        if mode == JobsMode::Off {
            jobs.queue_only();
            if jobs.driver == "memory" {
                eprintln!(
                    "[fyrqo] --jobs off with jobs.driver 'memory': what this server queues stays in its memory and never runs (jobs.driver 'database' lets another process run it)"
                );
            }
            return;
        }
        let poll = jobs.poll();
        let (runner, run) = fyrqo::jobs::runner(jobs, server.platform(), poll);
        let handle = tokio::spawn(run);
        if let Ok(mut slot) = self.running.lock() {
            *slot = Some((runner, handle));
        }
    }

    /// Stops the runner: running jobs get `grace`, then go back to the queue.
    pub async fn stop(&self, grace: Duration) {
        let Some((runner, handle)) = self.running.lock().ok().and_then(|mut s| s.take()) else { return };
        runner.stop(u64::try_from(grace.as_millis()).unwrap_or(u64::MAX));
        let _ = handle.await;
    }
}

impl Server {
    /// The app's jobs, if it has any.
    pub fn app_jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        self.app.jobs()
    }
    /// The platform of work that is no request (the jobs' runs): the server's `env`, its background tasks.
    pub fn platform(&self) -> Arc<dyn fyrqo::Platform> {
        // The same platform as other work outside a request, so a job's `fetch` keeps `server.fetch`'s limits.
        let platform = ServerPlatform::background(self.env.clone(), self.tasks.clone(), self.outbound.clone());
        Arc::new(ServerPlatform { beside: self.beside.clone(), program: self.program.clone(), ..platform })
    }
}
