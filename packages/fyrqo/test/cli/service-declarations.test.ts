// What one app of a project sees of another's API (RFC 0055): two apps with compiler options and global types of their
// own, checked with the app's TypeScript after `fyrqo sync`.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadServices, writeServicesTypes } from '../../src/cli/service-run.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const BASE = {
  strict: true,
  target: 'esnext',
  module: 'preserve',
  jsx: 'preserve',
  jsxImportSource: 'fyrqo',
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  noEmit: true,
  types: [],
}
const CONFIG = `export default { services: {
  web: { entry: 'services/web/server.ts' },
  api: { entry: 'services/api/server.ts' },
} }`
/** The caller is the stricter one, and only the API has `Env`. */
const FILES = {
  'package.json': '{"type":"module"}',
  'fyrqo.config.ts': CONFIG,
  'tsconfig.json': JSON.stringify({ compilerOptions: BASE }),
  'lib/first.ts': 'export const first = (names: string[]): string => names[0]\n',
  'services/api/server.ts': 'export default {}\n',
  'services/api/tsconfig.json': JSON.stringify({
    extends: '../../tsconfig.json',
    include: ['.', '../../.fyrqo/services/api/types'],
  }),
  'services/api/env.d.ts': `export {}
interface Stock { read(id: string): Promise<{ id: string; count: number } | null> }
declare global { interface Env { STOCK: Stock } }
declare module 'fyrqo/router' { interface Platform { env: Env } }
`,
  'services/api/model.ts': `import { first } from '../../lib/first.ts'
export interface Item { id: string; name: string }
export const item = (id: string): Item => ({ id, name: first(['a']) })
`,
  'services/api/routes/items/[id]/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
const stockOf = (env: Env) => env.STOCK
export const GET = route(
  { params: s.object({ id: s.string() }), responses: { 200: s.object({ name: s.string() }) } },
  async (ctx) => {
    await stockOf(ctx.platform.env).read(ctx.params.id)
    return json({ name: 'a' })
  },
)
`,
  'services/api/routes/stock/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { item } from '../../model.ts'
export async function GET(ctx: RequestContext<'/stock'>) {
  const names = ['a']
  const name: string = names[0]
  return json({ item: item(name), found: await ctx.platform.env.STOCK.read(name) })
}
`,
  'services/web/server.ts': 'export default {}\n',
  'services/web/tsconfig.json': JSON.stringify({
    extends: '../../tsconfig.json',
    compilerOptions: { noUncheckedIndexedAccess: true },
    include: ['.', '../../.fyrqo/services/web/types', '../../.fyrqo/types/services.d.ts'],
    references: [{ path: '../../.fyrqo/services/api/tsconfig.client.json' }],
  }),
  'services/web/routes/+page.tsx': `import { createClient, type Services } from 'fyrqo/client'
import type { Item } from '../../api/model.ts'
const api = createClient<Services['api']>({ baseUrl: 'http://api' })
export async function loader() {
  const { name } = await api.get('/items/[id]', { params: { id: '1' } })
  const stock = await api.get('/stock')
  const item: Item = stock.item
  // @ts-expect-error what the handler found by its own Env is typed here too
  stock.found?.nope
  return { name: name satisfies string, item, count: stock.found?.count satisfies number | undefined }
}
export default () => <p>shop</p>
`,
}

const project = (files: Record<string, string> = {}, typescript = true): string =>
  linkFyrqo(create({ ...FILES, ...files }), { typescript })

async function sync(root: string): Promise<string[]> {
  const { app, services } = await loadServices(root, 'dev')
  return (await writeServicesTypes(app, services, true, true)).notes
}

/** What `tsc -p` says of the project in `dir`. The sources of Fyrqo, where its types are not built, are not the app's. */
function check(root: string, dir: string): string {
  const tsc = join(root, 'node_modules/typescript/bin/tsc')
  const { stdout } = Bun.spawnSync([process.execPath, tsc, '-p', dir], { cwd: root })
  return stdout
    .toString()
    .split(/^(?=\S)/m)
    .filter((error) => !error.startsWith('..'))
    .join('')
}

