import { afterAll, expect, test } from 'bun:test'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { projectCheck } from '../../src/cli/check.ts'
import { reply } from '../../src/cli/mcp.ts'
import { projectCommand } from '../../src/cli/project.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
const root = create({
  'package.json': '{"dependencies":{"fyrqo":"1.0.0"}}',
  'fyrqo.config.ts': 'export default {portable:false}',
  'src/routes/(app)/+layout.tsx':
    "import type {LayoutProps} from 'fyrqo'; export default function Layout(props: LayoutProps<'/'>) {return <div>{props.children}</div>}",
  'src/routes/(app)/+page.tsx': 'export default function Page(){return <main>Example</main>}',
  'src/components/Click.tsx': "'use island'; export function Click(){return <button>Go</button>}",
  '.fyrqo/sizes.json': '{"routes":{"/":{"brotli":673}}}',
})
const rpc = async (method: string, params: unknown = {}) =>
  JSON.stringify(await reply(root, '1.0.0', { id: 1, jsonrpc: '2.0', method, params }))
const call = (name: string, args: unknown = {}) => rpc('tools/call', { name, arguments: args })

test('local project tools use the guide, schema and compiler', async () => {
  expect(await rpc('initialize')).toContain('protocolVersion')
  expect(await rpc('tools/list')).toContain('docs_search')
  expect(await rpc('unknown')).toContain('-32601')
  expect(
    await reply(root, '1.0.0', { jsonrpc: '2.0', method: 'notifications/initialized' }),
  ).toBeUndefined()
  expect(await rpc('resources/list')).toContain('fyrqo://docs/cli')
  expect(await rpc('resources/read', { uri: 'fyrqo://app/routes' })).toContain(
    'src/routes/(app)/+page.tsx',
  )
  expect(await rpc('resources/read', { uri: 'fyrqo://docs/quick-start' })).toContain('create')
  expect(await rpc('prompts/get', { name: 'fyrqo' })).toContain('TSX')
  expect(await call('docs_read', { page: 'cli' })).toContain('fyrqo check')
  expect(await call('docs_search', { query: 'islands' })).toContain('islands')
  expect(await call('config', { key: 'budgets.clientJs' })).toContain('Brotli')
  expect(await call('routes')).toContain('src/routes/(app)/+layout.tsx')
  expect(await call('size', { route: '/' })).toContain('673')
  expect(await call('check')).toContain('Click')
  const result = await projectCheck(root, '1.0.0')
  expect(result.issues.some((i) => i.fix.includes("LayoutProps<'/(app)'>"))).toBe(true)
})

test('check finds the files it is asked for however they are given, and names those it did not look at', async () => {
  const app = create({
    'package.json': '{"dependencies":{"fyrqo":"1.0.0"}}',
    'fyrqo.config.ts': 'export default {}',
    // One finding of the setup hides none of the rest.
    '.env': 'SECRET=1',
    'src/routes/+page.tsx': 'export default () => <p>Here</p>',
    'src/components/Broken.tsx': 'export const Broken = () => { return <p>',
    'src/lib/broken.ts': 'export const broken = {',
  })
  const messages = async (...files: string[]) =>
    (await projectCheck(app, '1.0.0', files)).issues.map((i) => i.message)
  const [tsx, ts] = ['src/components/Broken.tsx', 'src/lib/broken.ts']
  const cut = `Could not compile ${tsx}`
  for (const path of [tsx, `./${tsx}`, join(app, tsx), tsx.split('/').join('\\')])
    expect((await messages(path)).filter((m) => /compile|Not a source/.test(m))).toEqual([cut])
  expect((await messages(ts)).filter((m) => m.includes('compile'))).toEqual([
    `Could not compile ${ts}`,
  ])
  expect(await messages('src/components/Typo.tsx')).toContain(
    'Not a source file of this app, so not checked: src/components/Typo.tsx',
  )
  // No file named: every file.
  const all = await messages()
  expect(all).toContainEqual(expect.stringContaining('.env is not in .gitignore'))
  expect(all).toContain(cut)
  expect(all).toContain(`Could not compile ${ts}`)
})

