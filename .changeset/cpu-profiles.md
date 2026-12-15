---
'fyrqo': minor
---

CPU profiles in `server.profile` (RFC 0029): `GET /_fyrqo/profile?cpu=<seconds>` (5 by default, at most 60) samples
the server and downloads the profile. Bun and Node answer a `.cpuprofile` (Chrome DevTools' format) from their
inspector, Deno where its `node:inspector` has a session, and `fyrqo dev` too. On Rust, `profile: { cpu: true }`
builds the binary with pprof's sampling profiler (the new `cpu-profile` feature of `fyrqo-server`) and the endpoint
answers a gzipped pprof profile. Outside `dev` only with `FYRQO_PROFILE_TOKEN`; one profile at a time (409). See
[Deployment](https://www.fyrqo.com/docs/deployment#cpu-profiles).
