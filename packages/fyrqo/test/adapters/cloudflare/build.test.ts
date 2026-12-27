import { afterAll, expect, test } from 'bun:test'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { CLOUDFLARE_COMPATIBILITY_DATE } from '#config/defaults-hosts'
import {
  type CloudflareAdapterOptions,
  cloudflareAdapter,
} from '../../../src/adapters/cloudflare/index.ts'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

/** A built app as `fyrqo build` hands it to adapters: client files and a server entry. */
function app(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-cf-build-'))
  dirs.push(root)
  const outDir = join(root, 'dist')
  const clientDir = join(outDir, 'client')
  mkdirSync(join(clientDir, '_fyrqo'), { recursive: true })
  writeFileSync(join(clientDir, 'favicon.svg'), '<svg/>')
  writeFileSync(join(clientDir, 'about.html'), '<p>about</p>')
  writeFileSync(join(clientDir, '_fyrqo', 'a.js'), '')
  const serverEntry = join(outDir, 'server', 'index.js')
  mkdirSync(join(outDir, 'server'), { recursive: true })
  writeFileSync(
    serverEntry,
    `export const routes = [{ pattern: '/' }, { pattern: '/blog/[slug]' }]
export const options = { data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } } }
export const drivers = undefined
export async function handler(request, platform) {
  return new Response('env ' + JSON.stringify(platform?.env ?? null))
}
`,
  )
  writeFileSync(join(root, 'package.json'), '{ "name": "@acme/shop" }')
  for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text)
  return { root, outDir, clientDir, serverEntry }
}

async function run(
  a: ReturnType<typeof app>,
  options: CloudflareAdapterOptions = {},
  extra: Record<string, unknown> = {},
): Promise<string[]> {
  const logs: string[] = []
  await cloudflareAdapter(options).build({
    ...a,
    prerendered: ['/about'],
    log: (m) => logs.push(m),
    ...extra,
  })
  return logs
}

/** Every file under `dir`, relative and sorted. */
function tree(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name))
      else out.push(relative(dir, join(d, e.name)))
    }
  }
  walk(dir)
  return out.sort()
}

const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8'))

test('Workers: wrangler.json, worker/ and assets/, and the deploy redirect', async () => {
  const a = app()
  const logs = await run(a)
  const out = join(a.outDir, 'cloudflare')
  expect(tree(out)).toEqual([
    'assets/_fyrqo/a.js',
    'assets/_headers',
    'assets/about.html',
    'assets/favicon.svg',
    'worker/index.js',
    'wrangler.json',
  ])
  expect(json(join(out, 'wrangler.json'))).toEqual({
    name: 'shop',
    main: 'worker/index.js',
    compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    assets: {
      directory: 'assets',
      binding: 'ASSETS',
      run_worker_first: false,
      html_handling: 'drop-trailing-slash',
      not_found_handling: 'none',
    },
  })
  expect(json(join(a.root, '.wrangler', 'deploy', 'config.json'))).toEqual({
    configPath: '../../dist/cloudflare/wrangler.json',
  })
  expect(logs[0]).toBe('cloudflare: dist/cloudflare (Workers with static assets)')
  expect(logs).toContain(
    '  deploy: wrangler deploy (from the project root; it reads dist/cloudflare/wrangler.json)',
  )
  // The Worker passes env, ctx and cf on as `platform`.
  const worker = (await import(join(out, 'worker', 'index.js'))) as {
    default: { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> }
  }
  const res = await worker.default.fetch(new Request('https://x.dev/'), { A: 1 }, {})
  expect(await res.text()).toBe('env {"A":1}')
})

