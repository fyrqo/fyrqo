/**
 * Unused costs nothing (RFC 0017): an island's client JS holds the framework modules it uses and no others. Each
 * case builds an island as the app build does (the compiler, the framework's resolution, production's defines), with
 * its names and comments kept so the bundle names each module it holds, and checks which of the framework's are there.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { frameworkResolver } from '../../src/cli/build.ts'
import { BROWSER_DEFINE, builtInEnv, fyrqoPlugin } from '../../src/compiler/index.ts'

const SRC = join(import.meta.dir, '..', '..', 'src')
const tmp = mkdtempSync(join(tmpdir(), 'fyrqo-unused-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

/**
 * The client bundle of an island with this code, or of a file of the framework's (`code`: its path). `server`: the
 * bundle of a server entry instead. `define`: what the build of another app writes.
 */
async function bundle(
  name: string,
  code: string,
  server = false,
  define: Record<string, string> = {},
): Promise<string> {
  const file = code.startsWith(SRC)
  const entry = file ? code : join(tmp, `${name}.tsx`)
  if (!file) writeFileSync(entry, code)
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format: 'esm',
    minify: { syntax: true },
    // These switches match an app without path translations or per-page locale restrictions.
    define: {
      ...builtInEnv(false),
      ...(server ? {} : BROWSER_DEFINE),
      __FYRQO_I18N_ON__: 'false',
      __FYRQO_I18N_PATHS__: 'false',
      __FYRQO_I18N_PAGES__: 'false',
      __FYRQO_I18N_ONE_ADDRESS__: 'false',
      ...define,
    },
    plugins: server
      ? [frameworkResolver(tmp)]
      : [frameworkResolver(tmp), fyrqoPlugin({ mode: 'dom', root: tmp })],
  })
  if (!result.success) throw new Error(result.logs.map((l) => l.message).join('\n'))
  return (result.outputs[0] as Blob).text()
}

/** The framework modules (relative to `src`) that bundle holds. */
async function modules(
  name: string,
  code: string,
  server = false,
  define?: Record<string, string>,
): Promise<string[]> {
  const text = await bundle(name, code, server, define)
  // Bun heads each module's code with a comment naming its file, relative to where the build runs.
  const files = [...text.matchAll(/^\/\/ (\S+\.tsx?)$/gm)].map((m) =>
    join(process.cwd(), m[1] ?? ''),
  )
  return files.filter((f) => f.startsWith(SRC)).map((f) => relative(SRC, f).split('\\').join('/'))
}

/** The modules of `found` in one of `areas` (a folder, `dom/`, or one file, `dom/router.ts`). */
const within = (found: string[], areas: readonly string[]): string[] =>
  found.filter((f) => areas.some((a) => (a.endsWith('/') ? f.startsWith(a) : f === a)))

/** What no island has unless its code imports it: each optional part of the framework. */
const OPTIONAL = {
  store: ['store/'],
  router: ['dom/router.ts'],
  i18n: ['i18n/'],
  image: ['image/'],
  realtime: ['realtime/'],
  fmt: ['fmt/'],
  // Server and build code never reaches the browser.
  server: ['server/', 'serve/', 'data/', 'router/', 'openapi/', 'adapters/', 'cli/', 'compiler/'],
} as const

const COUNTER = `import { signal } from 'fyrqo'
export default function Counter() {
  const n = signal(0)
  return <button type="button" onClick={() => n.value++}>{n.value}</button>
}
`

/** What of the reactive core only a server needs, by the functions only that has. */
const SERVER_CORE = ['standIn', 'asks', 'follow', 'unfollow', 'within'] as const

