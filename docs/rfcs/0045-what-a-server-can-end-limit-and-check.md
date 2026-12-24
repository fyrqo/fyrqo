# RFC 0045: What a server can end, limit and check

- Start date: 2026-12-24
- Status: implemented (part of the plan that the founder approved on 2026-12-22)

## Summary

Nine small additions for apps with accounts, live connections and more than one server. Each works on the
TypeScript servers and on the Rust server, and none changes an app that does not use it.

## Motivation

An app can end the session a request came with, and no other. It can refuse a visitor who opens a channel, and
cannot end the connection after a ban. A hook that compares paths has to know every language of the app. A link
with `utm_source` in it is a new copy of a cached page. Each of these is generic, and hard to build outside the
framework, because the framework holds the session, the connection, the route and the cache key.

## Design

### 1. The path of a request: `ctx.path`

A string: the path by which routes and their rules are chosen. It has the source language's names, no language
prefix, no trailing slash and no needless escapes. `/es/precios/`, `/%70ricing` and `/pricing` give `/pricing`.
Hooks, guards, loaders, actions, endpoints and a channel's `before` have it. `ctx.url` stays
the address that was asked for, with its language and its names.

### 2. All sessions of a person

```ts
await ctx.session.regenerate({ owner: user.id })     // at the sign-in: whose session it is
ctx.session.destroy({ everywhere: true })            // sign out on all devices
await ctx.session.regenerate({ others: 'end' })      // after a new password: this one stays
await endSessions(ctx, user.id)                      // an admin, a webhook, a job
```

- `owner` is any text up to 256 bytes of UTF-8. A later `regenerate()` keeps it, `destroy()` drops it.
- The session carries the owner and the owner's current mark. `fyrqo:session-owner:<owner>` in `ctx.kv` holds that
  mark. To end the sessions is to write a new mark. A session with another one is as if there were none.
- Only a session with an owner costs a read of `ctx.kv` per request, together with the read of its data if the data
  is in a store.
- The mark is kept as long as a session can live (`maxAge`), and an hour more: the clocks of two servers can differ. No
  mark means that nothing was ended since.
- A store that fails fails the request, as `SessionStore` does. An ended session is never taken for a live one.
- A session with an owner is written (changed, or prolonged) only after a second look at the mark: a request that began
  before the sessions ended does not bring its own back. For the same reason `regenerate()` with `others` or
  `owner` fails for a session that has ended meanwhile.
- `destroy({ everywhere: true })` writes the mark before the answer goes out. If that fails, the request fails.
- `others` and `everywhere` for a session without an owner are an error: nobody knows which the others are.
- With sessions in cookies and `data.kv` in memory, a restart would bring ended sessions back, and other workers
  would not know that they ended. `regenerate({ owner })` then throws outside development and says what to set. So do the
  other calls, and all of them with an app's own `SessionStore` too: its sessions outlive that memory as cookies do.
  SQLite without a file is memory. A session that has an owner from before is none on such a server.
- On Workers KV another place sees the new mark within a minute, not at once.

### 3. Channels from anywhere on the server

```ts
ctx.channels.orders.to(`user:${id}`).emit('status', { state: 'shipped' })
ctx.channels.orders.broadcast('notice', { text: 'Back in five minutes' })
ctx.channels.orders.to(`user:${id}`).close(error(401, 'Signed out'))
```

- Loaders, actions, endpoints, hooks and jobs have `ctx.channels`, typed by the contracts of `src/channels`.
- It goes the way `conn.to(room)` goes: this process, the broker of `drivers.pubsub`, the room's Durable Object.
  Where channels do not run, a call throws and names the reason.
- `conn.close(problem)` and `conn.to(room).close(problem)` do the same in a handler.
- The client treats it as a refusal: `state` is `closed`, `onError` has the problem, calls reject with it, and it
  asks again after the next client navigation. The frame is `{"t":"error","problem":{…},"end":true}`, then the
  transport ends. `leave` runs as always.
- An older client does not know `end`: it reports the problem and reconnects with backoff. So `before` or `join` has to
  refuse whoever was closed, which the guide says.
- On Cloudflare Workers `to(room)` reaches the connections opened with that `room`, as `conn.to(room)` does across
  objects, and `to('conn:<id>')` throws: no object is known to have it. A serverless host reaches the servers with
  connections through the broker, and throws without one.
- `peer()` calls run between the browsers. Closing the signalling channel ends no call that is open.