const read = (root: string, file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'))

describe('the declarations of an API for the other apps', () => {
  test('a caller needs neither its global types nor its compiler options (tsc)', async () => {
    const root = project()
    expect(await sync(root)).toEqual([])
    expect(check(root, 'services/api')).toBe('')
    expect(check(root, 'services/web')).toBe('')
    // The project that Fyrqo writes for the caller refers to the API by itself.
    expect(check(root, '.fyrqo/services/web')).toBe('')
    expect(read(root, '.fyrqo/services/web/tsconfig.json').references).toEqual([
      { path: '../api/tsconfig.client.json' },
    ])
    // Its own files alone: what both use stays the caller's to check.
    expect(read(root, '.fyrqo/services/api/tsconfig.client.json').files).toEqual([
      '../../../services/api/model.ts',
      '../../../services/api/routes/items/[id]/+server.ts',
      '../../../services/api/routes/stock/+server.ts',
    ])

    // Nothing changed: nothing is written.
    const state = join(root, '.fyrqo/services/api/declarations.json')
    const { mtimeMs } = statSync(state)
    await sync(root)
    expect(statSync(state).mtimeMs).toBe(mtimeMs)

    // Other options can mean other types.
    const options = join(root, 'services/api/tsconfig.json')
    writeFileSync(options, `${readFileSync(options, 'utf8')}\n`)
    await sync(root)
    const again = statSync(state).mtimeMs
    expect(again).not.toBe(mtimeMs)

    // A change of the schema is an error of the caller, and only there.
    const file = join(root, 'services/api/routes/items/[id]/+server.ts')
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('name:', 'title:'))
    await sync(root)
    expect(statSync(state).mtimeMs).not.toBe(again)
    const errors = check(root, 'services/web')
    expect(errors).toStartWith('services/web/routes/+page.tsx(5,11): error TS2339')
    expect(errors).toContain("'name' does not exist on type '{ title: string; }'")
    expect(errors).not.toContain('services/api')
  }, 120_000)

  test('an endpoint that answers with a global type of its app is said, not typed as `any`', async () => {
    const root = project({
      'services/api/env.d.ts': `${FILES['services/api/env.d.ts']}declare global { interface Shelf { at: string } }\n`,
      'services/api/routes/shelf/+server.ts': `import { json } from 'fyrqo/server'

const shelf = (): Shelf => ({ at: 'a1' })
export const GET = async () => json(shelf())
`,
    })
    const notes = await sync(root)
    expect(notes).toEqual([
      "api: services/api/routes/shelf/+server.ts has no declaration that other services can read (TS2304: Cannot find name 'Shelf'.), so they check the source of the endpoints that need it",
    ])
    const { files } = read(root, '.fyrqo/services/api/tsconfig.client.json')
    expect(files).toHaveLength(3)
    expect(files.join()).not.toContain('shelf')
    // The callers see what they saw before: the error, in the source.
    const errors = check(root, 'services/web')
    expect(errors).toMatch(/^services\/api\/routes\/shelf\/\+server\.ts\(\d+,\d+\): error TS2304/)
    expect(errors).not.toContain('items')
  }, 120_000)

  test('apps that share their routes are one program, and without TypeScript there are no declarations', async () => {
    const shared = project({
      'fyrqo.config.ts': `export default { services: {
        web: { routes: { exclude: ['/api'] } }, api: { routes: { include: ['/api'] } },
      } }`,
      'src/routes/api/+server.ts': FILES['services/api/routes/stock/+server.ts'].replace(
        '../../model',
        '../../../services/api/model',
      ),
    })
    const bare = project({}, false)
    for (const root of [shared, bare]) {
      expect(await sync(root)).toEqual([])
      expect(read(root, '.fyrqo/services/web/tsconfig.json').references).toBeUndefined()
      expect(existsSync(join(root, '.fyrqo/services/api/tsconfig.client.json'))).toBe(false)
    }
  })
})
