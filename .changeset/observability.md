---
'fyrqo': minor
---

Where a request spends its time (RFC 0029), on both runtimes. Responses carry a W3C `Server-Timing` header with
their phases (`hooks`, `guard`, `load;desc="<route>"`, `render`, `handler`, `total`): in `fyrqo dev` always, in
production with `server.profile` on and only for requests that send the `FYRQO_PROFILE_TOKEN` bearer token. The new
`server.profile.slow` logs each request slower than that many milliseconds as one JSON line with its id, method,
path (query redacted), route, status, total and phases. Metrics, spans and access logs now name the route that
answered: `fyrqo_requests_total{method,route,status}` (`route=""` when none matched), `http.route` on spans and on
the OTLP request metric, spans named `GET /blog/[slug]`, and `route` in access logs. Scrapers that match
`fyrqo_requests_total` by its full label set must add `route`. See
[Deployment](https://www.fyrqo.com/docs/deployment#server-timing-and-slow-requests).
