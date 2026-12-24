import '../dom/setup.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { testClient } from '../../src/cli/testing/client.ts'
import { clock, duration } from '../../src/cli/testing/clock.ts'
import { createContext, memoryFiles } from '../../src/cli/testing/context.ts'
import { mockFetch } from '../../src/cli/testing/fetch.ts'
import { cleanup, render, user, within } from '../../src/cli/testing/render.ts'
import { testStore } from '../../src/cli/testing/store.ts'
import { signal } from '../../src/core/index.ts'
import { memoryKv } from '../../src/data/index.ts'
import { defineStore, useStore } from '../../src/store/index.ts'

afterEach(() => {
  cleanup()
  clock.restore()
})

describe('createContext', () => {
  test('a GET by default, a POST with a body sent as JSON, cookies and headers', async () => {
    expect(createContext().request.method).toBe('GET')
    const ctx = createContext({
      url: '/x?a=1',
      body: { n: 1 },
      cookies: { sid: 'a b' },
      params: { id: '7' },
    })
    expect(ctx.request.method).toBe('POST')
    expect(ctx.url.href).toBe('http://localhost/x?a=1')
    expect(await ctx.request.json()).toEqual({ n: 1 })
    expect(ctx.request.headers.get('cookie')).toBe('sid=a%20b')
    expect(ctx.params.id).toBe('7')
    ctx.setHeader('x-a', '1')
    ctx.setHeader('x-a', '2')
    expect(ctx.responseHeaders.get('x-a')).toBe('2')
    ctx.cookies.set('one', '1')
    ctx.setHeader('Set-Cookie', 'two=2')
    ctx.setHeader('Set-Cookie', 'three=3')
    const set = ctx.responseHeaders.getSetCookie().map((line) => line.split(';')[0])
    expect(set).toEqual(['one=1', 'two=2', 'three=3'])
  })
  test('form bodies go as they are; storage is fresh for each context', async () => {
    const form = new URLSearchParams({ a: '1' })
    const ctx = createContext({ body: form, method: 'PUT' })
    expect(ctx.request.method).toBe('PUT')
    expect(await ctx.request.text()).toBe('a=1')
    await ctx.kv.set('k', 'v')
    expect(await createContext().kv.get('k')).toBeNull()
    await ctx.db.run('create table t (n int)')
    await ctx.db.run('insert into t values (?)', [3])
    expect(await ctx.db.query('select n from t')).toEqual([{ n: 3 }])
  })
})

test('memoryFiles: put, get, list, delete', async () => {
  const files = memoryFiles()
  await files.put('a/1.txt', 'one', { type: 'text/plain' })
  await files.put('b.txt', new Uint8Array([104, 105]))
  const a = await files.get('a/1.txt')
  expect(a?.type).toBe('text/plain')
  expect(await a?.text()).toBe('one')
  expect(await (await files.get('b.txt'))?.text()).toBe('hi')
  expect(await files.list('a/')).toEqual(['a/1.txt'])
  await files.delete('a/1.txt')
  expect(await files.get('a/1.txt')).toBeNull()
  await files.put('j.json', '{"x":1}')
  expect(await (await files.get('j.json'))?.json()).toEqual({ x: 1 })
})

describe('all sessions of a person in a test', () => {
  const session = { user: 'ann' }

  test('the owner and the marks act as in an app', async () => {
    const kv = memoryKv()
    const phone = createContext({ session, kv })
    await phone.session.regenerate({ owner: 'ann' })
    const laptop = createContext({ session, kv })
    await laptop.session.regenerate({ owner: 'ann' })
    await phone.session.regenerate({ others: 'end' })
    expect(await kv.get('fyrqo:session-owner:ann')).toMatch(/^[\w-]{22}$/)
    // The laptop's session has ended, so it cannot end the phone's.
    expect(laptop.session.regenerate({ others: 'end' })).rejects.toThrow('ended this session')
    const mark = await kv.get('fyrqo:session-owner:ann')
    phone.session.destroy({ everywhere: true })
    await Bun.sleep(1)
    expect(await kv.get('fyrqo:session-owner:ann')).not.toBe(mark)
    expect(phone.session.get('user')).toBeUndefined()
  })

  test('and the same calls are errors', async () => {
    const ctx = createContext({ session })
    expect(ctx.session.regenerate({ others: 'end' })).rejects.toThrow('no owner')
    expect(ctx.session.regenerate({ owner: '' })).rejects.toThrow('1 to 256 characters')
    expect(() => ctx.session.destroy({ everywhere: true })).toThrow('no owner')
    expect(ctx.session.get('user')).toBe('ann')
  })
})