test("the app's wrangler.jsonc, flattened for one environment and merged", async () => {
  const a = app({
    'wrangler.jsonc': `// mine
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "shop",
  "compatibility_date": "2025-01-01",
  "kv_namespaces": [{ "binding": "KV", "id": "prod" }],
  "env": {
    "staging": {
      "kv_namespaces": [{ "binding": "KV", "id": "staging" }],
      "d1_databases": [{ "binding": "DB", "database_id": "s", "database_name": "m", "migrations_dir": "migrations" }],
    },
  },
}
`,
  })
  const logs = await run(a, { env: 'staging' })
  const config = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(config.name).toBe('shop-staging')
  expect(config.compatibility_date).toBe(CLOUDFLARE_COMPATIBILITY_DATE)
  expect(config.kv_namespaces).toEqual([{ binding: 'KV', id: 'staging' }])
  expect(config.d1_databases).toEqual([
    { binding: 'DB', database_id: 's', database_name: 'm', migrations_dir: '../../migrations' },
  ])
  expect('env' in config || '$schema' in config).toBe(false)
  expect(logs[0]).toBe(
    'cloudflare: dist/cloudflare (Workers with static assets, from wrangler.jsonc env.staging)',
  )
  expect(logs).toContain(
    `  note: compatibility_date 2025-01-01 raised to ${CLOUDFLARE_COMPATIBILITY_DATE}, the date this Fyrqo release is tested at`,
  )
})

test('CLOUDFLARE_ENV picks the environment (fyrqo build --cf-env)', async () => {
  const a = app({
    'wrangler.json': '{ "name": "shop", "env": { "preview": { "vars": { "A": "p" } } } }',
  })
  process.env.CLOUDFLARE_ENV = 'preview'
  try {
    await run(a)
  } finally {
    delete process.env.CLOUDFLARE_ENV
  }
  expect(json(join(a.outDir, 'cloudflare', 'wrangler.json')).vars).toEqual({ A: 'p' })
})

test("runWorkerFirst: 'routes' writes the route globs", async () => {
  const a = app()
  await run(a, { runWorkerFirst: 'routes' })
  const assets = json(join(a.outDir, 'cloudflare', 'wrangler.json')).assets as Record<
    string,
    unknown
  >
  expect(assets.run_worker_first).toEqual(['/', '/blog/*'])
})

/** What asks first for `path` with these `run_worker_first` rules: Cloudflare reads the exceptions (`!`) before the rest. */
function first(rules: unknown, path: string): 'worker' | 'files' {
  const list = Array.isArray(rules) ? rules.map(String) : []
  const takes = (rule: string): boolean =>
    new RegExp(`^${rule.split('*').map(RegExp.escape).join('.*')}$`).test(path)
  if (list.some((rule) => rule.startsWith('!') && takes(rule.slice(1)))) return 'files'
  return list.some(takes) ? 'worker' : 'files'
}

/** `run_worker_first` of a build with these routes, options and client files, checked by Cloudflare's rules for it. */
async function workerFirst(
  routes: { pattern: string; endpoint?: object }[],
  options: object = {},
  files: string[] = [],
): Promise<string[]> {
  const a = app()
  writeFileSync(
    a.serverEntry,
    `export const routes = ${JSON.stringify(routes)}
export const options = ${JSON.stringify(options)}
export const drivers = undefined
export async function handler() { return new Response('ok') }
`,
  )
  for (const file of files) {
    mkdirSync(join(a.clientDir, file, '..'), { recursive: true })
    writeFileSync(join(a.clientDir, file), '')
  }
  await run(a, { runWorkerFirst: 'routes' })
  const { assets } = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  const rules = (assets as { run_worker_first: string[] }).run_worker_first
  expect(rules.length).toBeLessThanOrEqual(100)
  expect(rules.filter((rule) => rule.length > 100)).toEqual([])
  const covered = rules.filter((rule) =>
    rules.some((r) => r !== rule && r.endsWith('*') && rule.startsWith(r.slice(0, -1))),
  )
  expect(covered).toEqual([])
  return rules
}

const es = {
  source: 'en',
  locales: [{ code: 'en' }, { code: 'es' }],
  routing: 'prefix-except-source',
  detect: ['url', 'header'],
  cookie: false,
  pathTranslations: {
    es: { '/docs/[slug]': '/documentacion/[slug]', '/about': '/acerca' },
  },
}

test("runWorkerFirst: 'routes' names a page's addresses in every language", async () => {
  const rules = await workerFirst(
    [
      { pattern: '/' },
      { pattern: '/about' },
      { pattern: '/docs/[slug]' },
      { pattern: '/api/users', endpoint: {} },
    ],
    { i18n: es },
    ['es/acerca.html', 'es/brochure.pdf'],
  )
  for (const path of ['/', '/about', '/docs/a', '/api/users', '/es', '/es/acerca'])
    expect([path, first(rules, path)]).toEqual([path, 'worker'])
  expect(first(rules, '/es/documentacion/a')).toBe('worker')
  for (const path of ['/_fyrqo/a.js', '/favicon.svg', '/es/brochure.pdf'])
    expect([path, first(rules, path)]).toEqual([path, 'files'])
})