### 4. Limits of a channel

```ts
export const rateLimit = { limit: 30, window: 10 }   // messages of one visitor
export const connections = { limit: 5 }              // open at once, of one visitor
```

- `key` is `ip` (default), `session` or `global`, as for routes. Without the exports nothing is limited.
- Counts are kept in the process that holds the connection, so a message costs no store.
- A message past the limit does not reach the handler. A call rejects with 429, an event gives `onError` a 429, both
  with `retryAfter`. A connection past the limit is refused with 429 and `Retry-After`, and the client tries again.
- Both are literals in whole numbers, and `connections` allows at least one. Another value stops the start of the
  server, as a wrong `rateLimit` of a route does. A function of such a name stays a handler.
- `connections` is checked after the `before` hooks and before `join`. Each process counts for itself, and on Cloudflare
  Workers each room's Durable Object. Messages count as the visitor's who opened the connection, whoever posts them.
- A connection that broke without a goodbye counts until the server notices, by the heartbeat. The client's own pings
  are not counted, and neither is what a Tauri app asks its own process.

### 5. Limits of a server

- `server.limits.requests`: requests that run at once in a worker. Past it they wait in `server.queue`, and past that
  get the 503 with `Retry-After` that a busy server gives. `0`, the default, is no limit. The CPU limit
  (`server.reserve`) holds beside it, and health checks are answered at once. A request holds its place until its
  answer begins, as for the CPU limit: a slow reader, an event stream or a WebSocket holds none, an upload that the app
  waits for does. The threads of the Rust server share one limit. At a stop, who still waits at the end of the grace gets
  the 503.
- `server.limits.connections`: connections that are open at once in a worker, on Node and the Rust server. When one
  more comes, the longest idle one is closed. When none is idle, the new one gets a 503 and is closed. A connection is
  idle while no request of it is at work, and an answer is at work until its last byte is out. A new one has a second for
  its first request before it counts as idle: many who come at once would close each other's connections, and nobody
  would hear the 503. The 503 answers the first request of the new connection, because over TLS nothing can be said before
  that, and a health check among them must have its answer. So up to 64 connections more are open for that short time.
  HTTP/3 connections count too, those to the admin port do not. Bun and Deno do not tell of their connections: there the server says so at its start.
- With that limit in place, the default of `keepAliveTimeout` goes from 5 to 75 seconds. Proxies keep connections
  for 60 seconds, and one that the server closes first can cost a visitor a 502.

### 6. Cached pages count the query you name

`revalidate: { after: 300, query: ['page', 'sort'] }`: only these parameters make a copy of their own. The render for
the cache sees a `ctx.url` and a `ctx.search` with these alone, so nothing else a visitor sent can end up in a copy
for everybody. Without `query` each address has its own copy, as today.

- The copy has the parameters in the order of the list. A repeated one keeps its values in their order. `query: []`
  makes one copy.
- `revalidatePath()` with a query clears the copy which that address gets.
- Where the `search` schema refuses the named parameters alone, no copy is made and each visitor gets a render.
- Netlify gets the list with each answer (`Netlify-Vary`). It reads names without their escapes undone and can't say in
  the header what a repeated parameter means, so it is told to keep no copy of such an address.
- Vercel takes a list only for the pages of `isr.pages`, so these get it. Its cache for other answers keys on the whole
  address: right, with more copies.

### 7. Checks and numbers

- `export const ready = async (ctx) => { await ctx.db.query('select 1') }` in `src/hooks.ts` is asked by the
  readiness check. When it throws or takes longer than `server.health.timeout`, the answer is 503 with
  `{"status":"check failed"}`, and the log says why, once per change. One check runs at a time for all who ask. It
  gets what `onStart` gets. The timeout is 3 seconds unless set. A TypeScript server can't end a check that never
  settles: after ten timeouts it counts as lost, so that one lost statement does not keep an instance away for good.
- The metrics get the jobs: `fyrqo_jobs_waiting` and `fyrqo_jobs_dead` (gauges), `fyrqo_job_runs_total` with `job`
  and `result` (`done`, `retry`, `failed`), `fyrqo_job_duration_seconds` and
  `fyrqo_job_last_success_timestamp_seconds` with `job`. The names of the build are the only ones. Waiting is what is
  due and has not ended, a job that runs included: that is what the queue's index knows without reading the jobs. A
  worker counts its own runs, and a shared queue is counted by the worker that is asked. A queue counts with an
  optional method, `counts`. The telemetry sends the same numbers, as a worker with `--jobs only` can't be scraped.