describe('unused costs nothing (RFC 0017)', () => {
  test('an island with a signal holds the reactive core and the DOM runtime, and nothing optional', async () => {
    const found = await modules('counter', COUNTER)
    expect(within(found, ['core/']).length).toBeGreaterThan(0)
    expect(within(found, ['dom/']).length).toBeGreaterThan(0)
    expect(within(found, Object.values(OPTIONAL).flat())).toEqual([])
  })

  test('its core has none of what only a server needs, and a server entry has it all', async () => {
    const island = await bundle('counter-core', COUNTER)
    const server = await bundle('server-core', serverEntry('', ''), true)
    for (const name of SERVER_CORE) {
      expect(island, name).not.toContain(`function ${name}(`)
      expect(server, name).toContain(`function ${name}(`)
    }
  })

  const cases: { name: string; code: string; uses: (keyof typeof OPTIONAL)[] }[] = [
    {
      name: 'store',
      code: `import { defineStore, useStore } from 'fyrqo/store'
import { signal } from 'fyrqo'
const prefs = defineStore('prefs', () => ({ open: signal(false) }), { persist: true })
export default function Panel() {
  const p = useStore(prefs)
  return <button type="button" onClick={() => (p.open.value = !p.open.value)}>{String(p.open.value)}</button>
}
`,
      uses: ['store'],
    },
    {
      name: 'i18n',
      code: `import { t } from 'fyrqo/i18n'
export default function Hello() {
  return <p>{t('hello')}</p>
}
`,
      uses: ['i18n'],
    },
    {
      name: 'image',
      code: `import { Image } from 'fyrqo/image'
export default function Photo() {
  return <Image src="/a.jpg" alt="" width={10} height={10} />
}
`,
      uses: ['image'],
    },
    {
      name: 'fmt',
      code: `import { number } from 'fyrqo/fmt'
export default function Count() {
  return <p>{number(1234)}</p>
}
`,
      uses: ['fmt'],
    },
  ]

  for (const c of cases) {
    test(`an island that imports ${c.name} holds it, and none of the other optional parts`, async () => {
      const found = await modules(c.name, c.code)
      for (const used of c.uses)
        expect(within(found, OPTIONAL[used]).length, used).toBeGreaterThan(0)
      const others = Object.entries(OPTIONAL)
        .filter(([k]) => !c.uses.some((u) => u === k))
        .flatMap(([, areas]) => areas)
      expect(within(found, others)).toEqual([])
    })
  }

  test('the client router holds the choice of a page’s file where languages share its address, and no translations', async () => {
    const router = join(SRC, 'dom/router.ts')
    const css = { __FYRQO_CSS_SPLIT__: 'false' }
    expect(within(await modules('router', router, false, css), OPTIONAL.i18n)).toEqual([])
    // Nor what an app with `i18n` needs at a change of language: its hooks and the texts of islands.
    const hooks = /SWAP_KEY\]|\[data-l\]/
    expect(await bundle('router', router, false, css)).not.toMatch(hooks)
    const translated = { ...css, __FYRQO_I18N_ON__: 'true' }
    expect(await bundle('router', router, false, translated)).toMatch(hooks)
    const found = await modules('router-one-address', router, false, {
      ...css,
      __FYRQO_I18N_ONE_ADDRESS__: 'true',
      __FYRQO_I18N_FILES__: '{}',
    })
    expect(within(found, OPTIONAL.i18n).sort()).toEqual([
      'i18n/choose.ts',
      'i18n/files.ts',
      'i18n/resolve.ts',
    ])
    expect(within(found, OPTIONAL.server)).toEqual([])
  })
})

/** A server entry as the build writes it (`createApp` of the generated `server-entry.js`), with `extra` passed in. */
const serverEntry = (
  imports: string,
  extra: string,
): string => `import { createHandler } from '@fyrqo/server'
${imports}
const routes = []
export const app = createHandler({ routes, manifest: { islands: {}, loader: '' }${extra} })
`