test("runWorkerFirst: 'routes' leaves the files no route answers to Cloudflare, under a catch-all and over the limit", async () => {
  const files = ['_fyrqo/deep/b.css', 'images/a.png', 'images/deep/b.png', 'blog/2026/a.png']
  const kept = ['/_fyrqo/a.js', '/_fyrqo/deep/b.css', ...files.slice(1).map((file) => `/${file}`)]
  const dynamic = await workerFirst([{ pattern: '/' }, { pattern: '/[slug]' }], {}, files)
  const many = await workerFirst(
    Array.from({ length: 60 }, (_, i) => ({ pattern: `/p${i}/[id]` })),
    { i18n: { ...es, pathTranslations: undefined } },
    files,
  )
  for (const rules of [dynamic, many])
    for (const path of kept) expect([path, first(rules, path)]).toEqual([path, 'files'])
  for (const path of ['/', '/hello', '/_fyrqo/ch/chat'])
    expect([path, first(dynamic, path)]).toEqual([path, 'worker'])
  // A route wins over a file of the same name, as `/[slug]` over `/favicon.svg`.
  expect(first(dynamic, '/favicon.svg')).toBe('worker')
  expect(first(many, '/favicon.svg')).toBe('files')
  for (const path of ['/p0/a', '/es/p59/a'])
    expect([path, first(many, path)]).toEqual([path, 'worker'])
})

test('an app config that sets what Fyrqo owns fails the build, naming the key', async () => {
  const a = app({ 'wrangler.jsonc': '{ "name": "x", "main": "src/index.ts" }' })
  await expect(run(a)).rejects.toThrow('wrangler.jsonc: "main" is written by Fyrqo')
})

test('files whose name begins with a dot are uploaded as the servers serve them', async () => {
  for (const [target, folder] of [
    ['workers', 'cloudflare/assets'],
    ['pages', 'cloudflare'],
  ] as const)
    for (const dotfiles of [false, true]) {
      const a = app()
      for (const file of ['.env', '.git/config', 'docs/.draft', '.well-known/security.txt']) {
        mkdirSync(dirname(join(a.clientDir, file)), { recursive: true })
        writeFileSync(join(a.clientDir, file), 'text')
      }
      if (dotfiles)
        appendFileSync(a.serverEntry, 'export const serveOptions = { static: { dotfiles: true } }')
      await run(a, { target })
      const names = tree(join(a.outDir, folder)).filter((file) =>
        /(^|\/)\.(?!assetsignore)/.test(file),
      )
      const all = ['.env', '.git/config', '.well-known/security.txt', 'docs/.draft']
      expect(names).toEqual(dotfiles ? all : ['.well-known/security.txt'])
    }
})

test("Pages: today's single directory, plus wrangler.json (not uploaded)", async () => {
  const a = app({ 'wrangler.toml': 'name = "shop"\n[vars]\nA = "1"\n' })
  const logs = await run(a, { target: 'pages', dir: 'pages' })
  const out = join(a.outDir, 'pages')
  expect(tree(out)).toEqual([
    '.assetsignore',
    '_fyrqo/a.js',
    '_headers',
    '_routes.json',
    '_worker.js',
    'about.html',
    'favicon.svg',
    'wrangler.json',
  ])
  expect(readFileSync(join(out, '.assetsignore'), 'utf8')).toContain('wrangler.json\n')
  // Files before prerendered pages: over Cloudflare's limit, a page left out is still rendered by the Function.
  expect(json(join(out, '_routes.json')).exclude).toEqual(['/_fyrqo/*', '/favicon.svg', '/about'])
  expect(json(join(out, 'wrangler.json'))).toEqual({
    name: 'shop',
    pages_build_output_dir: '.',
    compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    vars: { A: '1' },
  })
  expect(json(join(a.root, '.wrangler', 'deploy', 'config.json'))).toEqual({
    configPath: '../../dist/pages/wrangler.json',
  })
  expect(logs[0]).toBe('cloudflare: dist/pages (Pages, from wrangler.toml)')
})

