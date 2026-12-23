# RFC 0024: Testing kit (`fyrqo/test`)

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-15; accepted when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

One entry point, `fyrqo/test`, for testing an app at every level with full types: a component or island, a
store, a loader or action, an endpoint, a job, and the whole app in-process. It works with `bun test` and any
runner that runs TypeScript. It's never part of a production build.

## Motivation

Fyrqo's own tests do all of this with internal helpers (happy-dom, a hand-built request context, the handler
called directly). Apps have none of it: no documented way to render an island in a test, call a loader with a
fake context, or get a fresh store per test. Enterprise teams need tests to adopt a framework (RFC 0018), and the
generated projects (RFC 0022) ship with a test that needs these helpers.

## Detailed design

```ts
import { createContext, render, testClient, testStore } from 'fyrqo/test'
```

- **`render(<Counter start={2} />)`** mounts a component or island in a DOM (happy-dom, registered by
  `fyrqo/test/dom`).
  - It returns the container and queries by role and text.
  - `user.click`, `user.type` and friends flush effects before they return.
  - `html()` gives the server-rendered string.
  - `hydrate()` renders on the server, then adopts it in the DOM, to test that both agree.
- **`testStore(def, { initial, server })`** gives a fresh instance per call, with no leak between tests. It takes
  an optional server snapshot and a memory storage driver, to test persistence, `source`, `migrate` and history.
- **`createContext({ url, method, params, body, cookies, session, locals, platform })`** builds a typed
  `RequestContext` for calling a `loader`, `action`, hook or guard directly. `ctx.kv`, `ctx.db`, `ctx.files` and
  `ctx.jobs` are memory drivers unless given.
- **`testClient(app | service)`** (from RFC 0019) calls the whole app in-process, with real routing, hooks,
  guards, validation and rules, and no port.
  - It's typed like `createClient`.
  - `as(user)` sets a session.
  - It has cookie-jar and redirect-following options.
- **Jobs:**
  - `ctx.jobs.sent()` lists what a test sent;
  - `runJobs()` runs them now;
  - `clock.advance('1h')` moves time, for delays, schedules, `maxAge`, `staleTime` and rate-limit windows.
- **`mockFetch`** intercepts `fetch` for `resource` and for server code, with typed responses for the app's own
  contracts.
- **Rust runtime:** `testClient({ runtime: 'rust' })` runs the same test against the built Rust server, so an
  app can run its API tests on both runtimes (the parity Fyrqo checks for itself).
- **Server-only by construction:** importing `fyrqo/test` from app source (outside test files) is a build error
  (RFC 0015).

## Cost

None at run time. happy-dom is an optional peer dependency, needed only for `render`.

## Alternatives

- **Recommend Testing Library and leave the rest to apps:** it covers `render` for other frameworks, not islands,
  stores, contexts, jobs or the in-process client.

## Adoption

Additive. The docs get a Testing page with one example per level.

## Implementation plan

1. `createContext`, and `testClient` with RFC 0019.
2. `render`, `user`, `hydrate`, and `testStore`.
3. `clock`, job helpers and `mockFetch`.
4. The Rust option for `testClient`.
5. The Testing docs page. The generated projects' tests use the kit.

## Unresolved questions

None.
