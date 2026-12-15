/**
 * Typed forms (RFC 0019 §2, RFC 0021 §4): the types a page gets as `form` from an action that implements a contract
 * or is a `route()`, for each schema source, and what the build reads from such an action.
 */
import { describe, expect, test } from 'bun:test'
import type { StandardSchemaV1 } from '../../src/config/standard-schema.ts'
import { contract, implement } from '../../src/openapi/contract.ts'
import { contractMismatches, operationSchemas, schemaGaps } from '../../src/openapi/document.ts'
import type { FieldErrors, FormInvalid, FormValues } from '../../src/openapi/form.ts'
import { formState } from '../../src/openapi/form.ts'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { RouteDef } from '../../src/router/index.ts'
import type { ActionData } from '../../src/router/types.ts'
import { json, redirect } from '../../src/server/handler.ts'

/** Compile-time equality: `true` only when A and B are the same type. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const same = <A, B>(_: Equal<A, B>): void => {}

/** A Standard Schema as a library gives it (`types` carries its input and output types). */
function library<I, O = I>(json?: Record<string, unknown>): StandardSchemaV1<I, O> {
  const std = {
    version: 1 as const,
    vendor: 'lib',
    validate: (value: unknown) => ({ value: value as O }),
    ...(json ? { jsonSchema: { input: () => json, output: () => json } } : {}),
  }
  return { '~standard': std }
}

const Signup = s.object({ email: s.string().email(), age: s.integer().min(18) })
const signup = contract({ method: 'POST', path: '/signup', body: Signup })

/** The page's `form`, as `PageProps<'/signup'>` gives it, for a module with this action. */
type FormOf<A> = ActionData<{ action: A }>

describe('the types of `form`', () => {
  test('an action that implements a contract: typed values and field errors, or what it returned', () => {
    const action = implement(signup, async (_ctx, { body }) => {
      same<typeof body, { email: string; age: number }>(true)
      if (body.age > 99) return redirect('/check')
      return { welcome: body.email }
    })
    const form = {} as FormOf<typeof action>
    same<
      typeof form,
      | (FormInvalid<{ email: string; age: number }> & { readonly welcome?: undefined })
      | ({ welcome: string } & {
          readonly values?: undefined
          readonly errors?: undefined
          readonly issues?: undefined
        })
    >(true)
    // Both sides read without narrowing.
    const email: string | undefined = form.errors?.email
    const typed: string | undefined = form.values?.age
    const welcome: string | undefined = form.welcome
    // @ts-expect-error: no field is named `emial`.
    void form.errors?.emial
    // @ts-expect-error: `values` are text, as sent.
    const age: number | undefined = form.values?.age
    void [email, typed, welcome, age]
  })

  test('an action that only redirects: `form` is the invalid state alone', () => {
    const action = implement(signup, async () => redirect('/thanks'))
    same<FormOf<typeof action>, FormInvalid<{ email: string; age: number }>>(true)
    const errors = {} as FieldErrors<{ email: string; age: number }>
    same<keyof typeof errors, 'email' | 'age'>(true)
  })

  test('an action that returns nothing: `form` is the invalid state or undefined', () => {
    const action = implement(signup, async () => {})
    same<FormOf<typeof action>, FormInvalid<{ email: string; age: number }> | undefined>(true)
  })

  test('each schema source names the fields', () => {
    const Json = {
      type: 'object',
      properties: { title: { type: 'string' }, pages: { type: 'integer' } },
      required: ['title'],
    } as const
    const fromJson = implement(contract({ method: 'POST', path: '/b', body: Json }), async () =>
      redirect('/'),
    )
    same<keyof FormOf<typeof fromJson>['errors'], 'title' | 'pages'>(true)

    // A library's input type names the fields; its output is what the action gets.
    const Lib = library<{ code: string }, { code: number }>({ type: 'object' })
    const fromLib = implement(
      contract({ method: 'POST', path: '/c', body: Lib }),
      async (_c, i) => {
        same<typeof i.body, { code: number }>(true)
        return null
      },
    )
    same<FormOf<typeof fromLib>, FormInvalid<{ code: string }> | null>(true)

    // A schema with no types: any field name.
    const untyped: StandardSchemaV1 = library()
    const loose = implement(contract({ method: 'POST', path: '/d', body: untyped }), async () =>
      redirect('/'),
    )
    same<FormOf<typeof loose>['values'], FormValues<unknown>>(true)
    const anyName = (f: FormOf<typeof loose>): string | undefined => f.errors.whatever
    void anyName
  })

  test('route() as a page action types the field errors too', () => {
    const action = route({ body: s.object({ q: s.string() }) }, async () => redirect('/'))
    same<FormOf<typeof action>, FormInvalid<{ q: string }>>(true)
  })

  test('a plain action keeps its own result type', () => {
    const action = async () => ({ saved: true })
    same<FormOf<typeof action>, { saved: boolean }>(true)
  })

  test("an endpoint's response checks are unchanged, and an action can't answer with json()", () => {
    const getUser = contract({
      method: 'GET',
      path: '/u',
      responses: { 200: s.object({ id: s.string() }) },
    })
    implement(getUser, async () => json({ id: 'a' }))
    // @ts-expect-error: `id` must be a string.
    implement(getUser, async () => json({ id: 1 }))
    // @ts-expect-error: a JSON answer is an endpoint's; a page action returns data or redirects.
    implement(signup, async () => json({ ok: true }))
  })
})