test('a _headers file with more rules than Cloudflare reads is said, with the first path it skips', async () => {
  // Two lines per rule (`/p0`, `/p0/*`), after the one of the build's own files.
  const headers = (count: number): Record<string, unknown> => ({
    headers: Array.from({ length: count }, (_, i) => ({ path: `/p${i}`, set: { 'X-A': 'b' } })),
  })
  for (const target of ['workers', 'pages'] as const) {
    const said = (await run(app(), { target }, headers(50))).filter((m) => m.includes('_headers'))
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('101 rules and Cloudflare reads the first 100')
    expect(said[0]).toContain('from /p49/* on')
    expect((await run(app(), { target }, headers(49))).join()).not.toContain('_headers')
  }
})

/** Who answers `url` on Pages: an excluded URL never reaches the Function (exclusions win over `include`). */
function answers(exclude: readonly string[], url: string): 'files' | 'function' {
  const excluded = exclude.some((rule) =>
    rule.endsWith('*') ? url.startsWith(rule.slice(0, -1)) : rule === url,
  )
  return excluded ? 'files' : 'function'
}

/** What the last `pagesExclude` build logged. */
let pagesLogs: string[] = []

/** A Pages build of an app with these routes and client files; `_routes.json`'s exclusions. */
async function pagesExclude(
  routes: string[],
  files: string[],
  extra: Record<string, unknown> = {},
  options = '{}',
): Promise<string[]> {
  const a = app()
  writeFileSync(
    a.serverEntry,
    `export const routes = ${JSON.stringify(routes.map((pattern) => ({ pattern })))}
export const options = ${options}
export const drivers = undefined
export async function handler() { return new Response('ok') }
`,
  )
  for (const file of files) {
    mkdirSync(join(a.clientDir, file, '..'), { recursive: true })
    writeFileSync(join(a.clientDir, file), '')
  }
  pagesLogs = await run(a, { target: 'pages' }, extra)
  const exclude = json(join(a.outDir, 'cloudflare', '_routes.json')).exclude
  return Array.isArray(exclude) ? exclude.map(String) : []
}

test('Pages: a nested assets prefix excludes its own folder, not the routes beside it', async () => {
  // The audit's app: the build's files under /brand/assets/, and a page the server renders at /brand/profile.
  const exclude = await pagesExclude(
    ['/', '/brand/profile'],
    ['brand/assets/fyrqo-router-abc.js', 'brand/assets/src/components/Cart-abc.js'],
    { assetsPrefix: '/brand/assets/' },
  )
  expect(exclude).toContain('/brand/assets/*')
  expect(exclude).not.toContain('/brand/*')
  expect(answers(exclude, '/brand/profile')).toBe('function')
  expect(answers(exclude, '/brand/assets/fyrqo-router-abc.js')).toBe('files')
  expect(answers(exclude, '/brand/assets/src/components/Cart-abc.js')).toBe('files')
})

test("Pages: a folder of files is the CDN's as a whole only when no route can match a URL in it", async () => {
  const routes = [
    '/',
    '/blog/[slug]',
    '/docs/[...path]',
    '/shop/[[category]]/items',
    '/api/users',
    '/[team]/settings/[tab]',
  ]
  const files = [
    'about.html',
    'blog/cover.png',
    'blog/media/a.png',
    'docs/img/a.png',
    'shop/items/a.png',
    'shop/sale/items/b.png',
    'api/schema.json',
    'images/a.png',
    'images/deep/b.png',
    'acme/settings/logo.png',
    'acme/other/logo.png',
    'fonts/a.woff2',
  ]
  const exclude = await pagesExclude(routes, files)
  // No route reaches these: one rule for the folder.
  for (const rule of ['/images/deep/*', '/blog/media/*', '/acme/other/*', '/shop/sale/items/*'])
    expect(exclude).toContain(rule)
  // A route reaches into these: their files one by one, and nothing wider.
  for (const rule of [
    '/blog/*',
    '/docs/*',
    '/docs/img/*',
    '/shop/*',
    '/shop/items/*',
    '/shop/sale/*',
    '/api/*',
    '/acme/*',
    '/acme/settings/*',
    // `/[team]/settings/[tab]` matches under any first folder.
    '/images/*',
    '/fonts/*',
  ])
    expect(exclude).not.toContain(rule)
  for (const file of files.filter((f) => f !== 'about.html'))
    expect([file, answers(exclude, `/${file}`)]).toEqual([file, 'files'])
  // Every URL a route matches reaches the Function, whatever files sit beside it.
  for (const url of [
    '/blog/hello',
    '/docs/img/guide',
    '/docs/a/b/c',
    '/shop/items',
    '/shop/sale/items',
    '/api/users',
    '/acme/settings/billing',
    '/images/settings/billing',
    '/fonts/settings/x',
  ])
    expect([url, answers(exclude, url)]).toEqual([url, 'function'])
})

