/** The endpoints of a server in Duoryn (RFC 0046): their text, and what stops the build. */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { DUORYN_RULES } from '../../src/compiler/duoryn/rules.ts'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import { NUMBER, TEXT } from '../../src/compiler/targets/types.ts'
import { typedApp } from '../cli/fixtures/app.ts'
import { speech } from '../cli/fixtures/speech.ts'

const { root, remove } = typedApp()
afterAll(remove)
const PRIMES = {
  name: 'd0_primes',
  params: [NUMBER],
  gives: NUMBER,
  from: 'duo:lib/primes',
  exported: 'primes',
}

/** The types of the package are not those of an app here, so what the file needs of them stands in it. */
const TYPES = `interface Cookies {
  get(name: string): string | undefined
  set(name: string, value: string, options?: object): void
  delete(name: string, options?: object): void
}
interface Ctx {
  params: { id: string }; url: URL; request: Request; cookies: Cookies
  setHeader(name: string, value: string): void
}\n`

const SERVER = "import { error, json, redirect } from 'fyrqo/server'\n"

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
    async () => [PRIMES],
  )

/** A `.duo` function that does something besides its result. */
const SENT = {
  name: 'sent',
  params: [TEXT],
  gives: TEXT,
  effects: true,
  from: 'duo:mail',
  exported: 'sent',
}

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
  expect(code).toContain('fn f_GET(_ctx: Asked) -> Result<Answer>')
  expect(code).toContain('askedParam(_ctx, "id")')
  expect(code).toContain('askedQuery("as")')
  expect(code).toContain('return Err(("\\u0001409 " + "Taken"))')
  expect(code).toContain('jsonAnswer(201, ')
  expect(code).toContain('(d0_primes(9.0)?)')
}, 30_000)

test('what has no form is said, with its place', async () => {
  const wrong = [
    'export async function GET(ctx: Ctx) { return json((await ctx.request.json()).a) }',
    'export async function GET(ctx: Ctx) { return json([await ctx.request.text(), await ctx.request.text()]) }',
    'export const GET = () => json({ at: 1 }, { status: 204 })',
    "export const GET = () => json({ at: 1 }, { headers: { 'content-length': '3' } })",
    "export const GET = () => json({ at: 1 }, { headers: { a: 'b', A: 'c' } })",
    'export const GET = () => json({ at: 1 }, { statusText: "x" })',
    'export const GET = () => new Response(new Uint8Array(2))',
    "export const GET = () => new Response('a', { status: 304 })",
    "export const GET = () => { throw redirect('/a', 200) }",
    "export const GET = (ctx: Ctx) => json({ at: ctx.cookies.get('a b') ?? '' })",
    "const made = () => () => error(400, 'x')\nexport const GET = made()",
    'export const GET = (ctx: Ctx) => json({ at: ctx.request.url })',
  ]
  const made = await compile(wrong)
  expect(made.endpoints).toEqual([])
  expect(made.stays.map((e) => e.message.match(/api\/(\d+)/)?.[1])).toEqual(
    wrong.map((_, i) => String(i)),
  )
}, 30_000)

test('a file with one endpoint that has no form stays JavaScript as a whole, and the others do not', async () => {
  const { endpoints, stays } = await compile([
    'export const GET = () => json({ at: 1 })\nexport const POST = () => new Response(new Uint8Array(2))',
    'export const GET = () => json({ at: 2 })',
  ])
  expect(endpoints.map(({ file }) => file.match(/api\/(\d)/)?.[1])).toEqual(['1'])
  expect(stays.map(({ file }) => file.match(/api\/(\d)/)?.[1])).toEqual(['0'])
}, 30_000)

