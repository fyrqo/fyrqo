import { describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkResponse, isJsonType } from '../../src/openapi/check-response.ts'
import { operationSchemas } from '../../src/openapi/document.ts'
import { Problem, problem, route, routeSchemas } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { RouteDef } from '../../src/router/index.ts'
import { createHandler, json } from '../../src/server/index.ts'

interface Case {
  name: string
  operation: string
  responses: Record<string, Record<string, unknown>>
  status: number
  contentType: string
  body: string
  problem: string | null
}

const { cases } = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/responses.json'),
    'utf8',
  ),
) as { cases: Case[] }

/** Runs `f` with `console.error` silenced (a mismatch is logged), returning what was logged. */
async function quietly<T>(f: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const logged: string[] = []
  const spy = spyOn(console, 'error').mockImplementation((m: unknown) => {
    logged.push(String(m))
  })
  try {
    return { value: await f(), logged }
  } finally {
    spy.mockRestore()
  }
}

describe('checkResponse', () => {
  test('the vectors both runtimes share: the same problem bytes, or the response as it was', async () => {
    for (const c of cases) {
      const handler = Object.assign(() => new Response(), { openapi: { responses: c.responses } })
      const response = new Response(c.body, {
        status: c.status,
        headers: { 'content-type': c.contentType },
      })
      const { value: out } = await quietly(() => checkResponse(handler, c.operation, response))
      if (c.problem === null) {
        expect(out, c.name).toBe(response)
        expect(await out.text(), c.name).toBe(c.body)
      } else {
        expect(out.status, c.name).toBe(500)
        expect(out.headers.get('content-type'), c.name).toBe('application/problem+json')
        expect(await out.text(), c.name).toBe(c.problem)
      }
    }
  })

  test('the log names the operation and each field', async () => {
    const handler = route({ responses: { 200: s.object({ n: s.number() }) } }, () =>
      json({ n: 'x' }),
    )
    const { logged } = await quietly(() =>
      checkResponse(handler, 'GET /n', Response.json({ n: 'x' })),
    )
    expect(logged).toEqual([
      '[fyrqo] The 200 response of GET /n does not match its schema.\n  /n: Expected number',
    ])
  })

  test('only JSON media types are checked', () => {
    expect(isJsonType('application/json')).toBe(true)
    expect(isJsonType('Application/JSON; charset=utf-8')).toBe(true)
    expect(isJsonType('application/problem+json')).toBe(true)
    expect(isJsonType('application/vnd.api+json')).toBe(true)
    expect(isJsonType('text/json')).toBe(false)
    expect(isJsonType('application/jsonl')).toBe(false)
    expect(isJsonType(null)).toBe(false)
  })

  test('a handler without `responses`, or no handler, passes the response through', async () => {
    const plain = new Response('{}', { headers: { 'content-type': 'application/json' } })
    expect(await checkResponse(() => plain, 'GET /', plain)).toBe(plain)
    expect(await checkResponse(undefined, 'GET /', plain)).toBe(plain)
  })

  test('a Standard Schema (without JSON Schema) is checked by its library on TS', async () => {
    const even = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: (v: unknown) =>
          typeof v === 'number' && v % 2 === 0
            ? { value: v }
            : { issues: [{ message: 'Must be even', path: [] }] },
      },
    }
    const handler = route({ responses: { 200: even } }, () => json(3))
    const { value } = await quietly(() => checkResponse(handler, 'GET /even', Response.json(3)))
    expect(await value.json()).toMatchObject({ errors: [{ path: '', message: 'Must be even' }] })
  })
})

describe('operations.json', () => {
  test('response schemas only when responses are checked; `{}` for a status without one', () => {
    const GET = route(
      {
        params: s.object({ id: s.string() }),
        responses: {
          200: s.object({ id: s.string() }),
          204: { description: 'Gone' },
          404: Problem,
        },
      },
      () => problem(404),
    )
    const spec = GET.openapi
    expect(routeSchemas(spec).responses).toBeUndefined()
    const checked = routeSchemas(spec, true).responses
    expect(Object.keys(checked ?? {})).toEqual(['200', '204', '404'])
    expect(checked?.['204']).toEqual({})
    expect(checked?.['200']).toMatchObject({ type: 'object', required: ['id'] })
    // Nothing to check: no `responses` key.
    const bare = route({ responses: { 204: { description: 'Gone' } } }, () => problem(404))
    expect(routeSchemas(bare.openapi, true).responses).toBeUndefined()
    const routes: RouteDef[] = [{ id: 'u', pattern: '/u/[id]', layouts: [], endpoint: { GET } }]
    expect(operationSchemas(routes, true)['GET /u/[id]']?.responses).toEqual(checked)
    expect(operationSchemas(routes)['GET /u/[id]']?.responses).toBeUndefined()
  })
})

describe('the handler', () => {
  const routes: RouteDef[] = [
    {
      id: 'n',
      pattern: '/api/n/[id]',
      layouts: [],
      endpoint: {
        GET: route(
          { params: s.object({ id: s.string() }), responses: { 200: s.object({ n: s.number() }) } },
          (_ctx, { params }) => json({ n: params.id === 'ok' ? 1 : params.id }),
        ),
      },
    },
  ]
  const manifest = { islands: {}, loader: '' }

  test('checks endpoint answers when given `checkResponse`, naming the route', async () => {
    const handler = createHandler({ routes, manifest, checkResponse })
    expect(await (await handler(new Request('http://x/api/n/ok'))).json()).toEqual({ n: 1 })
    const { value: res } = await quietly(() => handler(new Request('http://x/api/n/two')))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'The 200 response of GET /api/n/[id] does not match its schema.',
      errors: [{ path: '/n', message: 'Expected number' }],
    })
    // HEAD has no body to check.
    expect((await handler(new Request('http://x/api/n/two', { method: 'HEAD' }))).status).toBe(200)
  })

  test('without it (a production build), answers go out unchecked', async () => {
    const handler = createHandler({ routes, manifest })
    expect(await (await handler(new Request('http://x/api/n/two'))).json()).toEqual({ n: 'two' })
  })
})
