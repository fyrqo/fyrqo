//! `server.metrics` (RFC 0018): request counts, a duration histogram and in-flight requests, in the Prometheus text
//! format. Labels are bounded (a fixed set of methods, the app's route patterns, the status code). `fyrqo/serve`
//! writes the same text.

use std::collections::BTreeMap;
use std::sync::Mutex;

const METHODS: [&str; 7] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

#[derive(Clone, Default)]
struct State {
    /// `method status route` → requests (the route last: a pattern may hold a space).
    counts: BTreeMap<String, u64>,
    hist: Vec<u64>,
    sum: f64,
    total: u64,
    /// ISR answers by `x-fyrqo-cache` state: HIT, STALE, MISS.
    isr: [u64; ISR_STATES.len()],
}

use fyrqo::defaults::ISR_STATES;

/// What the server has counted so far, for the OTLP exporter.
pub struct Snapshot {
    pub buckets: Vec<f64>,
    /// Requests at or under each bucket (cumulative, as Prometheus counts them).
    pub cumulative: Vec<u64>,
    pub sum: f64,
    pub total: u64,
    /// `(method, route, status, count)`; the route is `""` when none matched.
    pub requests: Vec<(String, String, u16, u64)>,
    /// `(state, count)`.
    pub isr: Vec<(&'static str, u64)>,
}

/// What a server of ours in front has counted, by the names of `Counts` in `serve/counts.ts`.
pub(crate) type Counts = BTreeMap<String, f64>;

/// The requests that are answered now.
const IN_FLIGHT: &str = "in flight";

/// Adds `text`, the counts of one that ran before or runs now, to `all`. Only the last one can have requests now.
#[cfg_attr(not(all(unix, feature = "beside")), allow(dead_code))]
pub(crate) fn add_counts(all: &mut Counts, text: &[u8]) {
    let Ok(counts) = serde_json::from_slice::<Counts>(text) else { return };
    all.insert(IN_FLIGHT.to_string(), 0.0);
    for (name, n) in counts {
        *all.entry(name).or_default() += n;
    }
}

#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a count: whole and not negative")]
fn whole(n: f64) -> u64 {
    n as u64
}

/// The requests that a server in `front` answers now.
pub(crate) fn running(front: &Counts) -> usize {
    front.get(IN_FLIGHT).copied().map_or(0, |n| usize::try_from(whole(n)).unwrap_or(usize::MAX))
}

impl State {
    /// With what a server in front has counted.
    fn and(mut self, front: &Counts) -> State {
        for (name, n) in front {
            if let Some(key) = name.strip_prefix("answered ") {
                *self.counts.entry(key.to_string()).or_default() += whole(*n);
            } else if let Some(bucket) = name.strip_prefix("bucket ") {
                if let Some(count) = bucket.parse().ok().and_then(|i: usize| self.hist.get_mut(i)) {
                    *count += whole(*n);
                }
            } else if name == "seconds" {
                self.sum += n;
            } else if name == "total" {
                self.total += whole(*n);
            }
        }
        self
    }
}

/// What the server counts, and the text a scraper reads.
pub struct Metrics {
    buckets: Vec<f64>,
    state: Mutex<State>,
}

impl Default for Metrics {
    fn default() -> Self {
        Metrics::new(fyrqo::defaults::METRICS_BUCKETS.to_vec())
    }
}

/// A counts key's method, status and route.
fn parts(key: &str) -> (&str, &str, &str) {
    let (method, rest) = key.split_once(' ').unwrap_or((key, ""));
    let (status, route) = rest.split_once(' ').unwrap_or((rest, ""));
    (method, status, route)
}

/// A label value in the text format: backslashes, quotes and line breaks escaped.
fn label(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n")
}

/// A number as JavaScript writes it (`0.005`, `1`, `2.5`).
fn js(n: f64) -> String {
    fyrqo::js::number_to_string(n)
}

impl Metrics {
    pub fn new(buckets: Vec<f64>) -> Metrics {
        let state = State { hist: vec![0; buckets.len()], ..State::default() };
        Metrics { buckets, state: Mutex::new(state) }
    }

