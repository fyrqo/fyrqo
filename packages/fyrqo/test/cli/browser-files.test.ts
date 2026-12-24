import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundleServer } from '../../src/adapters/utils/bundle.ts'
import { DevPackages } from '../../src/cli/dev-packages.ts'
import type { LayoutModule, PageModule } from '../../src/router/index.ts'
import { buildApp, buildError, linkFyrqo, projects, TSCONFIG } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The marked texts in the files under `dir`. */
const marksIn = (dir: string): string[] => {
  const text = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'))
    .join('\n')
  return [...new Set(text.match(/(ONLY_SERVER|ISLAND)_\w+/g) ?? [])].sort()
}

/** A value for each option of a page and of a layout. The types name every key, so a new one needs its line here. */
const PAGE = {
  rules: "{ cache: 'no-store' }",
  rateLimit: '{ limit: 1000, window: 60 }',
  idempotent: 'false',
  guard: '() => true',
  loader: '() => ({ n: 1 })',
  action: '() => null',
  before: '[partner]',
  after: '[audit]',
  head: "{ title: 'Pay' }",
  prerender: 'false',
  revalidate: 'undefined',
  ssr: 'true',
  cache: "'no-store'",
  search: 'undefined',
} satisfies Record<Exclude<keyof PageModule, 'default'>, string>
const LAYOUT = {
  rules: "{ cache: 'no-store' }",
  guard: '() => true',
  docs: "{ group: 'Pay' }",
  loader: '() => ({ n: 1 })',
  head: "{ title: 'Pay' }",
  before: '[partner]',
  after: '[audit]',
} satisfies Record<Exclude<keyof LayoutModule, 'default'>, string>

/** Hooks as the middleware guide writes them: what they answer with comes from `fyrqo/server`. */
const HOOKS = `import { redirect } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
export const partner = async (ctx: RequestContext) => {
  if (ctx.request.headers.get('x-partner') === 'ONLY_SERVER_hook') throw redirect('/ONLY_SERVER_target')
}
export const audit = async () => { await Promise.resolve('ONLY_SERVER_audit') }
/** \`value\`, marked: the text is an argument, so a bundle that has the option has the text. */
export const mark = <T,>(text: string, value: T): T => (text ? value : value)
`
const options = (file: string, keys: Record<string, string>): string =>
  Object.entries(keys)
    .map(([key, value]) => `export const ${key} = mark('ONLY_SERVER_${file}_${key}', ${value})`)
    .join('\n')

const files = {
  'src/lib/hooks.ts': HOOKS,
  'src/routes/pay/+layout.tsx': `import { signal } from 'fyrqo'
import { audit, mark, partner } from '../../lib/hooks.ts'
// ONLY_SERVER_layout_comment
${options('layout', LAYOUT)}
function Menu() { const open = signal('ISLAND_menu'); return <button onClick={() => (open.value = '')}>{open.value}</button> }
export default function Layout(props: { children?: unknown }) { return <section title="ONLY_SERVER_layout_markup"><Menu />{props.children}</section> }
`,
  'src/routes/pay/+page.tsx': `import { signal } from 'fyrqo'
import { audit, mark, partner } from '../../lib/hooks.ts'
// ONLY_SERVER_page_comment
${options('page', PAGE)}
export const TITLE = mark('ONLY_SERVER_page_export', 'Pay')
Reflect.set(globalThis, 'paid', 'ONLY_SERVER_page_statement')
function Pay() { const n = signal('ISLAND_pay'); return <button onClick={() => (n.value = '')}>{n.value}</button> }
export default function Page() { return <main title="ONLY_SERVER_page_markup">{TITLE}<Pay /></main> }
`,
}

