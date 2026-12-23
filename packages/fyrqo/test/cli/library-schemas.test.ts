import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildApp, buildError, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** A schema as a library such as Zod gives it, with rules in its JSON Schema that Fyrqo's validator does not check. */
const LIBRARY = `
const library = (json, validate) => ({
  '~standard': { version: 1, vendor: 'lib', validate, jsonSchema: { input: () => json, output: () => json } },
})
const steps = (value) =>
  value?.n % 5 === 0 ? { value } : { issues: [{ message: 'Steps of five', path: ['n'] }] }
export const order = library(
  {
    type: 'object',
    properties: {
      n: { type: 'number', multipleOf: 5, placeholder: 'five' },
      prices: { type: 'object', propertyNames: { minLength: 1 }, additionalProperties: { type: 'number' } },
    },
  },
  steps,
)
`
const app = (portable: boolean): Record<string, string> => ({
  'fyrqo.config.ts': `export default { portable: ${portable} }`,
  'src/lib/order.ts': LIBRARY,
  'src/routes/api/orders/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { order } from '../../../lib/order.ts'
export const GET = route({ query: order }, (_, { query }) => Response.json(query))
export const POST = route({ body: order }, (_, { body }) => Response.json(body))
export const PUT = route({ body: s.object({ n: s.number().min(1) }) }, (_, { body }) => Response.json(body))
`,
  'src/jobs/ship.ts': `import { job } from 'fyrqo/jobs'
import { order } from '../lib/order.ts'
export default job({ payload: order, async run() {} })
`,
})

test('a TS app builds with the schemas of a library, and the library checks the values', async () => {
  const { serverEntry } = await buildApp(create(app(false)))
  // Fyrqo compiles a validator for its own schema only.
  const code = readFileSync(serverEntry, 'utf8')
  expect(code).toContain('app.bindValidators(')
  expect(code).not.toContain('propertyNames\\"')
  const built: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  const send = (method: string, search: string, body?: unknown) =>
    built.handler(
      new Request(`https://test/api/orders${search}`, {
        method,
        ...(body !== undefined && {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      }),
    )
  expect(await (await send('GET', '?n=10')).json()).toEqual({ n: 10 })
  expect(await (await send('POST', '', { n: 5, prices: { a: 1 } })).json()).toEqual({
    n: 5,
    prices: { a: 1 },
  })
  const bad = await send('POST', '', { n: 7 })
  expect([bad.status, (await bad.json()).errors]).toEqual([
    400,
    [{ path: '/body/n', message: 'Steps of five' }],
  ])
  expect((await send('PUT', '', { n: 0 })).status).toBe(400)
})

test('a portable build names each place and rule the Rust runtime can not check', async () => {
  const files = app(true)
  const error = await buildError(create(files))
  const rule = (at: string, key: string) =>
    `  ${at}: Unsupported JSON Schema keyword or value: ${key}\n`
  for (const at of ['GET /api/orders /query', 'POST /api/orders /body']) {
    expect(error).toContain(rule(`${at}/properties/n/multipleOf`, 'multipleOf'))
    expect(error).toContain(rule(`${at}/properties/prices/propertyNames`, 'propertyNames'))
  }
  // The app's own word is no rule, and Fyrqo's schemas have none the Rust runtime does not know.
  expect(error).not.toContain('placeholder')
  expect(error).not.toContain('PUT')
  expect(error).toContain('portable: false')
  const { 'src/routes/api/orders/+server.ts': _, ...jobs } = files
  expect(await buildError(create(jobs))).toContain(
    rule('job ship /payload/properties/n/multipleOf', 'multipleOf'),
  )
})
