/** The endpoints of a server in Duoryn (RFC 0046): their text, and what stops the build. */
import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/module.ts'
import { NUMBER } from '../../src/compiler/targets/types.ts'

const root = resolve(import.meta.dir, '../..')
const PRIMES = {
  name: 'd0_primes',
  params: [NUMBER],
  gives: NUMBER,
  from: 'duo:lib/primes',
  exported: 'primes',
}

/** The types of the package are not those of an app here, so what the file needs of them stands in it. */
const TYPES = `interface Ctx { params: { id: string }; url: URL; request: Request }\n`

const SERVER = "import { error, json } from 'fyrqo/server'\n"

/** Compiles these route files together, as asking for types takes most of the time. */
const compile = (sources: readonly string[]) =>
  duorynServer(
    root,
    new Map(
      sources.map((source, i) => [
        join(root, `src/routes/api/${i}/+server.ts`),
        TYPES + SERVER + source,
      ]),
    ),
    [PRIMES],
  )

test('an endpoint reads its request, calls a .duo function, throws and answers', async () => {
  const made = await compile([
    `export const GET = ({ params, url }: Ctx) => {
  if (params.id === 'none') return error(409, 'Taken')
  return json({ id: params.id, as: url.searchParams.get('as') }, { status: 201 })
}`,
    `// @ts-ignore: the build writes the types of the file
import { primes } from 'duo:lib/primes'
export async function POST() { return json({ n: (await primes(9)) + 0 }) }`,
  ])
  const { code, endpoints, stays } = made
  expect(stays).toEqual([])
  expect(endpoints.map(({ method, name, inputs }) => ({ method, name, inputs }))).toEqual([
    { method: 'GET', name: 'f_GET', inputs: [] },
    { method: 'POST', name: 'f_POST', inputs: [] },
  ])
  expect(code).toContain('fn f_GET(_ctx: Asked) -> Result<Response>')
  expect(code).toContain('askedParam(_ctx, "id")')
  expect(code).toContain('askedQuery("as")')
  expect(code).toContain('return Err(("\\u0001409 " + "Taken"))')
  expect(code).toContain('jsonAnswer(201, ')
  expect(code).toContain('(d0_primes(9.0)?)')
}, 30_000)

test('what has no form is said, with its place', async () => {
  const wrong = [
    'export async function GET(ctx: Ctx) { return json(await ctx.request.json()) }',
    'export const GET = () => json({ at: 1 }, { status: 204 })',
    "export const GET = () => json({ at: 1 }, { headers: { a: 'b' } })",
    "export const GET = () => new Response('a')",
    "const made = () => () => error(400, 'x')\nexport const GET = made()",
    'export const GET = (ctx: Ctx) => json({ at: ctx.request.url })',
  ]
  const made = await compile(wrong)
  expect(made.endpoints).toEqual([])
  expect(made.stays.map((e) => e.message.match(/api\/(\d)/)?.[1])).toEqual(
    wrong.map((_, i) => String(i)),
  )
}, 30_000)

test('a file with one endpoint that has no form stays JavaScript as a whole, and the others do not', async () => {
  const { endpoints, stays } = await compile([
    "export const GET = () => json({ at: 1 })\nexport const POST = () => new Response('a')",
    'export const GET = () => json({ at: 2 })',
  ])
  expect(endpoints.map(({ file }) => file.match(/api\/(\d)/)?.[1])).toEqual(['1'])
  expect(stays.map(({ file }) => file.match(/api\/(\d)/)?.[1])).toEqual(['0'])
}, 30_000)