test('a function of `replace()` takes no group that a match may lack, and not its place', async () => {
  const get = (by: string) =>
    `const at = (all: string, a: string, i: number) => all + a + i\nexport const GET = (ctx: Ctx) => json({ a: (ctx.url.searchParams.get('q') ?? '').replace(${by}) })`
  const { endpoints, stays } = await compile([
    get('/(a)|(b)/g, (all, a: string, b: string) => a + b + all'),
    get('/(a)/g, at'),
    get('/(a)(b)?/g, (all, a: string) => a + all'),
  ])
  const reason = expect.stringContaining('takes more than the match and the groups')
  expect(stays.map(({ message }) => message)).toEqual([reason, reason])
  expect(endpoints.map(({ file }) => file.match(/api\/(\d)/)?.[1])).toEqual(['2'])
}, 30_000)

test('work after the answer that sets a local of the request stays JavaScript, and stops no build', async () => {
  const { stays } = await compile([
    "export const GET = async (ctx: Ctx & { defer(work: () => Promise<void>): void; locals: { after: string } }) => {\n  ctx.defer(async () => {\n    ctx.locals.after = 'it'\n  })\n  return json({ at: 1 })\n}",
  ])
  expect(stays.map(({ message }) => message)).toEqual([
    expect.stringContaining('has no Duoryn form yet.'),
  ])
}, 30_000)

/** Something that has no form, in each place where a request may be left to the JavaScript. */
const LOST = "new Intl.ListFormat('en').format(['a'])"

test('a choice whose sides all have no form has none itself, and nothing stands behind one that leaves', async () => {
  const get = (body: string) =>
    `export const GET = (ctx: Ctx) => {\n  const q = ctx.url.searchParams.get('q')\n  let a = ''\n${body}\n  return json({ a })\n}`
  const { code, stays } = await compile([
    get(
      `  if (q === 'a') a = ${LOST}\n  else if (q === 'b') a = ${LOST} + 'b'\n  else a = ${LOST} + 'c'`,
    ),
    get(`  if (q === 'a') return json({ a: 1 })\n  else a = ${LOST}`),
    get(`  if (q !== 'z') {\n    if (q === 'a') a = ${LOST}\n    else a = ${LOST} + 'b'\n  }`),
  ])
  // The first one would reach the JavaScript whatever it is asked.
  expect(stays.map(({ file, line }) => [file.match(/api\/(\d)/)?.[1], line])).toEqual([
    ['0', expect.any(Number)],
  ])
  const second = code.slice(code.indexOf('Some("a")'))
  // Nothing after the test: Duoryn refuses code that never runs.
  expect(second.slice(0, second.indexOf('\n}\n'))).not.toMatch(/\n {4}return/)
}, 30_000)

test('an endpoint names headers, answers with a text, redirects and reads a cookie', async () => {
  const { code, stays } = await compile([
    `export const GET = (ctx: Ctx) => {
  if (ctx.url.searchParams.get('to')) return redirect('/there')
  const a = ctx.cookies.get('a')
  if (!a) throw error(401, 'Who?')
  return new Response(a, { headers: { 'Content-Type': 'text/csv', 'x-a': a } })
}
export const DELETE = () => new Response(null, { status: 204 })`,
  ])
  expect(stays).toEqual([])
  expect(code).toContain('redirected(303, "/there")')
  expect(code).toContain('withHeaders(textAnswer(200, ')
  expect(code).toContain('["content-type", "x-a"]')
  expect(code).toContain('return Ok(emptyAnswer(204))')
  // Whoever keeps answers has to know that a cookie was in it, also of an error.
  expect(code).toContain('var _sent = nothingGiven()')
  expect(code).toContain('return Err(thrownFor(')
}, 30_000)

test('an endpoint sets and deletes cookies', async () => {
  const { code, stays } = await compile([
    `export const POST = ({ cookies, url }: Ctx) => {
  cookies.set('seen', (cookies.get('seen') ?? '') + '+', { maxAge: 60 * 2, path: '/a' })
  if (url.searchParams.has('out')) cookies.delete('old', { path: '/a' })
  cookies.set('theme', 'dark', { httpOnly: false, sameSite: 'strict', secure: false, priority: 'high' })
  return json(1)
}`,
  ])
  expect(stays).toEqual([])
  expect(code).toContain('"; Path=/a; Secure; HttpOnly; SameSite=Lax"')
  expect(code).toContain(
    'setCookie(_sent, "old", "", "; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/a; Secure; HttpOnly; SameSite=Lax")',
  )
  expect(code).toContain(
    'setCookie(_sent, "theme", "dark", "; Path=/; SameSite=Strict; Priority=High")',
  )
  expect(code).toContain('_sent.own = true')
}, 30_000)

