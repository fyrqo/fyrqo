import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeFiles } from '../../src/serve/files.ts'
import { bunFiles } from '../../src/serve/hosts/bun.ts'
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
writeFileSync(join(dir, '.env'), 'SECRET=1')
writeFileSync(join(dir, 'noext'), 'plain')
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
