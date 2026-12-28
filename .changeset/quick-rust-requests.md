---
'fyrqo': minor
---

The Rust server answers more requests per second. Measured with 128 connections on four threads: a short JSON answer about 15% more, a checked JSON body about 30%, a page about 30%, a JSON 404 about 40%, and a small file of the `static` folder more than three times as many, each with a lower 99th percentile. A request finds its route with one search and goes straight to it, a JSON body is read and checked without copies, and a page writes only what is its own. Small files that are asked for again are kept in memory (up to 32 MiB); a changed file is served at once as before, as each request still asks the disk which version is there. A server with `compression`, `metrics`, `logs`, `telemetry`, `requestId`, `profile` or `trustProxy`, and an app with a `handle` hook, sessions, languages, or `api.version`, takes the general way and gains less.

<!-- docs: none, nothing to write or to configure differently -->