describe('testClient', () => {
  const app = (request: Request): Response => {
    const url = new URL(request.url)
    if (url.pathname === '/login')
      return new Response(null, {
        status: 303,
        headers: { location: '/me', 'set-cookie': 'sid=1; Path=/' },
      })
    if (url.pathname === '/logout')
      return new Response(null, { headers: { 'set-cookie': 'sid=; Max-Age=0' } })
    return Response.json({ cookie: request.headers.get('cookie'), method: request.method })
  }
  test('keeps cookies and, when asked, follows redirects', async () => {
    const client = testClient(app, { followRedirects: true })
    const res = await client.fetch('/login', { method: 'POST' })
    expect(await res.json()).toEqual({ cookie: 'sid=1', method: 'GET' })
    await client.fetch('/logout')
    expect(client.cookies.size).toBe(0)
  })
  test('follows a redirect with the method, body and headers that fetch sends', async () => {
    const seen: string[] = []
    const moved = async (request: Request): Promise<Response> => {
      const status = Number(new URL(request.url).searchParams.get('status'))
      const { method, headers } = request
      if (status)
        return new Response(null, { status, headers: { location: '/new', 'set-cookie': 'at=new' } })
      const sent = [method, await request.text(), headers.get('content-type'), headers.get('x-id')]
      seen.push([...sent, headers.get('cookie')].map(String).join(' '))
      return new Response('{}')
    }
    const client = testClient(moved, { followRedirects: true })
    for (const [method, ...statuses] of [
      ['POST', 301, 302, 303, 307, 308],
      ['PUT', 302, 303, 308],
      ['HEAD', 303],
    ] as const)
      for (const status of statuses) {
        client.cookies.set('at', 'old')
        const init = { method, headers: { 'x-id': '7', 'content-type': 'text/plain' } }
        const body = method === 'HEAD' ? {} : { body: 'hi' }
        await client.fetch(`/old?status=${status}`, { ...init, ...body })
      }
    const get = 'GET  null 7 at=new'
    const again = (method: string, body: string) => `${method} ${body} text/plain 7 at=new`
    expect(seen).toEqual([
      ...[get, get, get, again('POST', 'hi'), again('POST', 'hi')],
      ...[again('PUT', 'hi'), get, again('PUT', 'hi')],
      again('HEAD', ''),
    ])
  })
  test('leaves redirects to the test by default, and takes { fetch }', async () => {
    const client = testClient({ fetch: app }, { cookies: false })
    const res = await client.fetch('/login')
    expect(res.status).toBe(303)
    expect(client.cookies.size).toBe(0)
  })
})

test('clock moves Date, and comes back', () => {
  expect(duration('250ms')).toBe(250)
  expect(duration('1.5h')).toBe(5_400_000)
  expect(duration(9)).toBe(9)
  expect(() => duration('soon')).toThrow('not a duration')
  const real = Date.now()
  clock.advance('1d')
  expect(Date.now() - real).toBeGreaterThanOrEqual(86_400_000)
  expect(new Date(Date.now()).getUTCFullYear()).toBe(new Date(real + 86_400_000).getUTCFullYear())
  expect(new Date() >= new Date(real + 86_400_000)).toBe(true)
  expect(new Date(0).getTime()).toBe(0)
  clock.set('2030-01-01T00:00:00Z')
  expect(new Date().getUTCFullYear()).toBe(2030)
  clock.restore()
  expect(Math.abs(Date.now() - real)).toBeLessThan(60_000)
})

