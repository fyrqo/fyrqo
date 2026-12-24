import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vercelAdapter } from '../../../src/adapters/vercel/index.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-isr-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const clientDir = join(root, 'client')
const serverEntry = join(root, 'server.js')
const functions = join(root, '.vercel/output/functions')
const origin = 'https://example.org'
const ctx = {
  root,
  clientDir,
  outDir: root,
  serverEntry,
  pagePaths: ['/', '/news/start', '/private', '/personal', '/hooked', '/other'],
  prerendered: ['/other'],
  log: () => {},
}
mkdirSync(clientDir)
writeFileSync(
  serverEntry,
  `const more = {
  '/private': {'set-cookie':'user=one'},
  '/personal': {'cache-control':'private, no-cache'},
  '/hooked': {'cache-control':'private, no-cache','x-fyrqo-cache':'MISS'},
}
export const handler = req => new Response(req.url + ' ' + (req.headers.get('cookie') || 'anonymous'),{
 headers:{ 'content-type':'text/html',...more[new URL(req.url).pathname]}
})`,
)

test('Vercel ISR accepts public pages only and builds one callable function', async () => {
  await vercelAdapter({
    isr: {
      origin,
      pages: { '/': 60, '/news/start': 120, '/private': 5, '/personal': 5, '/hooked': 5 },
    },
  }).build(ctx)
  for (const [key, seconds] of [
    ['index', 60],
    ['news/start', 120],
  ] as const) {
    expect(
      JSON.parse(readFileSync(join(functions, key + '.prerender-config.json'), 'utf8')),
    ).toEqual({
      expiration: seconds,
      allowQuery: [],
      allowHeader: [],
      passQuery: false,
    })
  }
  const entry = await import(join(functions, 'news/start.func/index.mjs'))
  const server = createServer(entry.default)
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing port')
    const request = (path: string, method = 'GET') =>
      fetch(`http://127.0.0.1:${address.port}${path}?secret=test`, {
        method,
        headers: { cookie: 'user=one' },
      })
    for (const path of ['/', '/news/start'])
      expect(await (await request(path)).text()).toBe(origin + path + ' anonymous')
    const head = await request('/news/start', 'HEAD')
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await request('/', 'POST')).status).toBe(404)
    expect((await request('/private')).status).toBe(503)
    expect((await request('/personal')).status).toBe(503)
    // The app's own copy for everybody, of a page a hook runs for.
    const hooked = await request('/hooked')
    expect([hooked.status, hooked.headers.get('cache-control')]).toEqual([
      200,
      'public, max-age=0, must-revalidate',
    ])
    expect((await request('/api')).status).toBe(404)
  } finally {
    server.close()
  }
})

test('Vercel ISR counts the parameters that `revalidate.query` of a page names', async () => {
  await vercelAdapter({ isr: { origin, pages: { '/': 60, '/news/start': 120 } } }).build({
    ...ctx,
    pageQueries: { '/news/start': ['page', 'sort'] },
  })
  const config = (key: string) =>
    JSON.parse(readFileSync(join(functions, key + '.prerender-config.json'), 'utf8'))
  expect(config('index')).toMatchObject({ allowQuery: [], passQuery: false })
  expect(config('news/start')).toMatchObject({ allowQuery: ['page', 'sort'], passQuery: true })
  // Another file than the first test's, which is loaded already.
  const file = join(functions, 'news/start.func/index.mjs')
  const { default: answer } = await import(`${file}?query`)
  const server = createServer(answer)
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing port')
    const text = async (path: string) =>
      (await fetch(`http://127.0.0.1:${address.port}${path}`)).text()
    expect(await text('/news/start?x=1&sort=a&page=2')).toBe(
      `${origin}/news/start?page=2&sort=a anonymous`,
    )
    expect(await text('/news/start?x=1')).toBe(`${origin}/news/start anonymous`)
    expect(await text('/?page=2')).toBe(`${origin}/ anonymous`)
  } finally {
    server.close()
  }
})

test('Vercel ISR validates paths, times and origin before packaging', async () => {
  for (const path of [
    '/render',
    '/other',
    '/a/../b',
    '/api',
    '/foo?x=2',
    '//evil.com',
    '/missing',
  ]) {
    await expect(
      vercelAdapter({ isr: { origin, pages: { [path]: 10 } } }).build(ctx),
    ).rejects.toThrow('public page')
  }
  await expect(vercelAdapter({ isr: { origin, pages: { '/': -1 } } }).build(ctx)).rejects.toThrow(
    'seconds',
  )
  await expect(
    vercelAdapter({ isr: { origin: 'http://example.com', pages: { '/': 1 } } }).build(ctx),
  ).rejects.toThrow('origin')
})