test("Pages: with locales in the URL, a locale's folder is as open as the routes under its prefix", async () => {
  const exclude = await pagesExclude(
    ['/', '/brand/profile'],
    ['es/brand/assets/a.png', 'es/media/b.png', 'brand/assets/a.png', 'media/b.png'],
    {},
    JSON.stringify({ i18n: { ...es, pathTranslations: undefined } }),
  )
  expect(exclude).toEqual(
    expect.arrayContaining(['/es/brand/assets/*', '/es/media/*', '/brand/assets/*', '/media/*']),
  )
  for (const url of ['/es/brand/profile', '/brand/profile', '/es/brand', '/es'])
    expect([url, answers(exclude, url)]).toEqual([url, 'function'])
})

test('Pages: a folder of files beside the translated address of a route stays open', async () => {
  const exclude = await pagesExclude(
    ['/', '/docs/[slug]'],
    ['es/documentacion/logo.png', 'es/docs/logo.png', 'es/media/b.png'],
    {},
    JSON.stringify({ i18n: es }),
  )
  expect(exclude).toEqual(
    expect.arrayContaining(['/es/documentacion/logo.png', '/es/docs/logo.png', '/es/media/*']),
  )
  for (const url of ['/es/documentacion/intro', '/es/docs/intro', '/docs/intro'])
    expect([url, answers(exclude, url)]).toEqual([url, 'function'])
})

test('Pages: the files beside a page in the other languages are served with it, or none of them', async () => {
  const pages = Array.from({ length: 40 }, (_, i) => `/p${i}`)
  const written = pages.flatMap((page) => [`${page.slice(1)}.html`, `${page.slice(1)}.es.html`])
  const exclude = await pagesExclude(
    ['/', '/[slug]'],
    ['robots.txt', ...written],
    { prerendered: pages },
    JSON.stringify({ i18n: { ...es, routing: 'none', pathTranslations: undefined } }),
  )
  expect(answers(exclude, '/robots.txt')).toBe('files')
  // Cloudflare opens `/p0.es.html` at `/p0.es`.
  const each = pages.map((page) =>
    [page, `${page}.es.html`, `${page}.es`].map((url) => answers(exclude, url)).join(),
  )
  expect(new Set(each)).toEqual(new Set(['files,files,files', 'function,function,function']))
  expect(each[0]).toBe('files,files,files')
  expect(exclude.length).toBeLessThanOrEqual(90)
})

test('Pages: a file and a page are excluded by the address a browser asks for', async () => {
  const long = `/ar/${'%D8%AD'.repeat(17)}`
  const prerendered = ['/ar/%D8%AD%D9%88%D9%84', '/items/a%20b', '/items/a%3Ab', long]
  const picture = `images/${'é'.repeat(40)}.png`
  const exclude = await pagesExclude(
    ['/', '/items/[name]', '/images/[name]', '/%C3%BCber-uns/[name]'],
    [
      'ar/حول.html',
      'items/a b.html',
      'items/a%3Ab.html',
      `ar/${'ح'.repeat(17)}.html`,
      'résumé 1.pdf',
      'über-uns/logo.svg',
      picture,
    ],
    { prerendered },
  )
  for (const url of [
    '/ar/%D8%AD%D9%88%D9%84',
    '/items/a%20b',
    '/r%C3%A9sum%C3%A9%201.pdf',
    '/%C3%BCber-uns/logo.svg',
    encodeURI(`/${picture}`),
  ])
    expect([url, answers(exclude, url)]).toEqual([url, 'files'])
  for (const url of [
    // No file can be named after it: the Function renders the page.
    '/items/a%3Ab',
    // A rule has at most 100 characters: the Function renders what has no rule.
    long,
    '/%C3%BCber-uns/team',
    '/images/%C3%A9',
  ])
    expect([url, answers(exclude, url)]).toEqual([url, 'function'])
  expect(exclude.filter((rule) => rule.length > 100)).toEqual([])
})

