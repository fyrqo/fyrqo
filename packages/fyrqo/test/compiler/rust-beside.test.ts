import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Compiles an app of these files in `src`. What stays is given as `file label: code`. */
async function compile(files: Record<string, string>, beside = true) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-beside-'))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    const file = join(root, 'src', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src'), beside })
  const units = [...(app.staying?.units ?? [])]
  const staying = units.flatMap(([file, units]) =>
    units.map((u) => `${file.slice(root.length + 5)} ${u.label}: ${u.code}`),
  )
  /** The JavaScript side of a file, without the lines that are empty there. */
  const source = (path: string) =>
    (app.staying?.sources.get(join(root, 'src', path)) ?? '').split('\n').filter((l) => l.trim())
  return { code: app.code, staying, units: units.flatMap(([, list]) => list), source, app }
}

const SERVER = "import { json } from 'fyrqo/server'\n"
const ROUTE = 'routes/api/x/+server.ts'
/** What stays of a handler with this body. */
const handler = async (body: string, top = '') =>
  (
    await compile({ [ROUTE]: `${SERVER}${top}\nexport const GET = async (ctx) => { ${body} }` })
  ).staying.map((line) => line.slice(ROUTE.length + 1))
const MARKED = "import { marked } from 'marked'"

describe('an expression stays by itself', () => {
  test('a call of a package, with the values it uses', async () => {
    const { code, units } = await compile({
      [ROUTE]: `${SERVER}${MARKED}\nexport const GET = async (ctx) => {\n  return json({ html: marked(ctx.params.text) })\n}`,
    })
    expect(units).toEqual([
      {
        id: `src/${ROUTE}#0`,
        code: '($0) => (marked($0))',
        label: 'marked(ctx.params.text)',
        line: 4,
        reason: expect.stringContaining('`marked` comes from "marked"'),
      },
    ])
    expect(code).toContain(`fyrqo::beside::call("src/${ROUTE}#0", vec![`)
    expect(code).toContain('.beside("beside.js")')
  })

  test.each([
    ['return json(await marked(ctx.params.a))', 'async ($0) => (await marked($0))'],
    [
      'return json(marked(ctx.params.a, { gfm: true }).trim())',
      '($0) => (marked($0, { gfm: true }).trim())',
    ],
    [
      'const n = 2; return json(marked.lexer(ctx.params.a, n)[0].text)',
      '($0, $1) => (marked.lexer($0, $1)[0].text)',
    ],
    ["const word = 'a'; return json(marked({ word }))", '($0) => (marked($0))'],
    [
      'const word = 1; return json(marked([1], (x) => x + word))',
      '($0) => (marked([1], (x) => x + $0))',
    ],
    [
      'const word = 1; return json(marked((x) => ({ x, word })))',
      '($0) => (marked((x) => ({ x, word: $0 })))',
    ],
    ['return json(/a+/.test(ctx.params.a))', '($0) => (/a+/.test($0))'],
    ["const t = 'a'; return json(t.normalize())", '($0) => ($0.normalize())'],
  ])('%s', async (body, code) => {
    const [only, ...more] = await handler(body, MARKED)
    expect(more).toEqual([])
    expect(only?.slice(only.search(/: (async )?\(\$/) + 2)).toBe(code)
  })

  test('what Rust has is compiled inside of it, and around it', async () => {
    const { code, units } = await compile({
      [ROUTE]: `${SERVER}${MARKED}\nexport const GET = async (ctx) => {\n  const post = await ctx.kv.get('post')\n  return json([marked(post.text.toUpperCase())].map((x) => x + '!'))\n}`,
    })
    expect(units.map((u) => u.code)).toEqual(['($0) => (marked($0))'])
    expect(code).toContain('upper')
  })

  test('constants: written out they are on both sides, others are passed', async () => {
    const top = `${MARKED}\nconst OPTIONS = { gfm: true }\nconst STARTED = Date.now()`
    expect(await handler('return json(marked(ctx.params.a, OPTIONS, STARTED))', top)).toEqual([
      'marked(ctx.params.a, OPTIONS, STARTED): ($0, $1) => (marked($0, OPTIONS, $1))',
    ])
  })

  test('a list in JSX: the package’s part stays, the rest is compiled', async () => {
    const { units } = await compile({
      'routes/+page.tsx': `import { chunk } from 'lodash-es'\nexport default function Page({ data }) {\n  return <ul>{chunk(data.rows, 2).map((row) => <li>{row[0]}</li>)}</ul>\n}`,
    })
    expect(units.map((u) => u.code)).toEqual(['($0) => (chunk($0, 2))'])
  })
})

test('what the log leaves out stays left out, and needs no JavaScript', async () => {
  const files = {
    [ROUTE]: `${SERVER}export const GET = async () => { console.log(new Date().toLocaleTimeString()); return json(1) }`,
  }
  const { code, app } = await compile(files)
  expect(app.staying).toBeUndefined()
  expect(app.tsOnly).toHaveLength(1)
  expect(code).toBe((await compile(files, false)).code)
})

describe('a function stays whole', () => {
  const lib = (code: string, use = 'await f(ctx.params.a)') =>
    compile({
      'lib/a.ts': code,
      [ROUTE]: `${SERVER}import { f } from '../../../lib/a.ts'\nexport const GET = async (ctx) => json(${use})`,
    })

  test('when it can’t wait, and its callers wait for it', async () => {
    const { code, staying } = await lib(
      `${MARKED}\nexport const f = (t: string) => marked(t)`,
      'f(ctx.params.a)',
    )
    expect(staying).toEqual(['lib/a.ts f(): f'])
    expect(code).toMatch(/super::m_src_lib_a::f_f\([^;]*\)\.await\?/)
    expect(code).toContain(
      'fyrqo::answers::given(fyrqo::beside::call("src/lib/a.ts#f", vec![p0]).await?)',
    )
  })

  test('with an object of a package in it', async () => {
    const { staying } = await lib(
      "import Stripe from 'stripe'\nexport async function f(id: string) {\n  const client = new Stripe('key')\n  const found = await client.charges.retrieve(id)\n  return { id: found.id }\n}",
    )
    expect(staying).toEqual(['lib/a.ts f(): f'])
  })

  test('with an answer of a package in a variable, unless it uses state of the program', async () => {
    const lib = (more: string) =>
      `import { load } from 'pkg'\nlet hits = 0\nexport const seen = () => hits\nexport async function f(id: string) {\n  ${more}\n  const found = await load(id)\n  return { id: found.id }\n}`
    const use = 'json([await f(ctx.params.a), seen()])'
    const files = (more: string) => ({
      'lib/a.ts': lib(more),
      [ROUTE]: `${SERVER}import { f, seen } from '../../../lib/a.ts'\nexport const GET = async (ctx) => ${use}`,
    })
    expect((await compile(files(''))).staying).toEqual(['lib/a.ts f(): f'])
    expect((await compile(files('hits += 1'))).staying).toEqual([
      'lib/a.ts await load(id): async ($0) => (await load($0))',
    ])
    // A handler can't stay.
    const top = "import { load } from 'pkg'"
    expect(await handler('const x = await load(1); return json(x.id)', top)).toHaveLength(1)
  })

  test('and the functions that call it without waiting, but not what waits for them', async () => {
    const { staying } = await lib(
      `${MARKED}\nconst inner = (t: string) => marked(t)\nconst outer = (t: string) => inner(t) + '!'\nconst other = (n: number) => n * 2\nexport const f = async (t: string) => ({ html: outer(t), n: other(2) })`,
    )
    expect(staying).toEqual(['lib/a.ts inner(): inner', 'lib/a.ts outer(): outer'])
  })

  test('across files', async () => {
    const { staying } = await compile({
      'lib/a.ts': `${MARKED}\nexport const html = (t: string) => marked(t)`,
      'lib/index.ts': "export * from './a.ts'",
      'lib/b.ts':
        "import { html } from './index.ts'\nexport const page = (t: string) => '<main>' + html(t)",
      [ROUTE]: `${SERVER}import { page } from '../../../lib/b.ts'\nexport const GET = async () => json(page('a'))`,
    })
    expect(staying.sort()).toEqual(['lib/a.ts html(): html', 'lib/b.ts page(): page'])
  })
})

test('a constant stays with the code that uses it', async () => {
  const top =
    "import { z } from 'zod'\nconst Body = z.object({ a: z.string() })\nconst LIMIT = Body.shape"
  expect(await handler('return json(Body.parse(await ctx.request.json()))', top)).toEqual([
    'Body.parse(await ctx.request.json()): ($0) => (Body.parse($0))',
  ])
})

test.each([
  ['ctx.params.a.replace(/a/g, "b")', '($0) => ($0.replace(/a/g, "b"))'],
  ['ctx.request.headers.get("a")?.match(/a/)', '($0) => ($0?.match(/a/))'],
  ['marked(ctx.url.searchParams.get("q"))', '($0) => (marked($0))'],
])('a part of a value of Fyrqo is passed on: %s', async (body, code) => {
  expect(
    (await handler(`return json(${body})`, MARKED)).map((l) => l.slice(l.indexOf('($0) =>'))),
  ).toEqual([code])
})

test('a statement gives nothing back, so what the package gives may be anything', async () => {
  const send = "import { send } from 'mailer'"
  expect(await handler('await send(ctx.params.a); return json(1)', send)).toEqual([
    'await send(ctx.params.a): async ($0) => { await send($0) }',
  ])
})

describe('the build still stops', () => {
  const stops = (files: Record<string, string>, message: string) =>
    expect(compile(files)).rejects.toThrow(message)
  const get = (body: string, top = '') => ({
    [ROUTE]: `${SERVER}${top}\nexport const GET = async (ctx) => { ${body} }`,
  })

  test('without the option, as before', async () => {
    const files = get('return json(marked(ctx.params.a))', MARKED)
    await expect(compile(files, false)).rejects.toThrow('`marked` comes from "marked"')
  })

  test('for a handler that holds an object of a package', () =>
    stops(
      get("const c = new Stripe('k'); return json(await c.a())", "import Stripe from 'stripe'"),
      'new Stripe()',
    ))

  test('for a change of a value of the program', async () => {
    await stops(get('const xs = [1]; xs.push(2); return json(xs)'), '`.push()`')
    await stops(
      get('let n = 1; return json(marked(() => { n = 2 }))', MARKED),
      '`marked` comes from',
    )
    await stops(get('const o = {}; Object.assign(o, { a: 1 }); return json(o)'), 'Object.assign')
    // Its own words say why: the function may read the variable after it changed.
    const later = 'let n = 1; const f = marked(() => n); n = 2; return json(f)'
    await stops(get(later, MARKED), 'a function in it reads `n`, which gets other values')
  })

  test('for a value of Fyrqo that is no plain data', async () => {
    const said = (value: string) => `\`${value}\` is no plain data, so pass on what you need of it`
    await stops(get('return json(marked(ctx.url))', MARKED), said('ctx.url'))
    await stops(get('return json(marked({ a: [ctx.url] }))', MARKED), said('ctx.url'))
    const caught = (what: string) =>
      get(`try { await marked(1) } catch (e) { return json(${what}) } return json(1)`, MARKED)
    await stops(caught('marked(e)'), said('e'))
    await stops(caught('e.code'), '`code` of a caught error is not portable')
    const answer = "const r = await fetch('https://a.b'); return json(marked(r))"
    await stops(get(answer, MARKED), said('r'))
    const form = 'const f = await ctx.request.formData(); return json(marked(f))'
    await stops(get(form, MARKED), said('f'))
    // A function of the app that stays gets plain data too.
    const own = (value: string) => ({
      'lib/a.ts': `${MARKED}\nexport const html = (t: string) => marked(t)`,
      [ROUTE]: `${SERVER}import { html } from '../../../lib/a.ts'\nexport const GET = async (ctx) => json(html(${value}))`,
    })
    await stops(own('ctx.url'), "`ctx.url` is a value of Fyrqo's own")
    expect((await compile(own('ctx.url.href'))).staying).toEqual(['lib/a.ts html(): html'])
  })

  test('for the class of a value: a copy has none', () =>
    stops(
      get(
        'try { return json(await s.a()) } catch (e) { return json(e instanceof Stripe.Failed) }',
        "import Stripe from 'stripe'\nconst s = new Stripe('k')",
      ),
      'it asks for the class of a value',
    ))

  test('for what is wrong on every runtime', () =>
    stops(get('return json(await useStore(1))', "import { useStore } from 'fyrqo/store'"), ''))

  test('for state that both sides would keep', async () => {
    const lib = `${MARKED}\nlet n = 0\nexport const next = () => { n += 1; return n }\nexport const html = () => marked(String(next()))`
    const files = {
      'lib/a.ts': lib,
      [ROUTE]: `${SERVER}import { html, next } from '../../../lib/a.ts'\nexport const GET = async () => json([html(), next()])`,
    }
    await stops(files, '`n` is used by compiled code and by `html`')
    const time = lib.replace('let n = 0', 'const n = Date.now()').replace('n += 1; ', '')
    await stops({ ...files, 'lib/a.ts': time }, '`n` is used by compiled code and by `html`')
    // Only the JavaScript keeps it: nothing of the program reads it.
    const alone = await compile({
      ...files,
      [ROUTE]: `${SERVER}import { html } from '../../../lib/a.ts'\nexport const GET = async () => json(html())`,
    })
    expect(alone.staying).toEqual(['lib/a.ts html(): html'])
  })

  test('for what needs the request there', async () => {
    const i18n = "import { locale } from 'fyrqo/i18n'"
    const lib = `${MARKED}\n${i18n}\nexport const f = () => marked(locale())`
    await stops(
      {
        'lib/a.ts': lib,
        [ROUTE]: `${SERVER}import { f } from '../../../lib/a.ts'\nexport const GET = async () => json(f())`,
      },
      '`locale` of "fyrqo/i18n" needs the request or the server',
    )
  })
})

describe('the modules of the JavaScript', () => {
  test('hold what it uses, and no more', async () => {
    const lib = [
      MARKED,
      "import { other } from './b.ts'",
      'const PREFIX = "a", COUNT = other(1)',
      'export const both = (n: number) => n + COUNT',
      'const wrap = (t: string) => `${PREFIX}${t}`',
      'export const html = (t: string) => wrap(marked(t))',
      'export { wrap, both as twice }',
    ]
    const { source, staying } = await compile({
      'lib/a.ts': lib.join('\n'),
      'lib/b.ts': 'export const other = (n: number) => n * 2',
      'lib/index.ts': "export { html, both } from './a.ts'\nexport * from './b.ts'",
      [ROUTE]: `${SERVER}import { both, html } from '../../../lib/index.ts'\nexport const GET = async () => json([html('a'), both(1)])`,
    })
    expect(staying).toEqual(['lib/a.ts html(): html'])
    expect(source('lib/a.ts')).toEqual([
      ...lib.slice(0, 2),
      'const PREFIX = "a"',
      ...lib.slice(4, 6),
      'export { wrap }',
      'export const __fyrqo_beside = { "src/lib/a.ts#html": html }',
    ])
    expect(source('lib/b.ts')).toEqual([])
    expect(source('lib/index.ts')).toEqual([
      "export { html } from './a.ts'",
      "export * from './b.ts'",
    ])
    expect(source(ROUTE).join()).not.toContain('GET')
  })

  test('set up packages before they are used', async () => {
    const setup =
      "import dayjs from 'dayjs'\nimport utc from 'dayjs/plugin/utc'\ndayjs.extend(utc)\nexport { dayjs }"
    const { units, app, source } = await compile({
      'lib/time.ts': setup,
      [ROUTE]: `${SERVER}import { dayjs } from '../../../lib/time.ts'\nexport const GET = async (ctx) => json(dayjs(ctx.params.d).utc().format('H'))`,
    })
    expect(units.map((u) => u.code)).toEqual(["($0) => (dayjs($0).utc().format('H'))"])
    expect(app.staying?.load.map((f) => f.split('/src/')[1])).toEqual(['lib/time.ts', ROUTE])
    expect(source('lib/time.ts')).toEqual(setup.split('\n'))
  })

  test('a class of the app', async () => {
    const lib =
      'class Box {\n  constructor(readonly n: number) {}\n  get twice() { return this.n * 2 }\n}\nexport const twice = (n: number) => new Box(n).twice'
    const { staying, source } = await compile({
      'lib/a.ts': lib,
      [ROUTE]: `${SERVER}import { twice } from '../../../lib/a.ts'\nexport const GET = async () => json(twice(2))`,
    })
    expect(staying).toEqual(['lib/a.ts twice(): twice'])
    expect(source('lib/a.ts').join('\n')).toStartWith(lib)
  })

  test('a statement alone starts none', () =>
    expect(
      compile({
        [ROUTE]: `${SERVER}${MARKED}\nmarked.use({})\nexport const GET = async () => json(1)`,
      }),
    ).rejects.toThrow('top level'))
})
