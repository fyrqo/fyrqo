import { afterAll, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { projectCheck } from '../../src/cli/check.ts'
import { loadConfig } from '../../src/cli/config.ts'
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
]

test('a build stops at the pages and layouts without a component, and names them all', async () => {
  expect((await buildError(app(bare))).split('\n')).toEqual(said)
}, 20_000)

test('`fyrqo dev` warns once, and builds the other pages; `fyrqo check` tells the same', async () => {
  const root = app(bare)
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const config = await loadConfig(root, 'dev')
    for (let i = 0; i < 2; i++) await build(config, { dev: true, outDir: `${root}/.fyrqo/dev/1` })
    const lines = warn.mock.calls.map(([line]) => String(line))
    expect(lines.filter((line) => line.includes('has no component'))).toEqual(
      said.map((line) => `[fyrqo] ${line}`),
    )
  } finally {
    warn.mockRestore()
  }
  const { issues } = await projectCheck(root, '0.0.0')
  expect(issues.filter((i) => said.includes(i.message)).map((i) => i.level)).toEqual(
    said.map(() => 'error'),
  )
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

test('a `+loading` builds in a folder without pages', async () => {
  const root = app({
    'fyrqo.config.ts': "export default { navigation: 'client' }",
    'src/routes/later/+loading.tsx': 'export default () => <p>Wait</p>',
  })
  const { clientDir } = await buildApp(root)
  const [file = ''] = new Bun.Glob('**/loading-*.json').scanSync({ cwd: clientDir })
  expect(JSON.parse(readFileSync(join(clientDir, file), 'utf8'))).toEqual([
    { pattern: '/later', html: '<p>Wait</p>' },
  ])
}, 20_000)