describe('the browser files of a page and a layout with an island in the same file', () => {
  test('hold the islands and nothing else, in the scripts and in their source maps', async () => {
    for (const sourcemap of [false, true]) {
      const root = create({
        ...files,
        'fyrqo.config.ts': `export default { sourcemap: ${sourcemap} }`,
      })
      await buildApp(root)
      expect(marksIn(join(root, 'dist', 'client'))).toEqual(['ISLAND_menu', 'ISLAND_pay'])
      // The marks are real: the server has the one of every option.
      const server = marksIn(join(root, 'dist', 'server'))
      for (const [file, keys] of [
        ['layout', LAYOUT],
        ['page', PAGE],
      ] as const)
        for (const key of Object.keys(keys)) expect(server).toContain(`ONLY_SERVER_${file}_${key}`)
    }
  }, 120_000)

  test('a page or a layout that an island imports from keeps what it exports, without its options', async () => {
    const layout = files['src/routes/pay/+layout.tsx']
    const shared = "export const shared = { text: 'ISLAND_shared' }"
    const asks = (imported: string, onClick: string): string => `import { signal } from 'fyrqo'
${imported}
export function Ask() { const said = signal(''); return <button onClick={${onClick}}>{said.value}</button> }
`
    const says = '() => (said.value = shared.text)'
    const from = "import { shared } from '../routes/pay/+layout"
    // The server build has no click handlers: only the browser's own imports tell.
    for (const [how, more] of Object.entries({
      'in a click': { 'src/components/Ask.tsx': asks(`${from}.tsx'`, says) },
      'by an alias, without the extension': {
        'src/components/Ask.tsx': asks("import { shared } from '~/routes/pay/+layout'", says),
      },
      'by a name of package.json': {
        'src/components/Ask.tsx': asks("import { shared } from '#pay'", says),
      },
      'by a name of tsconfig.json': {
        'src/components/Ask.tsx': asks("import { shared } from '@pay'", says),
      },
      // Bun 1.4 finds no file for such an import.
      ...(Bun.semver.satisfies(Bun.version, '>=1.5.0') && {
        'with a query': { 'src/components/Ask.tsx': asks(`${from}.tsx?menu'`, says) },
      }),
      'through another module': {
        'src/components/Ask.tsx': asks("import { shared } from '../lib/shared.ts'", says),
        'src/lib/shared.ts': `export { shared } from '../routes/pay/+layout.tsx'`,
      },
      'when it is clicked': {
        'src/components/Ask.tsx': asks(
          '',
          "async () => (said.value = (await import('../routes/pay/+layout.tsx')).shared.text)",
        ),
      },
      'by a path between backticks': {
        'src/components/Ask.tsx': asks(
          '',
          'async () => (said.value = (await import(`../routes/pay/+layout.tsx`)).shared.text)',
        ),
      },
      'by require': {
        'src/components/Ask.tsx': asks(
          '',
          "() => (said.value = require('../routes/pay/+layout.tsx').shared.text)",
        ),
      },
      'from a layout without JSX': {
        'src/components/Ask.tsx': asks("import { shared } from '../routes/open/+layout.ts'", says),
        'src/routes/open/+layout.ts': `import { audit, mark, partner } from '../../lib/hooks.ts'
${options('layout', LAYOUT)}
${shared}
`,
      },
    })) {
      const root = create({
        'tsconfig.json': JSON.stringify({
          compilerOptions: {
            ...JSON.parse(TSCONFIG).compilerOptions,
            paths: { '~/*': ['./src/*'], '@pay': ['./src/routes/pay/+layout.tsx'] },
          },
        }),
        'package.json': JSON.stringify({
          name: 'app',
          type: 'module',
          imports: { '#pay': './src/routes/pay/+layout.tsx' },
        }),
        ...files,
        'src/routes/pay/+layout.tsx': `${layout}${shared}\n`,
        'src/routes/ask/+page.tsx': `import { Ask } from '../../components/Ask.tsx'
export default function Page() { return <Ask /> }
`,
        ...more,
      })
      await buildApp(root)
      const client = join(root, 'dist', 'client')
      const marks = marksIn(client)
      expect(`${how}: ${marks.includes('ISLAND_shared')}`).toBe(`${how}: true`)
      const options = marks.filter(
        (m) => /^ONLY_SERVER_(layout|page)_/.test(m) && !m.endsWith('_markup'),
      )
      expect(`${how}: ${options}`).toBe(`${how}: `)
      // A build that ran again leaves no file of the first run behind.
      const scripts = readdirSync(client, { recursive: true }).map(String)
      expect(scripts.filter((f) => /layout-\w+\.js$/.test(f))).toHaveLength(1)
    }
  }, 120_000)

  test('an island that uses an option of its page stops the build and says where', async () => {
    const root = create({
      'src/routes/+page.tsx': `import { signal } from 'fyrqo'
export const rules = { cache: 'no-store' }
function Rules() { const on = signal(rules.cache); return <button onClick={() => (on.value = '')}>{on.value}</button> }
export default function Page() { return <Rules /> }
`,
    })
    expect(await buildError(root)).toContain('+page.tsx:2: an island uses `rules`')
  }, 120_000)
})

