/**
 * The hooks of an app before and after its routes in Duoryn (`compiler/duoryn/hooks.ts`, `after.ts`): what each form of one
 * becomes, and why another one keeps all routes in JavaScript. `e2e/duoryn-hooks.test.ts` asks the real program and Bun.
 */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import type { Asks } from '../../src/compiler/duoryn/server-text.ts'
import { typedApp } from '../cli/fixtures/app.ts'

const { root, remove } = typedApp()
afterAll(remove)
const TYPES = `import { error, json, redirect, sequence } from 'fyrqo/server'
import type { After, Handle, HookRequestContext, RequestContext } from 'fyrqo/server'
`
const ENDPOINT = `import { json } from 'fyrqo/server'
export const GET = () => json({ ok: true })
`

/** What the compiler makes of a `src/hooks.ts`: its functions in Duoryn, or the line and the reason why it can't. */
async function hooks(source: string, more: Asks = {}): Promise<{ code: string; why: string }> {
  const file = join(root, 'hooks.ts')
  const lists = (['handle', 'before', 'after'] as const).filter((list) =>
    new RegExp(`const ${list}\\b`).test(source),
  )
  const asks = { ...more, hooks: { file, text: TYPES + source, lists } }
  const endpoint = new Map([[join(root, '+server.ts'), ENDPOINT]])
  const made = await duorynServer(root, endpoint, async () => [], undefined, asks)
  const [first] = made.around ?? []
  const { handle, handled, before, after } = made.hooks
  const last = [...after, ...(handled ? [handled] : [])]
  const names = [...(handle ? [handle] : []), ...before, ...last.map(({ name }) => name)]
  const own = made.code.split('\n\n').filter((part) => names.some((n) => part.includes(`fn ${n}(`)))
  return { code: own.join('\n\n'), why: first ? `${first.line - 2}: ${first.reason}` : '' }
}

/** The answers of `run` by their name. Each asks TypeScript about an app of its own, so few run at once. */
async function each<T>(
  all: Record<string, T>,
  run: (of: T) => Promise<string>,
): Promise<[string, string][]> {
  const made: [string, string][] = []
  const waiting = Object.entries(all)
  const work = async (): Promise<void> => {
    for (let next = waiting.shift(); next; next = waiting.shift())
      made.push([next[0], await run(next[1])])
  }
  await Promise.all([work(), work(), work()])
  return made
}

