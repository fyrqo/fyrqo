import { describe, expect, test } from 'bun:test'
import { createClient } from '../../src/openapi/client.ts'
import { contract, implement } from '../../src/openapi/contract.ts'
import { contractMismatches } from '../../src/openapi/document.ts'
import type {
  Body,
  ErrorOf,
  Params,
  Query,
  RequestOf,
  ResponseOf,
} from '../../src/openapi/helpers.ts'
import { Problem, route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { RouteDef } from '../../src/router/index.ts'
import type { RequestContext } from '../../src/router/types.ts'
import { json } from '../../src/server/handler.ts'

/** Compile-time equality: `true` only when A and B are the same type. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const same = <A, B>(_: Equal<A, B>): void => {}

const User = s.object({ id: s.string(), name: s.string() })
const getUser = contract({
  method: 'GET',
  path: '/api/users/[id]',
  params: s.object({ id: s.string() }),
  query: s.object({ limit: s.integer().default(10) }),
  responses: { 200: User, 404: Problem },
})
const createUser = contract({
  method: 'POST',
  path: '/api/users',
  body: s.object({ name: s.string().min(1) }),
  responses: { 201: User, 409: Problem },
})

const ctx = (url: string, init?: RequestInit): RequestContext => {
  const request = new Request(url, init)
  return {
    request,
    url: new URL(url),
    params: { id: 'u1' },
    route: { id: '/api/users/[id]' },
  } as unknown as RequestContext
}

describe('contract first (RFC 0019 §2)', () => {
  test('implement: validated, typed input, and the contract travels with the handler', async () => {
    const GET = implement(getUser, async (_c, { params, query }) => {
      same<typeof params, { id: string }>(true)
      same<typeof query, { limit: number }>(true)
      return json({ id: params.id, name: `n${query.limit}` })
    })
    expect(GET.contract).toBe(getUser)
    expect(await (await GET(ctx('http://x/api/users/u1?limit=3'))).json()).toEqual({
      id: 'u1',
      name: 'n3',
    })
    expect((await GET(ctx('http://x/api/users/u1?limit=x'))).status).toBe(400)
  })

  test('a response that is not the contract body is a type error; a plain Response is allowed', () => {
    // @ts-expect-error: `id` must be a string.
    implement(getUser, async () => json({ id: 1, name: 'a' }))
    implement(getUser, async () => new Response(null, { status: 404 }))
  })

  test('the helpers read a contract, a handler or a route', () => {
    same<ResponseOf<typeof getUser>, { id: string; name: string }>(true)
    same<ResponseOf<typeof createUser, 201>, { id: string; name: string }>(true)
    same<Params<typeof getUser>, { id: string }>(true)
    same<Query<typeof getUser>, { limit: number }>(true)
    same<Body<typeof createUser>, { name: string }>(true)
    same<ErrorOf<typeof createUser>['status'], 409>(true)
    const POST = route({ body: s.object({ n: s.number() }), responses: { 200: User } }, async () =>
      json({ id: 'a', name: 'b' }),
    )
    same<Body<typeof POST>, { n: number }>(true)
    same<RequestOf<typeof createUser>['body'], { name: string }>(true)
  })

  test('the build names an endpoint whose contract is another method or path', () => {
    const GET = implement(getUser, async () => new Response())
    const routes = (pattern: string, endpoint: Record<string, unknown>) =>
      [{ pattern, endpoint }] as unknown as RouteDef[]
    expect(contractMismatches(routes('/api/users/[id]', { GET }))).toEqual([])
    expect(contractMismatches(routes('/api/people/[id]', { GET }))).toEqual([
      'GET /api/people/[id]: the contract says GET /api/users/[id]',
    ])
    expect(contractMismatches(routes('/api/users/[id]', { POST: GET }))).toEqual([
      'POST /api/users/[id]: the contract says GET /api/users/[id]',
    ])
  })

  test('client.call(contract): its method and path, typed', async () => {
    const seen: string[] = []
    const api = createClient<Record<never, never>>({
      baseUrl: 'http://x',
      fetch: (async (input: string, init: RequestInit) => {
        seen.push(`${init.method} ${input} ${init.body ?? ''}`)
        return Response.json({ id: 'u1', name: 'n' })
      }) as typeof fetch,
    })
    const user = await api.call(getUser, { params: { id: 'u1' }, query: { limit: 2 } })
    same<typeof user, { id: string; name: string }>(true)
    await api.call(createUser, { body: { name: 'a' } })
    expect(seen).toEqual([
      'GET http://x/api/users/u1?limit=2 ',
      'POST http://x/api/users {"name":"a"}',
    ])
  })
})