test('MCP refuses traversal, symlinks, bad arguments and accidental overwrites', async () => {
  for (const id of ['../oops', '/a/../../b', '/a//b'])
    expect(await call('create_route', { id, kind: 'page' })).toContain('isError')
  expect(await call('docs_read', { page: '../package' })).toContain('isError')
  expect(await call('docs_read', {})).toContain('isError')
  expect(await call('config', { extra: true })).toContain('isError')
  expect(await call('check', { files: [false] })).toContain('isError')
  const alias = join(root, 'src/routes/alias')
  symlinkSync(root, alias, 'dir')
  expect(await call('create_route', { id: '/alias', kind: 'page' })).toContain('isError')
  expect(existsSync(join(root, '+page.tsx'))).toBe(false)
  const route = { id: '/items', kind: 'route', methods: 'GET,PATCH' }
  expect(await call('create_route', { ...route, dryRun: 'false' })).toContain('isError')
  expect(await call('create_route', { ...route, dryRun: true })).toContain(
    'src/routes/items/+server.ts',
  )
  expect(existsSync(join(root, 'src/routes/items/+server.ts'))).toBe(false)
  expect(await call('create_route', route)).toContain('src/routes/items/+server.ts')
  expect(readFileSync(join(root, 'src/routes/items/+server.ts'), 'utf8')).toContain(
    'function PATCH',
  )
  const args = { id: '/new', kind: 'page' }
  expect(await call('create_route', args)).toContain('src/routes/new/+page.tsx')
  expect(await call('create_route', args)).toContain('isError')
  expect(readFileSync(join(root, 'src/routes/new/+page.tsx'), 'utf8')).toContain('New page')
})

test('project configuration exceptions stay out of assistant output', async () => {
  const root = create({ 'fyrqo.config.ts': 'throw new Error("sensitive-config-detail")' })
  for (const name of ['routes', 'check', 'size']) {
    const response = await reply(root, '1.0.0', {
      id: 2,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name },
    })
    expect(JSON.stringify(response)).not.toContain('sensitive-config-detail')
  }
})

test('project tools respect service boundaries and route filters', async () => {
  const app = create({
    'package.json': '{"dependencies":{"fyrqo":"1.0.0"}}',
    'fyrqo.config.ts': `export default { portable: false, services: {
      site: { entry: 'site/server.ts', routes: { exclude: ['/internal'] } },
      api: { entry: 'api/server.ts', routes: { include: ['/items'] } },
    }}`,
    'site/server.ts': 'export default {}',
    'api/server.ts': 'export default {}',
    'site/routes/+page.tsx': 'export default function Page(){return <main/>}',
    'site/routes/internal/+page.tsx': 'export default function Hidden(){return <main/>}',
    'site/components/Toggle.tsx':
      "'use island'; export function Toggle(){return <button>Go</button>}",
    'api/routes/items/+server.ts': 'export function GET(){return new Response()}',
    '.fyrqo/services/site/sizes.json': '{"routes":{"/":{"brotli":624}}}',
  })
  const invoke = async (name: string, args: unknown = {}) =>
    JSON.stringify(
      await reply(app, '1.0.0', {
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    )
  const routes = await invoke('routes')
  expect(routes).toContain('site/routes/+page.tsx')
  expect(routes).toContain('api/routes/items/+server.ts')
  expect(routes).not.toContain('internal')
  expect(await invoke('check')).toContain('Toggle')
  expect(await invoke('size', { service: 'site', route: '/' })).toContain('624')
  const page = { id: '/news', kind: 'page' }
  expect(await invoke('create_route', page)).toContain('isError')
  expect(await invoke('create_route', { ...page, service: 'unknown' })).toContain('isError')
  expect(await invoke('create_route', { ...page, service: 'site' })).toContain(
    'site/routes/news/+page.tsx',
  )
  await projectCommand('generate', ['server', '/items/new', '--service', 'api'], app)
  expect(existsSync(join(app, 'api/routes/items/new/+server.ts'))).toBe(true)
  await expect(projectCommand('g', ['page', '/news', '--service'], app)).rejects.toThrow(
    '--service',
  )
  expect(existsSync(join(app, 'src/routes/news/+page.tsx'))).toBe(false)
})
