---
title: Privacy
description: Network traffic, telemetry, browser storage and consent controls in a Fyrqo app.
section: Deploy
order: 10
---

# Privacy

Fyrqo collects no usage telemetry. The build and the deployed runtime send no reports or update checks
to Fyrqo. The framework needs no remote script or font service.

## Network and server data

Dependency installation, Cargo builds and deployment can contact registries and hosts.
[Air-gapped installs](/docs/air-gapped) lists these connections. App loaders run during prerendering
and may contact other services. Review app code, plugins and hosting separately.

Your server and hosting provider can log request details. Enabling
[OpenTelemetry](/docs/deployment#tracing-opentelemetry) sends traces and metrics to the collector you
configure. Include those destinations, retention periods and access controls in your own data inventory.

## Browser storage

Store persistence is opt-in. A persisted store is enabled by default once configured. To wait for a
choice, pass a reactive `enabled` function that returns false initially. While disabled the store runs
in memory without reading or writing its saved copy. See [Persistence](/docs/persistence) for how to
handle changes to that choice and choose which fields to save.

Reader preferences reflect the keys declared by the app. Check the configured preference cookie and
local storage key, plus any session cookies and locale settings. Before-paint scripts run only when
registered and are application code with browser privileges. Review the keys they read and gate any
optional storage there too. A store's consent setting does not control independent scripts.
