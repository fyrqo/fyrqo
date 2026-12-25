import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ClientManifest } from '#spec'
import type { BuildResult } from '../../src/cli/build.ts'
import { buildApp as buildCommand } from '../../src/cli/build-command.ts'
import { projectCheck } from '../../src/cli/check.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { devApp } from '../../src/cli/dev.ts'
import { appModules, reportHooks } from '../../src/cli/reactive-modules.ts'
import { checkPortable, writeRustCrate } from '../../src/cli/rust.ts'
import { withoutComments } from '../core/markup.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Helpers with a hook's name that hold no state: they run on the server and are done. */
const SITE = `const texts: Record<string, string> = { account: 'Your account' }
export function useTexts(page: string) {
  return texts[page]
}
export const useSite = () => ({ name: 'Acme' })
`

/** Every value of `private` stays on the server: no component here needs JavaScript. */
const PLAIN = {
  'src/lib/site.ts': SITE,
  'src/routes/+layout.tsx': `import { useSite } from '../lib/site.ts'
export const loader = () => ({ session: { user: 'ann', token: 'private-layout' } })
export default function Layout(props) {
  const site = useSite()
  return <div><nav>{site.name} {props.data.session.user}</nav>{props.children}</div>
}`,
  'src/routes/+page.tsx': `import { Card } from '../components/Card.tsx'
import { useTexts } from '../lib/site.ts'
export const loader = () => ({ user: { name: 'Ann', email: 'private-page' } })
export default function Account(props) {
  const title = useTexts('account')
  return <main><h1>{title}</h1><Card user={props.data.user} /></main>
}`,
  'src/components/Card.tsx': `import { useTexts } from '../lib/site.ts'
export function Card(props) {
  return <p>{useTexts('account')}: {props.user.name}</p>
}`,
}

/** A component that shows a count, without an event or a signal of its own. */
const badge = (name: string, imports: string, hook: string): string => `import ${imports}
export function ${name}() {
  return <b>${name} {${hook}().value}</b>
}`

/** A store behind hooks, in the ways an app writes them. */
const STORE = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      strict: true,
      exactOptionalPropertyTypes: true,
      jsx: 'preserve',
      jsxImportSource: 'fyrqo',
      paths: { '~/*': ['./src/*'] },
    },
  }),
  'src/lib/state.ts': `import { signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'
const cart = defineStore('cart', () => ({ count: signal(2) }))
export const openCart = () => useStore(cart)
export const useItems = () => useStore(cart).count`,
  'src/lib/cart.ts': `import { openCart } from './state.ts'
export default function useCart() {
  return openCart().count
}`,
  'src/lib/index.ts': `export * from './state.ts'
export { default as useBasket } from './cart.ts'`,
}
/** Components that import them: name, import, hook. */
const BADGES: [string, string, string][] = [
  ['Direct', "{ useItems } from '../lib/state.ts'", 'useItems'],
  ['Named', "{ useBasket } from '../lib/index.ts'", 'useBasket'],
  ['Second', "useCount from '../lib/cart.ts'", 'useCount'],
  ['Star', "{ useItems } from '~/lib/index.ts'", 'useItems'],
]

const cartPage = (first = ''): string => `import useCart from '../../lib/cart.ts'
export const loader = () => ({ note: 'private-cart' })
export default function Cart(props) {
  ${first}
  return <h1>{useCart().value} of {props.data.note.length}</h1>
}`

/** What `run` warns about hooks. */
async function warnings(run: () => unknown): Promise<string[]> {
  const spy = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await run()
    return spy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("'use island'"))
  } finally {
    spy.mockRestore()
  }
}

async function buildWith(root: string): Promise<{ result: BuildResult; warned: string[] }> {
  let result: BuildResult | undefined
  const warned = await warnings(async () => {
    result = await buildApp(root)
  })
  if (!result) throw new Error('the build gave no result')
  return { result, warned }
}

async function render(serverEntry: string, path = '/'): Promise<string> {
  const app: { handler: (request: Request) => Promise<Response> } = await import(serverEntry)
  return withoutComments(
    await (await app.handler(new Request(`https://example.org${path}`))).text(),
  )
}

