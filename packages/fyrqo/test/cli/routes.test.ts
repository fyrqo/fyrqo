import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathRules } from '#router/rules'
import { formatRouteReport, routeReport } from '../../src/cli/routes.ts'

afterEach(() => {
  delete process.env.FYRQO_ROUTES_EXCLUDE
})

const app = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-routes-'))
  const file = (path: string): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), 'export default () => null\n')
  }
  file('+page.tsx')
  file('about/+page.tsx')
  file('api/users/+server.ts')
  file('api/internal/+server.ts')
  return dir
}

test('fyrqo routes: every route, whether the lists serve it, and the paths that match nothing', async () => {
  const lists = { include: ['/api', '/apii'], exclude: ['/api/internal'] }
  const report = await routeReport(app(), lists)
  expect(report.routes.map((r) => [r.pattern, r.kind, r.served])).toEqual([
    ['/', 'page', false],
    ['/about', 'page', false],
    ['/api/internal', 'endpoint', false],
    ['/api/users', 'endpoint', true],
  ])
  expect(report.unmatched).toEqual(['/apii'])
  const text = formatRouteReport(report, lists)
  expect(text).toContain(
    '1 of 4 routes served (backend.routes: include /api, /apii; exclude /api/internal)',
  )
  expect(text).toContain('! "/apii" matches no route')
})

test('a single-segment wildcard includes literal endpoints before exclusions', async () => {
  const lists = { include: ['/api/*'], exclude: ['/api/internal'] }
  const report = await routeReport(app(), lists)
  expect(report.routes.filter((r) => r.served).map((r) => r.pattern)).toEqual(['/api/users'])
  expect(report.unmatched).toEqual([])
})

test('realtime channels are in the report, at the addresses that the lists name', async () => {
  const lists = { include: ['/api', '/_fyrqo/ch/chat', '/_fyrqo/ch/chatt'] }
  const channels = ['chat', 'ops']
  const report = await routeReport(app(), lists, undefined, undefined, undefined, { channels })
  expect(report.unmatched).toEqual(['/_fyrqo/ch/chatt'])
  const text = formatRouteReport(report, lists)
  expect(text).toContain('✓ /_fyrqo/ch/chat  channel\n· /_fyrqo/ch/ops   channel  (left out)')
  expect(text).toContain('3 of 6 routes served')
})

test('the deploy-time lists narrow the report as they narrow the server', async () => {
  process.env.FYRQO_ROUTES_EXCLUDE = '/about'
  const report = await routeReport(app(), undefined)
  expect(report.routes.filter((r) => !r.served).map((r) => r.pattern)).toEqual(['/about'])
})

test("fyrqo routes: each route's effective rules, and where each value came from", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-routes-'))
  const file = (path: string, source: string): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), source)
  }
  file(
    'admin/+layout.tsx',
    "export const rules = { timeout: '2s', cache: 'private' }\nexport default () => null\n",
  )
  file('admin/+page.tsx', 'export const cache = false\nexport default () => null\n')
  file(
    'admin/api/+server.ts',
    [
      'export const rules = { rateLimit: { limit: 5, window: 60 } }',
      'export function GET() { return new Response() }',
      'export const POST = route({ rules: { bodyLimit: 1024, timeout: null } }, () => new Response())',
      'export const revalidate = settings.revalidate',
    ].join('\n'),
  )
  file(
    'admin/form/+page.tsx',
    [
      'export const rules = { tenant: { required: true } }',
      'export const action = route({ rules: { tenant: null, bodyLimit: 10 } }, () => ({}))',
      'export default () => null',
    ].join('\n'),
  )
  const paths = pathRules({ '/**': { cache: false } })
  const report = await routeReport(dir, undefined, undefined, paths)
  const text = formatRouteReport(report, undefined)
  expect(text).toContain('    page    cache: no-store  ← admin\n')
  expect(text).toContain('    page    timeout: 2000 ms  ← admin/+layout')
  expect(text).toContain('    GET     cache: private  ← admin/+layout')
  expect(text).toContain('    GET     rateLimit: 5 per 60s by ip  ← admin/api')
  expect(text).toContain('    POST    bodyLimit: 1024 bytes  ← admin/api POST')
  // The server's own limit comes first: a larger one of a route never counts.
  expect(formatRouteReport(report, undefined, 1000)).toContain(
    '    POST    bodyLimit: 1024 bytes (server.limits.bodyBytes stops at 1000)  ← admin/api POST',
  )
  expect(formatRouteReport(report, undefined, 1024)).toContain('bodyLimit: 1024 bytes  ←')
  expect(text).toContain('    POST    timeout: off  ← admin/api POST')
  // A plugin's key (RFC 0031) with the built-in ones; a page's action is a target of its own.
  expect(text).toContain('    page    tenant: {"required":true}  ← admin/form')
  expect(text).toContain('    action  bodyLimit: 10 bytes  ← admin/form POST')
  expect(text).toContain('    action  tenant: off  ← admin/form POST')
  expect(text).toMatch(
    /\? revalidate \(.*admin\/api\/\+server\.ts\): not a literal, known when the route runs/,
  )
})

