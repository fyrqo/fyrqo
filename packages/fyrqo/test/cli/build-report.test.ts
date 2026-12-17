import { expect, test } from 'bun:test'
import { buildReport, reportMode } from '../../src/cli/build-report.ts'
import { positionals } from '../../src/cli/cli.ts'

test('build reports accept one mode without consuming service names', () => {
  expect(reportMode([])).toBe('routes')
  expect(reportMode(['--report=files'])).toBe('files')
  const args = ['orders', '--report', 'summary', 'search']
  expect(reportMode(args)).toBe('summary')
  expect(positionals(args)).toEqual(['orders', 'search'])
  for (const bad of [['--report'], ['--report', 'full'], ['--report=files', '--report=summary']])
    expect(() => reportMode(bad)).toThrow('--report')
})

test('counts UTF-8 bytes and distinct local references without exposing query values', () => {
  const rows: string[] = []
  const report = buildReport('routes', (line) => rows.push(line))
  const html =
    '<link rel="stylesheet" href="/app.css"><link rel=canonical href="/foo"><img src="/logo.svg?token=private"><img src="/logo.svg"><script src="https://other.invalid/a.js"></script><fyrqo-island data-c="./ui.js"></fyrqo-island>🌎'
  report.rendered('/news/?token=private', true, html)
  report.rendered('/other', true, new TextEncoder().encode('<img src="/logo.svg">'), true)
  report.rendered('/feed.json', false, 127)
  report.finish()
  expect(rows[1]).toContain(`${Buffer.byteLength(html)}      3`)
  expect(rows[2]).toMatch(/cache\s+21\s+1(?:\s+—){4}\s+HTML/)
  expect(rows[3]).toMatch(/static\s+127(?:\s+—){5}\s+API GET/)
  expect(rows[4]).toContain('distinct local assets 3')
  expect(rows.join('')).not.toContain('private')
})

test('summary omits paths, individual outputs and the asset scan', () => {
  const rows: string[] = []
  const report = buildReport('summary', (line) => rows.push(line))
  expect(report.detail).toBe(false)
  report.rendered('/secret', true, 'é')
  report.finish()
  expect(rows).toEqual(['rendered: files 1 · cache seeds 0 · 2 B'])
})

test('reports server pages and methods without running handlers or fabricating sizes', () => {
  const rows: string[] = []
  const report = buildReport('routes', (line) => rows.push(line))
  const fail = (): never => {
    throw new Error('unexpected request')
  }
  report.routes(
    [
      {
        id: '/items',
        pattern: '/items',
        layouts: [],
        page: { default: fail },
        endpoint: { GET: fail, PATCH: fail },
      },
      { id: '/cart', pattern: '/cart', layouts: [], page: { default: fail, ssr: false } },
      { id: '/built', pattern: '/built', layouts: [], page: { default: fail, prerender: true } },
    ],
    [],
    false,
  )
  expect(rows.join('\n')).toMatch(/request(?:\s+—){6}\s+SSR \+ API GET, PATCH\s+\/items/)
  expect(rows.join('\n')).toMatch(/client\s+\/cart/)
  expect(rows.join('\n')).not.toContain('/built')
})

test('all concrete paths for a translated dynamic page use the route graph, including lazy chunks', () => {
  const rows: string[] = []
  const report = buildReport('routes', (s) => rows.push(s), {
    '/items/[id]': { files: ['a.js', 'b.js'], lazyFiles: 1, brotli: 1536, lazyBrotli: 512 },
  })
  report.rendered('/de/items/a', true, 'ok', false, '/items/[id]')
  expect(rows[1]).toMatch(/2\s+0\s+2\s+1\s+1\.00\s+1\.50\s+HTML\s+\/de\/items\/a/)
})
