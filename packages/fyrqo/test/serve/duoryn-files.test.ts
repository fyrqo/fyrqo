/** The table of files that a server in Duoryn reads. That the answers are the same is tested in `e2e/duoryn-main`. */
import { afterAll, expect, test } from 'bun:test'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileTable } from '#serve/duoryn-files'
import { projects } from '../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const dir = create({
  'robots.txt': 'a',
  'assets/app-1.js': 'b',
  'assets/more/app-2.js': 'c',
  'feed.xml': 'an endpoint, made ahead',
  'index.html': 'a page',
  'about.html': 'a page',
  plain: 'no ending',
  'a b.txt': 'an address with an escape',
  'é.txt': 'another',
  '.env.txt': 'hidden',
  '.well-known/acme.txt': 'may come and go',
})
symlinkSync(join(dir, 'robots.txt'), join(dir, 'linked.txt'))

/** The headers of each file, read as the program does. */
function read(table: string): Map<string, Record<string, string>> {
  const all = new Map<string, Record<string, string>>()
  let headers: Record<string, string> = {}
  let named = false
  for (const line of table.split('\n').filter(Boolean)) {
    // What the build has made of a route stands behind a `>`. The files come in the order of the disk.
    const isName = /^[/>]/.test(line)
    if (isName) all.set(line, headers)
    else {
      if (named) headers = {}
      const at = line.indexOf(': ')
      headers[line.slice(0, at)] = line.slice(at + 2)
    }
    named = isName
  }
  return all
}

test('only files that need no JavaScript are in it, with the headers that they have there', async () => {
  const files = read(
    await fileTable({
      dir,
      immutablePrefix: '/assets/',
      endpoints: { '/feed.xml': { 'content-type': 'text/xml' } },
    }),
  )
  // `tsconfig.json` is of the fixture itself.
  expect([...files.keys()].sort()).toEqual([
    '/assets/app-1.js',
    '/assets/more/app-2.js',
    '/robots.txt',
    '/tsconfig.json',
    '>/ /index.html',
    '>/about /about.html',
    '>/feed.xml /feed.xml',
  ])
  expect(files.get('/assets/app-1.js')).toEqual({
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=31536000, immutable',
    'content-type': 'text/javascript; charset=utf-8',
    // The program writes the date itself. There is no tag unless the config asks for one.
    'last-modified': '',
  })
  // The same headers stand there once.
  expect(files.get('/assets/more/app-2.js')).toBe(files.get('/assets/app-1.js'))
})

test('the config decides about the headers', async () => {
  const some = { dir, etag: true, lastModified: false, ranges: false }
  const files = read(
    await fileTable({
      ...some,
      headers: [
        { path: '/*', set: { 'x-a': '1' } },
        { path: '/robots.txt', set: { 'cache-control': 'no-store' }, remove: ['etag'] },
      ],
    }),
  )
  expect(files.get('/robots.txt')).toEqual({
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
    'x-a': '1',
  })
  expect(files.get('/feed.xml')).toMatchObject({ etag: '', 'x-a': '1' })
  // A tag that is not made of the size and the date is the JavaScript's to send.
  const own = { path: '/robots.txt', set: { etag: '"mine"' } }
  const without = read(await fileTable({ ...some, etag: false, headers: [own] }))
  expect([without.has('/robots.txt'), without.has('/feed.xml')]).toEqual([false, true])
})

test('a page has a file for each language that its address does not name', async () => {
  const all = ['index', 'index.es', 'about', 'about.es', 'about.zh-TW', 'about.fr', 'es/x']
  const pages = create(Object.fromEntries(all.map((name) => [`${name}.html`, name])))
  const names = async (languages?: string[]) =>
    (await fileTable({ dir: pages }, languages))
      .split('\n')
      .filter((line) => line[0] === '>')
      .sort()
  expect(await names(['es', 'zh-TW'])).toEqual([
    '>/ /index.html',
    '>/?es /index.es.html',
    '>/about /about.html',
    '>/about?es /about.es.html',
    '>/about?zh-TW /about.zh-TW.html',
    '>/es/x /es/x.html',
  ])
  expect(await names()).toEqual(['>/ /index.html', '>/about /about.html', '>/es/x /es/x.html'])
})

test('no folder, no files', async () => {
  expect(await fileTable({})).toBe('')
})

test('with `trailingSlash: always` a page is at the address with the slash', async () => {
  const always = read(await fileTable({ dir, trailingSlash: 'always' }))
  expect([...always.keys()].filter((name) => name.startsWith('>')).sort()).toEqual([
    '>/ /index.html',
    '>/about/ /about.html',
  ])
  const ignore = read(await fileTable({ dir, trailingSlash: 'ignore' }))
  expect(ignore.has('>/about /about.html')).toBe(true)
})
