import { describe, expect, test } from 'bun:test'
import { renderApiDocs } from '../../src/api-docs/index.ts'
import { readModel } from '../../src/api-docs/model.ts'
import { versionChanges } from '../../src/api-docs/versions.ts'

const user = (extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties: { id: { type: 'string' }, name: { type: 'string' }, ...extra },
  required: ['id'],
})
const get = (id: string, schema: unknown, params: unknown[] = []) => ({
  get: {
    operationId: id,
    parameters: params,
    responses: { 200: { description: 'OK', content: { 'application/json': { schema } } } },
  },
})

const doc = {
  openapi: '3.2.1',
  info: { title: 'Versions', version: '2' },
  paths: {
    '/api/v1/users/{id}': get('getUserV1', user({ email: { type: 'string' } })),
    '/api/v2/users/{id}': get('getUser', user(), [
      { name: 'expand', in: 'query', required: true, schema: { type: 'string' } },
    ]),
    '/api/v2/teams': get('listTeams', { type: 'array', items: { type: 'string' } }),
    '/api/v10/users/{id}': get('getUserV10', user()),
    '/health': get('health', { type: 'string' }),
  },
}

describe('versions', () => {
  test('path versions are found and sorted as numbers; the latest is chosen', () => {
    const model = readModel(doc, 'folders')
    expect(model.versions.map((v) => v.segment)).toEqual(['v1', 'v2', 'v10'])
    expect(model.ops.find((o) => o.id === 'health')?.version).toBeUndefined()
    const html = renderApiDocs(doc)
    expect(html).toContain(
      '<select id="fq-ver" data-default="v10"><option value="v1">v1</option><option value="v2">v2</option><option value="v10" selected>v10</option><option value="">All</option></select>',
    )
    expect(html).toContain('id="getUserV1" data-search=')
    expect(html).toMatch(/id="getUserV1" data-search="[^"]*" data-status="live" data-version="v1"/)
    // An operation without a version shows under every one.
    expect(html).toMatch(/id="health" data-search="[^"]*" data-status="live" aria-labelledby/)
  })

  test('the changelog: each version against the next, breaking changes marked, newest first', () => {
    const changes = versionChanges(readModel(doc, 'folders'))
    expect(changes.map((c) => `${c.from}→${c.to}`)).toEqual(['v2→v10', 'v1→v2'])
    const v1v2 = changes[1]?.changes ?? []
    expect(v1v2).toContainEqual({
      breaking: true,
      at: 'GET /api/{version}/users/{id} response 200 (application/json).email',
      change: 'removed',
    })
    expect(v1v2).toContainEqual({
      breaking: true,
      at: 'GET /api/{version}/users/{id} query expand',
      change: 'added',
    })
    expect(v1v2).toContainEqual({
      breaking: false,
      at: 'GET /api/{version}/teams',
      change: 'added',
    })
    const html = renderApiDocs(doc)
    expect(html).toContain('<section class="fq-part" id="changelog"')
    // Searched like the rest: a search for something else hides it and its link.
    expect(html).toContain('id="changelog" data-search="changelog versions v2 v10 v1"')
    expect(html).toContain('<h3>v1 → v2</h3><p class="fq-note">2 breaking, 1 compatible</p>')
    expect(html).toContain(
      '<span class="fq-badge fq-break">breaking</span> <code>GET /api/{version}/users/{id} query expand</code>: added',
    )
    expect(html).toContain('<a href="#changelog"><span class="fq-l">Changelog</span></a>')
    expect(html.indexOf('v2 → v10')).toBeLessThan(html.indexOf('v1 → v2'))
  })

  test('`x-fyrqo-version`: date folders, the header that picks one, and its default', () => {
    const dated = {
      'x-fyrqo-version': { path: '/{version}', header: 'Api-Version', default: '2026-01-01' },
      paths: {
        '/2026-01-01/items': get('itemsOld', { type: 'string' }),
        '/2026-06-01/items': get('items', { type: 'string' }),
        '/v3/other': get('other', { type: 'string' }),
      },
    }
    const model = readModel(dated, 'folders')
    expect(model.versions.map((v) => v.segment)).toEqual(['2026-01-01', '2026-06-01', 'v3'])
    expect(model.defaultVersion).toBe('2026-01-01')
    const html = renderApiDocs(dated)
    expect(html).toContain('data-default="2026-01-01"')
    expect(html).toContain(
      'send <code>Api-Version: v3</code> to the path without it; without the header, 2026-01-01 answers',
    )
    // Each operation says the header that reaches it at the path without its version.
    expect(html).toContain(
      '<dt>Version</dt><dd>2026-06-01, also as <code>Api-Version: 2026-06-01</code> at <code>/items</code></dd>',
    )
    // Below a prefix: only that segment is the version.
    const prefixed = readModel(
      {
        'x-fyrqo-version': { path: '/api/v{version}' },
        paths: { '/api/v2/x': get('x', {}), '/other/v9/y': get('y', {}) },
      },
      'folders',
    )
    expect(prefixed.versions.map((v) => `${v.segment}=${v.value}`)).toEqual(['v2=2'])
  })

  test('one version: no switcher and no changelog', () => {
    const html = renderApiDocs({ paths: { '/v1/a': get('a', {}) } })
    expect(html).not.toContain('id="fq-ver"')
    expect(html).not.toContain('id="changelog"')
  })
})
