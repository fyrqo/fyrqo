import { expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const IMPORT = "import { error, json, notFound, redirect } from 'fyrqo/server'\n"

/** The Rust of one app module. */
const emit = (id: string, source: string, codecs = false): string =>
  emitModule(scanModule(`/app/${id}`, id, IMPORT + source), {
    resolve: () => undefined,
    ...(codecs ? { codecs } : {}),
  })

/** The body of a compiled function. */
const body = (code: string, name: string): string => {
  const at = code.indexOf(`fn ${name}(`)
  expect(at).toBeGreaterThan(-1)
  const end = code.indexOf('\n\n', at)
  return code.slice(code.indexOf('{', at), end === -1 ? undefined : end)
}

const page = (source: string): string =>
  emit('src/routes/+page.tsx', `${source}\nexport default function P() { return <p>x</p> }`)
const endpoint = (source: string, codecs = false): string =>
  emit('src/routes/api/+server.ts', source, codecs)

const LOGIN = 'fyrqo::redirect(&fyrqo::Value::str("/login").to_js_string()'
const DENIED = 'fyrqo::error(fyrqo::js::status(&fyrqo::Value::Number(403.0)), "Error")'

test('an answer is a value wherever a loader or a guard returns it: the runtime answers with it', () => {
  const forms = {
    literal: "return redirect('/login')",
    variable: "const r = redirect('/login')\nreturn r",
    ternary: "return ctx.locals.user ? null : redirect('/login')",
    nullish: "return ctx.locals.user ?? redirect('/login')",
    awaited: "return await redirect('/login')",
  }
  for (const [form, source] of Object.entries(forms)) {
    const code = page(
      `export async function loader(ctx) { ${source} }\nexport async function guard(ctx) { ${source} }`,
    )
    for (const fn of ['f_loader', 'f_guard']) {
      const rust = body(code, fn)
      expect([form, rust]).toEqual([
        form,
        expect.stringContaining(`fyrqo::answers::caught(${LOGIN}`),
      ])
      expect([form, rust]).toEqual([form, expect.stringMatching(/return Ok\(/)])
    }
  }
  expect(body(page('export const guard = () => error(403)'), 'f_guard')).toContain(
    `Ok(fyrqo::answers::caught(${DENIED}))`,
  )
})

/** The build error of a page with this source, or `undefined` when it compiles. */
const refusal = (source: string): string | undefined => {
  try {
    page(source)
    return undefined
  } catch (e) {
    expect(e).toBeInstanceOf(PortableError)
    return (e as Error).message
  }
}

test('a function of the app that returns an answer ends the function that called it', () => {
  const code = page(`const check = (user) => { if (!user) return error(403) }
const denied = () => error(403)
async function load() { return notFound() }
export async function guard(ctx) { return void check(ctx.locals.user) }
export async function loader(ctx) {
  check(ctx.locals.user)
  const user = await load()
  const both = await Promise.all([load(), load()])
  if (!user) throw denied()
  return { user, both }
}`)
  // What it gives is looked at where it returns, whether the caller looks at it or not.
  expect(code).toMatch(
    /fn f_check\(p0: [\w:]+\) -> fyrqo::Result<fyrqo::Value, fyrqo::answers::Exit> \{/,
  )
  expect(body(code, 'f_check')).toContain(
    `return fyrqo::answers::given(fyrqo::answers::caught(${DENIED}));`,
  )
  expect(body(code, 'f_denied')).toContain(
    `fyrqo::answers::given(fyrqo::answers::caught(${DENIED}))`,
  )
  expect(body(code, 'f_guard')).toMatch(/return Ok\(\{ let _ = \S*f_check\(.*\)\?; /)
  const loader = body(code, 'f_loader')
  expect(loader).toMatch(/let _ = \S*f_check\(.*\)\?;/)
  expect(loader).toMatch(/let v_user: fyrqo::Value = \S*f_load\(\)\.await\?;/)
  expect(
    loader.match(/Ok::<fyrqo::Value, fyrqo::answers::Exit>\(\S*f_load\(\)\.await\?\)/g),
  ).toHaveLength(2)
  // `throw denied()` throws it: a `catch` around it gets it.
  expect(loader).toMatch(/return Err\(fyrqo::answers::raised\(\S*f_denied\(\)\)\);/)
})

test('an answer that would be lost stops the build', () => {
  const lost = {
    statement: 'export const guard = () => { error(403) }',
    awaited: "export const guard = async () => { await redirect('/login') }",
    void: 'export const guard = () => void notFound()',
    condition: 'export const guard = () => { if (error(403)) return true }',
    'left of &&': 'export const guard = () => error(403) && true',
    variable: 'export function loader() { const denied = error(403); return {} }',
    assigned: 'export function loader() { let denied = null; denied = error(403); return {} }',
    field: 'export const loader = () => ({ user: error(403) })',
    item: 'export const loader = () => [error(403)]',
    argument: 'const same = (v) => v\nexport const loader = () => same(error(403))',
    callback: 'export const loader = () => [1, 2].map((n) => (n > 1 ? error(403) : n))',
    'variable of a callback':
      'export function loader() { return [1].map(() => { const denied = error(403); return denied }) }',
    'callback with a try':
      'export function loader() { return [1].map(() => { try { return error(403) } catch { return 1 } }) }',
    constant: 'const DENIED = error(403)\nexport function loader() { throw DENIED }',
    element: 'export const loader = () => null\nexport const Denied = () => <p>{error(403)}</p>',
  }
  for (const [form, source] of Object.entries(lost))
    expect([form, refusal(source)]).toEqual([
      form,
      expect.stringMatching(/`(error|notFound|redirect)\(\)` must be thrown or returned/),
    ])
  const kept = {
    variable: 'export function loader() { const denied = error(403); if (denied) return denied }',
    thrown: 'export function loader() { const denied = error(403); throw denied }',
    'returned in a try':
      'export function loader() { try { const denied = error(403); return denied } catch { return null } }',
    assigned:
      'export function loader(ctx) { let denied = null; if (!ctx.locals.user) denied = error(403); return denied }',
    'one of two': 'export function loader(ctx) { throw ctx.locals.user ? notFound() : error(403) }',
    'last of three':
      'export const loader = (ctx) => ctx.locals.user && (ctx.locals.team ?? error(403))',
  }
  for (const [form, source] of Object.entries(kept))
    expect([form, refusal(source)]).toEqual([form, undefined])
})

test('no `try` around it catches an answer that is returned', () => {
  const value = body(
    page('export function guard() { try { return error(403) } catch { return true } }'),
    'f_guard',
  )
  expect(value).toContain(`return Ok(Some(fyrqo::answers::caught(${DENIED})));`)
  expect(value).not.toContain(`Err(${DENIED}`)
  // Nor one that a function of the app returned: the `catch` takes what is thrown.
  expect(value).toMatch(/match __try\d+ \{ Err\(fyrqo::answers::Exit::Thrown\(__err\d+\)\) => /)

  const nested = body(
    endpoint(`export function GET() {
  try { try { return error(403) } finally { console.log('done') } } catch { return json({}) }
}`),
    'f_GET',
  )
  expect(nested).toContain(`return Ok(Some(Err(${DENIED})));`)
  // Out of the inner `try` and out of the outer one, still as it was returned.
  expect(nested).toContain('Ok(Some(__v)) => { return Ok(Some(__v)); }')
  expect(nested).toContain('Ok(Some(__v)) => { return __v; }')
  expect(nested).toContain('return Ok(Some(Ok(fyrqo::bridge::json_response(')
})

test('a caught error is a value: returned, it is the error it was; thrown again too', () => {
  const code = page(`export function guard() { try { throw error(403) } catch (e) { return e } }
export function loader() { try { throw error(403) } catch (e) { const same = e; throw same } }`)
  for (const fn of ['f_guard', 'f_loader'])
    expect(body(code, fn)).toMatch(/let v_e: fyrqo::Value = fyrqo::answers::caught\(__err\d+\);/)
  expect(body(code, 'f_guard')).toContain('return Ok(Some(v_e.clone()));')
  expect(body(code, 'f_loader')).toContain(
    'return Err(fyrqo::answers::thrown(&v_same.clone()).into());',
  )
})

test('hooks: a `before` hook answers with what it returns, an `after` hook never drops an answer', () => {
  const hooks = (source: string): string => emit('src/hooks.ts', source)
  const before = hooks(`const block = (ctx) => { if (ctx.locals.out) return redirect('/login') }
const arrow = () => error(403)
const maybe = (ctx) => (ctx.locals.user ? undefined : redirect('/login'))
export const before = [block, arrow, maybe]`)
  expect(body(before, 'f_block')).toContain(
    'return Ok(fyrqo::app::Before::Answer(fyrqo::response::try_redirect(',
  )
  expect(body(before, 'f_arrow')).toContain(`return Err(${DENIED});`)
  expect(body(before, 'f_maybe')).toContain('Ok(fyrqo::app::Before::Next(if ')
  expect(body(before, 'f_maybe')).toContain(`fyrqo::answers::caught(${LOGIN}`)

  const after = hooks(`const seal = ({ ctx }) => (ctx.locals.out ? error(403) : null)
const away = ({ ctx }) => redirect('/login')
export const after = [seal, away]`)
  expect(body(after, 'f_seal')).toMatch(
    /let __v = if .*; fyrqo::answers::decision\(__v\)\.await\?; Ok\(response\)/,
  )
  expect(body(after, 'f_away')).toContain('Ok(fyrqo::response::try_redirect(')
})

test('an endpoint returns `error()` and `notFound()`, on their own or as one side of a choice', () => {
  const code = endpoint(`export function GET(ctx) { return error(403) }
export const PUT = (ctx) => (ctx.locals.user ? json({ ok: true }) : notFound('No such item'))`)
  expect(body(code, 'f_GET')).toContain(`{ return Err(${DENIED}); }`)
  expect(body(code, 'f_PUT')).toContain(
    'else { { return Err(fyrqo::error(404, fyrqo::Value::str("No such item").to_js_string())); } }',
  )
  // One in a variable has to be thrown: the message says so.
  expect(() =>
    endpoint("export function GET() { const r = redirect('/login'); return r }"),
  ).toThrow('Throw an answer a variable holds')
})

test('an argument that may be left out has its default when it is `undefined` as the code runs', () => {
  const of = (answer: string): string =>
    body(endpoint(`export function GET({ locals }) { ${answer} }`), 'f_GET')
  expect(of('return error(403, locals.why)')).toMatch(/js::text_or\(&[^;]*"why"\)[^;]*, "Error"\)/)
  expect(of('throw notFound(locals.why)')).toMatch(/text_or\(&[^;]*, "Not found"\)/)
  expect(of('throw new Error(locals.why)')).toMatch(
    /fyrqo::other\(fyrqo::js::text_or\(&[^;]*, ""\)/,
  )
  for (const way of ['return', 'throw'])
    expect(of(`${way} redirect('/new', locals.moved ? 308 : undefined)`)).toMatch(
      /redirect\(&[^;]*js::status_or\(&[^;]*, fyrqo::defaults::REDIRECT_STATUS as u16\)/,
    )
  // Nothing to ask where the text is there.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the source of an app
  expect(of('throw new Error(`No ${locals.why}`)')).not.toContain('text_or')
})

test('with codecs, an endpoint that returns data answers with an answer in its place', () => {
  const code = endpoint(
    `const check = (user) => { if (!user) return error(403) }
export function GET(ctx) { return check(ctx.locals.user) ?? { ok: true } }
export function POST(ctx) { return ctx.locals.user ? json({}) : error(403) }`,
    true,
  )
  expect(body(code, 'f_GET')).toContain('return fyrqo::codec::returned(')
  expect(body(code, 'f_POST')).not.toContain('codec::')
  expect(body(code, 'f_POST')).toContain(`return Err(${DENIED});`)
})

test('a component that returns an answer throws it', () => {
  const code = emit(
    'src/routes/+page.tsx',
    `const Missing = () => notFound()
export default function P(props) { if (!props.data) return error(403); return <Missing /> }`,
  )
  expect(body(code, 'c_Missing')).toContain('fyrqo::answers::data_of(fyrqo::answers::caught(')
  expect(body(code, 'c_P')).toContain(
    `return fyrqo::answers::data_of(fyrqo::answers::caught(${DENIED}));`,
  )
})
