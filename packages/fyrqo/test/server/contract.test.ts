/**
 * An endpoint's contract, enforced by the request handler (RFC 0019): `security` (a 401 with `WWW-Authenticate`
 * when the credential is missing), `Deprecation` and `Sunset`, and the endpoint a version header picks. The rules
 * are tested on the vectors the Rust runtime tests too (`crates/fyrqo/tests/fixtures/api.json`).
 */
import { describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type CredentialSource,
  instant,
  lifecycleHeaders,
  MISSING_CREDENTIAL_TYPE,
  missingCredential,
  type SecurityCheck,
  type VersionRule,
  versionedPath,
} from '../../src/config/api.ts'
import { readCookie } from '../../src/config/http.ts'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { RouteDef } from '../../src/router/index.ts'
import { type AppOptions, createHandler, type Hooks } from '../../src/server/handler.ts'
import { json } from '../../src/server/index.ts'

interface Fixture {
  missingCredentialType: string
  schemes: Record<string, SecurityCheck>
  security: {
    name: string
    security: string[]
    headers?: Record<string, string>
    query?: string
    challenge: string | null
  }[]
  versions: {
    name: string
    rule: VersionRule
    path: string
    header?: string
    versioned: string | null
  }[]
}
const fixture: Fixture = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/api.json'), 'utf8'),
)

describe('the rules both runtimes test (fixtures/api.json)', () => {
  test('the problem type of a missing credential, which the typed client sends again on', () => {
    expect(MISSING_CREDENTIAL_TYPE).toBe(fixture.missingCredentialType)
  })
  for (const c of fixture.security)
    test(`security: ${c.name}`, () => {
      const headers = new Headers(c.headers)
      const query = new URLSearchParams(c.query ?? '')
      // A name that is no header name (the quoted one) is in no request: `Headers` refuses to look it up.
      const header = (name: string) => {
        try {
          return headers.get(name)
        } catch {
          return null
        }
      }
      const from: CredentialSource = {
        header,
        query: (name) => query.get(name),
        cookie: (name) => readCookie(header('cookie'), name),
      }
      const got = missingCredential(c.security, fixture.schemes, from)
      expect(got ?? null).toBe(c.challenge)
    })
  for (const c of fixture.versions)
    test(`versions: ${c.name}`, () => {
      expect(versionedPath(c.rule, c.path, c.header) ?? null).toBe(c.versioned)
    })
})

