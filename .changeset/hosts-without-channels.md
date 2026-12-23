---
"fyrqo": patch
---

Realtime channels on hosts that cannot keep a connection are named by the build, and refused at once.

Changes (Build): `fyrqo build` with the Vercel, Netlify or AWS Lambda adapter warns of an app with `src/channels`. A function there ends with its answer, so messages never arrived, and nothing said so. The [table of hosts](/docs/realtime#where-channels-run) shows where channels run.

Changes (Hosts): on AWS Lambda, opening a channel is answered with a `501` at once. Each connection used to hold the function until its timeout, and the client asked for the next one.

Changes (Pages): `connect()` from `fyrqo/realtime` takes a `501` as a refusal, like most 4xx answers: `onError` hears of it, the state is `closed`, and it does not ask again.
