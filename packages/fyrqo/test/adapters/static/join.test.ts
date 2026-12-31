import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  type BuiltSite,
  folderRules,
  joinSites,
  narrowed,
  pagesFolder,
} from '../../../src/adapters/static/join.ts'
import { headersFile } from '../../../src/adapters/utils/index.ts'
import { resolveHeaders } from '../../../src/config/headers.ts'
import type { ServeOptions } from '../../../src/spec/types.ts'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const immutable = { prefix: '/_fyrqo/', cacheControl: 'max-age=9' }

function built(
  name: string,
  files: Record<string, string>,
  serve: ServeOptions = {},
  own: Record<string, string> = {},
): BuiltSite {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-join-'))
  dirs.push(root)
  const write = (dir: string, all: Record<string, string>) => {
    for (const [file, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, dir, file)), { recursive: true })
      writeFileSync(join(root, dir, file), text)
    }
  }
  const headers = headersFile({ headers: serve.static?.headers ?? [], immutable })
  write('client', own)
  write('server', { 'serve.json': JSON.stringify(serve) })
  write('static', { ...own, ...files, _headers: headers + (own._headers ?? '') })
  return {
    name,
    dir: join(root, 'static'),
    client: join(root, 'client'),
    serve: join(root, 'server/serve.json'),
    immutable,
  }
}

const read = (site: BuiltSite, file: string): string => readFileSync(join(site.dir, file), 'utf8')
const all = (site: BuiltSite): Record<string, string> =>
  Object.fromEntries(
    [...new Bun.Glob('**/*').scanSync({ cwd: site.dir, dot: true })]
      .sort()
      .map((file) => [file, read(site, file)]),
  )
const quiet = (): void => {}

test('the folder of the pages of an app', () => {
  expect(pagesFolder(['admin.html', 'admin/orders.html', '404.html', 'a.svg'])).toBe('/admin')
  expect(pagesFolder(['admin/index.html', 'admin/orders/index.html'])).toBe('/admin')
  expect(pagesFolder(['a/b/x.html', 'a/b/y/z.html'])).toBe('/a/b')
  expect(pagesFolder(['admin.html'])).toBe('/admin')
  expect(pagesFolder(['a/b.html'])).toBe('/a')
  expect(pagesFolder(['index.html', 'admin.html'])).toBe('')
  expect(pagesFolder(['admin.html', 'administrators.html'])).toBe('')
})

test('a path of a rule, for the folder', () => {
  expect(narrowed('/*', '/admin')).toBe('/admin')
  expect(narrowed('/', '/admin')).toBe('/admin')
  expect(narrowed('/admin/**', '/admin')).toBe('/admin/**')
  expect(narrowed('/a', '/a/b')).toBe('/a/b')
  expect(narrowed('/administrators', '/admin')).toBeUndefined()
  expect(narrowed('/api/*', '/admin')).toBeUndefined()
})

test('the header rules of an app count in its folder, and those of the site no longer', () => {
  const site = [
    { path: '/*', set: { 'Content-Security-Policy': 'site', 'X-Site': 'yes', Same: '1' } },
    { path: '/about', set: { 'X-About': 'yes' } },
  ]
  const app = [
    { path: '/*', set: { 'content-security-policy': 'app', Same: '1' } },
    { path: '/admin/**', set: { 'X-Robots-Tag': 'noindex' } },
    { path: '/other', set: { 'X-Other': 'yes' } },
  ]
  const rules = [...site, ...folderRules(site, app, '/admin')]
  for (const path of ['/admin', '/admin/orders'])
    expect(Object.fromEntries([...resolveHeaders(rules, path)].filter(([, v]) => v))).toEqual({
      'content-security-policy': 'app',
      same: '1',
      'x-robots-tag': 'noindex',
    })
  expect(resolveHeaders(rules, '/about').get('content-security-policy')).toBe('site')
  expect(headersFile({ headers: rules })).not.toContain('X-Other')
  // A host joins the values of two rules: the first policy is taken away before.
  expect(headersFile({ headers: rules })).toContain(
    '/admin/*\n  ! content-security-policy\n  content-security-policy: app\n  ! X-Site\n',
  )
  // The site says something else of a part of the folder: the app says it all again.
  const part = [...site, { path: '/admin/old', set: { Same: '2' } }]
  expect(
    resolveHeaders([...part, ...folderRules(part, app, '/admin')], '/admin/old').get('same'),
  ).toBe('1')
})

const PAGES = { 'admin.html': 'home', 'admin/orders.html': 'orders', '404.html': 'none here' }