### 8. Rust endpoints with the request

- The leading `ctx: &fyrqo::Ctx` of a `#[fyrqo::api]` function is the request's: headers, cookies, session, `locals`
  from hooks, path and parameters.
- `Result<T, fyrqo::Error>`: `Err(fyrqo::error(404, "No such item"))` and `Err(fyrqo::redirect("/login", 303))` are
  the answer. Any other error stays a 500 whose text is for the log.
- `#[fyrqo::api(POST, "/items", status = 201)]` sets the status of a success, in OpenAPI and in the client's types.
  It is 200 to 204, the ones those types know as a success with JSON or with nothing.
- Behind the TypeScript server the crate is an addon or a Wasm module, so the request is copied to it as JSON, and what
  the function did to it (headers, cookies, the session, `locals`, audit events, dropped cached pages) comes back in its
  order and is done to the real one, also when the function failed. What has no copy is an error that says so, never an empty value: a value of `locals`
  that JSON has no form for, the app's stores and jobs, the raw body, and the id a session gets by `regenerate`.
- A function that takes no `ctx` and whose error is only a text is called as before.

### 9. Fetching an address that a visitor typed: `fetchPublic`

`fetchPublic(url, init)` from `fyrqo/server` is the server's `fetch` for public addresses only. It takes `http:` and
`https:`, looks the name up once, refuses it when any of its addresses is private, loopback, link-local, shared or
reserved, and connects to the address it checked. Each redirect is checked the same way. It is a function of its own,
because a platform's `fetch` ignores an option that it does not know. On Workers the host has no private network, and
the check of the address alone applies.

- "Reserved" is every range of IANA's special-purpose registries (RFC 6890), also the few that are reachable everywhere,
  such as AS112 and 6to4: no page or API is there. IPv6 is public within 2000::/3 only. An IPv4 address written as IPv6
  is refused, but for `64:ff9b::/96`, by which a network without IPv4 reaches the rest: there the IPv4 address in it is
  checked. One list, in `config/defaults/addresses.ts`, serves both servers.
- No runtime's `fetch` connects to a chosen address, and each can use a proxy of the environment, which looks the name
  up itself. So Bun, Node and Deno send with `node:http` to the address as a number, without a proxy, and the Rust server
  checks inside the resolver of a client of its own, which shares no connection with `fetch`.
- It takes the options of the standard that say what is sent (`method`, `headers`, `body`, `redirect`, `signal`,
  `integrity`). Any other option, such as `proxy` or `dispatcher`, is a `TypeError`, and so is a `Request`: they say where
  a platform connects. A `Host` header of the call is dropped.
- A host that can do neither, such as Vercel's Edge runtime or a Deno before 2.9, refuses every call.

### 10. A plugin that refuses requests, on the Rust server

A plugin without a Rust half does nothing on the Rust server. Until now the build warned, also when the plugin has a
`before` that can refuse requests. Such a build stops, as it does for a half that lacks `before`. `rust: false` in the
plugin says that the app is safe without it: the build goes on and warns. For somebody else's plugin the app writes
`{ ...plugin, rust: false }` in `plugins`.

### 11. Texts on the Rust server that share their memory

`fyrqo::Value::String` and `Value::Html` hold a `fyrqo::js::Str` in place of an `Arc<str>`. It reads as a `str`, and is
as small. What `slice` and `trim` cut from a text shares the memory of that text, unless the part is short or under half
of it. A function that calls itself with `text.slice(1)` held a copy for each call, so a request of 40 KB could take
hundreds of megabytes. `Value::str(…)` and `value.as_str()` stay as they are.

## Cost

Client code grows by one condition for `end`. The server reads one more key for sessions with an owner. The other
parts are code of the apps that use them: sessions, channels and jobs are linked in only where an app has them.

## Alternatives

- **A list of sessions per person** needs a write for each request of each device to be right. A mark needs one read.
- **Ending connections with the session** by itself: on Durable Objects nothing knows in which rooms a session is.
- **An option of `fetch`** for public addresses would be ignored where the platform's own function runs.

## Adoption

Nothing to do. Apps with their own counters or marks can keep them. An app that is built for Rust and lists a plugin
with a `before` and no Rust half writes the half, or `rust: false`.
