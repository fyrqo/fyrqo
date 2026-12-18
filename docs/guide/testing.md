---
title: Testing
description: Test components, islands, stores, loaders, actions, jobs and the whole app with fyrqo/test and bun test.
section: Reference
order: 4
---

# Testing

`fyrqo/test` tests an app at every level with `bun test`: a component or island, its server HTML, a store, a
loader or action, a job, and the whole app, in-process or on the Rust server. It's test-only: importing it from the
app's own modules fails the build, so test helpers never ship.

## Set up

Rendering needs a DOM. Install happy-dom and preload `fyrqo/test/dom`, which registers it and compiles `.tsx` the
way the browser build does, so signals are live in tests:

```sh
bun add -d @happy-dom/global-registrator
```

```toml
# bunfig.toml
[test]
preload = ["fyrqo/test/dom"]
```

Tests that don't render (loaders, endpoints, the in-process app) need neither.

## Components and islands

```tsx
import { afterEach, expect, test } from 'bun:test'
import { cleanup, render, user } from 'fyrqo/test'
import { Counter } from '../src/components/Counter.tsx'

afterEach(cleanup)

test('counts', async () => {
  const view = render(<Counter start={2} />)
  await user.click(view.getByRole('button', { name: 'Add one' }))
  expect(view.getByText('Count: 3')).toBeTruthy()
})
```

- `render(ui)` mounts into `document.body` and returns the container, `unmount()` and the queries.
- **Queries:** `getByText`, `getByRole` (explicit roles and the ones implied by the tag, matched by accessible
  name), and their `queryAll…` forms. `within(element)` gives the same queries inside another element.
- **`user`:** `click`, `type`, `clear`, `select`, `keyboard` and `submit`. Each step waits for effects to run
  before it returns.

## Server HTML and hydration

```tsx
import { html, hydrate } from 'fyrqo/test'

const file = new URL('../src/components/Counter.tsx', import.meta.url).pathname
expect(await html(file, 'Counter', { start: 5 })).toContain('5')
const view = await hydrate(file, 'Counter', { start: 5 }) // server HTML, adopted by the browser build
```

`html()` compiles the module as the server build does. `hydrate()` puts that HTML in the page and hydrates it
with the browser build, so a mismatch between the two shows in the test, as it would in a page.

## Loaders, actions and endpoints

```ts
import { createContext } from 'fyrqo/test'
import { loader } from '../src/routes/blog/[slug]/+page.tsx'

const ctx = createContext({ params: { slug: 'hello' }, cookies: { theme: 'dark' } })
expect(await loader(ctx)).toEqual({ title: 'Hello' })
expect(ctx.responseHeaders.get('cache-control')).toBe('max-age=60')
```