    /// Counts a finished request; `route` is the matched route's pattern, `""` when none matched.
    pub fn observe(&self, method: &str, route: &str, status: u16, seconds: f64, cache: Option<&str>) {
        let method = if METHODS.contains(&method) { method } else { "OTHER" };
        let mut s = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(i) = cache.and_then(|c| ISR_STATES.iter().position(|s| *s == c)) {
            s.isr[i] += 1;
        }
        *s.counts.entry(format!("{method} {status} {route}")).or_default() += 1;
        for (i, le) in self.buckets.iter().enumerate() {
            if seconds <= *le {
                s.hist[i] += 1;
            }
        }
        s.sum += seconds;
        s.total += 1;
    }

    /// The counts as they are now, with those of a server in `front`.
    pub(crate) fn snapshot(&self, front: &Counts) -> Snapshot {
        let s = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone().and(front);
        Snapshot {
            buckets: self.buckets.clone(),
            cumulative: s.hist.clone(),
            sum: s.sum,
            total: s.total,
            requests: s
                .counts
                .iter()
                .map(|(k, n)| {
                    let (m, st, route) = parts(k);
                    (m.to_string(), route.to_string(), st.parse().unwrap_or(0), *n)
                })
                .collect(),
            isr: ISR_STATES.iter().zip(s.isr).map(|(st, n)| (*st, n)).collect(),
        }
    }

    /// The Prometheus text exposition (version 0.0.4), with `inflight` requests being answered now. `spans_dropped` is
    /// for a server with telemetry, `jobs` for an app with jobs, `front` what a server in front has counted.
    pub(crate) fn text(
        &self,
        inflight: usize,
        spans_dropped: Option<u64>,
        jobs: Option<&crate::server::JobsSnapshot>,
        front: &Counts,
    ) -> String {
        let s = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone().and(front);
        let inflight = inflight + running(front);
        let mut out = String::from(
            "# HELP fyrqo_requests_total Requests answered, by method, route and status.\n# TYPE fyrqo_requests_total counter\n",
        );
        for (key, n) in &s.counts {
            let (method, status, route) = parts(key);
            out.push_str(&format!(
                "fyrqo_requests_total{{method=\"{method}\",route=\"{}\",status=\"{status}\"}} {n}\n",
                label(route)
            ));
        }
        out.push_str("# HELP fyrqo_request_duration_seconds Time to answer a request.\n# TYPE fyrqo_request_duration_seconds histogram\n");
        for (i, le) in self.buckets.iter().enumerate() {
            out.push_str(&format!("fyrqo_request_duration_seconds_bucket{{le=\"{}\"}} {}\n", js(*le), s.hist[i]));
        }
        out.push_str(&format!("fyrqo_request_duration_seconds_bucket{{le=\"+Inf\"}} {}\n", s.total));
        out.push_str(&format!("fyrqo_request_duration_seconds_sum {}\n", js((s.sum * 1e6).round() / 1e6)));
        out.push_str(&format!("fyrqo_request_duration_seconds_count {}\n", s.total));
        out.push_str(
            "# HELP fyrqo_requests_in_flight Requests being answered now.\n# TYPE fyrqo_requests_in_flight gauge\n",
        );
        out.push_str(&format!("fyrqo_requests_in_flight {inflight}\n"));
        out.push_str("# HELP fyrqo_isr_total Pages with `revalidate` answered, by cache state.\n# TYPE fyrqo_isr_total counter\n");
        for (i, state) in ISR_STATES.iter().enumerate() {
            out.push_str(&format!("fyrqo_isr_total{{state=\"{state}\"}} {}\n", s.isr[i]));
        }
        out.push_str("# HELP fyrqo_log_lines_lost_total Log lines the process could not write.\n# TYPE fyrqo_log_lines_lost_total counter\n");
        out.push_str(&format!("fyrqo_log_lines_lost_total {}\n", fyrqo::log::lost()));
        if let Some(n) = spans_dropped {
            out.push_str("# HELP fyrqo_telemetry_spans_dropped_total Spans that never reached the collector.\n# TYPE fyrqo_telemetry_spans_dropped_total counter\n");
            out.push_str(&format!("fyrqo_telemetry_spans_dropped_total {n}\n"));
        }
        if let Some(jobs) = jobs {
            jobs.text(&mut out, label, js);
        }
        out
    }
}
