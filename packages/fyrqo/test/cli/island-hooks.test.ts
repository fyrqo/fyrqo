import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ClientManifest } from '#spec'
import type { BuildResult } from '../../src/cli/build.ts'
import { buildApp as buildCommand } from '../../src/cli/build-command.ts'
import { projectCheck } from '../../src/cli/check.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { devApp } from '../../src/cli/dev.ts'
import { reportHooks } from '../../src/cli/reactive-modules.ts'
import { writeRustCrate } from '../../src/cli/rust.ts'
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

/** Without the comments that mark an island's dynamic text. */
const plain = (html: string): string => html.replaceAll(/<!--[[\]]-->/g, '')

async function render(serverEntry: string, path = '/'): Promise<string> {
  const app: { handler: (request: Request) => Promise<Response> } = await import(serverEntry)
  return plain(await (await app.handler(new Request(`https://example.org${path}`))).text())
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

  test('is named in the log of fyrqo build', async () => {
    const root = create({
      ...STORE,
      'src/routes/+page.tsx':
        "import { Card } from '../components/Card.tsx'\nexport default () => <Card />",
      'src/components/Card.tsx': badge('Card', "{ useItems } from '../lib/state.ts'", 'useItems'),
    })
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await buildCommand(await loadConfig(root, 'production'), { sbom: false, version: '1.0.0' })
      const lines = log.mock.calls.map(([line]) => String(line).trim())
      expect(lines).toContain('island by hook: src/components/Card.tsx · Card calls useItems()')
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

test('the Rust build finds the islands of the TypeScript build', async () => {
  const title = (name: string): string => `import { useTitle } from '../lib/index.ts'
export default function ${name}(props) {
  return <div><h2>{useTitle('${name}')}</h2>{props.children}</div>
}`
  const root = create({
    ...PLAIN,
    'src/lib/index.ts': `import { setTitle } from './title.ts'
export function useTitle(text: string) {
  setTitle(text)
  return text
}`,
    'src/lib/title.ts': `import { onMount } from 'fyrqo'
export function setTitle(text: string) {
  onMount(() => { document.title = text })
}`,
    'src/components/Title.tsx': title('Title'),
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
  const build = async (...uses: (typeof cart)[]) =>
    (await warnings(() => expect(reportHooks(uses, told)).toEqual(uses.filter((u) => u.island))))
      .length
  expect(await build(cart, live)).toBe(1)
  expect(await build(cart, live)).toBe(0)
  expect(await build(cart, menu)).toBe(1)
  expect(await build(menu)).toBe(0)
  expect(await build(cart, menu)).toBe(1)
})

test('an edit of a hook reaches the components that call it', async () => {
  const label = (body: string): string => `${body}\nexport const useLabel = () => label`
  const root = create({
    'src/lib/label.ts': label("const label = { value: 'first' }"),
    'src/components/Label.tsx': badge('Label', "{ useLabel } from '../lib/label.ts'", 'useLabel'),
    // This module has a browser build from the start.
    'src/components/Both.tsx': `${badge('Second', "{ useLabel } from '../lib/label.ts'", 'useLabel')}
export function Button() { return <button onClick={() => {}}>Add</button> }`,
    'src/routes/+page.tsx': `import { Button, Second } from '../components/Both.tsx'
import { Label } from '../components/Label.tsx'
export default () => <main><Button /><Second /><Label /></main>`,
  })
  const app = await devApp({ root, overrides: {} })
  const text = async (path: string): Promise<string> => {
    const accept = path === '/' ? 'text/html' : '*/*'
    const request = new Request(`http://localhost${path}`, { headers: { accept } })
    const response = await app.fetch(request, { upgrade: () => false, timeout: () => {} })
    expect(response?.status).toBe(200)
    return plain((await response?.text()) ?? '')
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
    expect(await islands('first')).toEqual(['Button'])
    await edit("import { signal } from 'fyrqo'\nconst label = signal('second')")
    expect(await islands('second')).toEqual(['Button', 'Second', 'Label'])
    await edit("const label = { value: 'third' }")
    expect(await islands('third')).toEqual(['Button'])
  } finally {
    await app.stop()
  }
}, 25000)