test('a hook becomes a function that goes on, answers, or changes the answer', async () => {
  const forms: Record<string, [source: string, ...has: string[]]> = {
    'a function of the file': [
      `function a(ctx: HookRequestContext) { return { locals: { id: ctx.requestId } } }\nexport const before = [a]`,
      '_next.f_id = Some(_ctx.id)',
    ],
    'a cookie for whoever has none': [
      "export const before = [({ cookies }: RequestContext) => { if (!cookies.get('a')) cookies.set('a', '1') }]",
      '= setCookie(',
    ],
    'the id of the route': [
      'export const before = [(ctx: HookRequestContext) => ({ locals: { at: ctx.route.id } })]',
      '= Some(_ctx.route)',
    ],
    'an answer': [
      "export const before = [() => json('no', { status: 403 })]",
      'answer: Some(jsonAnswer(403',
    ],
    'an answer on a condition': [
      `export const before = [({ url }: RequestContext) => url.pathname === '/a' ? json('no') : undefined]`,
      'if (_ctx.path == "/a")',
    ],
    'a header': [
      "export const before = [(ctx: RequestContext) => ctx.setHeader('x-a', '1')]",
      'setHeader(_sent, "x-a"',
    ],
    'more than one in `sequence()`': [
      `const a = (ctx: RequestContext) => ctx.setHeader('x-a', '1')
const b = (ctx: RequestContext) => ctx.setHeader('x-b', '1')\nexport const before = [sequence(a, b)]`,
      '"x-a"',
      '"x-b"',
    ],
    'a header of the answer, which needs no check when it is written out': [
      "export const after: After[] = [({ response }) => { response.headers.set('X-A', ' 1 ') }]",
      '-> Answer uses',
      '_answer = withHeader(_answer, "x-a", "1".asBytes())',
      'return _answer',
    ],
    'one that is worked out': [
      "export const after: After[] = [({ ctx, response }) => response.headers.append('x-a', ctx.url.pathname)]",
      '-> Result<Answer> uses',
      'withMore(_answer, "x-a", (headerBytes(_header)?))',
    ],
    'a header that goes': [
      "export const after: After[] = [({ response: { headers } }) => headers.delete('x-a')]",
      'withoutHeader(_answer, "x-a")',
    ],
    'what the answer says': [
      `export const after: After[] = [({ response }) => { if (!response.ok && response.headers.get('x-a') === null) response.headers.set('x-b', String(response.status)) }]`,
      '_answer.response.status >= 200',
      'sentHeader(_answer, "x-a")',
      'intText(_answer.response.status)',
    ],
    'another answer': [
      "export const after: After[] = [({ response }) => response.ok ? response : json('sorry')]",
      'inPlaceOf(_answer, jsonAnswer(200',
    ],
  }
  const around = (body: string): string =>
    `export const handle: Handle = async ({ ctx, resolve }) => { ${body} }`
  Object.assign(forms, {
    'a value for `ctx.locals`': [
      `declare module 'fyrqo/router' { interface Locals { at?: string } }
export const before = [(ctx: HookRequestContext) => { ctx.locals.at = ctx.url.pathname }]`,
      'var _locals = _given',
      '_locals.f_at = Some(_ctx.path)',
    ],
    '`handle` that only goes on': [
      around("ctx.setHeader('x-a', '1'); return resolve(ctx)"),
      'answer: None<Answer>()',
    ],
    '`handle` around the route, with what it keeps': [
      around(
        "const from = performance.now(); const response = await resolve(ctx); response.headers.set('x-a', (performance.now() - from).toFixed(1)); return response",
      ),
      '_locals.f_u24_from = Some(',
      'js_sure(_locals.f_u24_from)',
      'monotonicNanos()',
    ],
    '`handle` that goes on early': [
      around(
        "if (ctx.url.pathname === '/a') return resolve(ctx); const response = await resolve(ctx); response.headers.set('x-a', '1'); return response",
      ),
      '_locals.f_u24_passes = Some(true)',
      '_locals.f_u24_passes = Some(false)',
    ],
    '`handle` that reads the request once more behind the route': [
      around(
        "const { searchParams } = ctx.url; const response = await resolve(ctx); if (searchParams.has('a')) response.headers.set('x-a', '1'); return response",
      ),
      'askedQuery(',
    ],
    '`handle` that answers itself': [
      around(
        "ctx.setHeader('x-a', '1'); if (ctx.url.pathname === '/a') return json('no'); return resolve(ctx)",
      ),
      'given: ownOnly(_sent)',
    ],
  })
  const made = await each(forms, async ([source]) => {
    const { code, why } = await hooks(source)
    return code || `refused: ${why}`
  })
  for (const [name, code] of made)
    for (const part of forms[name]?.slice(1) ?? [])
      expect([name, code]).toEqual([name, expect.stringContaining(part)])
}, 30_000)