const manifestOf = (root: string): ClientManifest =>
  JSON.parse(readFileSync(join(root, 'dist/server/manifest.json'), 'utf8'))

/** The islands of the app's Rust source, as `file name`. */
async function rustIslands(root: string): Promise<string[]> {
  const dir = await writeRustCrate(await loadConfig(root, 'production'), () => {})
  const code = readFileSync(join(dir, 'src/app.rs'), 'utf8')
  return [...code.matchAll(/\br\.island\("([^"]+)", "([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`)
}

/** The islands `fyrqo check` lists, as `file name`, and what it says about hooks. */
async function check(root: string): Promise<{ islands: string[]; issues: string[] }> {
  const { islands, issues } = await projectCheck(root, '1.0.0')
  return {
    islands: islands.flatMap(({ file, names }) => names.map((name) => `${file} ${name}`)).sort(),
    issues: issues.filter((i) => i.fix.includes("'use island'")).map((i) => i.message),
  }
}

describe('a helper with the name of a hook', () => {
  test('sends no data and no script: page, layout and component', async () => {
    const root = create(PLAIN)
    const { result, warned } = await buildWith(root)
    const html = await render(result.serverEntry)
    expect(html).toContain('<nav>Acme ann</nav>')
    expect(html).toContain('<h1>Your account</h1><p>Your account: Ann</p>')
    expect(html).not.toContain('fyrqo-island')
    expect(html).not.toContain('private-')
    // The rules for speculative loading are data.
    expect(html).not.toMatch(/<script(?! type="speculationrules")/)
    expect(manifestOf(root).islands).toEqual({})
    expect(warned).toEqual([])
    expect(await rustIslands(root)).toEqual([])
    expect(await check(root)).toEqual({ islands: [], issues: [] })
  })
})

describe('a hook around a store', () => {
  test('makes the components that call it islands, on both sides', async () => {
    const names = BADGES.map(([name]) => name)
    const root = create({
      ...STORE,
      ...Object.fromEntries(BADGES.map((b) => [`src/components/${b[0]}.tsx`, badge(...b)])),
      'src/routes/+page.tsx': `${names.map((n) => `import { ${n} } from '../components/${n}.tsx'`).join('\n')}
export default () => <main>${names.map((n) => `<${n} />`).join('')}</main>`,
    })
    const { result, warned } = await buildWith(root)
    const html = await render(result.serverEntry)
    const { islands } = manifestOf(root)
    expect(Object.keys(islands)).toHaveLength(names.length)
    for (const name of names) {
      const url = islands[`src/components/${name}.tsx`] ?? 'missing'
      expect(html).toContain(`<fyrqo-island data-c="${url}" data-e="${name}"`)
      expect(html).toContain(`<b>${name} 2</b>`)
      expect(readFileSync(join(result.clientDir, url), 'utf8')).toContain(`__fi_${name}`)
    }
    expect(warned).toEqual([])
    expect(result.hookIslands.map((use) => [use.component, use.hook])).toEqual(
      BADGES.map(([name, , hook]) => [name, hook]),
    )
    expect(await check(root)).toEqual({
      islands: names.map((name) => `src/components/${name}.tsx ${name}`),
      issues: [],
    })
  })

  test('is named once in the log of fyrqo build', async () => {
    const root = create({
      ...STORE,
      // It stays outside of the server, which is bundled a second time without it.
      'node_modules/reader/package.json': '{"name":"reader","version":"1.0.0","main":"index.js"}',
      'node_modules/reader/index.js': "exports.at = require('node:path').join(__dirname, 'a.txt')",
      'node_modules/reader/a.txt': 'a',
      'src/routes/+page.tsx': `import { at } from 'reader'
import { Card } from '../components/Card.tsx'
export const loader = () => ({ at })
export default () => <Card />`,
      'src/components/Card.tsx': badge('Card', "{ useItems } from '../lib/state.ts'", 'useItems'),
    })
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await buildCommand(await loadConfig(root, 'production'), { sbom: false, version: '1.0.0' })
      const lines = log.mock.calls.map(([line]) => String(line).trim())
      expect(lines.join('\n')).toContain('packages copied next to the server')
      expect(lines.filter((line) => line.startsWith('island by hook'))).toEqual([
        'island by hook: src/components/Card.tsx · Card calls useItems(): its props are in the HTML',
      ])
    } finally {
      log.mockRestore()
    }
  })

  test('leaves a page static and says so, until the page asks for the browser', async () => {
    const page = 'src/routes/cart/+page.tsx'
    const root = create({ ...STORE, [page]: cartPage() })
    const first = await buildWith(root)
    const html = await render(first.result.serverEntry, '/cart')
    expect(html).toContain('<h1>2 of 12</h1>')
    expect(html).not.toContain('fyrqo-island')
    expect(html).not.toContain('private-cart')
    expect(first.warned).toHaveLength(1)
    expect(first.warned[0]).toContain(
      `${page}: Cart calls useCart(), which uses signals or a store`,
    )
    expect(first.warned[0]).toContain('Outside an island, Cart stays server HTML')
    expect(first.warned[0]).toContain("add 'use island' to Cart")
    expect(first.warned[0]).toContain('everything its loader returns')
    const checked = await check(root)
    expect(checked.islands).toEqual([])
    expect(checked.issues).toEqual([expect.stringContaining(`${page}: Cart calls useCart()`)])

    const live = create({ ...STORE, [page]: cartPage("'use island'") })
    const second = await buildWith(live)
    expect(second.warned).toEqual([])
    const sent = await render(second.result.serverEntry, '/cart')
    expect(sent).toContain('data-e="Cart"')
    expect(sent).toContain('private-cart')
    expect(await check(live)).toEqual({ islands: [`${page} Cart`], issues: [] })
  })
})

describe('a page or layout whose component is in another file', () => {
  const account = (first = ''): string => `import { useItems } from '../lib/state.ts'
export function Account(props) {
  ${first}
  return <h1>{useItems().value} of {props.data.note.length}</h1>
}`
  const loader = (note: string): string => `export const loader = () => ({ note: '${note}' })`
  const page = 'src/routes/+page.tsx'
  const passOn = `${loader('private-page')}
export { Account as default } from '../components/Account.tsx'`

  test('is named when a hook makes that an island and its loader returns data', async () => {
    const shell = 'src/components/index.ts'
    const root = create({
      ...STORE,
      'src/components/Account.tsx': account(),
      [shell]: "export { default as Shell } from './Shell.tsx'",
      'src/components/Shell.tsx': `import useCart from '../lib/cart.ts'
export default (props) => <div><nav>{useCart().value} {props.data.note.length}</nav>{props.children}</div>`,
      [page]: passOn,
      'src/routes/+layout.tsx': `import { Shell } from '../components/index.ts'
${loader('private-layout')}
export default Shell`,
      // `ssr = true` is what a page has anyway: only `false` says that the browser gets it all.
      'src/routes/cart/+page.ts': `import * as account from '../../components/Account.tsx'
export { load as loader } from 'shop'
export const ssr = true
const Cart = account.Account
export default Cart`,
      'node_modules/shop/package.json': JSON.stringify({ name: 'shop', main: 'index.js' }),
      'node_modules/shop/index.js': "exports.load = () => ({ note: 'private-cart' })",
      // No loader, no data.
      'src/routes/open/+page.tsx': "export { default } from '../../components/Open.tsx'",
      'src/components/Open.tsx': `import useCart from '../lib/cart.ts'
export default function Open() { return <p>{useCart().value}</p> }`,
    })
    const { result, warned } = await buildWith(root)
    for (const [path, notes] of [
      ['/', ['private-layout', 'private-page']],
      ['/cart', ['private-layout', 'private-cart']],
    ] as const) {
      const html = await render(result.serverEntry, path)
      for (const note of notes) expect(html).toContain(note)
    }
    const shown =
      "an island because it calls useItems(). Everything the loader returns is in the page's HTML."
    const from = 'its default export is'
    const issues = [
      `src/routes/+layout.tsx: ${from} the default export of src/components/Shell.tsx, ${shown.replace('useItems', 'useCart')}`,
      `${page}: ${from} Account of src/components/Account.tsx, ${shown}`,
      `src/routes/cart/+page.ts: ${from} Account of src/components/Account.tsx, ${shown}`,
    ]
    expect(warned).toEqual(issues.map((issue) => expect.stringContaining(issue)))
    expect(warned[1]).toEndWith(
      "Return only what the page shows, or move the interactive part into a smaller component. If this is meant, add 'use island' to Account in src/components/Account.tsx, and this warning is gone.",
    )
    expect((await check(root)).issues).toEqual(issues)
  })

  test('is named when the page renders it with all props, or gives it to a function', async () => {
    const Page = (body: string): string => `import { Account } from '../../components/Account.tsx'
import { withAuth } from '../../lib/auth.tsx'
${body}`
    const root = create({
      ...STORE,
      'src/components/Account.tsx': account(),
      'src/lib/auth.tsx': `export const withAuth = (Component, role = 'any') => (props) =>
  role ? <Component {...props} /> : <p>Sign in</p>`,
      'src/routes/+page.tsx': 'export default () => <p>Home</p>',
      'src/routes/all/+page.tsx': Page(`${loader('private-all')}
export default function Page(props) { return <main><Account {...props} /></main> }`),
      'src/routes/call/+page.tsx': Page(`${loader('private-call')}
const Guarded = withAuth(Account, 'admin')
export default Guarded`),
      // On through a component that is no island, in another file.
      'src/routes/far/+page.tsx': `${loader('private-far')}
export { Framed as default } from '../../components/Framed.tsx'`,
      'src/components/Framed.tsx': `import { withAuth } from '../lib/auth.tsx'
import { Account } from './Account.tsx'
export const Framed = withAuth((props) => <main><Account {...props} /></main>)`,
      // The page chooses what it sends, or has no loader.
      'src/routes/some/+page.tsx': Page(`${loader('private-some')}
export default (props) => <main><Account data={{ note: 'some' }} /><Account {...props} data={{ note: 'some' }} />
  {[{ data: { note: 'row' } }].map((props) => <Account {...props} />)}</main>`),
      'src/routes/none/+page.tsx': Page('export default withAuth(Account)'),
      // An island of its own, which has all the data anyway.
      'src/routes/live/+page.tsx': Page(`${loader('private-live')}
export default function Page(props) { return <main onClick={() => {}}><Account {...props} /></main> }`),
    })
    const { result, warned } = await buildWith(root)
    for (const [name, sent] of [
      ['all', true],
      ['call', true],
      ['far', true],
      ['some', false],
      ['live', true],
    ] as const) {
      const html = await render(result.serverEntry, `/${name}`)
      expect([name, html.includes(`private-${name}`)]).toEqual([name, sent])
    }
    const why = 'Account of src/components/Account.tsx, an island because it calls useItems().'
    const all = "Everything the loader returns is in the page's HTML."
    const part = "What withAuth() passes on of the loader's data is in the page's HTML."
    const issues = [
      `src/routes/all/+page.tsx: its default export gives all of its props to ${why} ${all}`,
      `src/routes/call/+page.tsx: its default export calls withAuth() with ${why} ${part}`,
      `src/routes/far/+page.tsx: its default export calls withAuth() with ${why} ${part}`,
    ]
    expect(warned).toEqual(issues.map((issue) => expect.stringContaining(issue)))
    expect((await check(root)).issues).toEqual(issues)
  })

  test('is not, when it says so itself or when that needs no browser', async () => {
    const files = { ...STORE, [page]: passOn, 'src/components/Account.tsx': account() }
    const quiet = {
      "the component says 'use island'": {
        'src/components/Account.tsx': account("'use island'"),
      },
      'the component binds an event': {
        'src/components/Account.tsx': account().replace('<h1>', '<h1 onClick={() => {}}>'),
      },
      'the page is for the browser only': { [page]: `export const ssr = false\n${passOn}` },
      'the hook is a plain helper': {
        'src/lib/state.ts': "export const useItems = () => ({ value: 'plain' })",
        'src/lib/cart.ts': 'export default 1',
      },
    }
    for (const [why, change] of Object.entries(quiet)) {
      const root = create({ ...files, ...change })
      const { warned } = await buildWith(root)
      expect([why, warned, (await check(root)).issues]).toEqual([why, [], []])
    }
  })
})

test('the Rust build finds the islands of the TypeScript build', async () => {
  const title = (name: string): string => `import { useTitle } from '../lib/index.ts'
export default function ${name}(props) {
  return <div><h2>{useTitle('${name}')}</h2>{props.children}</div>
}`
  const root = create({
    ...PLAIN,
    'fyrqo.config.ts': 'export default { portable: true }',
    'src/lib/index.ts': `import { setTitle } from './title.ts'
export function useTitle(text: string) {
  setTitle(text)
  return text
}`,
    'src/lib/title.ts': `import { onMount } from 'fyrqo'
export function setTitle(text: string) {
  onMount(() => { document.title = text })
}`,
    // Rust has no `Intl.ListFormat`. The browser renders an island it cannot.
    'src/components/Title.tsx': title('Title').replace(
      '<h2>',
      "<h2 title={new Intl.ListFormat('en').format(['a', 'b'])}>",
    ),
    'src/routes/about/+layout.tsx': title('About').replace('../lib', '../../lib'),
    'src/routes/about/+page.tsx':
      "import Title from '../../components/Title.tsx'\nexport default () => <Title />",
  })
  const { result, warned } = await buildWith(root)
  expect(Object.keys(manifestOf(root).islands)).toEqual(['src/components/Title.tsx'])
  expect(result.hookIslands).toHaveLength(1)
  expect(await rustIslands(root)).toEqual(['src/components/Title.tsx Title'])
  expect((await check(root)).islands).toEqual(['src/components/Title.tsx Title'])
  expect(warned).toEqual([expect.stringContaining('src/routes/about/+layout.tsx: About calls')])
  expect(await checkPortable(await loadConfig(root), {})).toBeNull()
})

test('`portable: true` names what a Rust server would not have in the page', async () => {
  const root = create({
    'fyrqo.config.ts': 'export default { portable: true }',
    'src/components/Table.tsx': `import { signal } from 'fyrqo'
export default function Table(props: { rows: number[] }) {
  const down = signal(false)
  const rows = [...props.rows].sort((a, b) => a - b)
  return <ul onClick={() => { down.value = true }}>{rows.map((r) => <li>{r}</li>)}</ul>
}`,
    'src/routes/+page.tsx': `import Table from '../components/Table.tsx'
export function loader() { console.log('at', JSON.stringify({ a: 1 }, null, 2)); return { rows: [2, 1] as any } }
export default ({ data }) => <main><Table rows={data.rows} /></main>`,
  })
  const said: string[] = []
  const config = await loadConfig(root)
  expect(await checkPortable(config, {}, false, (line) => said.push(line))).toBeNull()
  expect(said).toEqual([
    expect.stringMatching(
      /^rust: island rendered in the browser only: src\/components\/Table\.tsx#Table: \S+Table\.tsx:4:32: `\.sort\(\)` is not portable: sort in the query/,
    ),
    expect.stringMatching(
      /^rust: warning: \S+\+page\.tsx:2:\d+: .+ has the code of this argument in place of its value\.$/,
    ),
    expect.stringMatching(
      /^rust: warning: \S+\+page\.tsx:2:\d+: `any` turns the type check off\. Write the real type, or `unknown`/,
    ),
  ])
})

test('a hook that cannot be read makes no island and is named', async () => {
  const file = 'src/components/Remote.tsx'
  const root = create({
    'node_modules/remote/package.json': JSON.stringify({ name: 'remote', main: 'index.js' }),
    'node_modules/remote/index.js': "exports.useRemote = () => ({ value: 'far' })",
    [file]: badge('Remote', "{ useRemote } from 'remote'", 'useRemote'),
    'src/routes/+page.tsx':
      "import { Remote } from '../components/Remote.tsx'\nexport default () => <Remote />",
  })
  const { result, warned } = await buildWith(root)
  const html = await render(result.serverEntry)
  expect(html).toContain('<b>Remote far</b>')
  expect(html).not.toContain('fyrqo-island')
  expect(warned).toEqual([
    expect.stringContaining(`${file}: Remote calls useRemote(), which Fyrqo could not read`),
  ])
})

test('a dev session says each warning when it appears', async () => {
  const told = new Set<string>()
  const cart = { file: 'a.tsx', component: 'Cart', hook: 'useCart', reactive: true, island: false }
  const menu = { ...cart, component: 'Menu' }
  const live = { ...cart, component: 'Live', island: true }
  const build = async (...uses: (typeof cart)[]) => {
    const found = { uses, islands: [], passing: [], files: appModules(), root: '/' }
    const islands = uses.filter((use) => use.island)
    return (await warnings(() => expect(reportHooks(found, told)).toEqual(islands))).length
  }
  expect(await build(cart, live)).toBe(1)
  expect(await build(cart, live)).toBe(0)
  expect(await build(cart, menu)).toBe(1)
  expect(await build(menu)).toBe(0)
  expect(await build(cart, menu)).toBe(1)
})

test('an edit of a hook reaches the components that call it, and dev says so once', async () => {
  const label = (body: string): string => `${body}\nexport const useLabel = () => label`
  const root = create({
    // An island and a static layout from the start.
    'src/lib/size.ts':
      "import { signal } from 'fyrqo'\nconst size = signal('L')\nexport const useSize = () => size",
    'src/components/Size.tsx': badge('Size', "{ useSize } from '../lib/size.ts'", 'useSize'),
    'src/routes/+layout.tsx': `import { useSize } from '../lib/size.ts'
export default function Layout(props) { return <div>{useSize().value}{props.children}</div> }`,
    'src/lib/label.ts': label("const label = { value: 'first' }"),
    'src/components/Label.tsx': badge('Label', "{ useLabel } from '../lib/label.ts'", 'useLabel'),
    // This module has a browser build from the start.
    'src/components/Both.tsx': `${badge('Second', "{ useLabel } from '../lib/label.ts'", 'useLabel')}
export function Button() { return <button onClick={() => {}}>Add</button> }`,
    'src/routes/+page.tsx': `import { Button, Second } from '../components/Both.tsx'
import { Label } from '../components/Label.tsx'
import { Size } from '../components/Size.tsx'
export default () => <main><Button /><Size /><Second /><Label /></main>`,
  })
  const lines: string[] = []
  const spies = (['log', 'warn'] as const).map((method) =>
    spyOn(console, method).mockImplementation((line) => {
      lines.push(String(line).trim())
    }),
  )
  /** What the session said about islands since the last call. */
  const news = (): string[] => lines.splice(0).filter((line) => line.includes('island'))
  const app = await devApp({ root, overrides: {} })
  const text = async (path: string): Promise<string> => {
    const accept = path === '/' ? 'text/html' : '*/*'
    const request = new Request(`http://localhost${path}`, { headers: { accept } })
    const response = await app.fetch(request, { upgrade: () => false, timeout: () => {} })
    expect(response?.status).toBe(200)
    return withoutComments((await response?.text()) ?? '')
  }
  const edit = (body: string) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no published update')), 4500)
      app.publish = (message) => {
        clearTimeout(timer)
        resolve(message)
      }
      writeFileSync(join(root, 'src/lib/label.ts'), label(body))
    })
  /** The islands of the page, each with its component in the browser module it names. */
  const islands = async (shown: string): Promise<string[]> => {
    const html = await text('/')
    for (const name of ['Label', 'Second']) expect(html).toContain(`<b>${name} ${shown}</b>`)
    const found = [...html.matchAll(/data-c="([^"]+)" data-e="([^"]+)"/g)]
    for (const [, url = '', name] of found) expect(await text(url)).toContain(`__fi_${name}`)
    return found.map(([, , name = '']) => name)
  }
  try {
    expect(await islands('first')).toEqual(['Button', 'Size'])
    expect(news()).toEqual([expect.stringContaining('+layout.tsx: Layout calls useSize()')])
    await edit("import { signal } from 'fyrqo'\nconst label = signal('second')")
    expect(await islands('second')).toEqual(['Button', 'Size', 'Second', 'Label'])
    const sent = 'calls useLabel(): its props are in the HTML'
    expect(news()).toEqual([
      `island by hook: src/components/Both.tsx · Second ${sent}`,
      `island by hook: src/components/Label.tsx · Label ${sent}`,
    ])
    await edit("const label = { value: 'third' }")
    expect(await islands('third')).toEqual(['Button', 'Size'])
    expect(news()).toEqual([])
  } finally {
    for (const spy of spies) spy.mockRestore()
    await app.stop()
  }
}, 25000)
