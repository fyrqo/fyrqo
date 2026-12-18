import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiCommand } from '../../src/cli/api-command.ts'
import { contract, openapiDocument, s } from '../../src/openapi/index.ts'
import { buildApp, buildError, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const options = { info: { title: 'Example', version: '1.0' } }
const one = contract({
  method: 'GET',
  path: '/items/{id}',
  responses: { 200: s.object({ name: s.string() }) },
})
const two = contract({ method: 'POST', path: '/items', body: s.object({ name: s.string() }) })
function makeProject() {
  const root = create({
    'fyrqo.config.ts': "export default {portable:false,api:{implements:['@sample/contracts']}}",
    'src/routes/items/[id]/+server.ts': `import {s,route} from 'fyrqo/openapi'
export const GET=route({responses:{200:s.object({name:s.string()})}},()=>new Response())`,
  })
  const dir = join(root, 'node_modules/@sample/contracts')
  mkdirSync(dir, { recursive: true })
  const save = (doc: unknown) => writeFileSync(join(dir, 'openapi.json'), JSON.stringify(doc))
  return { root, save }
}

test('a contracts package builds a document and fails a private build on drift', async () => {
  const { root, save } = makeProject()
  const doc = openapiDocument([one], options)
  expect(doc.paths).toMatchObject({
    '/items/{id}': { get: { parameters: [{ name: 'id', in: 'path' }] } },
  })
  save(doc)
  expect((await buildApp(root)).builtins).toEqual([])
  save(openapiDocument([one, two], options))
  expect(await buildError(root)).toContain('POST /items')
  save(
    openapiDocument(
      [contract({ ...one, responses: { 200: s.object({ name: s.number() }) } })],
      options,
    ),
  )
  expect(await buildError(root)).toContain('GET /items/{id}')
  save(openapiDocument([{ ...one, security: ['token'] }], options))
  expect(await buildError(root)).toContain('credential requirements changed')
  save(openapiDocument([], options))
  expect(await buildError(root)).toContain('no operations')
  expect(() => openapiDocument([one, one], options)).toThrow('Duplicate')
})

test('verify checks the deployed document, ignores extra operations and fails closed', async () => {
  const { root, save } = makeProject()
  const app = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      if (new URL(req.url).pathname !== '/v1/openapi.json')
        return new Response(null, { status: 404 })
      return Response.json(openapiDocument([one, two], options))
    },
  })
  try {
    const target = new URL('/v1', app.url).href
    const run = (...args: string[]) => apiCommand(['verify', target, ...args], root)
    save(openapiDocument([one], options))
    expect((await run('--contracts', '@sample/contracts')).code).toBe(0)
    expect((await run('--contracts')).code).toBe(2)
    expect(
      (await run('--contracts', '@sample/contracts', '--contracts', 'missing.json')).code,
    ).toBe(2)
    save(openapiDocument([contract({ method: 'GET', path: '/missing' })], options))
    const drift = await run('--json', '--contracts', '@sample/contracts')
    expect(drift.code).toBe(1)
    expect(JSON.parse(drift.out)).toMatchObject({ breaking: 1 })
    expect(drift.out).toContain('GET /missing')
  } finally {
    app.stop(true)
  }
})
