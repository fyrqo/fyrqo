/**
 * Unused costs nothing (RFC 0017): an island's client JS holds the framework modules it uses and no others. Each
 * case builds an island as the app build does (the compiler, the framework's resolution, production's defines),
 * unminified so the bundle names each module it holds, and checks which of the framework's modules are there.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { frameworkResolver } from '../../src/cli/build.ts'
import { builtInEnv, fyrqoPlugin } from '../../src/compiler/index.ts'

const SRC = join(import.meta.dir, '..', '..', 'src')
const tmp = mkdtempSync(join(tmpdir(), 'fyrqo-unused-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

/** The framework modules (relative to `src`) the client bundle of an island with this code holds. */
async function modules(name: string, code: string, server = false): Promise<string[]> {
  const entry = join(tmp, `${name}.tsx`)
  writeFileSync(entry, code)
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format: 'esm',
    minify: false,
    define: builtInEnv(false),
    plugins: server
      ? [frameworkResolver(tmp)]
      : [frameworkResolver(tmp), fyrqoPlugin({ mode: 'dom', root: tmp })],
  })
  if (!result.success) throw new Error(result.logs.map((l) => l.message).join('\n'))
  const text = await (result.outputs[0] as Blob).text()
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

describe('unused costs nothing (RFC 0017)', () => {
  test('an island with a signal holds the reactive core and the DOM runtime, and nothing optional', async () => {
    const found = await modules('counter', COUNTER)
    expect(within(found, ['core/']).length).toBeGreaterThan(0)
    expect(within(found, ['dom/']).length).toBeGreaterThan(0)
    expect(within(found, Object.values(OPTIONAL).flat())).toEqual([])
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
