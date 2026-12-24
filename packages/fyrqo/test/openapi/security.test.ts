/**
 * Security schemes, `defaultSecurity` and deprecation in the OpenAPI document and `operations.json` (RFC 0019 step
 * 9), validated against the official OpenAPI 3.2 schema.
 */
import { expect, test } from 'bun:test'
import { openapiDocument, operationSchemas, undeclaredSchemes } from '../../src/openapi/document.ts'
import { apiDts } from '../../src/openapi/paths-ts.ts'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { RouteDef } from '../../src/router/index.ts'

const ok = () => Response.json({})
const routes: RouteDef[] = [
  {
    id: '/api/me',
    pattern: '/api/me',
    layouts: [],
    endpoint: {
      GET: route(
        { security: ['bearer', 'key'], responses: { 200: s.object({ id: s.string() }) } },
        ok,
      ),
      DELETE: route({ deprecated: '2026-12-01', sunset: '2027-06-30', security: ['oops'] }, ok),
    },
  },
  {
    id: '/api/health',
    pattern: '/api/health',
    layouts: [],
    endpoint: { GET: route({ security: [], deprecated: true }, ok), POST: ok },
  },
]
const options = {
  info: { title: 'T', version: '1' },
  security: {
    bearer: { type: 'http' as const, scheme: 'bearer', bearerFormat: 'JWT' },
    key: { type: 'apiKey' as const, in: 'header' as const, name: 'X-Api-Key' },
  },
  defaultSecurity: ['bearer'],
}

test('schemes, the default, each operation its own, and deprecated operations', () => {
  const doc = openapiDocument(routes, options)
  expect(doc.components).toMatchObject({ securitySchemes: options.security })
  // The default: what every operation without its own `security` needs.
  expect(doc.security).toEqual([{ bearer: [] }])
  expect(doc).toMatchObject({
    paths: {
      '/api/me': {
        // Any one of the schemes: one requirement each.
        get: { security: [{ bearer: [] }, { key: [] }] },
        delete: { deprecated: true },
      },
      // `[]`: public, over the default.
      '/api/health': { get: { security: [], deprecated: true } },
    },
  })
  const paths = doc.paths as Record<string, Record<string, Record<string, unknown>>>
  expect('security' in (paths['/api/health']?.post ?? {})).toBe(false)
  expect('deprecated' in (paths['/api/me']?.get ?? {})).toBe(false)
  expect('security' in openapiDocument([], { info: options.info })).toBe(false)
})

test('operations.json carries what the Rust runtime enforces: security, Deprecation, Sunset', () => {
  const ops = operationSchemas(routes)
  expect(ops['GET /api/me']).toMatchObject({ security: ['bearer', 'key'] })
  expect(ops['DELETE /api/me']).toEqual({
    security: ['oops'],
    deprecation: '@1796083200',
    sunset: 'Wed, 30 Jun 2027 00:00:00 GMT',
  })
  // `deprecated: true` has no header form (RFC 9745 is a date): the document alone says it.
  expect(ops['GET /api/health']).toEqual({ security: [] })
})

test('a route naming a scheme api.security lacks is found, for the build to refuse', () => {
  expect(undeclaredSchemes(routes, options.security)).toEqual(['DELETE /api/me: oops'])
  expect(undeclaredSchemes(routes, {})).toEqual([
    'GET /api/me: bearer',
    'GET /api/me: key',
    'DELETE /api/me: oops',
  ])
})

test('api.d.ts marks a deprecated operation, for editors to strike it through', () => {
  const dts = apiDts(openapiDocument(routes, options))
  expect(dts).toContain('      /** @deprecated */\n      delete: {')
  expect(dts).not.toContain('      /** @deprecated */\n      get: {\n        response: { id')
})

test('the document validates against the official OpenAPI 3.2 schema', async () => {
  const { default: Ajv2020 } = await import('ajv/dist/2020.js')
  const text = await Bun.file(new URL('./fixtures/openapi-3.2.schema.json', import.meta.url)).text()
  const schema = JSON.parse(text.replaceAll('"$dynamicRef": "#meta"', '"$ref": "#/$defs/schema"'))
  const check = new Ajv2020({ strict: false, validateFormats: false }).compile(schema)
  const valid = check(openapiDocument(routes, options))
  expect(check.errors ?? []).toEqual([])
  expect(valid).toBe(true)
})
