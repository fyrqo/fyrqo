import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  cleanup,
  clock,
  createContext,
  html,
  hydrate,
  loadApp,
  mockFetch,
  render,
  testClient,
  testStore,
  user,
} from 'fyrqo/test'
import { cartStore } from './src/cart.ts'
import { Counter } from './src/components/Counter.tsx'
import { loader } from './src/routes/+page.tsx'

afterEach(cleanup)

test('render: signals are live, user steps settle', async () => {
  const view = render(<Counter start={2} />)
  expect(view.getByText('Count: 2')).toBeTruthy()
  await user.click(view.getByRole('button', { name: 'Add one' }))
  expect(view.getByText('Count: 3')).toBeTruthy()
  await user.type(view.getByRole('textbox', { name: 'Name' }), 'Ann')
  expect(view.getByRole('status').textContent).toBe('Hello Ann')
})

test('html and hydrate: the server HTML, adopted by the browser version', async () => {
  const file = join(import.meta.dir, 'src/components/Counter.tsx')
  // Hydration markers (`<!--[-->`) are part of the server HTML; the text is read as the browser parses it.
  const parsed = document.createElement('template')
  parsed.innerHTML = await html(file, 'Counter', { start: 5 })
  expect(parsed.content.textContent).toContain('Count: 5')
  const view = await hydrate(file, 'Counter', { start: 5 })
  await user.click(view.getByRole('button'))
  expect(view.getByText('Count: 6')).toBeTruthy()
})

test('createContext: a loader called directly', async () => {
  const ctx = createContext({ params: { slug: 'hello' } })
  expect(await loader(ctx)).toEqual({ slug: 'hello', seen: 'hello' })
  expect(ctx.responseHeaders.get('x-slug')).toBe('hello')
})

test('testStore: a fresh instance each time, persistence in memory', async () => {
  const a = testStore(cartStore, { initial: { items: ['tee'] } })
  expect(a.items.value).toEqual(['tee'])
  const b = testStore(cartStore)
  expect(b.items.value).toEqual([])
  const fromServer = testStore(cartStore, { server: { items: ['mug'] } })
  expect(fromServer.items.value).toEqual(['mug'])
})

test('testClient: the whole app in-process, with a cookie jar and redirects', async () => {
  const app = testClient(await loadApp(import.meta.dir), { followRedirects: true })
  const res = await app.fetch('/api/login', { method: 'POST' })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ cookie: 'sid=abc' })
  expect(app.cookies.get('sid')).toBe('abc')
})

test('testClient as(): a visitor signed in through the session cookie the app reads', async () => {
  await using built = await loadApp(import.meta.dir)
  const app = testClient(built)
  expect(await (await app.fetch('/api/whoami')).json()).toEqual({ user: null, authAge: null })
  const ann = app.as({ user: 'ann' })
  const me = await (await ann.fetch('/api/whoami')).json()
  expect(me.user).toBe('ann')
  expect(me.authAge).toBeLessThan(5)
})

test('clock and mockFetch', async () => {
  const start = Date.now()
  clock.advance('2h')
  expect(Date.now() - start).toBeGreaterThanOrEqual(7_200_000)
  clock.restore()
  const mock = mockFetch({ 'GET /api/user': { name: 'Ann' } })
  try {
    expect(await (await fetch('/api/user')).json()).toEqual({ name: 'Ann' })
    expect((await fetch('/api/other')).status).toBe(501)
    expect(mock.calls.length).toBe(2)
  } finally {
    mock.restore()
  }
})
