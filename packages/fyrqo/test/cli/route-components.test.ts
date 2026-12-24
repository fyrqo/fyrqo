import { afterAll, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { projectCheck } from '../../src/cli/check.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { loadApp } from '../../src/cli/testing/app.ts'
import { buildApp, buildError, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const page = 'export default () => <p>Here</p>'
const withRules = "export const rules = { cache: 'no-store' }"
const app = (files: Record<string, string>): string =>
  linkFyrqo(
    create({ 'fyrqo.config.ts': 'export default {}', 'src/routes/+page.tsx': page, ...files }),
  )

/** One of each kind, without what it is there for. */
const bare = {
  'src/routes/blog/+layout.tsx': withRules,
  'src/routes/blog/+page.tsx': page,
  'src/routes/about/+page.tsx': 'export const loader = () => ({ n: 1 })',
  'src/routes/empty/+page.tsx': "export const cache = 'no-store'",
  'src/routes/blog/+error.tsx': '',
  'src/routes/+404.tsx': 'export type { ErrorProps as default } from "fyrqo"',
  'src/routes/blog/+loading.tsx': 'export const Loading = () => <p>…</p>',
}
const said = [
  'src/routes/+404.tsx has no component, its default export: export default () => <h1>Not found</h1>',
  'src/routes/about/+page.tsx has no component, its default export: export default function Page() { … }. A file that only answers requests is +server.ts',
  'src/routes/blog/+error.tsx has no component, its default export: export default ({ status }: ErrorProps) => <h1>{status}</h1>',
  'src/routes/blog/+layout.tsx has no component, its default export: export default ({ children }: LayoutProps) => children',
  'src/routes/blog/+loading.tsx has no component, its default export: export default () => <p>Loading…</p>',
  'src/routes/empty/+page.tsx has no component, its default export: export default function Page() { … }. A file that only answers requests is +server.ts',
]
/** Those that the app cannot do without: the layout, the loading page and the page with nothing to answer. */
const needed = (line: string): boolean => /blog\/\+(layout|loading)|empty/.test(line)

/** The warnings about components that `work` prints, with what it gives. */
async function warned<T>(work: () => Promise<T>): Promise<{ lines: string[]; result: T }> {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const result = await work()
    const lines = warn.mock.calls.map(([line]) => String(line))
    return { lines: lines.filter((line) => line.includes('has no component')), result }
  } finally {
    warn.mockRestore()
  }
}

test('a build stops at the files each request needs, and names them all; it warns of the others', async () => {
  const { lines, result } = await warned(() => buildError(app(bare)))
  expect(result.split('\n')).toEqual(said.filter(needed))
  expect(lines).toEqual(said.filter((line) => !needed(line)).map((line) => `[fyrqo] ${line}`))
}, 20_000)

test('`fyrqo dev` warns once, and builds the other pages; `fyrqo check` tells the same', async () => {
  const root = app(bare)
  const config = await loadConfig(root, 'dev')
  const { lines } = await warned(async () => {
    for (let i = 0; i < 2; i++) await build(config, { dev: true, outDir: `${root}/.fyrqo/dev/1` })
  })
  expect(lines).toEqual(said.map((line) => `[fyrqo] ${line}`))
  const { issues } = await projectCheck(root, '0.0.0')
  expect(issues.filter((i) => said.includes(i.message)).map((i) => i.level)).toEqual(
    said.map((line) => (needed(line) ? 'error' : 'warning')),
  )
}, 30_000)

test('a page that answers before it is drawn needs no component, nor does a layout around it', async () => {
  const redirects = "import { redirect } from 'fyrqo/server'\n"
  const root = app({
    'src/routes/old/+layout.ts': withRules,
    'src/routes/old/+page.ts': `${redirects}export const loader = () => { throw redirect('/new') }`,
    'src/routes/out/+page.ts': `${redirects}export const action = () => redirect('/bye')`,
    'src/routes/in/+page.ts': `${redirects}export const guard = () => redirect('/login')`,
    'src/routes/up/+page.ts': `${redirects}export const before = [() => redirect('/top')]`,
  })
  const { lines, result } = await warned(() => loadApp(root))
  await using built = result
  expect(lines.map((line) => line.slice(0, line.indexOf(' has no')))).toEqual(
    ['in', 'old', 'out', 'up'].map((name) => `[fyrqo] src/routes/${name}/+page.ts`),
  )
  const to = async (path: string, init?: RequestInit) =>
    (await built(new Request(`http://localhost${path}`, init))).headers.get('location')
  expect(await to('/old')).toBe('/new')
  expect(await to('/out', { method: 'POST', body: new URLSearchParams() })).toBe('/bye')
  expect(await to('/in')).toBe('/login')
  expect(await to('/up')).toBe('/top')
  expect(await buildError(root)).toBe('')
}, 30_000)

test('a component of another file counts, and a layout no page is drawn in needs none', async () => {
  const root = app({
    'src/components/About.tsx': page,
    'src/components/Shell.tsx':
      "import type { LayoutProps } from 'fyrqo'\nexport function Shell({ children }: LayoutProps) { return <main>{children}</main> }",
    'src/routes/about/+page.tsx': "export { default } from '../../components/About.tsx'",
    'src/routes/about/+layout.tsx': "export { Shell as default } from '../../components/Shell.tsx'",
    'src/routes/api/+layout.ts': withRules,
    'src/routes/api/time/+server.ts': "export const GET = () => new Response('now')",
  })
  expect(await buildError(root)).toBe('')
}, 20_000)

test('a `+loading` builds in a folder without pages; the list says which paths each is for, the deepest first', async () => {
  const root = app({
    'fyrqo.config.ts': "export default { navigation: 'client' }",
    'src/routes/later/+loading.tsx': 'export default () => <p>Wait</p>',
    'src/routes/v1.0/[id]/+loading.tsx': 'export default () => <p>Item</p>',
  })
  const { clientDir } = await buildApp(root)
  const [file = ''] = new Bun.Glob('**/loading-*.json').scanSync({ cwd: clientDir })
  const pages: { test: string; html: string }[] = JSON.parse(
    readFileSync(join(clientDir, file), 'utf8'),
  )
  const shown = (path: string) => pages.find((page) => path.match(page.test))?.html
  expect(
    ['/later', '/later/on', '/laterr', '/v1.0/7', '/v1.0/7/edit', '/v1x0/7'].map(shown),
  ).toEqual(['<p>Wait</p>', '<p>Wait</p>', undefined, '<p>Item</p>', '<p>Item</p>', undefined])
}, 20_000)
