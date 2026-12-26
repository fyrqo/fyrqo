import { afterEach, expect, spyOn, test } from 'bun:test'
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
  runJobs,
  testClient,
  testStore,
  user,
} from 'fyrqo/test'
import { cartStore, useCart } from './src/cart.ts'
import { Counter } from './src/components/Counter.tsx'
import welcome from './src/jobs/welcome.ts'
import { loader } from './src/routes/+page.tsx'
import { POST as signup } from './src/routes/api/signup/+server.ts'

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

test('html and hydrate: an island through the hook it imports', async () => {
  const warn = spyOn(console, 'warn')
  try {
    const view = await hydrate(join(import.meta.dir, 'src/components/CartCount.tsx'), 'CartCount')
    expect(warn).not.toHaveBeenCalled()
    expect(view.container.textContent).toBe('In the cart: 0')
    useCart().items.value = ['tee', 'mug']
    expect(view.container.textContent).toBe('In the cart: 2')
  } finally {
    warn.mockRestore()
  }
})

test('hydrate: an island gets its children as on a page, shown or not', async () => {
  const file = join(import.meta.dir, 'src/components/Panel.tsx')
  for (const open of [true, false]) {
    const view = await hydrate(file, 'Panel', { open, children: 'Details' })
    expect(view.queryAllByText('Details')).toHaveLength(open ? 1 : 0)
    await user.click(view.getByRole('button'))
    expect(view.getByRole('button').textContent).toBe(open ? 'Open' : 'Close')
    expect(view.queryAllByText('Details')).toHaveLength(0)
  }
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

test('response validation: on in dev and tests, off in a production build', async () => {
  await using dev = await loadApp(import.meta.dir)
  const res = await testClient(dev).fetch('/api/count')
  expect(res.status).toBe(500)
  expect(await res.json()).toMatchObject({
    detail: 'The 200 response of GET /api/count does not match its schema.',
    errors: [{ path: '/n', message: 'Expected number' }],
  })
  await using production = await loadApp(import.meta.dir, { dev: false })
  expect(await (await testClient(production).fetch('/api/count')).json()).toEqual({ n: 'one' })
})

test('drivers in src/hooks.ts: the built app uses them', async () => {
  await using built = await loadApp(import.meta.dir)
  const res = await testClient(built).fetch('/api/drivers')
  expect(await res.json()).toEqual({ rows: [{ sql: 'SELECT 1', home: 'string' }], dialect: 'echo' })
})

test('forms and files reach the app as in a browser, also with a DOM', async () => {
  const app = testClient(await loadApp(import.meta.dir))
  const send = async (body: BodyInit) =>
    (await app.fetch('/api/upload', { method: 'POST', body })).json()
  const form = new FormData()
  form.append('name', 'Ada')
  form.append('file', new File(['one'], 'a.txt'))
  expect(await send(form)).toEqual({ name: 'Ada', file: 'one' })
  expect(await send(new Blob(['two']))).toEqual({ text: 'two' })
  expect(await send(new Blob(['three']).stream())).toEqual({ text: 'three' })
  // A form of the page gives its fields, and the button that sends it.
  document.body.innerHTML = '<form><input name="name" value="Bo"><button name="file" value="none">x</button></form>'
  const [page, button] = [document.querySelector('form'), document.querySelector('button')]
  if (!page) throw new Error('no form')
  expect(await send(new FormData(page, button))).toEqual({ name: 'Bo', file: null })
  expect(new FormData(page, button).get('file')).toBe('none')
})

test('a file input and a reader take the files of a test', async () => {
  const input = document.createElement('input')
  Object.assign(input, { type: 'file', name: 'file' })
  const form = document.createElement('form')
  form.append(input)
  const none = new FormData(form).get('file')
  expect(none instanceof File && none.size).toBe(0)
  const chosen = new DataTransfer()
  chosen.items.add(new File(['one'], 'a.txt', { type: 'text/plain' }))
  input.files = chosen.files
  const app = testClient(await loadApp(import.meta.dir))
  const sent = await app.fetch('/api/upload', { method: 'POST', body: new FormData(form) })
  expect(await sent.json()).toEqual({ name: null, file: 'one' })
  const reader = new FileReader()
  const read = new Promise((done) => reader.addEventListener('load', () => done(reader.result)))
  reader.readAsDataURL(new File(['one'], 'a.txt', { type: 'image/png' }))
  expect(await read).toBe(`data:image/png;base64,${btoa('one')}`)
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

test('jobs: what the app sent waits, and runs once the clock says it is due', async () => {
  // Midday, before the app loads (its schedules start from then): the ten minutes below never cross the nightly
  // schedule's 02:00 tick, whatever time the test runs at.
  clock.set('2030-01-01T12:00:00Z')
  await using built = await loadApp(import.meta.dir)
  const app = testClient(built)
  try {
    await app.fetch('/api/signup', { method: 'POST', body: JSON.stringify({ email: 'ann@example.com' }) })
    expect(await built.jobs.sent()).toMatchObject([
      { name: 'welcome', payload: { email: 'ann@example.com' } },
    ])
    expect(await runJobs(built)).toEqual([]) // sent with a delay of ten minutes
    clock.advance('10m')
    expect(await runJobs(built)).toMatchObject([{ name: 'welcome', outcome: 'done' }])
    clock.set('2030-01-02T02:00:30Z') // past the nightly schedule's next tick
    expect(await runJobs(built)).toMatchObject([{ name: 'nightly', outcome: 'done' }])
  } finally {
    clock.restore()
  }
  const status = await app.fetch('/api/signup?email=ann@example.com')
  expect(await status.json()).toEqual({ welcomed: true, nightly: 1 })
})

test('jobs in a context: ctx.jobs.sent(), and runJobs(ctx) with its stores', async () => {
  const ctx = createContext({ body: { email: 'bob@example.com' }, jobs: { welcome } })
  await signup(ctx)
  expect(await ctx.jobs.sent()).toMatchObject([{ name: 'welcome', payload: { email: 'bob@example.com' } }])
  clock.advance('10m')
  try {
    await runJobs(ctx)
  } finally {
    clock.restore()
  }
  expect(await ctx.kv.get('welcomed:bob@example.com')).toBe(true)
})