test('fyrqo routes: what only the server caches, why, and what to write when it is for everybody', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-routes-'))
  const file = (path: string, ...lines: string[]): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), `${lines.join('\n')}\n`)
  }
  const revalidate = 'export const revalidate = 60'
  const page = [revalidate, 'export default () => null']
  const GET = 'export const GET = () => new Response()'
  file('open/+page.tsx', ...page)
  file('own/+page.tsx', ...page, 'export function guard() { return true }')
  file('from/+page.tsx', ...page, "export { signedIn as guard } from '../../auth.ts'")
  file('club/+layout.tsx', 'export const guard = () => true', 'export default () => null')
  file('club/news/+page.tsx', ...page)
  file('club/data/+server.ts', revalidate, GET)
  file('hook/+server.ts', revalidate, 'export const before = [check]', GET)
  file('empty/+page.tsx', ...page, 'export const before = []')
  file('said/+page.tsx', ...page, 'export const guard = check', "export const cache = 'public'")
  file(
    'keyed/+server.ts',
    revalidate,
    "export const GET = route({ security: ['bearer'] }, () => new Response())",
  )
  const text = async (app?: Parameters<typeof routeReport>[5]): Promise<string[]> =>
    formatRouteReport(
      await routeReport(dir, undefined, undefined, undefined, undefined, app),
      undefined,
    )
      .split('\n')
      .filter((l) => l.includes('private, no-cache') || l.startsWith('✓'))
      .map((l) => l.replace(/ \(for everybody: (.*)\)$/, '').replace(/ {2,}/g, ' '))
  const own = [
    '✓ /club/data endpoint',
    ' GET cache: private, no-cache ← guard in club/+layout',
    '✓ /club/news page',
    ' page cache: private, no-cache ← guard in club/+layout',
    '✓ /empty page',
    '✓ /from page',
    ' page cache: private, no-cache ← its own guard',
    '✓ /hook endpoint',
    ' GET cache: private, no-cache ← its own before',
    '✓ /keyed endpoint',
    ' GET cache: private, no-cache ← security',
    '✓ /open page',
    '✓ /own page',
    ' page cache: private, no-cache ← its own guard',
    '✓ /said page',
  ]
  expect(await text()).toEqual(own)
  file('../hooks.ts', 'export const before = [log]')
  const all = await text({ hooks: join(dir, '../hooks.ts') })
  expect(all).toContain(" page cache: private, no-cache ← the app's before hooks")
  expect(all.filter((l) => l.startsWith('✓') || l.includes('/said'))).toHaveLength(9)
  expect(await text({ plugins: [{ name: 'gate', before: () => undefined }] })).toContain(
    ' page cache: private, no-cache ← plugin gate',
  )
  const full = formatRouteReport(await routeReport(dir, undefined), undefined)
  expect(full).toContain(
    "  ← its own guard (for everybody: export const cache = 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400')",
  )
})

test('fyrqo routes: what each method of an endpoint is for, from its `summary` or its contract', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-routes-'))
  const file = (path: string, ...lines: string[]): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), `${lines.join('\n')}\n`)
  }
  file(
    'contracts/users.ts',
    "import { contract } from 'fyrqo/openapi'",
    "export const getUser = contract({ method: 'GET', path: '/users/[id]', summary: 'Get a user' })",
  )
  file('contracts/index.ts', "export * from './users.ts'")
  file(
    'routes/users/[id]/+server.ts',
    "import { getUser as contract } from '../../../contracts/index.ts'",
    'export const GET = implement(contract, async () => json({}))',
    "export const PATCH = route({ summary: 'Rename a user', body }, async () => json({}))",
    'export const DELETE = route({ tags: [] }, async () => json({}))',
    'export const PUT = route({ summary: words.put }, async () => json({}))',
    "export const POST = implement(contractOf('x'), async () => json({}))",
  )
  file('routes/health/+server.ts', "export const GET = () => new Response('ok')")
  const text = formatRouteReport(await routeReport(join(dir, 'routes'), undefined), undefined)
  expect(text.split('\n').slice(0, 6)).toEqual([
    '✓ /health      endpoint',
    '    layouts none',
    '✓ /users/[id]  endpoint',
    '    layouts none',
    '    GET     Get a user',
    '    PATCH   Rename a user',
  ])
})