describe('the form state', () => {
  test('the text fields as sent, and the first message of each field', () => {
    const raw = { email: 'x', age: '12', file: 3 }
    const state = formState(raw, [
      { path: '/body/email', message: 'Invalid email' },
      { path: '/body/email', message: 'Too short' },
      { path: '/body/address/city', message: 'Required' },
      { path: '/body/a~1b', message: 'Unknown property' },
      { path: '/body', message: 'Expected object' },
      { path: '/query/page', message: 'Expected integer' },
    ])
    expect(state.values).toEqual({ email: 'x', age: '12' })
    expect(state.errors).toEqual({
      email: 'Invalid email',
      address: 'Required',
      'a/b': 'Unknown property',
    })
    expect(state.issues).toHaveLength(6)
  })

  test('a field named __proto__ is an own value, not the prototype', () => {
    const raw = JSON.parse('{"__proto__":"x"}')
    const state = formState(raw, [{ path: '/body/__proto__', message: 'No' }])
    expect(Object.getPrototypeOf(state.values)).toBe(Object.prototype)
    expect(Object.entries(state.values)).toEqual([['__proto__', 'x']])
    expect(Object.entries(state.errors)).toEqual([['__proto__', 'No']])
  })
})

describe('the build', () => {
  const page = (pattern: string, action: unknown): RouteDef[] =>
    [{ pattern, page: { default: () => '', action } }] as unknown as RouteDef[]

  test('an action with a schema is an `ACTION` operation for the Rust runtime', () => {
    const action = implement(signup, async () => null)
    const ops = operationSchemas(page('/signup', action))
    expect(Object.keys(ops)).toEqual(['ACTION /signup'])
    expect(ops['ACTION /signup']?.body).toEqual(Signup.toJsonSchema())
    expect(ops['ACTION /signup']?.bodyOptional).toBe(false)
    // A plain action has nothing to validate.
    expect(operationSchemas(page('/signup', async () => null))).toEqual({})
  })

  test('a validation-only schema in an action is a gap: the Rust runtime cannot validate it', () => {
    const only = {
      '~standard': { version: 1, vendor: 'lib', validate: (v: unknown) => ({ value: v }) },
    }
    const action = implement(contract({ method: 'POST', path: '/x', body: only }), async () => null)
    expect(schemaGaps(page('/x', action))).toEqual(['ACTION /x body'])
    const withJson = implement(
      contract({ method: 'POST', path: '/x', body: library({ type: 'object' }) }),
      async () => null,
    )
    expect(schemaGaps(page('/x', withJson))).toEqual([])
  })

  test("an action's contract must be a POST to its page", () => {
    const action = implement(signup, async () => null)
    expect(contractMismatches(page('/signup', action))).toEqual([])
    expect(contractMismatches(page('/join', action))).toEqual([
      'ACTION /join: the contract says POST /signup',
    ])
    const put = implement(contract({ method: 'PUT', path: '/signup' }), async () => null)
    expect(contractMismatches(page('/signup', put))).toEqual([
      'ACTION /signup: the contract says PUT /signup',
    ])
  })
})
