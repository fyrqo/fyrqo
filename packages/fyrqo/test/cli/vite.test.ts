import { afterAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { join } from 'node:path'
import { type FyrqoViteOptions, fyrqo } from '../../src/cli/vite.ts'
import { renderToString } from '../../src/cli/vite-server.ts'
import { BROWSER_DEFINE } from '../../src/compiler/index.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const root = join(import.meta.dir, 'app')
const config = { root, env: { DEV: true, BASE_URL: '/' }, envPrefix: ['PUBLIC_'] }

function plugin(options?: FyrqoViteOptions) {
  const p = fyrqo(options)
  p.configResolved(config)
  return p
}

test('Vite compiles each environment with stable ids and the same local runtime', () => {
  const seen: string[] = []
  const p = plugin({ onIslands: (id, names, mode) => seen.push([id, mode, ...names].join(':')) })
  const file = join(root, 'widgets', 'Count.tsx')
  const source = 'export function Count(){ return <button onClick={() => 1}>Tap</button> }'
  const client = p.transform(source, `${file}?t=12`)
  const server = p.transform(source, file, { ssr: true })
  expect(p.enforce).toBe('pre')
  expect(p.config().ssr.noExternal).toContain('fyrqo')
  // For the browser only: a server needs all of the core.
  expect(p.config().environments).toEqual({ client: { define: BROWSER_DEFINE } })
  expect(client?.code).toContain('virtual:fyrqo/dom')
  expect(client?.code).toContain('__fi_Count')
  expect(server?.code).toContain('virtual:fyrqo/ssr')
  expect(server?.code).toContain('widgets/Count.tsx')
  expect(p.resolveId('virtual:fyrqo/dom')).toEndWith(join('dom', 'index.ts'))
  expect(p.resolveId('virtual:fyrqo/ssr', file, { ssr: true })).toEndWith(
    join('server', 'runtime.ts'),
  )
  expect(p.resolveId('fyrqo')).toBeNull()
  expect(p.transform('export const c = <i/>', file)?.code).toContain('virtual:fyrqo/dom')
  expect(seen).toEqual([
    'widgets/Count.tsx:dom:Count',
    'widgets/Count.tsx:ssr:Count',
    'widgets/Count.tsx:dom',
  ])
})

test('an imported hook is followed through aliases, and an edit of it reaches its callers', () => {
  const seen: string[] = []
  const app = create({
    'src/cart.ts': "import { count } from './count'\nexport const useCart = () => count",
    'src/count.ts': 'export const count = { value: 1 }',
  })
  const p = fyrqo({ onIslands: (_id, names, mode) => seen.push([mode, ...names].join(' ')) })
  const alias = [{ find: '@', replacement: join(app, 'src') }]
  p.configResolved({ ...config, root: app, resolve: { alias } })
  const file = join(app, 'src', 'Cart.tsx')
  const compiled = (): string[] => {
    const source =
      "import { useCart } from '@/cart'\nexport const Cart = () => <p>{useCart().value}</p>"
    p.transform(source, file)
    p.transform(source, `${file}?t=1`, { ssr: true })
    return seen.splice(0)
  }
  const again = (edited: string, ...modules: string[]) =>
    p.hotUpdate.call(
      { environment: { moduleGraph: { getModulesByFile: (f: unknown) => [`module ${f}`] } } },
      { file: join(app, 'src', edited), modules },
    )
  expect(compiled()).toEqual(['dom', 'ssr'])
  const count = join(app, 'src', 'count.ts')
  const plain = readFileSync(count, 'utf8')
  writeFileSync(count, "import { signal } from 'fyrqo'\nexport const count = signal(1)")
  // The components of one build share what was read. Vite says when a file has changed.
  expect(compiled()).toEqual(['dom', 'ssr'])
  p.watchChange()
  expect(again('count.ts', 'count')).toEqual(['count', `module ${file}`])
  expect(again('cart.ts')).toEqual([`module ${file}`])
  expect(again('other.ts', 'other')).toBeUndefined()
  expect(compiled()).toEqual(['dom Cart', 'ssr Cart'])
  // `vite build --watch` starts a build for each change.
  writeFileSync(count, plain)
  p.buildStart()
  expect(compiled()).toEqual(['dom', 'ssr'])
})

test('only project JSX is compiled and the caller may select a subset', () => {
  const p = plugin({ include: (path) => path.startsWith('widgets/') })
  for (const file of [
    'Other.tsx',
    'widgets/a.css',
    'widgets/b.tsx?raw',
    'widgets/b.tsx?raw#part',
    'widgets/a.jsx?url',
    'widgets/node_modules/dep/a.tsx',
    '../a.tsx',
  ]) {
    expect(p.transform('invalid {', join(root, file))).toBeNull()
  }
  expect(p.transform('', '\0virtual:file.tsx')).toBeNull()
  expect(p.transform('export const x = <i/>', join(root, 'widgets/a.jsx'))?.code).toContain(
    'template',
  )
})

test('server-only boundaries are checked before skipping assets or excluded JSX', () => {
  const p = plugin({ serverOnly: ['api'], include: () => false })
  for (const file of [
    'api/data.ts',
    'src/server/db.ts?raw',
    'db.server.tsx',
    'db.server.mjs?url',
    '../outside.server.ts',
  ]) {
    expect(() => p.transform('', join(root, file))).toThrow('server-only')
    expect(p.transform('', join(root, file), { ssr: true })).toBeNull()
  }
  for (const name of [
    'fyrqo/server-only',
    'fyrqo/server-only?raw',
    'fyrqo/adapters/cloudflare/runtime',
    'fyrqo/server',
    'fyrqo/vite/server',
    'virtual:fyrqo/ssr',
  ]) {
    expect(() => p.resolveId(name)).toThrow('server-only')
    expect(() => p.resolveId(name, undefined, { ssr: true })).not.toThrow()
  }
})

test('Vite handles its own public variables and the compiler drops route-only reads first', () => {
  const p = plugin()
  const file = join(root, '+page.tsx')
  const source = `import { secret } from './access.server'
    export const loader = () => secret(process.env.SECRET)
    export function Page() { return <p>{import.meta.env.PUBLIC_URL}</p> }`
  expect(p.transform(source, file)?.code).not.toContain('SECRET')
  expect(p.transform(source, file)?.code).not.toContain('access.server')
  expect(p.transform(source, file, { ssr: true })?.code).toContain('SECRET')
  for (const read of ['process.env.SECRET', "import.meta.env['SECRET']"]) {
    expect(() => p.transform(`export const value = ${read}`, file)).toThrow('SECRET')
    expect(() => p.transform(`export const value = ${read}`, join(root, 'a.ts'))).toThrow('SECRET')
  }
  const script = 'process.env.NODE_ENV + import.meta.env.DEV + import.meta.env.SSR'
  expect(p.transform(script, join(root, 'a.ts'))).toBeNull()
})

test("the app's own `define`, files of other plugins and tests in Node may read any variable", () => {
  const file = join(root, 'src', 'a.ts')
  const read = (code: string, define: Record<string, string>, options?: FyrqoViteOptions) => {
    const p = fyrqo(options)
    p.configResolved({ ...config, define })
    return () => p.transform(`export const value = ${code}`, file)
  }
  const value = JSON.stringify('https://api.example')
  for (const key of ['process.env.API_URL', 'import.meta.env.API_URL']) {
    expect(read(key, {})).toThrow(
      `${key} is not a public Vite variable. For a value that everybody may read, set define: { '${key}': JSON.stringify(…) } in the Vite config, or give it a name with envPrefix (PUBLIC_)`,
    )
    expect(read(key, { [key]: value })).not.toThrow()
    expect(read(key, { [key.replace('.API_URL', '')]: '{}' })).not.toThrow()
    expect(read(key, {}, { include: (path) => path.startsWith('widgets/') })).not.toThrow()
  }
  const before = process.env.VITEST
  process.env.VITEST = 'true'
  try {
    expect(read('process.env.CI', {})).not.toThrow()
  } finally {
    if (before === undefined) delete process.env.VITEST
    else process.env.VITEST = before
  }
})

test('what a worker imports is held to the same rules', () => {
  const own = plugin({ serverOnly: ['backend'] })
    .config()
    .worker.plugins()
  expect(own.map((p) => p.name)).toEqual(['fyrqo'])
})

test('the source map leads to the line of the file as it was written', () => {
  const source = `import { signal } from 'fyrqo'
const start = 1

export function Count() {
  const count = signal(start)
  const fail = () => {
    throw new Error('here')
  }
  return (
    <p>
      <button
        onClick={fail}
      >
        {count.value}
      </button>
    </p>
  )
}

export const after = () => 'the end'
`
  const file = join(root, 'Count.tsx')
  const at = (text: string, part: string) =>
    text.slice(0, text.indexOf(part)).split('\n').length - 1
  for (const ssr of [false, true]) {
    const out = plugin().transform(source, file, { ssr })
    if (!out) throw new Error('Not compiled')
    const { sources, sourcesContent, names, mappings } = out.map
    expect([sources, sourcesContent]).toEqual([[file], [source]])
    const map = new SourceMap({
      version: 3,
      file,
      sourceRoot: '',
      sources,
      sourcesContent,
      names,
      mappings,
    })
    for (const part of ["Error('here')", "'the end'", 'signal(start)'])
      expect(map.findEntry(at(out.code, part), 40)).toMatchObject({
        originalSource: file,
        originalLine: at(source, part),
      })
  }
})

test('the Vite SSR helper escapes data in a separate render scope', async () => {
  expect(await renderToString(() => '<b>')).toBe('&lt;b&gt;')
  expect(await renderToString(() => 42)).toBe('42')
})
