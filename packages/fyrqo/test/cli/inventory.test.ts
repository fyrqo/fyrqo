import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { sharedImports } from '../../src/cli/inventory.ts'
import { headerDifferences, pageScripts, scriptDifferences } from '../../src/server/inventory.ts'
import type {
  ClientManifest,
  ScriptInventory,
  SecurityReportOptions,
} from '../../src/spec/types.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const PAINT = `import { beforePaint, root } from 'fyrqo/before-paint'
export default beforePaint(() => {
  root().dataset.painted = 'yes'
})
`
const PREFS = `import { preference } from 'fyrqo/store'
export const textSize = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
`
const CARD = `import { textSize } from '../prefs.ts'
export function Card() {
  return <button onClick={() => (textSize.value = 'large')}>{textSize.value}</button>
}
`

/** A shop: `/` has no island, `/pay` has the card island; reader preferences and a before-paint module. */
const files = (security: object, app: object = {}): Record<string, string> => ({
  'fyrqo.config.ts': `export default ${JSON.stringify({ app: { beforePaint: ['./src/before-paint.ts'], ...app }, security })}\n`,
  'src/before-paint.ts': PAINT,
  'src/prefs.ts': PREFS,
  'src/components/Card.tsx': CARD,
  'src/routes/+page.tsx': `import { textSize } from '../prefs.ts'
export default function Home() {
  return <h1>{textSize.value}</h1>
}
`,
  'src/routes/pay/+page.tsx': `import { Card } from '../../components/Card.tsx'
export default function Pay() {
  return <Card />
}
`,
  'src/routes/api/ping/+server.ts': 'export const GET = () => new Response("pong")\n',
})

const read = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8'))

test('only static dependencies of distinct entry URLs can be shared preload candidates', () => {
  const direct = new Map([
    ['/a.js', ['/shared.js', '/a-only.js', '/other-entry.js']],
    ['/a-only.js', ['/shared.js', '/a.js']],
    ['/router.js', ['/shared.js', '/other-entry.js', '/large.js']],
    ['/other-entry.js', ['/large.js']],
  ])
  const manifest = {
    islands: { a: '/a.js', b: '/a.js', c: '/other-entry.js' },
    router: '/router.js',
    loader: '',
  }
  const sizes = ['a.js', 'router.js', 'shared.js', 'other-entry.js', 'large.js'].map((file) => ({
    file,
    bytes: file === 'large.js' ? 11 : 10,
  }))
  expect(sharedImports(manifest, direct, sizes, 0)).toBeUndefined()
  expect(sharedImports(manifest, direct, sizes, 9)).toBeUndefined()
  expect(sharedImports(manifest, direct, sizes, 10)).toEqual({
    '/a.js': { '/shared.js': 10 },
    '/router.js': { '/shared.js': 10 },
  })
})

test('production hints cover only shared static imports on this page, with integrity', async () => {
  const component = (name: string) => `import { use } from '../shared.ts'
    export function ${name}() {
      return <button onClick={() => { use(); void import('../lazy.ts') }}>${name}</button>
    }`
  const root = create({
    'fyrqo.config.ts': `import { securityHeaders } from ${JSON.stringify(Bun.resolveSync('../../src/cli/builtin-plugins.ts', import.meta.dir))}
      export default { assetsPrefix: '/files/', plugins: [securityHeaders({ sri: true })], app: { islands: { sharedPreloadBytes: 65536 } } }`,
    'src/shared.ts': 'export function use() { console.log("a shared operation") }',
    'src/lazy.ts': 'console.log("interaction required")',
    'src/components/First.tsx': component('First'),
    'src/components/Second.tsx': component('Second'),
    'src/routes/+page.tsx': `import { First } from '../components/First.tsx'
      import { Second } from '../components/Second.tsx'
      export default function Home() { return <><First client:load /><Second client:load /></> }`,
    'src/routes/other/+page.tsx': `import { First } from '../../components/First.tsx'
      import { Second } from '../../components/Second.tsx'
      export default function Other() { return <><First client:load /><Second client:idle /></> }`,
  })
  const result = await buildApp(root)
  const manifest = read<ClientManifest>(join(result.clientDir, '../server/manifest.json'))
  const app: { handler: (request: Request) => Promise<Response> } = await import(result.serverEntry)
  const page = (path: string) =>
    app.handler(new Request(`http://localhost${path}`)).then((r) => r.text())
  const both = await page('/')
  const one = await page('/other')
  const imports = new Set(
    Object.values(manifest.sharedImports ?? {}).flatMap((files) => Object.keys(files)),
  )
  expect(imports.size).toBeGreaterThan(0)
  for (const url of imports) {
    expect(url).toStartWith('/files/')
    expect(readFileSync(join(result.clientDir, url), 'utf8')).not.toContain('interaction required')
    const integrity = manifest.integrity?.[url]
    expect(integrity).toStartWith('sha384-')
    const hint = `<link rel="modulepreload" href="${url}" integrity="${integrity}">`
    expect(both.split(hint)).toHaveLength(2)
    expect(one).not.toContain(hint)
  }
})

