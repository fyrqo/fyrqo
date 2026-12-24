/**
 * Typed forms (RFC 0019, RFC 0021): a page action that implements a contract, or is a `route()`, validates the post
 * with a schema of any source. Invalid input renders the page again, without JavaScript, with the values and the
 * field errors as `form` and a 400.
 */
import { describe, expect, test } from 'bun:test'
import { compile } from '#compiler'
import type { StandardSchemaV1 } from '#config/standard-schema'
import type { PageModule, RouteDef } from '#router'
import controls from '../../../../crates/fyrqo/tests/fixtures/form-fields.json'
import fixture from '../../../../crates/fyrqo/tests/fixtures/forms.json'
import { contract, implement } from '../../src/openapi/contract.ts'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import { createHandler, redirect } from '../../src/server/index.ts'
import { SSRNode, ssrTag } from '../../src/server/runtime.ts'

const manifest = { islands: {}, loader: 'LOADER()', css: { inline: '' } }

/** A page at `/signup` that writes its `form` prop as JSON, between markers. */
function app(
  action: PageModule['action'],
  view?: PageModule['default'],
): ReturnType<typeof createHandler> {
  const page: PageModule = {
    default:
      view ??
      ((p: { form?: unknown }) => new SSRNode(`FORM${JSON.stringify(p.form ?? null)}END`) as never),
    ...(action ? { action } : {}),
  }
  const routes: RouteDef[] = [{ id: '/signup', pattern: '/signup', layouts: [], page }]
  return createHandler({ manifest, routes })
}

const FORM = 'application/x-www-form-urlencoded'

const post = (body: string, type = FORM): Request =>
  new Request('http://localhost/signup', {
    method: 'POST',
    headers: { accept: 'text/html', 'content-type': type },
    body,
  })

/** The page's status and its `form` prop, as JSON text. */
async function send(
  handle: ReturnType<typeof createHandler>,
  req: Request,
): Promise<{ status: number; form: string }> {
  const r = await handle(req)
  const html = await r.text()
  return { status: r.status, form: /FORM(.*)END/s.exec(html)?.[1] ?? html }
}

/** A Standard Schema as a library gives it, with Standard JSON Schema when `json` is given. */
function library<I, O = I>(
  check: (v: unknown) => { value: O } | { issues: { message: string; path?: PropertyKey[] }[] },
  json?: Record<string, unknown>,
): StandardSchemaV1<I, O> {
  const std = {
    version: 1 as const,
    vendor: 'lib',
    validate: check,
    ...(json ? { jsonSchema: { input: () => json, output: () => json } } : {}),
  }
  return { '~standard': std }
}

type Signup = { email: string; age: number }
const signupCheck = (v: unknown) => {
  const o = (v ?? {}) as { email?: unknown; age?: unknown }
  const issues: { message: string; path: PropertyKey[] }[] = []
  if (typeof o.email !== 'string' || !o.email.includes('@'))
    issues.push({ message: 'Enter an email', path: ['email'] })
  if (typeof o.age !== 'number' || o.age < 18)
    issues.push({ message: 'Adults only', path: ['age'] })
  return issues.length ? { issues } : { value: { email: String(o.email), age: Number(o.age) } }
}
const signupJson = {
  type: 'object',
  properties: { email: { type: 'string' }, age: { type: 'integer' } },
  required: ['email', 'age'],
}

describe('the shared vectors (crates/fyrqo/tests/fixtures/forms.json)', () => {
  const c = contract({ method: 'POST', path: '/signup', body: fixture.body })
  const handle = app(
    implement(c, async (_ctx, { body }) => ({
      ok: true,
      // A JSON file's schema is not `as const`: its type is not read.
      age: (body as unknown as { age: number }).age,
    })),
  )
  for (const v of fixture.cases)
    test(v.name, async () => {
      const r = await send(handle, post(v.payload, v.contentType))
      expect(r).toEqual({ status: v.status, form: JSON.stringify(v.form) })
    })
})