test('Pages: over the rule limit, pages lose their rule before files, and a folder too large to list is one rule, with a warning', async () => {
  const numbered = (n: number, name: (i: number) => string): string[] =>
    Array.from({ length: n }, (_, i) => name(i))
  // 120 prerendered pages and three files: every file keeps its rule.
  const pages = numbered(120, (i) => `/p${i}`)
  const many = await pagesExclude(
    ['/', '/blog/[slug]'],
    ['robots.txt', 'blog/cover.png', ...pages.map((p) => `${p.slice(1)}.html`)],
    { prerendered: pages },
  )
  expect(many).toHaveLength(90)
  // The fixture's `about.html` is no prerendered page here: a file like the others.
  const fileRules = ['/_fyrqo/*', '/favicon.svg', '/robots.txt', '/blog/cover.png', '/about.html']
  expect(many.slice(0, 5).sort()).toEqual([...fileRules].sort())
  expect(many.slice(5)).toEqual(pages.slice(0, 85))
  expect(pagesLogs.filter((line) => line.includes('warning'))).toEqual([])

  // 120 files beside `/blog/[slug]`, and 3 beside `/shop/[id]`: only the folder that can't be listed is closed.
  const large = await pagesExclude(
    ['/', '/blog/[slug]', '/shop/[id]'],
    [...numbered(120, (i) => `blog/${i}.png`), ...numbered(3, (i) => `shop/${i}.png`)],
  )
  expect(large).toContain('/blog/*')
  expect(large).not.toContain('/shop/*')
  expect(answers(large, '/shop/42')).toBe('function')
  for (const file of ['/blog/0.png', '/blog/119.png', '/shop/2.png'])
    expect([file, answers(large, file)]).toEqual([file, 'files'])
  expect(pagesLogs.filter((line) => line.includes('warning'))).toEqual([
    'cloudflare: warning: /blog/ has more files than _routes.json can list one by one (90 rules), so Pages serves the whole folder as files: no route is reached under /blog/. Keep files and routes in folders of their own, or use the Workers target.',
  ])
})

test('Rust runtime: the Wasm Worker goes in worker/, with the crate and src/worker.ts entries', async () => {
  const a = app({
    'wrangler.jsonc': JSON.stringify({
      name: 'shop',
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      triggers: { crons: ['0 3 * * *'] },
    }),
  })
  mkdirSync(join(a.root, 'src'))
  writeFileSync(
    join(a.root, 'src', 'worker.ts'),
    'export async function email() {}\nexport class Flow {}\n',
  )
  let given: { user?: { file: string; module: string; handlers: string[] } } | undefined
  await run(
    a,
    {},
    {
      backend: { runtime: 'rust' },
      rust: {
        worker: async (out: string, options?: typeof given) => {
          given = options
          mkdirSync(join(out, '_worker.js'), { recursive: true })
          writeFileSync(join(out, '_worker.js', 'index.js'), 'export default {}')
          writeFileSync(join(out, '_worker.js', 'index.wasm'), '')
          // The crate's #[durable_object] Counter and #[fyrqo::scheduled] satisfy the config.
          return { bytes: 0, classes: ['Counter'], handlers: ['scheduled'] }
        },
      },
    },
  )
  const out = join(a.outDir, 'cloudflare')
  expect(existsSync(join(out, '_worker.js'))).toBe(false)
  expect(tree(join(out, 'worker'))).toEqual(['index.js', 'index.wasm'])
  expect(given?.user?.file).toBe(join('src', 'worker.ts'))
  expect(given?.user?.handlers).toEqual(['email'])
  // The bundled module configures platformContext, then re-exports the file.
  const module = readFileSync(given?.user?.module ?? '', 'utf8')
  expect(module).toContain('configure(options)')
  expect(module).toContain(`export * from ${JSON.stringify(join(a.root, 'src', 'worker.ts'))}`)
})

