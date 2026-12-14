import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('the deploy-time lists narrow the report as they narrow the server', async () => {
  process.env.FYRQO_ROUTES_EXCLUDE = '/about'
  const report = await routeReport(app(), undefined)
  expect(report.routes.filter((r) => !r.served).map((r) => r.pattern)).toEqual(['/about'])
})
