import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildMetafile } from 'bun'
import { serverOnlyMessage, serverOnlyReaches } from '../../src/cli/boundary.ts'
import { buildApp, buildError, island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const FIX =
  "  Load the data in the page's loader and pass what the island needs as props, or fetch it from an endpoint."

/** Every file under `dir`, as one text. */
function textOf(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'))
    .join('\n')
}

describe('server-only modules (RFC 0015)', () => {
  test('an island that imports a .server.ts file fails the build, with the chain and the fix', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { db } from '../lib/db.server.ts'",
        'export const rows = db',
      ),
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
    })
    expect(await buildError(root)).toBe(
      `✖ src/lib/db.server.ts is server-only, but the browser build reaches it:
    src/components/Cart.tsx (island)
    → src/lib/db.server.ts
${FIX}`,
    )
    // Nothing of a refused build is left for a host to serve.
    expect(existsSync(join(root, 'dist', 'client'))).toBe(false)
  })

  test('an import with a query is the same file', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { db } from '../lib/db.server.ts?v=2'",
        'export const rows = db',
      ),
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
    })
    // Bun 1.4 finds no file with a query at all, and stops the build itself.
    expect(await buildError(root)).toMatch(
      /✖ src\/lib\/db\.server\.ts\?v=2 is server-only|Could not resolve: "\.\.\/lib\/db\.server\.ts\?v=2"/,
    )
    const client = join(root, 'dist', 'client')
    expect(existsSync(client) ? textOf(client) : '').not.toContain('postgres://secret')
  })

  test('a module in between is named in the chain', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { total } from '../lib/cart.ts'",
        'export const t = total',
      ),
      'src/lib/cart.ts':
        "import { db } from './db.server.ts'\nexport const total = () => db.length",
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
    })
    expect(await buildError(root)).toBe(
      `✖ src/lib/db.server.ts is server-only, but the browser build reaches it:
    src/components/Cart.tsx (island)
    → src/lib/cart.ts
    → src/lib/db.server.ts
${FIX}`,
    )
  })

  test("a module that imports 'fyrqo/server-only' is server-only, and so is what only it imports", async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { key } from '../lib/keys.ts'",
        'export const k = key',
      ),
      'src/lib/keys.ts':
        "import 'fyrqo/server-only'\nimport { readFileSync } from 'node:fs'\nexport const key = String(readFileSync)",
    })
    const message = await buildError(root)
    expect(message).toBe(
      `✖ src/lib/keys.ts is server-only (it imports fyrqo/server-only), but the browser build reaches it:
    src/components/Cart.tsx (island)
    → src/lib/keys.ts
${FIX}`,
    )
  })

  test('the server-only folder: src/server by default, `serverOnly.dirs` in the config', async () => {
    const files = {
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { users } from '../server/users.ts'\nimport { jobs } from '../backend/jobs.ts'",
        'export const all = [users, jobs]',
      ),
      'src/server/users.ts': 'export const users = 1',
      'src/backend/jobs.ts': 'export const jobs = 2',
    }
    const byDefault = await buildError(create(files))
    expect(byDefault).toContain(
      '✖ src/server/users.ts is server-only (it is in src/server/), but the browser build reaches it:',
    )
    expect(byDefault).not.toContain('src/backend/jobs.ts is server-only')
    const configured = await buildError(
      create({
        ...files,
        'fyrqo.config.ts': "export default { serverOnly: { dirs: ['src/backend'] } }",
      }),
    )
    expect(configured).toContain(
      '✖ src/backend/jobs.ts is server-only (it is in src/backend/), but the browser build reaches it:',
    )
    expect(configured).not.toContain('src/server/users.ts is server-only')
  })

  test('Node and Bun built-ins fail the same way, each with its chain', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { read } from '../lib/files.ts'\nimport { Database } from 'bun:sqlite'",
        'export const all = [read, Database]',
      ),
      'src/lib/files.ts':
        "import { readFileSync } from 'node:fs'\nexport const read = readFileSync",
    })
    expect(await buildError(root)).toBe(
      `✖ bun:sqlite is server-only (a Bun built-in), but the browser build reaches it:
    src/components/Cart.tsx (island)
    → bun:sqlite
${FIX}

✖ node:fs is server-only (a Node built-in), but the browser build reaches it:
    src/components/Cart.tsx (island)
    → src/lib/files.ts
    → node:fs
${FIX}`,
    )
  })

  test("Fyrqo's server entry points are server-only", async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { json } from 'fyrqo/server'\nimport { s } from 'fyrqo/openapi'",
        'export const all = [json, s]',
      ),
    })
    const message = await buildError(root)
    expect(message).toContain(
      `✖ fyrqo/server is server-only (a Fyrqo server entry point), but the browser build reaches it:
    src/components/Cart.tsx (island)
    → fyrqo/server`,
    )
    expect(message).toContain('✖ fyrqo/openapi is server-only (a Fyrqo server entry point)')
  })

  test('a route file may import server-only modules for its loader, head and search: they are removed first', async () => {
    const root = create({
      'src/routes/+page.tsx': `import { readFileSync } from 'node:fs'
import { s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { db } from '../lib/db.server.ts'
import { users } from '../server/users.ts'

export const search = s.object({ q: s.string().optional() })
export const head = { title: String(json) }
export function loader() {
  return { rows: db, users, size: readFileSync.length }
}
export default function Home(props: { data: { rows: string } }) {
  return <button onClick={() => {}}>{props.data.rows}</button>
}
`,
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
      'src/server/users.ts': 'export const users = 1',
    })
    await buildApp(root)
    const client = textOf(join(root, 'dist', 'client'))
    expect(client).toContain('click')
    expect(client).not.toContain('postgres://secret')
  })

  test('type-only imports of a server-only module are fine', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import type { Row } from '../lib/db.server.ts'\nimport { type User, label } from '../lib/labels.ts'\nimport type { RequestContext } from 'fyrqo/server'",
        'export const row = (r: Row, u: User, c?: RequestContext): string => label + r.id + u.name + String(c)',
      ),
      'src/lib/db.server.ts': 'export interface Row { id: string }\nexport const db = 1',
      'src/lib/labels.ts':
        "import type { Row } from './db.server.ts'\nexport interface User { name: string; row?: Row }\nexport const label = 'cart'",
    })
    expect(await buildError(root)).toBe('')
  })

  test('a file that re-exports a server-only module is a way in, whatever the island uses of it', async () => {
    const root = create({
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island(
        "import { money } from '../lib/index.ts'",
        'export const price = money(5)',
      ),
      'src/lib/index.ts': "export { db } from './db.server.ts'\nexport { money } from './money.ts'",
      'src/lib/money.ts': 'export const money = (n: number) => `$${n}`',
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
    })
    expect(await buildError(root)).toBe(
      `✖ src/lib/db.server.ts is server-only, but the browser build reaches it:
    src/components/Cart.tsx (island)
    → src/lib/index.ts
    → src/lib/db.server.ts
${FIX}`,
    )
  })

  test('a file with only `export *` is a way in too, also in a package without side effects', async () => {
    const root = create({
      'package.json': '{ "name": "shop", "type": "module", "sideEffects": false }',
      'src/routes/+page.tsx': PAGE,
      'src/components/Cart.tsx': island("import { db } from '../lib'", 'export const rows = db'),
      'src/lib/index.ts': "export * from './all.ts'\n",
      'src/lib/all.ts':
        "// Everything.\nexport * from './cart.ts'\nexport * from './db.server.ts'\n",
      'src/lib/cart.ts': 'export const cart = 1',
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
    })
    expect(await buildError(root)).toBe(
      `✖ src/lib/db.server.ts is server-only, but the browser build reaches it:
    src/components/Cart.tsx (island)
    → src/lib/index.ts
    → src/lib/all.ts
    → src/lib/db.server.ts
${FIX}`,
    )
  })

  test('a server module the island does not reach is not an error', async () => {
    const root = create({
      'src/routes/+page.tsx': `import { db } from '../lib/db.server.ts'
import { Cart } from '../components/Cart.tsx'
export const loader = () => ({ rows: db })
export default function Home() {
  return <Cart />
}
`,
      'src/components/Cart.tsx': island(),
      'src/lib/db.server.ts': "export const db = 'postgres://secret'",
    })
    expect(await buildError(root)).toBe('')
  })

  test('fyrqo/test is for test files: app code that imports it fails the server build (RFC 0024)', async () => {
    const root = create({
      'src/routes/+page.tsx': `import { createContext } from '../lib/fake.ts'
export const loader = () => ({ url: createContext().url.href })
export default function Home() {
  return <h1>Home</h1>
}
`,
      'src/lib/fake.ts': "export { createContext } from 'fyrqo/test'",
    })
    expect(await buildError(root)).toContain(
      'src/lib/fake.ts imports fyrqo/test, which is for test files only',
    )
  })
})