describe('Deprecation (RFC 9745) and Sunset (RFC 8594)', () => {
  test('a date is a Structured Field date, `@` and Unix seconds; a sunset an IMF-fixdate', () => {
    expect(lifecycleHeaders('2026-12-01', '2027-06-30')).toEqual({
      deprecation: '@1796083200',
      sunset: 'Wed, 30 Jun 2027 00:00:00 GMT',
    })
    // A Date, a time with its offset: whole seconds, in UTC.
    expect(lifecycleHeaders(new Date(Date.UTC(2023, 5, 30, 23, 59, 59, 900)), undefined)).toEqual({
      deprecation: '@1688169599',
    })
    expect(lifecycleHeaders(undefined, '2027-01-01T09:30:00+05:30')).toEqual({
      sunset: 'Fri, 01 Jan 2027 04:00:00 GMT',
    })
    // `true` has no header form (RFC 9745 is a date), nor `false`: the document says it.
    expect(lifecycleHeaders(true, undefined)).toEqual({})
    expect(lifecycleHeaders(false, undefined)).toEqual({})
  })

  test('anything else is refused when the route is made, not when a request comes', () => {
    // A date and time without an offset would be the machine's local time.
    for (const bad of ['2027-06-30T10:00', 'June 30, 2027', '2027-13-01', ''])
      expect(() => instant(bad, 'sunset')).toThrow(TypeError)
    expect(() => instant(new Date('nope'), 'deprecated')).toThrow('`deprecated` must be a Date')
    expect(() => route({ sunset: 'soon' }, () => new Response())).toThrow(TypeError)
  })

  test('a sunset before the deprecation is said when the route is made', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      route({ deprecated: '2027-01-01', sunset: '2026-01-01' }, () => new Response())
      expect(String(warn.mock.calls[0]?.[0])).toContain('RFC 9745 says it must not be')
      warn.mockClear()
      route({ deprecated: '2026-01-01', sunset: '2027-01-01' }, () => new Response())
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

/** An app with `/api/me` (bearer, deprecated), `/api/open` (`security: []`) and `/api/plain`. */
function app(options: AppOptions['api'], hooks?: Hooks, extra: RouteDef[] = []) {
  const me = route(
    {
      security: ['bearer'],
      deprecated: '2026-12-01',
      sunset: '2027-06-30',
      query: s.object({ n: s.integer() }),
    },
    async () => json({ me: true }),
  )
  const routes: RouteDef[] = [
    { id: '/api/me', pattern: '/api/me', layouts: [], endpoint: { GET: me } },
    {
      id: '/api/open',
      pattern: '/api/open',
      layouts: [],
      endpoint: { GET: route({ security: [] }, async () => json({ open: true })) },
    },
    {
      id: '/api/plain',
      pattern: '/api/plain',
      layouts: [],
      endpoint: { GET: () => json({ plain: true }) },
    },
    ...extra,
  ]
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes,
    ...(options ? { options: { trustedOrigins: [], builtins: [], dev: false, api: options } } : {}),
    // The refusals are audit events: kept off the test output unless a test listens.
    hooks: { audit: () => {}, ...hooks },
  })
}
const get = (h: ReturnType<typeof app>, path: string, headers?: HeadersInit) =>
  h(new Request(`http://localhost${path}`, headers ? { headers } : {}))
const bearer = {
  security: { bearer: { type: 'http' as const, scheme: 'bearer' } },
  securityCheck: 'enforce' as const,
}

describe('security', () => {
  test('a missing credential is a 401 problem with the challenge, before validation and the guards', async () => {
    let guarded = 0
    const h = app(bearer, {
      before: [
        () => {
          guarded++
        },
      ],
    })
    const r = await get(h, '/api/me')
    expect(r.status).toBe(401)
    expect(r.headers.get('www-authenticate')).toBe('Bearer')
    expect(r.headers.get('content-type')).toBe('application/problem+json')
    // The same bytes as the Rust runtime's (crates/fyrqo/tests/api_rules.rs).
    expect(await r.text()).toBe(
      '{"type":"tag:fyrqo.com,2026:missing-credential","title":"Unauthorized","status":401,"detail":"The request has no credential this operation accepts."}',
    )
    // The operation's lifecycle headers go on every answer of it, the 401 too.
    expect(r.headers.get('deprecation')).toBe('@1796083200')
    expect(r.headers.get('sunset')).toBe('Wed, 30 Jun 2027 00:00:00 GMT')
    expect(guarded).toBe(0)
    // With the credential: on to validation (`n` is missing), and the hooks that verify it run.
    const invalid = await get(h, '/api/me', { authorization: 'Bearer t' })
    expect(invalid.status).toBe(400)
    expect(guarded).toBe(1)
    const ok = await get(h, '/api/me?n=1', { authorization: 'Bearer t' })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('deprecation')).toBe('@1796083200')
    expect(ok.headers.get('sunset')).toBe('Wed, 30 Jun 2027 00:00:00 GMT')
  })

  test('the app verifies the credential: a guard or a `before` hook', async () => {
    const h = app(bearer, {
      before: [
        (ctx) =>
          ctx.request.headers.get('authorization') === 'Bearer good'
            ? undefined
            : new Response('bad token', { status: 403 }),
      ],
    })
    expect((await get(h, '/api/me?n=1', { authorization: 'Bearer bad' })).status).toBe(403)
    expect((await get(h, '/api/me?n=1', { authorization: 'Bearer good' })).status).toBe(200)
  })

  test('api.defaultSecurity covers every endpoint that names none; `security: []` opens one', async () => {
    const h = app({ ...bearer, defaultSecurity: ['bearer'] })
    expect((await get(h, '/api/plain')).status).toBe(401)
    expect((await get(h, '/api/plain', { authorization: 'Bearer t' })).status).toBe(200)
    expect((await get(h, '/api/open')).status).toBe(200)
    // Without a default, a plain endpoint is open.
    expect((await get(app(bearer), '/api/plain')).status).toBe(200)
  })

  test("api.securityCheck: 'document', the default, only documents the schemes: the request goes on", async () => {
    const { securityCheck: _, ...documented } = bearer
    expect((await get(app(documented), '/api/me?n=1')).status).toBe(200)
    const h = app({ ...bearer, securityCheck: 'document', defaultSecurity: ['bearer'] })
    const r = await get(h, '/api/me?n=1')
    expect(r.status).toBe(200)
    expect(r.headers.get('www-authenticate')).toBeNull()
    // Deprecation is not security: it is sent all the same.
    expect(r.headers.get('deprecation')).toBe('@1796083200')
    expect((await get(h, '/api/plain')).status).toBe(200)
    expect((await get(app(bearer), '/api/me?n=1')).status).toBe(401)
  })

  test('HEAD is checked as GET, and a method without a handler is a 405, not a 401', async () => {
    const h = app(bearer)
    expect((await h(new Request('http://localhost/api/me', { method: 'HEAD' }))).status).toBe(401)
    expect((await h(new Request('http://localhost/api/me', { method: 'DELETE' }))).status).toBe(405)
  })

  test('the refusal is an audit event', async () => {
    const events: string[] = []
    const h = app(bearer, {
      audit: (e) => void events.push(`${e.event} ${JSON.stringify(e.details)}`),
    })
    await get(h, '/api/me')
    expect(events).toEqual(['security.missing {"route":"/api/me"}'])
  })
})