describe('what each control becomes (crates/fyrqo/tests/fixtures/form-fields.json)', () => {
  const c = contract({ method: 'POST', path: '/signup', body: controls.schema })
  const handle = app(implement(c, async (_ctx, input) => ({ body: input.body as unknown })))
  for (const { name, contentType, payload, body, errors, values } of controls.cases)
    test(name, async () => {
      const { status, form } = await send(handle, post(payload, contentType))
      if (body)
        return expect({ status, form }).toEqual({ status: 200, form: JSON.stringify({ body }) })
      const state = JSON.parse(form)
      expect([status, state.errors]).toEqual([400, errors])
      if (values) expect(state.values).toEqual(values)
    })

  test('the name of a file', async () => {
    const one = contract({ method: 'POST', path: '/signup', body: s.object({ f: s.file() }) })
    const files = app(implement(one, async (_ctx, { body }) => ({ name: body.f.name })))
    for (const { sent, name } of controls.files) {
      const part = `--b\r\nContent-Disposition: form-data; name="f"; ${sent}\r\n\r\nx\r\n--b--\r\n`
      const answer = await send(files, post(part, 'multipart/form-data; boundary=b'))
      expect([sent, answer]).toEqual([sent, { status: 200, form: JSON.stringify({ name }) }])
    }
  })

  test('a name that is a list in one branch of a union and one value in another', async () => {
    const { schemas, cases, form } = controls.unions
    for (const schema of schemas) {
      const both = contract({ method: 'POST', path: '/signup', query: schema, body: schema })
      const handle = app(implement(both, async (_ctx, input) => ({ got: { ...input } })))
      for (const { name, fields, value } of cases) {
        const answer = await handle(
          new Request(`http://localhost/signup?${fields}`, {
            method: 'POST',
            headers: { accept: 'text/html', 'content-type': FORM },
            body: fields,
          }),
        )
        const got = JSON.stringify({ got: { params: {}, query: value, body: value } })
        expect([name, await answer.text()]).toEqual([name, expect.stringContaining(got)])
      }
      const alone = contract({ method: 'POST', path: '/signup', body: schema })
      const loose = app(implement(alone, async (_ctx, input) => ({ got: input.body as unknown })))
      const sent = await send(loose, post(form.fields))
      expect(sent).toEqual({ status: 200, form: JSON.stringify({ got: form.value }) })
    }
  })
})

describe('any schema source in a page action', () => {
  const sources = {
    's.*': s.object({ email: s.string().email(), age: s.integer().min(18) }),
    'JSON Schema': {
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        age: { type: 'integer', minimum: 18 },
      },
      required: ['email', 'age'],
    } as const,
    'a Standard Schema with JSON Schema': library<Signup>(signupCheck, signupJson),
  }
  for (const [name, body] of Object.entries(sources))
    test(`${name}: form strings coerced by its JSON Schema, then validated`, async () => {
      const signup = contract({ method: 'POST', path: '/signup', body })
      const handle = app(implement(signup, async (_ctx, input) => ({ got: input.body as unknown })))
      const ok = await send(handle, post('email=ada%40example.com&age=36'))
      expect(ok).toEqual({ status: 200, form: '{"got":{"email":"ada@example.com","age":36}}' })
      const bad = await send(handle, post('email=ada&age=12'))
      expect(bad.status).toBe(400)
      const form = JSON.parse(bad.form)
      expect(form.values).toEqual({ email: 'ada', age: '12' })
      expect(Object.keys(form.errors)).toEqual(['email', 'age'])
    })

  test('a Standard Schema with JSON Schema: the library has the last word on the coerced value', async () => {
    const signup = contract({
      method: 'POST',
      path: '/signup',
      body: library<Signup>(signupCheck, signupJson),
    })
    const handle = app(implement(signup, async () => ({ ok: true })))
    // `age` is an integer by the JSON Schema; the library refuses it as too young.
    expect(await send(handle, post('email=a%40b.co&age=12'))).toEqual({
      status: 400,
      form: JSON.stringify({
        values: { email: 'a@b.co', age: '12' },
        errors: { age: 'Adults only' },
        issues: [{ path: '/body/age', message: 'Adults only' }],
      }),
    })
    // Not a number at all: the library gets the text, and says so in its own words.
    const notNumber = JSON.parse((await send(handle, post('email=a%40b.co&age=x'))).form)
    expect(notNumber.errors).toEqual({ age: 'Adults only' })
  })

  test('validation only (no JSON Schema): the library gets the strings as sent', async () => {
    const seen: unknown[] = []
    const strings = library<{ code: string }>((v) => {
      seen.push(v)
      const code = (v as { code?: unknown })?.code
      return typeof code === 'string' && /^\d{4}$/.test(code)
        ? { value: { code } }
        : { issues: [{ message: 'Four digits', path: ['code'] }] }
    })
    const handle = app(
      implement(contract({ method: 'POST', path: '/signup', body: strings }), async (_ctx, i) => ({
        code: i.body.code,
      })),
    )
    expect(await send(handle, post('code=1234'))).toEqual({ status: 200, form: '{"code":"1234"}' })
    const bad = await send(handle, post('code=12'))
    expect([bad.status, JSON.parse(bad.form).errors]).toEqual([400, { code: 'Four digits' }])
    expect(seen).toEqual([{ code: '1234' }, { code: '12' }])
  })

  test('route() as a page action: the same validation, without a contract', async () => {
    const handle = app(
      route({ body: s.object({ name: s.string().min(1) }) }, async () => redirect('/thanks')),
    )
    const ok = await handle(post('name=Ada'))
    expect([ok.status, ok.headers.get('location')]).toEqual([303, '/thanks'])
    expect(await send(handle, post('name='))).toEqual({
      status: 400,
      form: JSON.stringify({
        values: { name: '' },
        errors: { name: 'At least 1 character' },
        issues: [{ path: '/body/name', message: 'At least 1 character' }],
      }),
    })
  })

  test('a plain action is unchanged: no validation, its result as `form`, a 200', async () => {
    const handle = app(async ({ request }) => ({ got: (await request.formData()).get('x') }))
    expect(await send(handle, post('x=1'))).toEqual({ status: 200, form: '{"got":"1"}' })
  })

  test('a cross-site post is refused before the action validates anything', async () => {
    let ran = false
    const handle = app(
      implement(contract({ method: 'POST', path: '/signup', body: s.object({}) }), async () => {
        ran = true
        return null
      }),
    )
    const r = await handle(
      new Request('http://localhost/signup', {
        method: 'POST',
        headers: { origin: 'http://evil.test', 'content-type': FORM },
        body: 'a=1',
      }),
    )
    expect([r.status, ran]).toEqual([403, false])
  })
})