- `createContext()` builds a typed request context: `url`, `method`, `headers`, `body` (a plain object is sent
  as JSON), `cookies`, `params`, `route` (`ctx.route.id`, the URL's path by default), `search`, `locals` and `platform`.
- `ctx.kv`, `ctx.db` (SQLite) and `ctx.files` are fresh and in memory unless you pass your own (`db: myDriver`), and `kvs` / `dbs` give the named stores. A driver of your own proves itself with [`fyrqo/test/drivers`](/docs/storage#testing-a-driver).
- What the code sets with `setHeader` is in `ctx.responseHeaders`.
- With the DOM preload, route modules (`+page.tsx`, `+layout.tsx`) are compiled for the server, so their
  `loader` and `action` exports are there to call.

## Stores

```ts
import { testStore } from 'fyrqo/test'
import { cartStore } from '../src/stores/cart.ts'

const cart = testStore(cartStore, { initial: { items: ['tee'] } })
```

- Each call gives a fresh instance. Nothing is shared with other tests, and `useStore(cartStore)` in the code
  under test returns this instance.
- `server` is a server snapshot, as a page would carry it.
- A persisted store reads and writes `storage`, which defaults to fresh memory storage.

## The whole app, in-process

The default `loadApp()` runs the TypeScript handler, including in a project that deploys a Rust
binary. When the app exports Rust functions, it builds their Node-API addon with Cargo in debug
mode and loads it from the temporary test build. Allow time for the first compilation in the
test timeout. Use `loadApp(root, { runtime: 'rust' })` to test the compiled server.

```ts
import { loadApp, testClient } from 'fyrqo/test'

await using built = await loadApp() // closed at the end of the scope
const app = testClient(built, { followRedirects: true })
const res = await app.fetch('/login', { method: 'POST', body: new URLSearchParams({ user: 'ann' }) })
expect(app.cookies.get('session')).toBeDefined()
const me = await app.get('/api/me') // typed like createClient
```

- `loadApp(root)` builds the app (a development build in a temporary folder) and returns its handler. Public
  files are served as a host serves them. `close()` removes the build; `await using` calls it for you.
- For one service, use `await using app = await loadApp(process.cwd(), { service: 'billing' })`.
  Then call `testClient<Services['billing']>(app)` with `Services` imported as a type from `fyrqo/client`.
  In-process requests use the service route without the shared dev server prefix.
- `testClient(handler)` calls it with real routing, hooks, guards, validation and rules, and no port.
- A development build checks each endpoint's answer against its declared `responses`
  ([response validation](/docs/openapi#response-validation)): a handler that returns the wrong shape fails the test
  with a `500` problem naming the operation and the field.
- It keeps cookies like a browser (`cookies: false` turns that off) and follows redirects with
  `followRedirects: true`.
- It also takes any `(request) => Response` or `{ fetch }`, such as a service or a hand-built handler.

### Signed-in visitors

```ts
const admin = app.as({ user: 'ann', role: 'admin' })
expect(await admin.get('/api/admin/stats')).toEqual({ users: 1 })
expect((await app.fetch('/api/admin/stats')).status).toBe(403) // `app` is still signed out
```

`as(values)` gives another client, with a cookie jar of its own that holds a session: the app reads `values`
from `ctx.session`, as if the visitor had just signed in (`ctx.session.authAge()` is `0`). The cookie is sealed
with the app's key, in the format both runtimes open, so guards and rules see a real session.

- With `loadApp`, the cookie name comes from `app.session`, and the key from the environment variable it names
  (`SESSION_SECRET` by default). When that is not set, `loadApp` sets one for the test run.
- With a hand-built handler, pass `{ session: { cookie, secret } }` to `testClient`, or set `SESSION_SECRET`.
- `app.session.store: 'kv'`, or a `SessionStore` of the app's own, keeps sessions out of the cookie, where a test
  can't write them from outside: sign in through the app's own route there, and the cookie jar keeps the session.

### Both runtimes

```ts
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type LoadedApp, loadApp, testClient } from 'fyrqo/test'

for (const runtime of ['ts', 'rust'] as const) {
  describe(runtime, () => {
    let built: LoadedApp
    beforeAll(async () => {
      built = await loadApp(process.cwd(), { runtime, dev: false })
    }, 600_000) // the Rust build runs cargo
    afterAll(() => built.close())

    test('lists posts', async () => {
      expect(await testClient(built).get('/api/posts')).toHaveLength(2)
    })
  })
}
```

`loadApp(root, { runtime: 'rust' })` builds the app for the Rust runtime (`fyrqo build --runtime rust`, cargo
included), starts the binary on a free local port, and returns a handler that sends each request there. The same
`testClient` tests then run against both servers, which is how an app checks that its API answers the same on
each.

- The Rust runtime runs production builds only; pass `dev: false` on `ts` to compare like with like.
- The server's output goes to the test's output. `close()` stops it, and it stops with the test run anyway.
- `startTimeout` is how long the binary may take to listen (default 30 seconds).

## Time and the network

```ts
import { clock, mockFetch } from 'fyrqo/test'

clock.advance('2h') // Date.now() and new Date() move; timers don't
clock.restore()

const api = mockFetch({ 'GET /api/user': { name: 'Ann' }, 'https://api.example.com/*': () => new Response('ok') })
// …
expect(api.calls).toHaveLength(1)
api.restore()
```

- `clock` moves the time of the app under test: in this process, and on the Rust server `loadApp` started.
- A request that no key matches gets a `501` that names it, so a missing mock never turns into a real network
  call.
- Keys are a method and URL, or just a URL; a trailing `*` matches a prefix. A key without an origin matches any
  origin, and a key without a query matches the path whatever the query.
- A path can have parameters, written as in an OpenAPI path or a route id (`{id}`, `[id]`, `[...rest]`). A
  function answer gets them: `'GET /api/users/{id}': (request, { params }) => ({ id: params.id })`.
- Keys that name one of the app's own operations (`'GET /api/users/{id}'`) are typed: the answer must be that
  operation's response. Other keys take any answer.

## Jobs

Nothing runs a [job](/docs/jobs) by itself in a test. What the app sends waits until the test runs it with
`runJobs`, at the time `clock` says:

```ts
import { clock, loadApp, runJobs, testClient } from 'fyrqo/test'

test('a sign-up sends the welcome mail ten minutes later', async () => {
  await using built = await loadApp()
  const app = testClient(built)
  await app.fetch('/api/signup', { method: 'POST', body: JSON.stringify({ email: 'ann@example.com' }) })
  expect(await built.jobs.sent()).toMatchObject([
    { name: 'welcome', payload: { email: 'ann@example.com' } },
  ])
  expect(await runJobs(built)).toEqual([]) // sent with a delay of ten minutes
  try {
    clock.advance('10m')
    expect(await runJobs(built)).toMatchObject([{ name: 'welcome', outcome: 'done' }])
    clock.set('2030-01-01T02:00:30Z') // past the nightly schedule's tick
    expect(await runJobs(built)).toMatchObject([{ name: 'nightly', outcome: 'done' }])
  } finally {
    clock.restore()
  }
})
```

- **`built.jobs.sent()`** lists what the app sent, in order: `id`, `name`, `payload` (as its schema parsed it),
  `runAt` (when it is due), `key` and `requestId`. A send with the `key` of a job that is still waiting queues
  nothing, and is not listed again. `built.jobs.clear()` forgets the list; queued jobs stay queued.
- **`runJobs(built)`** does at once what a server's runner would have done by now. It runs every job that is due:
  a delayed one once the clock has passed its `delay`, a retry once its backoff has passed, and each schedule whose
  tick came since the last call (the latest tick, once, as a runner makes up missed ones). It repeats until nothing
  is due, so a job that sends another runs that one too when it is due.
- It resolves with the runs, in order: `id`, `name`, `attempt`, `outcome` (`done`, `retry` or `failed`) and
  `error`. A run that fails its last attempt becomes a dead letter and reaches `handleError`, as in production.
- `runJobs()` with no argument runs the jobs of every app `loadApp` loaded and that is not closed yet.
- Jobs wait in the app's own queue (`jobs.driver`). The `memory` driver starts empty with each `loadApp`.
- **Both runtimes.** On `loadApp(root, { runtime: 'rust' })` the same test runs against the Rust server:
  `loadApp` builds it with its test hooks (only that build has them; `fyrqo build` never does), and `clock` moves
  the server's time too, so `Date.now()` in the app, delays and schedules follow the test's clock on both.

### In a context

```ts
import { clock, createContext, runJobs } from 'fyrqo/test'
import welcome from '../src/jobs/welcome.ts'
import { POST } from '../src/routes/api/signup/+server.ts'

const ctx = createContext({ body: { email: 'bob@example.com' }, jobs: { welcome } })
await POST(ctx)
expect(await ctx.jobs.sent()).toMatchObject([{ name: 'welcome', payload: { email: 'bob@example.com' } }])
clock.advance('10m')
await runJobs(ctx) // with ctx.kv, ctx.db and ctx.files
clock.restore()
expect(await ctx.kv.get('welcomed:bob@example.com')).toBe(true)
```

- `jobs` takes the app's jobs by name, each module's default export. Sends are checked by their schemas, as the app
  checks them, and queued in memory; `runJobs(ctx)` runs them with the context's stores.
- Without `jobs`, `ctx.jobs` records each send and runs nothing: `ctx.jobs.sent()` still lists them. A `Jobs`
  object of your own is used as it is, and its sends are listed too.
- A job's `run` is a function too: call it with a context and a payload to test it alone.
