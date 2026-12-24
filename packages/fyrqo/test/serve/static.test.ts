import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { nodeFiles } from '../../src/serve/files.ts'
import { bunFiles } from '../../src/serve/hosts/bun.ts'
import { createServer } from '../../src/serve/server.ts'
import { fileEtag, noneMatch, parseRange, serveStatic } from '../../src/serve/static.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-static-'))
mkdirSync(join(dir, '_fyrqo'))
mkdirSync(join(dir, 'docs'))
writeFileSync(join(dir, 'index.html'), '<h1>home</h1>')
writeFileSync(join(dir, 'about.html'), '<h1>about</h1>')
writeFileSync(join(dir, 'docs', 'intro.html'), '<h1>intro</h1>')
writeFileSync(join(dir, '_fyrqo', 'a-123.js'), 'console.log(1)')
writeFileSync(join(dir, 'data.bin'), '0123456789')
writeFileSync(join(dir, 'model.glb'), 'glb')
for (const folder of ['', '.well-known', '.well-known/.git', 'docs/.well-known']) {
  mkdirSync(join(dir, folder), { recursive: true })
  for (const file of ['.env', 'security.txt']) writeFileSync(join(dir, folder, file), 'SECRET=1')
}
writeFileSync(join(dir, 'noext'), 'plain')
// Named as the build names a prerendered address, or by hand in public/.
for (const file of [
  'ar/حول.html',
  'items/a b.html',
  'items/a%3Ab.html',
  'items/a%2Fb.html',
  'items/a/b.html',
  'items/a%3Ab.txt',
  'items/list #1.html',
  'items/c++.html',
  'résumé #1.pdf',
]) {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), file)
}
utimesSync(
  join(dir, 'data.bin'),
  new Date('2026-01-01T00:00:00Z'),
  new Date('2026-01-01T00:00:00Z'),
)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const get = (path: string, headers: Record<string, string> = {}, method = 'GET'): Request =>
  new Request(`http://x${path}`, { method, headers })

