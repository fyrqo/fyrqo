import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { basePrefix, endpointPrefixes, scanRoutes } from '../../src/router/scan.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-mounts-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
for (const f of [
  '+page.tsx',
  'about/+page.tsx',
  'v1/users/+server.ts',
  'v1/users/[id]/+server.ts',
  'docs/+page.tsx',
  'docs/search/+server.ts',
  'feed/+page.tsx',
  'feed/+server.ts',
  '(internal)/health/+server.ts',
  '[slug]/+server.ts',
]) {
  mkdirSync(dirname(join(dir, f)), { recursive: true })
  writeFileSync(join(dir, f), 'export {}\n')
}

const table = (routes: { pattern: string; page?: string; endpoint?: string }[]) =>
  routes.map((r) => `${r.pattern} ${r.page ? 'page' : ''}${r.endpoint ? 'endpoint' : ''}`).sort()

describe('the folders links never localize (RFC 0019 §1)', () => {
  test('first segments whose routes are all endpoints: wherever the API lives, never /api assumed', async () => {
    const { routes } = await scanRoutes(dir)
    // `/docs` has a page too, `/[slug]` would match every path, and `/` is the root.
    expect(endpointPrefixes(routes)).toEqual(['/health', '/v1'])
  })
})

describe('api.base', () => {
  test('normalized: slashes either side, empty is none', () => {
    expect(['v1', '/v1/', '//v1', '', '/', undefined].map(basePrefix)).toEqual([
      '/v1',
      '/v1',
      '/v1',
      '',
      '',
      '',
    ])
  })

  test('every endpoint moves under it; a page in the same folder stays, as its own route', async () => {
    const { routes } = await scanRoutes(dir, { apiBase: '/api/' })
    expect(table(routes)).toEqual([
      '/ page',
      '/about page',
      '/api/[slug] endpoint',
      '/api/docs/search endpoint',
      '/api/feed endpoint',
      '/api/health endpoint',
      '/api/v1/users endpoint',
      '/api/v1/users/[id] endpoint',
      '/docs page',
      '/feed page',
    ])
    // The base is then the only API folder.
    expect(endpointPrefixes(routes)).toEqual(['/api'])
  })

  test('without it, routes are as their folders say', async () => {
    const { routes } = await scanRoutes(dir)
    expect(table(routes)).toContain('/feed pageendpoint')
  })
})
