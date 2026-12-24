// Type tests of typed forms (RFC 0019, RFC 0020): a page action that implements a contract, and the `form` it gives
// the page, from `fyrqo/openapi`. Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import {
  type Contract,
  type ContractAction,
  contract,
  type FieldErrors,
  type FormInvalid,
  type FormSubmitted,
  type FormValues,
  type InferInput,
  type InferSource,
  type Issue,
  implement,
  type RouteHandler,
  type RouteInput,
  s,
} from 'fyrqo/openapi'
import { type HttpError, json, redirect } from 'fyrqo/server'

const signupBody = s.object({
  email: s.string(),
  age: s.integer(),
  plan: s.enum(['free', 'pro']).default('free'),
})
type Signup = InferInput<typeof signupBody>

// What was sent and the first error, by the schema's fields, as text.
expectTypeOf<FormValues<Signup>>().toEqualTypeOf<{
  readonly email?: string
  readonly age?: string
  readonly plan?: string
}>()
expectTypeOf<FieldErrors<Signup>>().toEqualTypeOf<FormValues<Signup>>()
declare const errors: FieldErrors<Signup>
expectTypeOf(errors.email).toEqualTypeOf<string | undefined>()
// @ts-expect-error a misspelled field is not one of the form's
errors.emial
declare const values: FormValues<Signup>
// A number field comes back as the text that was sent.
expectTypeOf(values.age).toEqualTypeOf<string | undefined>()
// @ts-expect-error a misspelled field is not one of the form's
values.agee
// A list, such as a group of checkboxes, comes back as one. A field for one or many is either.
const several = s.object({
  tags: s.array(s.string()).optional(),
  ids: s.union([s.integer(), s.array(s.integer())]),
})
expectTypeOf<FormValues<InferInput<typeof several>>>().toEqualTypeOf<{
  readonly tags?: readonly string[]
  readonly ids?: string | readonly string[]
}>()
// Without a schema, any field name.
expectTypeOf<FormValues<unknown>>().toEqualTypeOf<{ readonly [x: string]: string | undefined }>()

// The invalid state: the values to put back, the errors by field, and every issue.
expectTypeOf<FormInvalid<Signup>>().toEqualTypeOf<{
  readonly values: FormValues<Signup>
  readonly errors: FieldErrors<Signup>
  readonly issues: readonly Issue[]
}>()
expectTypeOf<FormInvalid<Signup>['issues'][number]>().toEqualTypeOf<{
  path: string
  message: string
}>()

// What the action returned: its own fields, and the invalid state's read as undefined (no narrowing needed).
expectTypeOf<FormSubmitted<{ taken: boolean }>>().toEqualTypeOf<
  { taken: boolean } & {
    readonly values?: undefined
    readonly errors?: undefined
    readonly issues?: undefined
  }
>()
expectTypeOf<FormSubmitted<void>>().toBeUndefined()
expectTypeOf<FormSubmitted<string>>().toBeString()

// InferInput: what a form may send (a field with a default may be left out); what the schema parses to sets it.
expectTypeOf<Signup>().toEqualTypeOf<{ email: string; age: number; plan?: 'free' | 'pro' }>()
expectTypeOf<(typeof signupBody)['~output']>().toEqualTypeOf<{
  email: string
  age: number
  plan: 'free' | 'pro'
}>()
expectTypeOf<RouteInput<typeof signupBody, undefined, undefined>['params']>().toEqualTypeOf<
  (typeof signupBody)['~output']
>()
// A Standard Schema's input and output types are its own: the form's fields are the input.
interface Coerced {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: 'test'
    readonly validate: (v: unknown) => { value: { n: number } }
    readonly types?: { readonly input: { n: string }; readonly output: { n: number } }
  }
}
expectTypeOf<InferInput<Coerced>>().toEqualTypeOf<{ n: string }>()
expectTypeOf<InferSource<Coerced>>().toEqualTypeOf<{ n: number }>()
expectTypeOf<InferInput<undefined>>().toBeUnknown()

// implement's page-action overload: a contract POSTed to the page, a handler that returns data (not json()).
const signup = contract({ method: 'POST', path: '/signup', body: signupBody })
const action = implement(signup, async (_ctx, { body }) => {
  if (body.email === '') return { taken: true }
  throw redirect('/welcome')
})
type SignupContract = Contract<'POST', '/signup', undefined, undefined, typeof signupBody>
expectTypeOf(action).toEqualTypeOf<
  ContractAction<typeof signup, typeof signupBody, { taken: boolean }>
>()
expectTypeOf(action).toExtend<RouteHandler>()
expectTypeOf<ContractAction<SignupContract, typeof signupBody, { taken: boolean }>>()
  .toHaveProperty('contract')
  .toEqualTypeOf<SignupContract>()
expectTypeOf<ContractAction<SignupContract, typeof signupBody, void>>().toExtend<RouteHandler>()
expectTypeOf(action.contract).toExtend<SignupContract>()
// The page's `form`: the invalid state (with the returned fields as undefined), or what the action returned.
type Form = NonNullable<(typeof action)['~form']>
expectTypeOf<Extract<Form, { invalid: unknown }>['invalid']['errors']>().toEqualTypeOf<
  FieldErrors<Signup>
>()
expectTypeOf<Extract<Form, { invalid: unknown }>['invalid']['taken']>().toEqualTypeOf<undefined>()
expectTypeOf<Extract<Form, { value: unknown }>['value']>().toEqualTypeOf<
  FormSubmitted<{ taken: boolean }> | Response
>()
expectTypeOf<
  ContractAction<SignupContract, typeof signupBody, { taken: boolean } | Response | HttpError>
>().toEqualTypeOf<ContractAction<SignupContract, typeof signupBody, { taken: boolean }>>()
// @ts-expect-error a json() answer is an endpoint's: as a page action it would replace the page
implement(signup, async () => json({ ok: true }))