test('a Worker holds no SQLite driver, and an app that names one is told what to use', async () => {
  const a = app()
  const data = JSON.stringify(Bun.resolveSync('#data', import.meta.dir))
  writeFileSync(
    a.serverEntry,
    `import { createData } from ${data}
export const routes = []
export const options = {}
export const drivers = undefined
const { db, kv } = createData({ db: { driver: 'sqlite' }, kv: { driver: 'sqlite' } })
export const handler = async () => {
  const said = [db.query('SELECT 1'), db.batch([]), kv.get('a')].map((p) => p.catch((e) => e.message))
  return Response.json(await Promise.all(said))
}
`,
  )
  await run(a)
  const file = join(a.outDir, 'cloudflare', 'worker', 'index.js')
  expect(readFileSync(file, 'utf8')).not.toContain('PRAGMA')
  const { default: worker } = await import(file)
  const instead = (driver: string): string =>
    `The \`sqlite\` driver does not run on Cloudflare Workers. Use \`${driver}\` in fyrqo.config.ts, with a binding.`
  const answer: Response = await worker.fetch(new Request('http://app.test/'), {}, {})
  expect(await answer.json()).toEqual([instead('d1'), instead('d1'), instead('cloudflare-kv')])
})

test('src/worker.ts: its classes and handlers join the Worker, with platformContext', async () => {
  const runtime = join(
    import.meta.dir,
    '..',
    '..',
    '..',
    'src',
    'adapters',
    'cloudflare',
    'runtime.ts',
  )
  const a = app({
    'wrangler.jsonc': JSON.stringify({
      name: 'shop',
      kv_namespaces: [{ binding: 'KV', id: 'x' }],
      durable_objects: { bindings: [{ name: 'COUNTER', class_name: 'Counter' }] },
      queues: { consumers: [{ queue: 'jobs' }] },
    }),
  })
  mkdirSync(join(a.root, 'src'))
  writeFileSync(
    join(a.root, 'src', 'worker.ts'),
    `import { platformContext } from ${JSON.stringify(runtime)}
export class Counter {}
export async function queue(batch: { messages: { body: string }[] }, env: Record<string, unknown>) {
  const { kv } = platformContext(env)
  for (const m of batch.messages) await kv.set('last', m.body)
}
`,
  )
  await run(a)
  const worker = (await import(join(a.outDir, 'cloudflare', 'worker', 'index.js'))) as {
    Counter: unknown
    default: { queue: (b: unknown, env: unknown) => Promise<void> }
  }
  expect(typeof worker.Counter).toBe('function')
  const put: [string, string][] = []
  const KV = { put: async (k: string, v: string) => void put.push([k, v]) }
  await worker.default.queue({ messages: [{ body: 'job-1' }] }, { KV })
  // The app's data options (kv on the KV binding) reached platformContext through the entry.
  expect(put).toEqual([['last', '"job-1"']])
})

test('src/worker.ts: config checks, and cloudflare:* imports left to the platform', async () => {
  const a = app({ 'wrangler.json': '{ "name": "x", "triggers": { "crons": ["* * * * *"] } }' })
  mkdirSync(join(a.root, 'src'))
  writeFileSync(
    join(a.root, 'src', 'worker.ts'),
    "import { DurableObject } from 'cloudflare:workers'\nexport class Counter extends DurableObject {}\n",
  )
  await expect(run(a)).rejects.toThrow(
    'triggers.crons is set, but src/worker.ts has no `scheduled`',
  )
  writeFileSync(join(a.root, 'wrangler.json'), '{ "name": "x" }')
  await run(a)
  const code = readFileSync(join(a.outDir, 'cloudflare', 'worker', 'index.js'), 'utf8')
  expect(code).toContain('cloudflare:workers')
  await expect(run(a, { target: 'pages' })).rejects.toThrow("needs target 'workers'")
})