describe('what an app does not use of a package with `sideEffects`', () => {
  const pkg = (name: string, code: string, more: Record<string, string> = {}) => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({
      ...{ name, version: '1.0.0', type: 'module', sideEffects: false },
      exports: { '.': './index.js', './*': './*.js' },
    }),
    [`node_modules/${name}/index.js`]: code,
    ...Object.fromEntries(
      Object.entries(more).map(([file, text]) => [`node_modules/${name}/${file}`, text]),
    ),
  })
  const app = {
    // Reading a member may run code, so only `sideEffects` allows a bundler to leave this module out.
    ...pkg('shelf', 'export const label = (text) => `${text}!`', {
      'data.js': "const all = { list: ['UNUSED_data'] }\nexport const list = all.list",
    }),
    // One that stays outside of a server bundle.
    ...pkg('@tools/reader', "export const at = new URL('./text.txt', import.meta.url).pathname"),
    'src/lib/stock.ts': `import { label } from 'shelf'
import { list } from 'shelf/data'
export const has = (name: string): boolean => list.includes(name)
export const price = (n: number): string => label(String(n))
`,
    'src/routes/+page.tsx': `import { signal } from 'fyrqo'
import { at } from '@tools/reader'
import { price } from '../lib/stock.ts'
export const loader = () => ({ at })
function Price() { const n = signal(1); return <button onClick={() => n.value++}>{price(n.value)}</button> }
export default function Page(props: { data: { at: string } }) { return <main title={props.data.at}><Price /></main> }
`,
  }

  const unusedIn = (dir: string): string[] =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .filter((e) => readFileSync(join(e.parentPath, e.name), 'utf8').includes('UNUSED_data'))
      .map((e) => e.name)

  test('is in no file of the build', async () => {
    const root = create(app)
    const bundles = spyOn(Bun, 'build')
    const filters: RegExp[] = []
    try {
      expect((await buildApp(root)).packages?.copied).toEqual(['@tools/reader'])
      const plugins = bundles.mock.calls.flatMap(([config]) => config.plugins ?? [])
      const builder = new Proxy(bundles, {
        get: (_, hook) => (options: { filter: RegExp }) => {
          if (hook === 'onResolve') filters.push(options.filter)
        },
      })
      for (const plugin of plugins) await Reflect.apply(plugin.setup, plugin, [builder])
    } finally {
      bundles.mockRestore()
    }
    expect(unusedIn(join(root, 'dist'))).toEqual([])
    // Bun 1.4 forgets `sideEffects` for each import that a resolve hook matches and leaves to it. Newer versions do
    // not, so this asks the hooks as well.
    expect(filters.length).toBeGreaterThan(5)
    expect(filters.filter((filter) => filter.test('shelf/data')).map(String)).toEqual([])
  }, 120_000)

  test.each(['cloudflare', 'vercel'])('is in no server for %s', async (host) => {
    const adapter = `import { ${host}Adapter } from 'fyrqo/adapters/${host}'
export default { adapter: ${host}Adapter() }
`
    const root = linkFyrqo(create({ ...app, 'fyrqo.config.ts': adapter }))
    await buildApp(root)
    expect(unusedIn(join(root, 'dist'))).toEqual([])
  })

  test("is not in the bundle of a Worker's own code", async () => {
    const root = create(app)
    const ctx = { outDir: join(root, 'dist'), serverEntry: join(root, 'src/lib/stock.ts') }
    const code = "export { price } from __SERVER_ENTRY__\nexport { createHash } from 'crypto'"
    await bundleServer(ctx, code, join(root, 'worker'), 'index.js', 'cloudflare')
    const worker = readFileSync(join(root, 'worker/index.js'), 'utf8')
    expect(worker).toContain('node:crypto')
    expect(worker).not.toContain('UNUSED_data')
  })

  test('is not in the server of `fyrqo dev`, where other packages stay outside', async () => {
    const root = create(app)
    const page = join(root, 'src/page.ts')
    writeFileSync(
      page,
      "import { at } from '@tools/reader'\nimport { price } from './lib/stock.ts'\nexport default [at, price(1)]\n",
    )
    const packages = new DevPackages()
    // The first bundle finds the packages, the next ones are those after an edit.
    for (const pass of ['first', 'edit']) {
      const outdir = join(root, pass)
      await packages.bundle({ entrypoints: [page], outdir, target: 'node', metafile: true })
      expect(readFileSync(join(outdir, 'page.js'), 'utf8')).toContain('@tools/reader/index.js"')
      expect(unusedIn(outdir)).toEqual([])
    }
  })
})