for (const [name, files] of [
  ['node:fs', nodeFiles],
  ['Bun.file', bunFiles],
] as const) {
  describe(`static files (${name})`, () => {
    const serve = (r: Request, o = {}) => serveStatic(r, { dir, ...o }, files)

    test('index, pretty URLs, nested pages, plain files', async () => {
      expect(await (await serve(get('/')))?.text()).toBe('<h1>home</h1>')
      expect(await (await serve(get('/about')))?.text()).toBe('<h1>about</h1>')
      expect(await (await serve(get('/docs/intro')))?.text()).toBe('<h1>intro</h1>')
      expect(await (await serve(get('/noext')))?.text()).toBe('plain')
      const page = await serve(get('/about'))
      expect(page?.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(page?.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
      expect(page?.headers.get('content-length')).toBe('14')
      expect(page?.headers.get('accept-ranges')).toBe('bytes')
    })
    test('finds a file by its address, however that is escaped', async () => {
      const text = async (path: string) => (await serve(get(path)))?.text()
      expect(await text('/ar/%D8%AD%D9%88%D9%84')).toBe('ar/حول.html')
      expect(await text('/ar/%d8%ad%d9%88%d9%84')).toBe('ar/حول.html')
      expect(await text('/items/a%20b')).toBe('items/a b.html')
      expect(await text('/items/%61%20b.html')).toBe('items/a b.html')
      expect(await text('/items/a%3Ab')).toBe('items/a%3Ab.html')
      expect(await text('/items/a%3ab.txt')).toBe('items/a%3Ab.txt')
      expect(await text('/items/list%20%231')).toBe('items/list #1.html')
      expect(await text('/r%C3%A9sum%C3%A9%20%231.pdf')).toBe('résumé #1.pdf')
      // An escaped slash is part of a name first, then a folder.
      expect(await text('/items/a%2Fb')).toBe('items/a%2Fb.html')
      expect(await text('/items/a/b')).toBe('items/a/b.html')
      expect(await text('/items%2Fa%20b')).toBe('items/a b.html')
      expect(await text('/./about')).toBe('<h1>about</h1>')
      expect(await text('/ar/../items/%2E/a%20b')).toBe('items/a b.html')
      const always = { trailingSlash: 'always' as const }
      expect(await (await serve(get('/ar/%D8%AD%D9%88%D9%84/'), always))?.text()).toBe(
        'ar/حول.html',
      )
      const moved = await serve(get('/items/a%3Ab?x=1'), always)
      expect(moved?.headers.get('location')).toBe('/items/a%3Ab/?x=1')
    })
    test('a header rule names a file as it is called, or by its address', async () => {
      const headers = [
        { path: '/ar/حول', set: { 'x-called': '1' } },
        { path: '/ar/%D8%AD%D9%88%D9%84', set: { 'x-address': '1' } },
        { path: '/items/a%3Ab', set: { 'x-address': '1' } },
        { path: '/r%C3%A9sum%C3%A9%20%231.pdf', set: { 'x-address': '1' } },
        { path: '/résumé #1.pdf', set: { 'x-called': '1' } },
        { path: '/items/list', set: { 'x-other': '1' } },
      ]
      const sent = async (path: string): Promise<string[]> => {
        const response = await serve(get(path), { headers })
        return [...(response?.headers.keys() ?? [])].filter((name) => name.startsWith('x-'))
      }
      expect(await sent('/ar/%d8%ad%d9%88%d9%84')).toEqual(['x-address', 'x-called'])
      expect(await sent('/items/a%3Ab')).toEqual(['x-address'])
      expect(await sent('/r%C3%A9sum%C3%A9%20%231.pdf')).toEqual(['x-address', 'x-called'])
      expect(await sent('/about')).toEqual([])
    })
    test('asks the app about a page by the address its routes match', async () => {
      const asked: string[] = []
      const ask = (path: string, o = {}) =>
        serveStatic(get(path), { dir, ...o }, files, (page) => {
          asked.push(page)
          return page.includes('%3A') ? null : { path: page }
        })
      expect((await ask('/ar/%d8%ad%d9%88%d9%84'))?.status).toBe(200)
      expect((await ask('/%61bout.html'))?.status).toBe(200)
      expect((await ask('/docs%2Fintro'))?.status).toBe(200)
      expect((await ask('/about/', { trailingSlash: 'always' }))?.status).toBe(200)
      expect((await ask('/'))?.status).toBe(200)
      expect((await ask('/data.bin'))?.status).toBe(200)
      expect(await ask('/items/a%3ab')).toBeNull()
      expect(asked).toEqual([
        '/ar/%D8%AD%D9%88%D9%84',
        '/about',
        // By the address of the file, then as it was asked for.
        '/docs/intro',
        '/docs%2Fintro',
        '/about',
        '/',
        '/items/a%3Ab',
      ])
      // A list that names the page as it is linked keeps it from every other spelling of its address too.
      const listed = (path: string) =>
        serveStatic(get(path), { dir }, files, (page) =>
          page === '/items/c++' ? null : { path: page },
        )
      expect(await listed('/items/c++')).toBeNull()
      expect(await listed('/items/c%2B%2B')).toBeNull()
      expect(await listed('/items/%63++.html')).toBeNull()
    })
    test('hashed assets are cached forever', async () => {
      const js = await serve(get('/_fyrqo/a-123.js'))
      expect(js?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
      expect(js?.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    })
    test('every cache header and type is an option', async () => {
      const o = {
        immutablePrefix: '/assets/',
        cacheControl: 'no-cache',
        types: { '.glb': 'model/gltf-binary' },
      }
      expect((await serve(get('/_fyrqo/a-123.js'), o))?.headers.get('cache-control')).toBe(
        'no-cache',
      )
      expect((await serve(get('/model.glb'), o))?.headers.get('content-type')).toBe(
        'model/gltf-binary',
      )
      expect(await serve(get('/'), { index: false })).toBeNull()
      expect(await serve(get('/about'), { htmlExtension: false })).toBeNull()
      expect((await serve(get('/.env'), { dotfiles: true }))?.status).toBe(200)
      expect(
        (await serve(get('/data.bin', { range: 'bytes=0-1' }), { ranges: false }))?.status,
      ).toBe(200)
    })
    test('/.well-known/ is no hidden folder; one inside it is', async () => {
      expect((await serve(get('/.well-known/security.txt')))?.status).toBe(200)
      for (const path of ['.well-known/.env', '.well-known/.git/security.txt', '.well-known'])
        expect(await serve(get(`/${path}`))).toBeNull()
      expect(await serve(get('/docs/.well-known/security.txt'))).toBeNull()
    })
    test('refuses traversal, NUL, backslashes, dotfiles, directories, other methods', async () => {
      for (const p of [
        '/../etc/passwd',
        '/%2e%2e/%2e%2e/etc/passwd',
        '/a%00b',
        '/%5c..%5cx',
        '/.env',
        '/docs/',
        '/docs',
        '/%E0%A4%A',
      ])
        expect(await serve(get(p))).toBeNull()
      expect(await serve(get('/about', {}, 'POST'))).toBeNull()
    })
    test('ETag (opt-in) and Last-Modified give 304s', async () => {
      // By default no ETag, and If-None-Match is not answered; the date still is.
      const plain = await serve(get('/data.bin', { 'if-none-match': '*' }))
      expect(plain?.status).toBe(200)
      expect(plain?.headers.get('etag')).toBeNull()
      expect(plain?.headers.get('last-modified')).toBe('Thu, 01 Jan 2026 00:00:00 GMT')
      const tagged = (r: Request) => serve(r, { etag: true })
      const first = await tagged(get('/data.bin'))
      const tag = first?.headers.get('etag') as string
      expect(tag).toMatch(/^W\/"/)
      expect((await tagged(get('/data.bin', { 'if-none-match': tag })))?.status).toBe(304)
      expect(
        (await tagged(get('/data.bin', { 'if-none-match': `"x", ${tag.slice(2)}` })))?.status,
      ).toBe(304)
      expect((await tagged(get('/data.bin', { 'if-none-match': '"other"' })))?.status).toBe(200)
      const lm = first?.headers.get('last-modified') as string
      expect(lm).toBe('Thu, 01 Jan 2026 00:00:00 GMT')
      expect((await tagged(get('/data.bin', { 'if-modified-since': lm })))?.status).toBe(304)
      expect(
        (await tagged(get('/data.bin', { 'if-modified-since': 'Wed, 31 Dec 2025 00:00:00 GMT' })))
          ?.status,
      ).toBe(200)
      // If-None-Match wins over If-Modified-Since.
      expect(
        (await tagged(get('/data.bin', { 'if-none-match': '"other"', 'if-modified-since': lm })))
          ?.status,
      ).toBe(200)
    })
    test('trailingSlash: prerendered pages follow the app, files stay where they are', async () => {
      // never (the default): `/about/` is the app's, which redirects it.
      expect(await serve(get('/about/'))).toBeNull()
      const always = { trailingSlash: 'always' as const }
      const moved = await serve(get('/about?a=1'), always)
      expect([moved?.status, moved?.headers.get('location')]).toEqual([308, '/about/?a=1'])
      expect(await (await serve(get('/about/'), always))?.text()).toBe('<h1>about</h1>')
      expect((await serve(get('/data.bin'), always))?.status).toBe(200)
      expect(await serve(get('/data.bin/'), always)).toBeNull()
      const ignore = { trailingSlash: 'ignore' as const }
      for (const path of ['/about', '/about/'])
        expect(await (await serve(get(path), ignore))?.text()).toBe('<h1>about</h1>')
    })
    test('ranges: 206, suffix, open-ended, 416, If-Range, multi-range falls back to 200', async () => {
      const part = await serve(get('/data.bin', { range: 'bytes=2-5' }))
      expect(part?.status).toBe(206)
      expect(await part?.text()).toBe('2345')
      expect(part?.headers.get('content-range')).toBe('bytes 2-5/10')
      expect(part?.headers.get('content-length')).toBe('4')
      expect(await (await serve(get('/data.bin', { range: 'bytes=-3' })))?.text()).toBe('789')
      expect(await (await serve(get('/data.bin', { range: 'bytes=7-' })))?.text()).toBe('789')
      expect(await (await serve(get('/data.bin', { range: 'bytes=8-100' })))?.text()).toBe('89')
      const bad = await serve(get('/data.bin', { range: 'bytes=20-30' }))
      expect(bad?.status).toBe(416)
      expect(bad?.headers.get('content-range')).toBe('bytes */10')
      expect((await serve(get('/data.bin', { range: 'bytes=0-1,4-5' })))?.status).toBe(200)
      const whole = await serve(get('/data.bin'), { etag: true })
      const tag = whole?.headers.get('etag') as string
      const modified = whole?.headers.get('last-modified') as string
      // File ETags are weak: If-Range compares strongly, so they never resume a download.
      expect(tag.startsWith('W/')).toBe(true)
      expect(
        (await serve(get('/data.bin', { range: 'bytes=0-1', 'if-range': tag }), { etag: true }))
          ?.status,
      ).toBe(200)
      expect(
        (await serve(get('/data.bin', { range: 'bytes=0-1', 'if-range': '"old"' })))?.status,
      ).toBe(200)
      // The date validator does, when it is exactly the file's Last-Modified.
      const resumed = await serve(get('/data.bin', { range: 'bytes=0-1', 'if-range': modified }))
      expect(resumed?.status).toBe(206)
      expect(await resumed?.text()).toBe('01')
      const older = 'Thu, 01 Jan 1970 00:00:00 GMT'
      expect(
        (await serve(get('/data.bin', { range: 'bytes=0-1', 'if-range': older })))?.status,
      ).toBe(200)
      // HEAD with a Range describes the whole file.
      const head = await serve(get('/data.bin', { range: 'bytes=0-1' }, 'HEAD'))
      expect(head?.status).toBe(200)
      expect(head?.headers.get('content-length')).toBe('10')
      expect(head?.headers.get('content-range')).toBeNull()
    })
    test('HEAD has headers and no body', async () => {
      const head = await serve(get('/about', {}, 'HEAD'))
      expect(head?.headers.get('content-length')).toBe('14')
      expect(await head?.text()).toBe('')
    })
  })
}

test('helpers', () => {
  expect(fileEtag(10, 1000)).toBe('W/"a-rs"')
  expect(noneMatch('*', 'W/"a"')).toBe(true)
  expect(noneMatch('"a"', 'W/"a"')).toBe(true)
  expect(noneMatch('"b"', 'W/"a"')).toBe(false)
  expect(parseRange('bytes=-0', 10)).toBe('invalid')
  expect(parseRange('bytes=5-2', 10)).toBe('invalid')
  expect(parseRange('bytes=-', 10)).toBeNull()
  expect(parseRange('items=0-1', 10)).toBeNull()
  expect(parseRange('bytes=-20', 10)).toEqual({ start: 0, end: 9 })
})

describe('a server knows what its folder held when it started', () => {
  const own = mkdtempSync(join(tmpdir(), 'fyrqo-names-'))
  const elsewhere = mkdtempSync(join(tmpdir(), 'fyrqo-shared-'))
  afterAll(() => {
    for (const folder of [own, elsewhere]) rmSync(folder, { recursive: true, force: true })
  })
  const write = (file: string): void => {
    mkdirSync(dirname(join(own, file)), { recursive: true })
    writeFileSync(join(own, file), file)
  }
  for (const file of ['about.html', 'docs/intro.html', 'LICENSE', '_fyrqo/a-1.js']) write(file)
  symlinkSync(elsewhere, join(own, 'shared'))

  let asked: string[] = []
  const counted = {
    ...nodeFiles,
    stat: (path: string) => {
      asked.push(path.slice(own.length))
      return nodeFiles.stat(path)
    },
  }
  const server = createServer(
    () => new Response('the app'),
    { static: { dir: own } },
    { files: counted },
  )
  const text = async (path: string): Promise<string> => (await server.fetch(get(path))).text()

  test('and asks the disk for no page and no endpoint', async () => {
    for (let i = 0; i < 100; i++)
      for (const path of ['/', '/orders', `/api/orders/${i}`, '/docs'])
        expect(await text(path)).toBe('the app')
    expect(asked).toEqual([])
    expect(await text('/about')).toBe('about.html')
    expect(await text('/docs/intro')).toBe('docs/intro.html')
    expect(await text('/LICENSE')).toBe('LICENSE')
    expect(asked).toEqual(['/about.html', '/docs/intro.html', '/LICENSE'])
  })
  test('a file that comes later is served where its name says that it is one', async () => {
    asked = []
    for (const file of ['news.html', '_fyrqo/b-2.js', '.well-known/acme-challenge/token'])
      write(file)
    writeFileSync(join(elsewhere, 'NOTICE'), 'NOTICE')
    expect(await text('/_fyrqo/b-2.js')).toBe('_fyrqo/b-2.js')
    expect(await text('/news.html')).toBe('news.html')
    expect(await text('/.well-known/acme-challenge/token')).toBe('.well-known/acme-challenge/token')
    expect(await text('/shared/NOTICE')).toBe('NOTICE')
    // A page is the build's: this server was started before it.
    expect(await text('/news')).toBe('the app')
  })
})
