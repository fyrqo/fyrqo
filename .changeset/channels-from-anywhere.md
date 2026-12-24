---
"fyrqo": minor
---

Send to a channel from anywhere on the server, and end connections. Loaders, actions, endpoints, hooks and jobs have `ctx.channels`, typed by the contracts of `src/channels`: `ctx.channels.orders.to('user:1').emit('status', { state: 'shipped' })` and `ctx.channels.orders.broadcast(…)`. `ctx.channels.orders.to(room).close(error(401, 'Signed out'))`, and in a handler `conn.close(…)` and `conn.to(room).close(…)`, end connections with a reason: `onError` gets it, `state` is `closed`, and the client does not reconnect by itself. Messages and closes reach other instances through `drivers.pubsub` and Durable Objects, as `conn.to(room)` does, and TypeScript and Rust servers do the same. In Rust: `ctx.channel("orders")?.to(&room)?.emit(&event, &data)`.