test('channels: the FyrqoChannels Durable Object, its binding and its declaration', async () => {
  const a = app({ 'wrangler.jsonc': '{ "name": "shop" }' })
  writeFileSync(
    a.serverEntry,
    `${readFileSync(a.serverEntry, 'utf8')}export const channels = { chat: { async join() {} } }
export const checksChannels = true
`,
  )
  await run(a)
  const config = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(config.durable_objects).toEqual({
    bindings: [{ name: 'FYRQO_CHANNELS', class_name: 'FyrqoChannels' }],
  })
  expect(config.exports).toEqual({ FyrqoChannels: { type: 'durable-object', storage: 'sqlite' } })
  const worker = (await import(join(a.outDir, 'cloudflare', 'worker', 'index.js'))) as {
    FyrqoChannels: unknown
  }
  expect(typeof worker.FyrqoChannels).toBe('function')

  // An app on `migrations` gets one more; `realtime: 'isolate'` adds nothing.
  writeFileSync(
    join(a.root, 'wrangler.jsonc'),
    '{ "name": "shop", "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Counter"] }], "durable_objects": { "bindings": [{ "name": "C", "class_name": "Counter", "script_name": "other" }] } }',
  )
  const logs = await run(a)
  const migrated = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(migrated.migrations).toEqual([
    { tag: 'v1', new_sqlite_classes: ['Counter'] },
    { tag: 'fyrqo-channels-v1', new_sqlite_classes: ['FyrqoChannels'] },
  ])
  expect(migrated.exports).toBeUndefined()
  expect(logs.some((l) => l.includes('fyrqo-channels-v1'))).toBe(true)
  await run(a, { realtime: 'isolate' })
  const isolate = json(join(a.outDir, 'cloudflare', 'wrangler.json'))
  expect(JSON.stringify(isolate)).not.toContain('FyrqoChannels')
})

test('`worker` names the Worker module: built from there, named in messages, and kept out of browser code', async () => {
  const a = app({ 'wrangler.json': '{ "name": "x", "triggers": { "crons": ["* * * * *"] } }' })
  mkdirSync(join(a.root, 'src', 'cf'), { recursive: true })
  // A `src/worker.ts` that is not the Worker module any more: an ordinary file.
  writeFileSync(join(a.root, 'src', 'worker.ts'), 'export class Ignored {}\n')
  writeFileSync(join(a.root, 'src', 'cf', 'entry.ts'), 'export class Counter {}\n')
  const options = { worker: 'cf/entry.ts' }
  await expect(run(a, options)).rejects.toThrow(
    `triggers.crons is set, but ${join('src', 'cf', 'entry.ts')} has no \`scheduled\``,
  )
  writeFileSync(
    join(a.root, 'src', 'cf', 'entry.ts'),
    'export class Counter {}\nexport async function scheduled() {}\n',
  )
  await run(a, options)
  const worker = (await import(join(a.outDir, 'cloudflare', 'worker', 'index.js'))) as {
    Counter?: unknown
    Ignored?: unknown
    default: { scheduled?: unknown }
  }
  expect(typeof worker.Counter).toBe('function')
  expect(typeof worker.default.scheduled).toBe('function')
  expect(worker.Ignored).toBeUndefined()
  // What `fyrqo build` guards against imports from islands.
  expect(cloudflareAdapter(options).serverOnly).toEqual(['cf/entry.ts'])
  expect(cloudflareAdapter().serverOnly).toEqual(['worker.ts'])
})

test('`maxGzip` reaches the Rust Worker build, on Workers and on Pages', async () => {
  const given: (number | undefined)[] = []
  const rust = {
    backend: { runtime: 'rust' },
    rust: {
      worker: async (out: string, options?: { maxGzip?: number }) => {
        given.push(options?.maxGzip)
        mkdirSync(join(out, '_worker.js'), { recursive: true })
        writeFileSync(join(out, '_worker.js', 'index.js'), 'export default {}')
        return { bytes: 0, classes: [], handlers: [] }
      },
    },
  }
  await run(app(), { maxGzip: 10 * 1024 * 1024 }, rust)
  await run(app(), { maxGzip: 10 * 1024 * 1024, target: 'pages' }, rust)
  await run(app(), {}, rust)
  expect(given).toEqual([10 * 1024 * 1024, 10 * 1024 * 1024, undefined])
})

test('the deployment is only written to a folder of its own inside outDir', async () => {
  const a = app()
  mkdirSync(join(a.root, 'src'))
  writeFileSync(join(a.root, 'src', 'keep.txt'), 'mine')
  for (const dir of ['../src', '..', '.'])
    await expect(run(a, { dir })).rejects.toThrow(`dir "${dir}" must be a folder inside outDir`)
  expect(existsSync(join(a.root, 'src', 'keep.txt'))).toBe(true)
  expect(existsSync(a.serverEntry)).toBe(true)
})