test('a hook that needs more keeps all routes in JavaScript, with the line and the reason', async () => {
  const forms: Record<string, [source: string, why: string]> = {
    'no list': [
      'const all = [() => undefined]\nexport const before = all',
      '2: List the functions',
    ],
    'a hook that a call gives': [
      'const make = () => () => undefined\nexport const before = [make()]',
      '2: List the functions',
    ],
    'another result': [
      "export const before: unknown[] = [() => ({ user: 'a' })]",
      '1: A hook returns an answer',
    ],
    'a cookie that a hook sets and the next one reads': [
      "const set = (ctx: RequestContext) => { ctx.cookies.set('a', '1') }\nconst read = ({ cookies }: RequestContext) => { if (cookies.get('a')) return json(1) }\nexport const before = [set, read]",
      '2: The cookie `a` may be set by a hook',
    ],
    'a cookie that a hook of the last ones reads again': [
      "export const before = [(ctx: RequestContext) => { ctx.cookies.set('a', '1') }]\nexport const after: After[] = [({ ctx, response }) => { response.headers.set('x-a', ctx.cookies.get('a') ?? '') }]",
      '2: The cookie `a` may be set by a hook',
    ],
    'a cookie after it': [
      "export const after: After[] = [({ ctx }) => { ctx.cookies.set('a', '1') }]",
      '1: The answer is made when an `after` hook runs',
    ],
    'a header of the context after the route': [
      "export const after: After[] = [({ ctx }) => { ctx.setHeader('x-a', '1') }]",
      '1: The answer is made when an `after` hook runs',
    ],
    'an error after the route': [
      "export const after: After[] = [() => { throw error(500, 'no') }]",
      '1: An `after` hook here gives another answer',
    ],
    'a function that throws, after the route': [
      "const no = (): string => { throw new Error('no') }\nexport const after: After[] = [({ response }) => { response.headers.set('x-a', no()) }]",
      '2: An `after` hook here gives another answer',
    ],
    'a call to another server, after the route': [
      "export const after: After[] = [async ({ response }) => { const a = await fetch('https://a.test/'); response.headers.set('x-a', await a.text()) }]",
      '1: ',
    ],
    'the body of the answer': [
      "export const after: After[] = [async ({ response }) => { response.headers.set('x-a', await response.text()) }]",
      '1: ',
    ],
    'all of the input as one name': [
      "export const after: After[] = [(input) => { input.response.headers.set('x-a', '1') }]",
      '1: ',
    ],
    'a header of the connection': [
      "export const after: After[] = [({ response }) => { response.headers.set('content-length', '1') }]",
      '1: Write the name of the header where it is set',
    ],
  }
  const middle = '1: Write it as `async ({ ctx, resolve }) =>'
  const handle = (code: string, why = middle): [string, string] => [
    `export const handle: Handle = async ${code}`,
    why,
  ]
  Object.assign(forms, {
    '`handle` with all of its input as one name': handle('(input) => input.resolve(input.ctx)'),
    '`handle` that never goes on': handle("({ ctx, resolve }) => new Response('a')"),
    '`handle` that waits in a block': handle(
      '({ ctx, resolve }) => { try { return await resolve(ctx) } catch { return json(1) } }',
    ),
    '`handle` that goes on twice': handle(
      '({ ctx, resolve }) => { const a = await resolve(ctx); const b = await resolve(ctx); return a.ok ? a : b }',
    ),
    '`handle` that gives the rest away': handle(
      '({ ctx, resolve }) => { const go = () => { return resolve(ctx) }; const a = await resolve(ctx); return a.ok ? a : go() }',
    ),
    '`handle` with another context': handle('({ ctx, resolve }) => resolve({ ...ctx })'),
    '`handle` that throws behind the route': handle(
      "({ ctx, resolve }) => { const a = await resolve(ctx); if (a.ok) throw error(500, 'no'); return a }",
      '1: An `after` hook here gives another answer',
    ),
  })
  const made = await each(forms, async ([source]) => (await hooks(source)).why)
  for (const [name, why] of made)
    expect([name, why]).toEqual([name, expect.stringContaining(forms[name]?.[1] ?? '?')])
}, 30_000)

test('options of the app that a hook has to know of', async () => {
  const set = (name: string, value: string): string =>
    `export const after: After[] = [({ ctx, response }) => { response.headers.set('${name}', ${value}) }]`
  const told = { told: true }
  const compared = { compared: new Set(['x-frame-options']) }
  expect((await hooks(set('x-a', "'1'"), told)).why).toBe('')
  expect((await hooks(set('x-a', 'ctx.url.pathname'), told)).why).toContain('handleError')
  expect((await hooks(set('x-a', "'1'"), compared)).why).toBe('')
  expect((await hooks(set('x-frame-options', "'DENY'"), compared)).why).toContain('x-frame-options')
}, 30_000)
