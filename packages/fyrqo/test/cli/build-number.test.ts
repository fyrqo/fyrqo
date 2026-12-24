import { afterAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUILD_KEY } from '#config/keys'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { buildApp, island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const NEWS = island(
  "import { resource } from 'fyrqo/store'",
  "const news = async (): Promise<string[]> => (await fetch('/api/news')).json()",
).replace(
  'return <button onClick={() => {}}>Add</button>',
  "const { data } = resource(news, { cacheKey: 'news' })\n  return <button onClick={() => {}}>{data.value?.length}</button>",
)
const API = "export const GET = () => Response.json(['one'])\n"

/** The number that a page's loader gives the page before anything else, or `undefined`. */
function numberIn(loader: string | undefined): unknown {
  const line = loader?.slice(0, loader.indexOf(';'))
  const page: Record<symbol, unknown> = {}
  if (line?.startsWith('self[')) new Function('self', line)(page)
  return page[BUILD_KEY]
}

test('pages whose islands save what they fetched have the number of the browser code', async () => {
  const root = create({
    'src/routes/+page.tsx': PAGE,
    'src/routes/api/news/+server.ts': API,
    'src/components/Cart.tsx': NEWS,
  })
  const number = async (): Promise<unknown> => {
    const { serverEntry } = await buildApp(root)
    const text = readFileSync(join(serverEntry, '../manifest.json'), 'utf8')
    const { loader }: { loader: string } = JSON.parse(text)
    return numberIn(loader)
  }
  const first = await number()
  expect(first).toBeGreaterThan(0)
  // Another answer of the server alone: what was saved is still right for the code that reads it.
  writeFileSync(join(root, 'src/routes/api/news/+server.ts'), API.replace('one', 'two'))
  expect(await number()).toBe(first)
  writeFileSync(join(root, 'src/components/Cart.tsx'), NEWS.replace('?.length', '?.join()'))
  const second = await number()
  expect(second).toBeGreaterThan(0)
  expect(second).not.toBe(first)
  // Without `resource`, pages send no more than they need.
  const other = island("import { persisted } from 'fyrqo/store'", "const seen = persisted('n', 0)")
  writeFileSync(join(root, 'src/components/Cart.tsx'), other.replace('>Add<', '>{seen.value}<'))
  expect(await number()).toBe(undefined)
}, 30_000)

test('in development it follows each edit, also when the loader itself is used again', async () => {
  const root = create({ 'src/routes/+page.tsx': PAGE, 'src/components/Cart.tsx': NEWS })
  const config = await loadConfig(root, 'dev')
  const options = { dev: true, devClient: '', env: {} }
  const dir = (n: number): string => join(config.workDir, 'dev', String(n))
  const first = await build(config, { ...options, outDir: dir(1) })
  if (!first.devStyles) throw new Error('Missing styles')
  writeFileSync(join(root, 'src/components/Cart.tsx'), NEWS.replace('?.length', '?.join()'))
  const previous = { styles: first.devStyles, dir: first.clientDir }
  const next = await build(config, { ...options, outDir: dir(2), previous })
  const [a, b] = [first, next].map((r) => r.devStyles?.manifest.loader ?? '')
  expect(numberIn(a)).toBeGreaterThan(0)
  expect(numberIn(b)).toBeGreaterThan(0)
  expect(numberIn(a)).not.toBe(numberIn(b))
  expect(next.devStyles?.loader).toBe(first.devStyles.loader)
  expect(b?.split(String(BUILD_KEY.description)).length).toBe(2)
}, 30_000)
