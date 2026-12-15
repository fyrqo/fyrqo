import { expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { buildRules, pathRules } from '#router/rules'
import { openapiDocument, route, s } from '../../src/openapi/index.ts'

test('each operation shows its route rules: the rate limit (x-rate-limit, the 429) and its Cache-Control', () => {
  const routes: RouteDef[] = [
    {
      id: 'api/items',
      pattern: '/api/items',
      layouts: [],
      endpoint: {
        rules: { cache: 'public, max-age=60' },
        GET: route({ responses: { 200: s.array(s.string()) } }, () => Response.json([])),
        POST: route({ body: s.object({ name: s.string() }), rules: { cache: null } }, () =>
          Response.json(1),
        ),
      },
    },
  ]
  const paths = pathRules({ '/api/**': { rateLimit: { limit: 10, window: 60 } } })
  const doc = openapiDocument(routes, { info: { title: 'x', version: '1' } }, (r, m) =>
    buildRules(r, m, paths),
  )
  const header = { description: expect.any(String), schema: { type: 'string' } }
  const limit = { limit: 10, window: 60, key: 'ip' }
  expect(doc).toMatchObject({
    paths: {
      '/api/items': {
        get: {
          'x-rate-limit': limit,
          responses: {
            200: {
              headers: {
                'Cache-Control': { schema: { type: 'string' }, example: 'public, max-age=60' },
              },
            },
            429: {
              headers: { RateLimit: header, 'RateLimit-Policy': header, 'Retry-After': header },
            },
          },
        },
        post: { 'x-rate-limit': limit },
      },
    },
  })
  expect(JSON.stringify(Reflect.get(doc, 'paths'))).toContain('"post":')
  const post = JSON.stringify(doc).split('"post":')[1] ?? ''
  expect(post).not.toContain('Cache-Control')
})

test("the codecs' media types are listed beside JSON for request bodies and JSON responses (RFC 0031 §6)", () => {
  const routes: RouteDef[] = [
    {
      id: 'api/lines',
      pattern: '/api/lines',
      layouts: [],
      endpoint: {
        POST: route(
          {
            body: s.array(s.object({ n: s.integer() })),
            responses: {
              200: s.array(s.integer()),
              202: { schema: s.string(), contentType: 'text/csv' },
            },
          },
          () => Response.json([]),
        ),
      },
    },
  ]
  const info = { title: 'x', version: '1' }
  const op = (types?: string[]) => {
    const doc = openapiDocument(routes, { info }, undefined, types) as {
      paths: Record<
        string,
        {
          post: { requestBody: { content: object }; responses: Record<string, { content: object }> }
        }
      >
    }
    return doc.paths['/api/lines']?.post
  }
  const post = op(['application/x-ndjson', 'application/json'])
  expect(Object.keys(post?.requestBody.content ?? {})).toEqual([
    'application/json',
    'application/x-ndjson',
  ])
  expect(Object.keys(post?.responses['200']?.content ?? {})).toEqual([
    'application/json',
    'application/x-ndjson',
  ])
  // A response of its own type, and the 400 problem, keep theirs.
  expect(Object.keys(post?.responses['202']?.content ?? {})).toEqual(['text/csv'])
  expect(Object.keys(post?.responses['400']?.content ?? {})).toEqual(['application/problem+json'])
  // Without codecs, JSON alone, as before.
  expect(Object.keys(op()?.requestBody.content ?? {})).toEqual(['application/json'])
})