describe('the import graph walk', () => {
  const inputs = (graph: Record<string, string[]>): BuildMetafile['inputs'] => {
    const out: BuildMetafile['inputs'] = {}
    for (const [file, imports] of Object.entries(graph))
      out[file] = { bytes: 1, imports: imports.map((path) => ({ path, kind: 'import-statement' })) }
    return out
  }
  const options = { root: '/app', dirs: ['/app/src/server'], cwd: '/app' }

  test('reports each server-only module once, with a shortest chain, and stops there', () => {
    const reaches = serverOnlyReaches(
      {
        inputs: inputs({
          'src/A.tsx': ['src/far.ts'],
          'src/B.tsx': ['src/db.server.ts', 'node_modules/pkg/index.js'],
          'src/far.ts': ['src/farther.ts'],
          'src/farther.ts': ['src/db.server.ts'],
          'src/db.server.ts': ['src/server/deep.ts'],
          'src/server/deep.ts': [],
          'node_modules/pkg/index.js': ['src/server/deep.ts'],
        }),
        outputs: {},
      },
      ['/app/src/A.tsx', '/app/src/B.tsx'],
      options,
    )
    expect(reaches).toEqual([
      { target: 'src/db.server.ts', chain: ['src/B.tsx (island)', 'src/db.server.ts'] },
      {
        target: 'src/server/deep.ts',
        why: 'it is in src/server/',
        // A package is named from its own folder, not by where it is installed.
        chain: ['src/B.tsx (island)', 'pkg/index.js', 'src/server/deep.ts'],
      },
    ])
    expect(serverOnlyMessage(reaches).split('\n\n')).toHaveLength(2)
  })

  test('follows `import()` to the module it loads, and leaves other externals alone', () => {
    const reaches = serverOnlyReaches(
      {
        inputs: {
          'src/A.tsx': {
            bytes: 1,
            imports: [
              {
                path: '../chunk-1.js',
                kind: 'dynamic-import',
                entryPoint: 'src/lazy.server.ts',
                external: true,
              },
              { path: 'fs', kind: 'import-statement', external: true },
              { path: 'node:path', kind: 'import-statement', original: 'path' },
            ],
          },
          'src/lazy.server.ts': { bytes: 1, imports: [] },
          'node:path': { bytes: 1, imports: [] },
        },
        outputs: {},
      },
      ['/app/src/A.tsx'],
      options,
    )
    expect(reaches).toEqual([
      { target: 'src/lazy.server.ts', chain: ['src/A.tsx (island)', 'src/lazy.server.ts'] },
    ])
  })

  test('an island that is itself server-only is reported', () => {
    const reaches = serverOnlyReaches(
      { inputs: inputs({ 'src/server/Widget.tsx': [] }), outputs: {} },
      ['/app/src/server/Widget.tsx'],
      options,
    )
    expect(reaches).toEqual([
      {
        target: 'src/server/Widget.tsx',
        why: 'it is in src/server/',
        chain: ['src/server/Widget.tsx (island)'],
      },
    ])
  })
})
