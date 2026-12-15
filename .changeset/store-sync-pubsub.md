---
'fyrqo': minor
---

`app` stores and realtime rooms across server instances, through a broker the app brings (RFC 0016). `sync: true` on
an `app` store publishes each change through `drivers.pubsub` in `src/hooks.ts` and applies the other instances'
changes: per field, the later change wins on every instance (a time later than every change seen, then the instance's
id), an instance ignores its own messages, and only the same `persist.version` is taken. Without a broker it warns
once and stays per instance. `to(room)`, `broadcast` and `to('conn:<id>')` of a channel reach its connections on every
instance through the same broker. `PubSub` is the interface (text messages by topic), `memoryPubSub()` from
`fyrqo/server` the in-process one, and `pubsubConformance` from `fyrqo/test/drivers` checks an adapter of yours; no
broker client ships. The Rust runtime has the same (`fyrqo::pubsub`, `App::builder().pubsub(…)`), with the same
bytes, so TS and Rust instances can share a broker.
