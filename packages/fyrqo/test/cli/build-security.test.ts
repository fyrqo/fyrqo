import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const files = (sourcemap: unknown, extra: object = {}): Record<string, string> => ({
  'fyrqo.config.ts': `export default ${JSON.stringify({ ...(sourcemap === undefined ? {} : { sourcemap }), ...extra })}`,
  'src/components/Counter.tsx':
    "import { signal } from 'fyrqo'\nexport function Counter() {\n  const n = signal(0)\n  return <button onClick={() => n.value++}>{n.value}</button>\n}\n",
  'src/routes/+page.tsx':
    "import { Counter } from '../components/Counter.tsx'\nexport default function Home() {\n  return <Counter client:load />\n}\n",
})

const scan = (dir: string, pattern: string): string[] => [
  ...new Bun.Glob(pattern).scanSync({ cwd: dir }),
]

describe('sourcemap', () => {
  test("'hidden': maps outside what is served, and no file links one", async () => {
    const root = create(files('hidden'))
    const config = await loadConfig(root)
    await build(config, { env: {} })
    const client = join(config.outDir, 'client')
    expect(scan(client, '**/*.map')).toEqual([])
    const maps = scan(join(config.outDir, 'sourcemaps', 'client'), '**/*.map')
    expect(maps.length).toBeGreaterThan(0)
    for (const js of scan(client, '**/*.js'))
      expect(readFileSync(join(client, js), 'utf8')).not.toContain('sourceMappingURL')
  }, 60_000)

  test('off by default: no maps at all', async () => {
    const root = create(files(undefined))
    const config = await loadConfig(root)
    await build(config, { env: {} })
    expect(scan(config.outDir, '**/*.map')).toEqual([])
  }, 60_000)
})

describe('security.sri', () => {
  test('the hash of every script and stylesheet, an import map of the modules, the map in the CSP', async () => {
    const root = create(files(undefined, { security: { sri: true, csp: true } }))
    const config = await loadConfig(root)
    const result = await build(config, { env: {} })
    const manifest: { integrity: Record<string, string>; importMap: string; islands: object } =
      JSON.parse(readFileSync(join(config.outDir, 'server', 'manifest.json'), 'utf8'))
    const client = join(config.outDir, 'client')
    const scripts = scan(client, '**/*.js')
    expect(scripts.length).toBeGreaterThan(0)
    for (const file of scripts) {
      const url = `/${file}`
      const digest = new Bun.CryptoHasher('sha384')
        .update(readFileSync(join(client, file)))
        .digest('base64')
      expect(manifest.integrity[url]).toBe(`sha384-${digest}`)
    }
    expect(JSON.parse(manifest.importMap).integrity).toEqual(manifest.integrity)
    const csp = result.headers
      .flatMap((r) => Object.entries(r.set))
      .find(([k]) => k === 'Content-Security-Policy')
    const hash = new Bun.CryptoHasher('sha256').update(manifest.importMap).digest('base64')
    expect(csp?.[1]).toContain(`'sha256-${hash}'`)
  }, 60_000)
})

test('API-only builds leave out the browser code of layouts used for rules', async () => {
  const root = create({
    ...files(false, { backend: { routes: { include: ['/api'] } }, navigation: { mode: 'client' } }),
    'src/routes/+layout.tsx':
      "import {Counter} from '../components/Counter.tsx'; export default function Layout(){ return <Counter client:load/> }",
    'src/routes/api/+server.ts': "export function GET(){ return new Response('api') }",
    'src/app.css': 'body{color:red}',
  })
  const config = await loadConfig(root)
  await build(config, { env: {} })
  expect(scan(join(config.outDir, 'client'), '**/*.{js,css}')).toEqual([])
})

test('public source maps link to a valid adjacent map for every browser chunk', async () => {
  const config = await loadConfig(create(files(true)))
  await build(config, { env: {} })
  const client = join(config.outDir, 'client')
  const scripts = scan(client, '**/*.js')
  expect(scripts.length).toBeGreaterThan(0)
  for (const file of scripts) {
    const text = readFileSync(join(client, file), 'utf8')
    const ref = /\/\/# sourceMappingURL=(\S+)/.exec(text)?.[1]
    expect(ref).toBe(`${file.split('/').at(-1)}.map`)
    const map = JSON.parse(readFileSync(join(client, `${file}.map`), 'utf8'))
    expect(map.version).toBe(3)
    expect(map.sources.length).toBeGreaterThan(0)
  }
}, 60000)