describe('security/scripts.json', () => {
  test('every script each route can run, with its hash and why, and the security headers', async () => {
    const root = create(
      files(
        { preset: 'strict', scripts: { 'https://js.pay.example/v3': 'The card fields.' } },
        { navigation: 'client' },
      ),
    )
    const result = await buildApp(root)
    const out = join(result.clientDir, '..')
    const inventory = read<ScriptInventory>(join(out, 'security', 'scripts.json'))
    const manifest = read<{
      islands: Record<string, string>
      router: string
      integrity: Record<string, string>
    }>(join(out, 'server', 'manifest.json'))
    expect(inventory.version).toBe(1)
    expect(inventory.build).toMatch(/^[0-9a-z]+$/)
    const routes = inventory.routes ?? {}
    // Pages only: the endpoint renders no HTML of Fyrqo's.
    expect(Object.keys(routes).sort()).toEqual(['*', '/', '/pay'])
    const reasons = (route: string): string[] => [
      ...new Set((routes[route] ?? []).map((s) => s.reason)),
    ]
    expect(reasons('/').sort()).toEqual(
      ['app', 'before-paint', 'import-map', 'preference', 'router', 'streaming'].sort(),
    )
    expect(manifest).not.toHaveProperty('sharedImports')
    expect(reasons('/pay')).toContain('loader')
    expect(reasons('/pay')).toContain('island')
    // The island, the chunks it imports, each with the hash `integrity` checks; on `/pay` only.
    const [card = ''] = Object.values(manifest.islands)
    const island = routes['/pay']?.find((s) => s.src === card)
    expect(island).toEqual({ hash: manifest.integrity[card] ?? '', src: card, reason: 'island' })
    expect(routes['/']?.some((s) => s.src === card)).toBe(false)
    // `*`: every script of the build, the chunks the island and the router import included.
    const js = Object.keys(manifest.integrity).filter((url) => url.endsWith('.js'))
    expect(js.length).toBeGreaterThan(2)
    for (const url of js)
      expect(routes['*']?.find((s) => s.src === url)?.hash).toBe(manifest.integrity[url])
    expect(routes['/']?.find((s) => s.src === manifest.router)?.hash).toBe(
      manifest.integrity[manifest.router],
    )
    expect(routes['/']?.find((s) => s.reason === 'app')).toEqual({
      src: 'https://js.pay.example/v3',
      reason: 'app',
      why: 'The card fields.',
    })
    // Every inline script's hash is the one the CSP lists.
    const csp =
      result.headers
        .flatMap((r) => Object.entries(r.set))
        .find(([k]) => k === 'Content-Security-Policy')?.[1] ?? ''
    for (const s of routes['/pay'] ?? [])
      if (s.src === undefined) expect(csp).toContain(`'${s.hash}'`)
    expect(inventory.headers?.[0]?.set?.['Content-Security-Policy']).toBe(csp)
    expect(Object.keys(inventory.reasons ?? {})).toContain('before-paint')
    expect(inventory.unlisted?.[0]?.script).toContain('fyrqo-state')
    // The strict preset compares pages with it: the same inventory, in the options both runtimes read.
    const options = read<{ securityReport?: SecurityReportOptions }>(
      join(out, 'server', 'options.json'),
    )
    expect(options.securityReport).toEqual({ inventory })
    // The pages the app serves are what the inventory lists: no difference, so no report.
    const app: { handler: (r: Request) => Promise<Response> } = await import(result.serverEntry)
    for (const path of ['/', '/pay', '/missing']) {
      const res = await app.handler(
        new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } }),
      )
      const html = await res.text()
      const route = path === '/missing' ? '*' : path
      if (route !== '*') expect(html).toContain('<script')
      expect(await scriptDifferences(inventory, route, pageScripts(html))).toEqual([])
      expect(headerDifferences(inventory, path, res.headers)).toEqual([])
    }
  }, 120_000)

  test('written without the strict preset, but no page is compared; a URL turns reports on', async () => {
    const plain = await buildApp(create(files({})))
    const out = join(plain.clientDir, '..')
    expect(existsSync(join(out, 'security', 'scripts.json'))).toBe(true)
    expect(read<object>(join(out, 'server', 'options.json'))).not.toHaveProperty('securityReport')
    const url = await buildApp(
      create(files({ report: 'https://reports.example/fyrqo', reportMaxEntries: 50 })),
    )
    const options = read<{ securityReport?: SecurityReportOptions }>(
      join(url.clientDir, '..', 'server', 'options.json'),
    )
    expect(options.securityReport?.url).toBe('https://reports.example/fyrqo')
    // `security.reportMaxEntries`: the bound both runtimes read.
    expect(options.securityReport?.maxEntries).toBe(50)
    const off = await buildApp(create(files({ preset: 'strict', report: false })))
    expect(read<object>(join(off.clientDir, '..', 'server', 'options.json'))).not.toHaveProperty(
      'securityReport',
    )
  }, 180_000)

  test('a dev build has no inventory and compares nothing', async () => {
    const root = create(files({ preset: 'strict' }))
    const config = await loadConfig(root)
    const outDir = join(root, '.fyrqo', 'dev', 'test')
    await build(config, { dev: true, outDir, env: {} })
    expect(existsSync(join(outDir, 'security', 'scripts.json'))).toBe(false)
    expect(read<object>(join(outDir, 'server', 'options.json'))).not.toHaveProperty(
      'securityReport',
    )
  }, 120_000)
})

test('route sizes distinguish lazy chunks from static imports and count the router as served', async () => {
  const root = create({
    ...files({}, { navigation: 'client' }),
    'src/components/Card.tsx': `export function Card() {
     return <button onClick={() => import('./detail.ts').then(m => m.open())}>Show</button>
   }`,
    'src/components/detail.ts': 'export const open = () => alert("on demand")',
  })
  const result = await buildApp(root)
  const report = read<{
    routes: Record<
      string,
      { files: string[]; brotli: number; lazyFiles: number; lazyBrotli: number }
    >
  }>(join(root, '.fyrqo', 'sizes.json'))
  const pay = report.routes['/pay']
  expect(report.routes['/']?.lazyFiles).toBe(0)
  expect(pay?.lazyFiles).toBe(1)
  expect(pay?.lazyBrotli).toBeGreaterThan(0)
  expect(pay?.brotli).toBeGreaterThan(pay?.lazyBrotli ?? 0)
  for (const asset of result.sizes) {
    const content = readFileSync(join(result.clientDir, asset.file))
    expect(asset.bytes).toBe(content.byteLength)
  }
})
