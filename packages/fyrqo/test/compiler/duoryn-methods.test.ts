/**
 * The hooks of one method, `route({ before, after })`, on their way to Duoryn: why some keep their route in JavaScript.
 * `e2e/duoryn-methods.test.ts` asks the real program and Bun.
 */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import { typedApp } from '../cli/fixtures/app.ts'

const { root, remove } = typedApp()
afterAll(remove)
const TYPES = `import { json, redirect } from 'fyrqo/server'
import type { After, HookRequestContext } from 'fyrqo/server'
import { route } from 'fyrqo/openapi'
const seen: After = ({ response }) => { response.headers.set('x-seen', '1') }
const user = () => ({ locals: { user: 'ada' } })
`

/** The program's code for `GET` of these files, or why each has no form. Those of the file itself count as well. */
async function compiled(sources: readonly string[]): Promise<string[]> {
  const files = new Map(
    sources.map((source, i) => [join(root, `src/routes/m${i}/+server.ts`), TYPES + source]),
  )
  const asked = new Map(
    [...files].map(([file, text]) => {
      const outer = /export const after\b/.test(text)
        ? [{ file, text, lists: ['after'] as const }]
        : []
      const lists = (['before', 'after'] as const).filter((list) =>
        new RegExp(`(route\\(|docs = )\\{[^}]*\\b${list}\\b`).test(text),
      )
      return [file, [...outer, { file, text, lists, method: 'GET' }]] as const
    }),
  )
  const made = await duorynServer(root, files, async () => [], undefined, { asked })
  return [...files.keys()].map((file) => {
    const error = made.closed?.get(file) ?? made.stays.find((one) => one.file === file)
    const own = made.endpoints.find((one) => one.file === file)?.own
    return error?.reason ?? JSON.stringify({ before: own?.before.length, after: own?.after.length })
  })
}

test('hooks of a method have a form, or a reason why not', async () => {
  const get = (spec: string, does = 'json(1)'): string =>
    `export const GET = route({ ${spec} }, (ctx) => ${does})`
  const cases: readonly (readonly [string, string])[] = [
    [get('before: [user], after: [seen]'), '{"before":1,"after":1}'],
    [`const all = [user] as const\n${get('before: all')}`, '{"before":1,"after":0}'],
    // Nobody sees here which list counts.
    [`const docs = { before: [user] }\n${get('...docs')}`, 'List the functions themselves'],
    [
      `const docs = { after: [] }\n${get('before: [user], ...docs')}`,
      'List the functions themselves',
    ],
    // The header is not on the answer yet when the hook looks for it.
    [
      get(
        "after: [({ response }) => { response.headers.delete('x-a') }]",
        "{ ctx.setHeader('x-a', '1'); return json(1) }",
      ),
      'come to the answer after',
    ],
    // The one further out would get what there was before the method.
    [
      `export const after: After[] = [({ ctx, response }) => { response.headers.set('x-user', String(ctx.locals.user)) }]\n${get('before: [user]')}`,
      'An `after` hook further out reads `ctx.locals.user`',
    ],
    [get('before: [() => { throw json(1) }]'), 'Throw `new Error(text)`'],
  ]
  const made = await compiled(cases.map(([source]) => source))
  cases.forEach(([source, says], i) => {
    expect([source, made[i]]).toEqual([source, expect.stringContaining(says)])
  })
})