describe('unused costs nothing on the server (RFC 0017, RFC 0031)', () => {
  test('an app without plugins, onStart or onStop bundles none of their code', async () => {
    const found = await modules('server-plain', serverEntry('', ''), true)
    expect(found).toContain('server/handler.ts')
    expect(within(found, ['server/plugins.ts', 'router/plugins.ts'])).toEqual([])
  })

  test('the entry of an app that has them passes them in, and only then are they there', async () => {
    const found = await modules(
      'server-plugins',
      serverEntry(
        "import { definePlugin, pluginHost, serverLifecycle } from '@fyrqo/server'",
        ", plugins: pluginHost([definePlugin({ name: 'a' })], routes), lifecycle: serverLifecycle",
      ),
      true,
    )
    expect(within(found, ['server/plugins.ts'])).toEqual(['server/plugins.ts'])
  })
})

/** The server code a bundle of `code` holds (unminified, so its functions keep their names), as the build bundles it. */
async function serverBundle(name: string, code: string): Promise<string> {
  const entry = join(tmp, `${name}.ts`)
  writeFileSync(entry, code)
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'bun',
    format: 'esm',
    minify: false,
    define: builtInEnv(false),
    plugins: [frameworkResolver(tmp)],
  })
  if (!result.success) throw new Error(result.logs.map((l) => l.message).join('\n'))
  return (result.outputs[0] as Blob).text()
}

/** Each built-in plugin's code (RFC 0031 §1), by a function only it has. */
const BUILTIN_CODE = {
  cors: 'function preflight(',
  rateLimit: 'async function checkRateLimits(',
  cache: 'async function purgeCdn(',
  etag: 'function etagOf(',
  securityHeaders: 'function checkPage(',
} as const

describe('the built-in plugins cost nothing unless the app uses them (RFC 0031 §1)', () => {
  const app = (imports: string, builtins: string) =>
    `import { createAppHandler } from '@fyrqo/server'
${imports}
export const app = createAppHandler({ routes: [], manifest: { islands: {}, loader: '' }${builtins} })
`

  test('the handler of an app without them (the entry the build writes) holds none of their code', async () => {
    const text = await serverBundle('builtins-none', app('', ''))
    for (const [name, fn] of Object.entries(BUILTIN_CODE))
      expect(text.includes(fn), name).toBe(false)
  })

  test('each one is there when the entry passes it in, and the others are not', async () => {
    const exports = {
      cors: 'corsCode',
      rateLimit: 'rateLimitCode',
      cache: 'cdnCode',
      etag: 'etagCode',
      securityHeaders: 'securityCode',
    } as const
    for (const [name, code] of Object.entries(exports)) {
      const text = await serverBundle(
        `builtins-${name}`,
        app(`import { ${code} } from '@fyrqo/server'`, `, builtins: { ${name}: ${code} }`),
      )
      for (const [other, fn] of Object.entries(BUILTIN_CODE))
        expect(text.includes(fn), `${name}: ${other}`).toBe(other === name)
    }
  })

  test('createHandler, for apps made by hand, holds them all', async () => {
    const text = await serverBundle(
      'builtins-all',
      `import { createHandler } from '@fyrqo/server'
export const app = createHandler({ routes: [], manifest: { islands: {}, loader: '' } })
`,
    )
    for (const [name, fn] of Object.entries(BUILTIN_CODE))
      expect(text.includes(fn), name).toBe(true)
  })

  test("the production server holds compression's code only when the entry passes it", async () => {
    const host = (imports: string, extra: string) =>
      `import { serveBun } from '@fyrqo/serve/bun'
${imports}
export const run = () => serveBun(() => new Response('ok'), { compression: true${extra} }, [])
`
    const without = await serverBundle('serve-plain', host('', ''))
    expect(without.includes('function compressor(')).toBe(false)
    const withIt = await serverBundle(
      'serve-compress',
      host("import { compressor } from '@fyrqo/serve/compress'", ', compress: compressor'),
    )
    expect(withIt.includes('function compressor(')).toBe(true)
  })
})
