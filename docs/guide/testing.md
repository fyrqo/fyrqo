---
title: Testing
description: Test components, islands, stores, loaders, actions and the whole app with fyrqo/test and bun test.
section: Reference
order: 4
---

# Testing

`fyrqo/test` tests an app at every level with `bun test`: a component or island, its server HTML, a store, a
loader or action, and the whole app in-process. It's server-side and test-only: importing it from code the
browser build reaches fails the build.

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
  as JSON), `cookies`, `params`, `search`, `locals` and `platform`.
- `ctx.kv`, `ctx.db` (SQLite) and `ctx.files` are fresh and in memory unless you pass your own.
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

```ts
import { loadApp, testClient } from 'fyrqo/test'

const app = testClient(await loadApp(), { followRedirects: true })
const res = await app.fetch('/login', { method: 'POST', body: new URLSearchParams({ user: 'ann' }) })
expect(app.cookies.get('session')).toBeDefined()
const me = await app.GET('/api/me') // typed like createClient
```

- `loadApp(root)` builds the app (a development build in a temporary folder) and returns its handler.
- `testClient(handler)` calls it with real routing, hooks, validation and rules, and no port.
- It keeps cookies like a browser (`cookies: false` turns that off) and follows redirects with
  `followRedirects: true`.
- It also takes any `(request) => Response` or `{ fetch }`, such as a service or a hand-built handler.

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

- A request that no key matches gets a `501` that names it, so a missing mock never turns into a real network
  call.
- Keys are a method and URL, or just a URL; a trailing `*` matches a prefix.