test('an endpoint sets headers for any answer', async () => {
  const { code, stays } = await compile([
    `export const GET = (ctx: Ctx) => {
  ctx.setHeader('X-Shop', ctx.params.id)
  if (ctx.params.id === 'none') throw error(404, 'No shop')
  return json(1)
}`,
    "export const GET = ({ setHeader }: Ctx) => { setHeader('x-a', '1'); return json(1) }",
    "export const GET = (ctx: Ctx) => { ctx.setHeader('set-cookie', 'a=1'); return json(1) }",
    "export const GET = (ctx: Ctx) => { ctx.setHeader('Connection', 'close'); return json(1) }",
  ])
  expect(stays.map(({ file }) => file.match(/api\/(\d)/)?.[1])).toEqual(['2', '3'])
  expect(code).toContain('setHeader(_sent, "x-shop", ')
  expect(code).toContain('return Err(thrownFor(("\\u0001404 " + "No shop"), _sent))')
}, 30_000)

test('cookies that JavaScript would refuse or give back, or that are worked out, stay there', async () => {
  const wrong = [
    "cookies.set('a b', '1')",
    "cookies.set(`a${url.port}`, '1')",
    "cookies.set('a', '1', { sameSite: 'none', secure: false })",
    "cookies.set('__Host-a', '1', { path: '/x' })",
    "cookies.set('a', '1', { path: '/é' })",
    "cookies.set('a', '1', { expires: new Date(0) })",
    "cookies.set('a', '1', { path: url.pathname })",
    "cookies.delete('a', { maxAge: 3 })",
    "cookies.set('a', '1'); if (cookies.get('a')) return json(2)",
    "for (const n of [1, 2]) { const a = cookies.get('a'); cookies.set('a', a ?? String(n)) }",
  ]
  const made = await compile(
    wrong.map(
      (code) => `export const POST = ({ cookies, url }: Ctx) => {\n  ${code}\n  return json(1)\n}`,
    ),
  )
  expect(made.endpoints).toEqual([])
  expect(made.stays).toHaveLength(wrong.length)
}, 30_000)

