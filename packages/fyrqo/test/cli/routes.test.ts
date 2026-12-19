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
  expect(text).toContain('    POST    timeout: off  ← admin/api POST')
  // A plugin's key (RFC 0031) with the built-in ones; a page's action is a target of its own.
  expect(text).toContain('    page    tenant: {"required":true}  ← admin/form')
  expect(text).toContain('    action  bodyLimit: 10 bytes  ← admin/form POST')
  expect(text).toContain('    action  tenant: off  ← admin/form POST')
  expect(text).toMatch(
    /\? revalidate \(.*admin\/api\/\+server\.ts\): not a literal, known when the route runs/,
  )
})