test('mockFetch answers from its table and names what it has no answer for', async () => {
  const mock = mockFetch({
    'POST /api/items': (r: Request) => new Response(r.method, { status: 201 }),
    'https://api.example.com/*': { ok: true },
    '/plain': 'text',
  })
  try {
    expect((await fetch('/api/items', { method: 'POST' })).status).toBe(201)
    expect(await (await fetch('https://api.example.com/v1/x')).json()).toEqual({ ok: true })
    expect(await (await fetch('/plain')).json()).toBe('text')
    const missing = await fetch('/api/items')
    expect(missing.status).toBe(501)
    expect(await missing.text()).toContain('GET http://localhost/api/items')
    expect(mock.calls.map((c) => c.method)).toEqual(['POST', 'GET', 'GET', 'GET'])
  } finally {
    mock.restore()
  }
})

test('testStore: a fresh instance per call, initial values and a server snapshot', () => {
  const cart = defineStore('unit-cart', () => ({ items: signal<string[]>([]) }), { persist: true })
  const a = testStore(cart, { initial: { items: ['a'] } })
  expect(a.items.value).toEqual(['a'])
  expect(useStore(cart)).toBe(a)
  expect(testStore(cart).items.value).toEqual([])
  expect(testStore(cart, { server: { items: ['s'] } }).items.value).toEqual(['s'])
  const plain = defineStore('unit-plain', () => ({ n: signal(1) }))
  expect(testStore(plain).n.value).toBe(1)
})

describe('render and user', () => {
  test('queries by text and role, user steps', async () => {
    const view = render(() => {
      const root = document.createElement('div')
      root.innerHTML = `<h2>Title</h2><a href="/x">Go</a><label for="q">Search</label><input id="q">
        <textarea aria-label="Note"></textarea><select><option value="a">A</option><option value="b">B</option></select>
        <input type="checkbox" aria-labelledby="cl"><span id="cl">Agree</span><button>Send</button>
        <form><button>In form</button></form><ul><li>One</li></ul><img alt="Logo"><output></output><dialog></dialog>`
      return root
    })
    expect(view.getByRole('heading').textContent).toBe('Title')
    expect(view.getByRole('link', { name: 'Go' })).toBeTruthy()
    expect(view.getByRole('checkbox', { name: 'Agree' })).toBeTruthy()
    expect(view.getByRole('img', { name: /logo/i })).toBeTruthy()
    expect(view.queryAllByRole('listitem')).toHaveLength(1)
    expect(view.queryAllByRole('button')).toHaveLength(2)
    expect(view.getByRole('form')).toBeTruthy()
    expect(view.getByRole('status')).toBeTruthy()
    expect(view.getByRole('dialog')).toBeTruthy()
    expect(view.getByRole('list')).toBeTruthy()
    expect(() => view.getByRole('button')).toThrow('2 elements')
    expect(() => view.getByText('Nope')).toThrow('no element')
    const box = view.getByRole('textbox', { name: 'Search' })
    await user.type(box, 'hi')
    expect(box instanceof HTMLInputElement && box.value).toBe('hi')
    await user.clear(box)
    expect(box instanceof HTMLInputElement && box.value).toBe('')
    await user.type(view.getByRole('textbox', { name: 'Note' }), 'n')
    const select = view.getByRole('combobox')
    await user.select(select, 'b')
    expect(select instanceof HTMLSelectElement && select.value).toBe('b')
    let submitted = 0
    const form = view.container.querySelector('form')
    form?.addEventListener('submit', (e) => {
      e.preventDefault()
      submitted++
    })
    if (form) await user.submit(form)
    expect(submitted).toBe(1)
    let keys = ''
    view.container.addEventListener('keydown', (e) => (keys += e.key))
    await user.keyboard('Enter', box)
    expect(keys).toBe('Enter')
    let clicked = 0
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.addEventListener('click', () => clicked++)
    view.container.append(svg)
    await user.click(svg)
    expect(clicked).toBe(1)
    await expect(user.type(svg, 'x')).rejects.toThrow('<input>')
    await expect(user.clear(svg)).rejects.toThrow('<input>')
    await expect(user.select(svg, 'x')).rejects.toThrow('<select>')
    expect(within(view.container).getByText('One').tagName).toBe('LI')
    view.unmount()
    expect(view.container.isConnected).toBe(false)
  })
})