test('a function that calls a .duo function with an effect says so, also through others', async () => {
  const made = await duorynServer(
    root,
    new Map([
      [
        join(root, 'src/routes/api/+server.ts'),
        `import { json } from 'fyrqo/server'
// @ts-ignore: the build writes the types of the file
import { sent } from 'duo:mail'
const send = async (to: string): Promise<string> => \`\${await sent(to)}!\`
const twice = async (to: string): Promise<string> => (await send(to)) + (await send(to))
const plain = async (to: string): Promise<string> => to.trim()
export const GET = async () => json((await twice('a')) + (await plain('b')))`,
      ],
    ]),
    async () => [SENT],
  )
  expect(made.stays).toEqual([])
  expect(made.code).toMatch(/fn f_send\(_to: Text\) -> Result<Text> uses @needs@ \{/)
  expect(made.code).toMatch(/fn f_twice\(_to: Text\) -> Result<Text> uses @needs@ \{/)
  expect(made.code).toMatch(/fn f_plain\(_to: Text\) -> Text \{/)
}, 30_000)

test('every rule about endpoints has an example, which it refuses', async () => {
  const rules = DUORYN_RULES.filter((rule) => rule.example?.in === 'endpoint')
  expect(rules.length).toBeGreaterThan(0)
  const made = await duorynServer(
    root,
    new Map(
      rules.map((rule, i) => [
        join(root, `src/routes/api/${i}/+server.ts`),
        rule.example?.code ?? '',
      ]),
    ),
    async () => [SENT],
    undefined,
    { speech },
  )
  expect(made.stays.map((e) => e.rule)).toEqual(rules)
}, 30_000)

test('what may need the JavaScript stands before what is done once', async () => {
  const of = async (body: string, helpers = ''): Promise<string | undefined> => {
    const source = `import { sent } from 'duo:mail'\n${helpers}
export const POST = async ({ params }: Ctx) => {\n${body}\n}`
    const file = join(root, 'src/routes/api/order/+server.ts')
    const files = new Map([[file, TYPES + SERVER + source]])
    const made = await duorynServer(root, files, async () => [SENT])
    return made.stays[0]?.rule?.about
  }
  const refused =
    'cutting a text after a change on another server or a `.duo` function with an effect'
  const cut = 'params.id.slice(0, 3)'
  // Before it, also in a function, a loop and on the way out of a side.
  expect(await of(`return json(await sent(${cut}))`)).toBeUndefined()
  expect(
    await of(`const short = ${cut}\n  await sent(short)\n  return json(short)`),
  ).toBeUndefined()
  expect(
    await of(
      'return json(await mail(params.id))',
      `const mail = async (id: string): Promise<string> => sent(id.slice(0, 3))`,
    ),
  ).toBeUndefined()
  expect(
    await of(
      `const parts: string[] = []\n  for (const n of [1, 2]) parts.push(params.id.slice(0, n))\n  return json(await sent(parts.join()))`,
    ),
  ).toBeUndefined()
  expect(
    await of(
      `if (params.id === 'a') {\n    return json(await sent('a'))\n  }\n  return json(${cut})`,
    ),
  ).toBeUndefined()
  // Statuses that stand in the code need nobody.
  expect(
    await of(
      `const done: string = await sent(params.id)\n  return new Response(null, { status: done ? 204 : 404 })`,
    ),
  ).toBeUndefined()
  // Behind it, or behind one of its sides.
  expect(await of(`await sent(params.id)\n  return json(${cut})`)).toBe(refused)
  expect(await of(`if (params.id === 'a') await sent('a')\n  return json(${cut})`)).toBe(refused)
  expect(
    await of(
      `await mail(params.id)\n  return json(${cut})`,
      'const mail = async (id: string) => { await sent(id) }',
    ),
  ).toBe(refused)
  expect(
    await of(
      `await sent(params.id)\n  return json(short(params.id))`,
      'const short = (id: string) => id.slice(0, 3)',
    ),
  ).toBe(refused)
  // The second time round, it comes after the first.
  expect(
    await of(`for (const n of [1, 2]) await sent(params.id.slice(0, n))\n  return json('ok')`),
  ).toBe(refused)
}, 60_000)

test('input that an endpoint shows is the JSON that was checked', async () => {
  const file = join(root, 'src/routes/api/echo/+server.ts')
  const source = `type Body = { [K in 'id' | 'at' | 'name']: K extends 'at' ? { y: number; x: number } : string }
export const POST = (_ctx: Ctx, { body }: { body: Body }) => json(Object.keys(body))
export const PUT = (_ctx: Ctx, { body }: { body: Body }) => json({ id: body.id })
export const PATCH = (_ctx: Ctx, { body }: { body: Body }) => json(body)
`
  const at = { type: 'object', properties: { y: {}, x: {} } }
  const body = { type: 'object', properties: { name: {}, id: {}, at } }
  const files = new Map([[file, TYPES + SERVER + source]])
  const made = await duorynServer(root, files, async () => [], undefined, {
    schemas: (of, method) => (of === file && method !== 'GET' ? { body } : undefined),
  })
  expect(made.stays).toEqual([])
  const type = made.endpoints.find((e) => e.method === 'POST')?.inputs[0]?.type
  expect(type?.is === 'record' && [...type.fields.keys()]).toEqual(['name', 'id', 'at'])
  // Its names are read there, with those that the type does not have.
  expect(made.code).toContain('js_names(')
  expect(made.code).toContain('json_text: js_written(_x)')
}, 30_000)

test('a tree has a form, and one that would have to be made anew at any depth stays JavaScript', async () => {
  const types = `interface Tree { id: number; kids: Tree[]; more: string }
interface Lean { id: number; kids: Lean[] }
const tree: Tree = { id: 1, kids: [], more: '' }
`
  const { code, endpoints, stays } = await compile([
    `${types}export const GET = () => json(tree)`,
    `${types}const sum = (from: Lean): number => from.id + from.kids.map(sum).length
export const GET = () => json(sum(tree))`,
  ])
  expect(code).toMatch(/fn (j_\w+)\(_from: \w+\) -> Text \{.*\1\(/)
  expect(endpoints).toHaveLength(1)
  expect(stays.map((e) => e.message)).toEqual([expect.stringContaining('`{ id, kids, more }`')])
}, 30_000)

test('a function that is a value has copies of what it reads, and only works something out', async () => {
  const get = (body: string): string => `export const GET = () => { ${body} }`
  const made = async (sources: readonly string[]) => {
    const files = sources.map((source, i): [string, string] => [
      join(root, `src/routes/api/${i}/+server.ts`),
      TYPES + SERVER + source,
    ])
    return duorynServer(root, new Map(files), async () => [])
  }
  const fine = [
    get('let n = 1; n = 2; const f = (a = 1) => n + a; return json(f() + f(2))'),
    get('const all: number[] = []; all.push(1); const f = () => all.length; return json(f())'),
    get('const f = (g: () => number) => g() + 1; return json(f(() => 2))'),
    get('const f = (n: number): number => n ? f(n - 1) : 0; return json(f(2))'),
    get('const f = () => m + 1; const m = 2; return json(f())'),
    // One that changes a variable is written where it is called.
    get('let n = 1; const f = () => { n++ }; f(); return json(n)'),
    get('let n = 1; const f = (by = 2) => (n += by); return json([f(), f(3)])'),
    get('const f = (...a: number[]) => a.length; return json(f(1, 2))'),
  ]
  const good = await made(fine)
  expect(good.stays).toEqual([])
  expect(good.endpoints).toHaveLength(fine.length)
  const bad: [string, RegExp][] = [
    [get('let n = 1; const f = () => n; n = 2; return json(f())'), /`n` changes after this/],
    [
      get('let n = 1; const f = (x: number) => { n += x }; [1].map(f); return json(n)'),
      /`n` changes after this/,
    ],
    [
      get('let n = 1; const f = () => (n += 1); return json(n + f())'),
      /reads the variable elsewhere/,
    ],
    [
      get(
        'let n = 9; const f = (): number => { n--; const m: number = f(); return m }; return json(f())',
      ),
      /calling a value that is not a function/,
    ],
    [
      get('const all: number[] = []; const f = () => all.length; all.push(1); return json(f())'),
      /`all.push\(\)` changes the list/,
    ],
    ...[
      'const a = [2, 1]; const b = a; b.sort(); return json(a)',
      'const a = [2, 1]; return json({ a, b: a.reverse() })',
      'const a = [2, 1]; const f = () => a[0]; return json([a.reverse(), f()])',
    ].map((code): [string, RegExp] => [get(code), /of a list that has a name/]),
    [
      get('const o = { n: 1 }; const f = () => o.n; o.n = 2; return json(f())'),
      /changing an object/,
    ],
    [get('const f = <T>(a: T): T => a; return json(f(1))'), /one clear type/],
    [
      get(
        'const f = (n: number): number => (n ? g(n - 1) : 0); const g = (n: number): number => f(n); return json(f(2))',
      ),
      /call each other/,
    ],
    [
      "export const GET = (ctx: Ctx) => { const f = () => { ctx.setHeader('a', 'b'); return 1 }; return json(f()) }",
      /only work something out/,
    ],
    [
      `export const GET = async () => { const f = async () => { const a = await fetch('https://a.example'); return a.status }; return json(await f()) }`,
      /one clear type/,
    ],
  ]
  const refused = await made(bad.map(([source]) => source))
  expect(refused.endpoints).toEqual([])
  for (const [i, [source, why]] of bad.entries())
    expect(refused.stays[i]?.reason, source).toMatch(why)
}, 30_000)

test('a constant that only JavaScript works out is given, unless code of the app may change it', async () => {
  const chain = `interface Chain { id: number; name: string; tags: string[]; send(to: string): void }
const made = (): Chain => ({ id: 1, name: 'a', tags: [], send() {} })
const CHAIN: Chain = [made()].reduce((a) => a)
`
  const sources = [
    'export const GET = () => json({ id: CHAIN.id, name: CHAIN.name })',
    'export const GET = () => { CHAIN.id = 2; return json({ id: CHAIN.id }) }',
    'const other = (c: Chain) => { c.id++ }\nother(CHAIN)\nexport const GET = () => json({ id: CHAIN.id })',
    'const same = CHAIN\nsame.id = 3\nexport const GET = () => json({ id: CHAIN.id })',
    'const add = (list: string[]) => { list.push("x") }\nadd(CHAIN.tags)\nexport const GET = () => json({ tags: CHAIN.tags })',
    'const set = (o: { [name: string]: unknown }, k: string) => { o[k] = 1 }\nset(CHAIN as never, "id")\nexport const GET = () => json({ id: CHAIN.id })',
  ]
  // Each alone, since a change counts for every constant that has the look of what is changed.
  for (const [i, source] of sources.entries())
    for (const gives of [true, false]) {
      const file = join(root, `src/routes/api/${i}/+server.ts`)
      const text = TYPES + SERVER + chain + source
      const made = await duorynServer(root, new Map([[file, text]]), async () => [], undefined, {
        gives,
      })
      expect([i, gives, made.endpoints.length]).toEqual([i, gives, i === 0 && gives ? 1 : 0])
      expect(made.given.map(({ name, fields }) => [name, ...fields].join('.'))).toEqual(
        i === 0 && gives ? ['CHAIN.id', 'CHAIN.name'] : [],
      )
    }
}, 60_000)

test('a function that takes the context gets the request, and tells what it says of the answer', async () => {
  const made = await compile([
    `const visitor = (ctx: Ctx, or: string): string => {
  const name = ctx.cookies.get('name')
  if (name === 'none') throw error(403, 'No')
  ctx.setHeader('x-known', name ? 'yes' : 'no')
  return name ?? or
}
const idOf = ({ params }: Ctx) => params.id
export const GET = (ctx: Ctx) => json({ id: idOf(ctx), name: visitor(ctx, 'nobody') })`,
    `const first = (ctx: Ctx) => ctx.cookies.get('a') ?? ''
export const GET = (ctx: Ctx) => {
  ctx.cookies.set('a', '1')
  return json(first(ctx))
}`,
  ])
  expect(made.code).toContain('f_idOf(_ctx: Asked) -> Text')
  expect(made.code).toMatch(/f_visitor\(_ctx: Asked, _or: Text\) -> Result<Told0>/)
  expect(made.stays.map((s) => s.message)).toEqual([
    expect.stringContaining('The cookie `a` may have been set before it is read here'),
  ])
})

test('a store of `ctx` is named as the reason, awaited or not', async () => {
  const db =
    '{ db: { run(sql: string, values: string[]): Promise<{ id: number }> }; params: { id: string } }'
  const made = await compile([
    `export async function GET(ctx: ${db}) { await ctx.db.run('A', [ctx.params.id]); return json(1) }`,
    `export async function GET(ctx: ${db}) { const { id } = await ctx.db.run('A', []); return json(id) }`,
    `export async function GET({ db, params }: ${db}) { return json(await db.run('A', [params.id])) }`,
  ])
  expect(made.stays.map((e) => e.reason)).toEqual(
    Array(3).fill(
      '`ctx.db` belongs to the JavaScript, which has the connection. A route that uses it stays there.',
    ),
  )
}, 30_000)