test('an app goes into the build of the site, and out of it again', () => {
  const site = built(
    'web',
    { 'index.html': 'web', '404.html': 'none', '_fyrqo/both.js': '1', 'robots.txt': 'all' },
    {
      static: { headers: [{ path: '/*', set: { P: 'web' } }], endpoints: { '/feed': { a: 'b' } } },
    },
    { _redirects: '/old /new 301\n' },
  )
  const before = all(site)
  const serve = readFileSync(site.serve, 'utf8')
  const app = built(
    'admin',
    {
      ...PAGES,
      '_fyrqo/both.js': '1',
      '_fyrqo/own.js': '2',
      'robots.txt': 'nothing',
      'admin/plans': '[]',
    },
    {
      static: {
        headers: [{ path: '/*', set: { P: 'admin' } }],
        endpoints: { '/admin/plans': { 'content-type': 'application/json' } },
      },
    },
    {
      _headers: '# Ours\n/admin/orders\n  X-Own: yes\n/elsewhere\n  X-No: yes\n/*\n  X-All: yes\n',
      _redirects: '/admin/before /admin/orders 302\n/elsewhere / 302\n',
      'logo.svg': '<svg/>',
    },
  )
  const said: string[] = []
  joinSites(site, [app], (line) => said.push(line))
  const joined = all(site)
  expect(joined).toMatchObject({
    'index.html': 'web',
    '404.html': 'none',
    'admin.html': 'home',
    'admin/orders.html': 'orders',
    'admin/404.html': 'none here',
    '_fyrqo/own.js': '2',
    'robots.txt': 'all',
    'logo.svg': '<svg/>',
    _redirects: '/admin/before /admin/orders 302\n/old /new 301\n',
  })
  // Each path once, and what the app says for all of its pages is also there for its first one.
  expect(joined._headers).toBe(`/*
  P: web
/_fyrqo/*
  Cache-Control: max-age=9
/admin
  ! P
  P: admin
  X-All: yes
/admin/*
  ! P
  P: admin
  X-All: yes
/admin/plans
  content-type: application/json
# Ours
/admin/orders
  X-Own: yes
`)
  expect(said).toEqual(['admin → /admin of web: 7 files', 'also outside /admin: logo.svg'])
  expect(JSON.parse(readFileSync(site.serve, 'utf8')).static.endpoints).toEqual({
    '/feed': { a: 'b' },
    '/admin/plans': { 'content-type': 'application/json' },
  })

  joinSites(site, [app], quiet)
  expect(all(site)).toEqual(joined)
  joinSites(site, [], quiet)
  expect(all(site)).toEqual(before)
  expect(readFileSync(site.serve, 'utf8')).toBe(serve)
  expect(existsSync(join(site.dir, 'admin'))).toBe(false)
})

test('two sitemaps become one', () => {
  const map = (path: string, more = '') =>
    `<?xml version="1.0"?>\n<urlset xmlns="s"${more}>\n<url><loc>https://a.test${path}</loc></url>\n</urlset>\n`
  const site = built('web', { 'index.html': 'web', 'sitemap.xml': map('/') })
  const app = built('admin', { ...PAGES, 'sitemap.xml': map('/admin', ' xmlns:xhtml="x"') })
  joinSites(site, [app], quiet)
  expect(read(site, 'sitemap.xml')).toBe(
    '<?xml version="1.0"?>\n<urlset xmlns:xhtml="x" xmlns="s">\n<url><loc>https://a.test/</loc></url>\n<url><loc>https://a.test/admin</loc></url>\n</urlset>\n',
  )
})

test('an app without a folder of its own, and one whose files the site has, stop the build', () => {
  const site = built('web', { 'index.html': 'web', 'logo.svg': 'one' })
  const before = all(site)
  expect(() => joinSites(site, [built('admin', { 'index.html': 'a' })], quiet)).toThrow(
    "services.admin.into: the pages of admin need a folder of their own in web, and some are at the root. Name the folder in its routes: `routes: { include: ['/admin'] }`",
  )
  expect(() => joinSites(site, [built('admin', { ...PAGES, 'logo.svg': 'two' })], quiet)).toThrow(
    'web has files of its own there, or others by the same name:\n  logo.svg',
  )
  joinSites(site, [], quiet)
  expect(all(site)).toEqual(before)
  const own = built('web', { 'index.html': 'web', 'admin/help.html': 'help' })
  expect(() => joinSites(own, [built('admin', PAGES)], quiet)).toThrow('  admin/help.html')
})