describe('versions by header', () => {
  const versions = (v: number): RouteDef => ({
    id: `/v${v}/hello`,
    pattern: `/v${v}/hello`,
    layouts: [],
    endpoint: { GET: (ctx) => json({ v, id: ctx.route.id }) },
  })
  const rule = { version: { header: 'Api-Version', prefix: '', segment: 'v{version}' } }

  test("the header picks the version's endpoint; the path version stays, and wins", async () => {
    const h = app(rule, undefined, [versions(1), versions(2)])
    expect(await (await get(h, '/hello', { 'api-version': '2' })).json()).toEqual({
      v: 2,
      id: '/v2/hello',
    })
    expect(await (await get(h, '/v1/hello')).json()).toEqual({ v: 1, id: '/v1/hello' })
    expect(await (await get(h, '/v1/hello', { 'api-version': '2' })).json()).toEqual({
      v: 1,
      id: '/v1/hello',
    })
    // A version without the endpoint, or no header: the path as it is.
    expect((await get(h, '/hello', { 'api-version': '9' })).status).toBe(404)
    expect((await get(h, '/hello')).status).toBe(404)
    // Endpoint answers vary on the header, for caches.
    expect((await get(h, '/hello', { 'api-version': '2' })).headers.get('vary')).toBe('Api-Version')
    expect((await get(h, '/api/plain')).headers.get('vary')).toBe('Api-Version')
  })

  test('the default version answers a request without the header', async () => {
    const h = app({ version: { ...rule.version, default: '1' } }, undefined, [
      versions(1),
      versions(2),
    ])
    expect(await (await get(h, '/hello')).json()).toEqual({ v: 1, id: '/v1/hello' })
    expect(await (await get(h, '/hello', { 'api-version': '2' })).json()).toEqual({
      v: 2,
      id: '/v2/hello',
    })
  })

  test('an endpoint picked by the header is never answered from the response cache', async () => {
    let n = 0
    const cached: RouteDef = {
      id: '/v1/count',
      pattern: '/v1/count',
      layouts: [],
      endpoint: { GET: () => json({ n: ++n }), revalidate: 60 },
    }
    const h = app(rule, undefined, [cached])
    await get(h, '/count', { 'api-version': '1' })
    await get(h, '/count', { 'api-version': '1' })
    expect(n).toBe(2)
  })
})
