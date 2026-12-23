/**
 * Typed forms (RFC 0019 §2, RFC 0021 §4): a page `action` made with `implement(contract, …)` or `route(spec, …)`
 * validates the post with the body's schema, of any source. Invalid input renders the page again with a 400 and
 * `form` set to the values and the field errors, typed from the schema, without JavaScript. The Rust runtime builds
 * the same `form` (`fyrqo::schema::form_state`).
 */
import { isRecord } from '#config/guards'
import type { Issue } from './validate.ts'

/** A form's field names, from its schema's input type; any name when the schema has no type. */
type FieldName<T> = unknown extends T ? string : keyof NonNullable<T> & string

/** What a field sent, as text: a list for a field that takes one, such as a group of checkboxes. */
type Sent<V> = 0 extends 1 & V
  ? string
  : [Extract<V, readonly unknown[]>] extends [never]
    ? string
    : [Exclude<V, readonly unknown[]>] extends [never]
      ? readonly string[]
      : string | readonly string[]

/** The text a form sent, by field: what goes back in its inputs. */
export type FormValues<T> = {
  readonly [K in FieldName<T>]?: K extends keyof NonNullable<T>
    ? Sent<NonNullable<NonNullable<T>[K]>>
    : string
}

/** The first message of each invalid field: `form.errors.email`. */
export type FieldErrors<T> = { readonly [K in FieldName<T>]?: string }

/** `form` after a post whose input was invalid: the page renders again, with a 400. */
export interface FormInvalid<T> {
  /** What was sent, as text, to fill the form in again. */
  readonly values: FormValues<T>
  /** The first message of each invalid field. */
  readonly errors: FieldErrors<T>
  /** Every issue, as in a 400 problem's `errors`: also the params', the query's and the body's own. */
  readonly issues: readonly Issue[]
}

/**
 * `form` after a post the action took: what it returned. `values`, `errors` and `issues` read as `undefined` on
 * it, so `form?.errors?.email` needs no narrowing; an action that returns nothing gives `undefined`.
 */
export type FormSubmitted<T> = T extends object
  ? T & { readonly [K in Exclude<keyof FormInvalid<unknown>, keyof T>]?: undefined }
  : T extends void
    ? undefined
    : T

/** What a page action that validates its post gives the page: the form's state, or what the action returned. */
export type FormOutcome<F, V> = { readonly invalid: F } | { readonly value: V }

type KeysOf<T> = T extends object ? keyof T : never

/**
 * The `form` of an action whose fields are `F` and whose data is `D`: the invalid state, on which the data's keys
 * read as `undefined` (so `form?.welcome` needs no narrowing either), or the data.
 */
export type ActionForm<F, D> = FormOutcome<
  [Exclude<KeysOf<D>, keyof FormInvalid<unknown>>] extends [never]
    ? FormInvalid<F>
    : FormInvalid<F> & {
        readonly [K in Exclude<KeysOf<D>, keyof FormInvalid<unknown>>]?: undefined
      },
  FormSubmitted<D> | Response
>

/** `true` when an action's result may be a `json()` response: an endpoint's answer, not data for the page. */
export type AnswersJson<T> = true extends (
  T extends unknown
    ? '~data' extends keyof T
      ? true
      : false
    : never
)
  ? true
  : false

const isText = (v: unknown): v is string | string[] =>
  typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))

/** A key set as an own property, also `__proto__` (assignment would set the prototype). */
function define<T>(into: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(into, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * The field an issue under `/body/` is about: the longest name sent that its path starts with (Fyrqo's validator
 * writes names as they are, `/body/a/b` for a field `a/b`), else its first segment as a JSON Pointer (a library's
 * issue, or a field that was not sent).
 */
function fieldOf(rest: string, sent: string[]): string {
  let field: string | undefined
  for (const k of sent)
    if ((rest === k || rest.startsWith(`${k}/`)) && k.length > (field?.length ?? -1)) field = k
  return field ?? (rest.split('/')[0] ?? '').replaceAll('~1', '/').replaceAll('~0', '~')
}

/**
 * The state of a form whose input was invalid: the body's text fields as sent (`raw`, before coercion; a list for
 * one that holds a list), and the first message of each field from the issues whose path is under `/body`.
 */
export function formState(
  raw: unknown,
  issues: Issue[],
): Omit<FormInvalid<unknown>, 'values'> & { values: Record<string, string | string[]> } {
  const values: Record<string, string | string[]> = {}
  const sent = isRecord(raw) ? Object.keys(raw) : []
  if (isRecord(raw)) for (const [k, v] of Object.entries(raw)) if (isText(v)) define(values, k, v)
  const errors: Record<string, string> = {}
  for (const issue of issues) {
    if (!issue.path.startsWith('/body/')) continue
    const key = fieldOf(issue.path.slice(6), sent)
    if (!Object.hasOwn(errors, key)) define(errors, key, issue.message)
  }
  return { values, errors, issues }
}