describe('without JavaScript', () => {
  test('the form comes back with what was typed and the errors next to their fields', async () => {
    const { code } = compile(
      `export default function Signup(props) {
        const form = props.form
        return (
          <form method="post">
            <input name="email" value={form?.values?.email ?? ''} />
            {form?.errors?.email && <p id="email-error">{form.errors.email}</p>}
            <input name="age" value={form?.values?.age ?? ''} />
            {form?.errors?.age && <p id="age-error">{form.errors.age}</p>}
            {form?.ok && <p role="status">Welcome</p>}
          </form>
        )
      }`,
      'signup.tsx',
      { mode: 'ssr', id: 'src/signup.tsx', domRuntime: '#dom', ssrRuntime: '#server/runtime' },
    )
    const file = `${import.meta.dir}/.compiled-forms.ts`
    await Bun.write(file, code)
    try {
      const view = ((await import(file)) as { default: PageModule['default'] }).default
      const signup = contract({
        method: 'POST',
        path: '/signup',
        body: s.object({ email: s.string().email(), age: s.integer().min(18) }),
      })
      const handle = app(
        implement(signup, async () => ({ ok: true })),
        view,
      )
      const bad = await handle(post('email=ada%3Cx%3E&age=12'))
      const html = await bad.text()
      expect(bad.status).toBe(400)
      expect(html).toContain('<input name="email" value="ada&lt;x&gt;">')
      expect(html).toContain('<p id="email-error">Invalid email</p>')
      expect(html).toContain('<input name="age" value="12">')
      expect(html).toContain('<p id="age-error">At least 18</p>')
      const ok = await handle(post('email=ada%40example.com&age=36'))
      const done = await ok.text()
      expect(ok.status).toBe(200)
      expect(done).toContain('<input name="email" value="">')
      expect(done).toContain('<p role="status">Welcome</p>')
    } finally {
      await Bun.file(file).delete()
    }
  })
})

/** What a select has selected, and the HTML of the option for it. The same cases on Rust: `crates/fyrqo/src/render.rs`. */
const OPTIONS: [string, string][] = [
  ['Bosnia & Herzegovina', 'Bosnia &amp; Herzegovina'],
  ["Côte d'Ivoire", 'Côte d&#39;Ivoire'],
  ['"5 < 6" > 4', '&quot;5 &lt; 6&quot; &gt; 4'],
  ['&amp; itself', '&amp;amp; itself'],
  ['New York', '\n  New\t York <!--[--><!--]-->'],
  ['Bold one', '<b title="a">Bold</b> one'],
]

test('a select finds an option without a `value` by its text, as a browser reads it', () => {
  for (const [value, label] of OPTIONS) {
    const select = (selected: string) =>
      ssrTag('select', { value: selected }, () => ssrTag('option', {}, () => label))
    expect(select(value)).toBe(`<select><option selected>${label}</option></select>`)
    expect(select(label)).toBe(`<select><option>${label}</option></select>`)
  }
})
