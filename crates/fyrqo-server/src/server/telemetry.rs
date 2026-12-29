//! `telemetry` as the server runs it: made from the options and the environment, and sent to the collector.

use std::sync::Arc;

use fyrqo::defaults as d;

use super::{Server, setting};
use crate::options::{ServeOptions, feature};

/// `telemetry` as the server runs it.
pub struct Telemetry {
    pub exporter: Arc<crate::otlp::Exporter>,
    pub sample: f64,
    pub interval: std::time::Duration,
    pub stop_timeout: std::time::Duration,
    pub since: u128,
}

/// `telemetry` from the options and the OpenTelemetry environment variables; `Err` when it can't run.
pub fn telemetry_of(options: &ServeOptions) -> Result<Option<Telemetry>, String> {
    if !cfg!(feature = "telemetry") {
        return Ok(None);
    }
    let Some(o) = feature(options.telemetry.as_ref()) else { return Ok(None) };
    let text = |k: &str| o.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let endpoint = setting(options, d::OTEL_ENDPOINT_ENV)
        .or_else(|| text("endpoint"))
        .unwrap_or_else(|| d::OTLP_ENDPOINT.to_string());
    let given = crate::otlp::otel_headers(setting(options, d::OTEL_RESOURCE_ATTRIBUTES_ENV).as_deref());
    let service = setting(options, d::OTEL_SERVICE_NAME_ENV)
        .or_else(|| given.iter().rfind(|(key, name)| key == "service.name" && !name.is_empty()).map(|(_, n)| n.clone()))
        .or_else(|| text("serviceName"))
        .unwrap_or_else(|| d::TELEMETRY_SERVICE_NAME.to_string());
    let mut headers: Vec<(String, String)> = o
        .get("headers")
        .and_then(|v| v.as_object())
        .map(|h| h.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    headers.extend(crate::otlp::otel_headers(setting(options, d::OTEL_HEADERS_ENV).as_deref()));
    let count = |k: &str, default: u64| o.get(k).and_then(serde_json::Value::as_u64).unwrap_or(default);
    Ok(Some(Telemetry {
        exporter: Arc::new(
            crate::otlp::Exporter::new(
                &endpoint,
                service.clone(),
                headers,
                count("batch", d::OTLP_BATCH),
                count("queue", d::OTLP_QUEUE),
            )?
            .named(&service, &given),
        ),
        sample: o.get("sample").and_then(serde_json::Value::as_f64).unwrap_or(d::TELEMETRY_SAMPLE as f64),
        interval: std::time::Duration::from_millis(count("interval", d::OTLP_INTERVAL)),
        stop_timeout: std::time::Duration::from_millis(count("stopTimeout", d::OTLP_STOP_TIMEOUT)),
        since: crate::otlp::now_nanos(),
    }))
}

impl Server {
    /// Sends the queued spans and the metrics to the collector (`telemetry`); nothing without it.
    pub async fn flush_telemetry(&self) {
        if let Some(t) = &self.telemetry {
            t.exporter.flush(self.counts(t).await).await;
        }
    }

    /// The last send, once `onStop` has run: at most `telemetry.stopTimeout`, and no more than is `left` for the stop.
    pub async fn stop_telemetry(&self, left: std::time::Duration) {
        if let Some(t) = &self.telemetry {
            t.exporter.stop(left.min(t.stop_timeout), self.counts(t).await).await;
        }
    }

    async fn counts(&self, t: &Telemetry) -> Option<crate::otlp::Counts> {
        let m = self.metrics.as_ref()?;
        let jobs = self.jobs_snapshot().await;
        let front = self.front_counts().await;
        Some(crate::otlp::Counts {
            requests: m.snapshot(&front),
            inflight: self.inflight() + crate::metrics::running(&front),
            start: t.since,
            jobs,
        })
    }

    /// What a server in front has counted.
    pub(super) async fn front_counts(&self) -> crate::metrics::Counts {
        match &self.front {
            Some(folder) => crate::beside::front::counts(folder).await,
            None => crate::metrics::Counts::default(),
        }
    }

    /// What this server has counted of its jobs, when it counts and has any.
    pub(super) async fn jobs_snapshot(&self) -> Option<super::JobsSnapshot> {
        match &self.job_metrics {
            Some(jobs) => Some(jobs.snapshot(|| Arc::new(self.background())).await),
            None => None,
        }
    }

    /// The jobs may be counted from now on: the app has started.
    pub(crate) fn count_jobs(&self) {
        if let Some(jobs) = &self.job_metrics {
            jobs.start();
        }
    }

    /// How often `flush_telemetry` runs, when `telemetry` is on.
    pub fn telemetry_interval(&self) -> Option<std::time::Duration> {
        self.telemetry.as_ref().map(|t| t.interval)
    }
}
