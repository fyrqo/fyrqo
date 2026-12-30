/** The endpoints of a route file on their way to Duoryn: `export const GET = (ctx) => …`, also inside `route()`. */

import { unwrapTs } from '../ast.ts'
import { type EmitContext, Emitter, type Node, type Scope } from '../rust/emit.ts'
import { bodyOf, param } from '../rust/functions.ts'
import type { Fn, Step, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { maybe, type RecordType, type Type } from '../targets/types.ts'
import { DUORYN } from './rules.ts'
import type { Item, Scan } from './scan.ts'
import { given, SEARCH, searchOf } from './search.ts'

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** The parts of the input that `route()` checks, what the `search` of a page makes of the query, and what its action gave. */
export type InputPart = 'params' | 'query' | 'body' | 'search' | 'form' | 'sent'

const isPart = (name: unknown): name is Exclude<InputPart, 'search' | 'form' | 'sent'> =>
  name === 'params' || name === 'query' || name === 'body'

/** A field that a function takes out of its checked input by its name. */
export interface InputField {
  readonly name: string
  readonly at: number
  /** It has a value of its own for a missing one, so the type at its name does not say that it can be missing. */
  readonly filled: boolean
}

/** A checked input that an endpoint takes, and where the file names it. */
export interface Input {
  readonly part: InputPart
  readonly at: number
  /** Only these fields of it are named, each at its place. */
  readonly fields?: readonly InputField[]
}

/** The endpoints that a file exports, by their method. */
export function endpointsOf({ exports, functions, constants }: Scan): Map<string, Item> {
  const found = new Map<string, Item>()
  for (const method of METHODS) {
    const name = exports.get(method)
    const item = name && (functions.get(name) ?? constants.get(name))
    if (item) found.set(method, item)
  }
  return found
}

/** The function that a page exports for the forms that are sent to it. */
export function actionOf({ exports, functions, constants }: Scan): Item | undefined {
  const name = exports.get('action')
  return name === undefined ? undefined : (functions.get(name) ?? constants.get(name))
}

/** What a function may not do with its checked input: only its parts have a form. */
const INPUT_WHOLE = 'the checked input as a whole'

type Refuse = (refusal: Refusal, at: number) => never

export const isFunction = (node: Node | undefined): boolean =>
  /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node?.type ?? '')

/** What takes the function of an endpoint as its second argument. */
const AROUND: ReadonlySet<unknown> = new Set(['route', 'implement'])

/** The function of an endpoint: itself, or the second argument of `route()` or `implement()`. */
export function functionIn({ imports }: Scan, node: Node, refuse: Refuse): Node {
  const of: Node = unwrapTs(node)
  if (isFunction(of)) return of
  const taken = of.type === 'CallExpression' ? imports.get(of.callee.name) : undefined
  const inner: Node | undefined =
    taken?.source === 'fyrqo/openapi' && AROUND.has(taken.imported)
      ? unwrapTs(of.arguments[1])
      : undefined
  return inner && isFunction(inner)
    ? inner
    : refuse(DUORYN.builtin('an endpoint that is no function here'), of.start)
}

/** The list `name` in the first argument of the `route()` that `node` calls, if it is sure to be the one that counts. */
export function listIn(node: Node, name: string): Node | undefined {
  const call: Node = unwrapTs(node)
  const spec: Node | undefined =
    call.type === 'CallExpression' && call.arguments[0] ? unwrapTs(call.arguments[0]) : undefined
  if (spec?.type !== 'ObjectExpression') return undefined
  const properties: Node[] = spec.properties
  let list: Node | undefined
  // What is spread behind it can have another one.
  for (const of of properties)
    if (of.type === 'SpreadElement') list = undefined
    else if (!of.computed && of.key?.name === name) list = of.value
  return list
}

/** What an endpoint does, with what it takes of its checked input. */
export function endpointOf(
  ctx: EmitContext,
  scope: Scope,
  fn: Node,
  { name, search }: { name: string; search: boolean },
  refuse: Refuse,
): { fn: Fn; inputs: Input[] } {
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'own' }], island: false })
  const inner = scope.child()
  // What a name of `({ params }) => …` stands for is read from this one.
  inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const [context, input, more] = fn.params
  if (more) refuse(DUORYN.builtin('a third parameter of an endpoint'), more.start)
  const { inputs, takes } = inputsIn(em, input, inner, refuse)
  const asked = search ? searchOf([fn], refuse) : undefined
  const place = `p${inputs.length}`
  if (asked) inputs.push(asked)
  const params = inputs.map((_, i) => `p${i}`)
  const values: Readonly<Record<string, Value>> = asked ? { [SEARCH]: param(place) } : {}
  const own = { ...fn, params: context ? [context] : [] }
  const { takes: before, fn: named } = given(em, own, inner, values, refuse)
  const body = bodyOf(em, named, inner, [...before, ...takes])
  return { fn: { name, params, body, waits: false, at: fn.start }, inputs }
}

/** What a function takes of the checked input: `{ params, body }`, each as the parameter `p0`, `p1`, … */
export function inputsIn(
  em: Emitter,
  input: Node | undefined,
  scope: Scope,
  refuse: Refuse,
): { inputs: Input[]; takes: Step[] } {
  const inputs: Input[] = []
  const takes: Step[] = []
  if (input && input.type !== 'ObjectPattern') refuse(DUORYN.builtin(INPUT_WHOLE), input.start)
  for (const { key, value } of input?.properties ?? []) {
    if (!isPart(key?.name) || value?.type !== 'Identifier')
      return refuse(DUORYN.builtin(INPUT_WHOLE), input?.start ?? 0)
    takes.push(...em.bind(value, param(`p${inputs.length}`), scope, {}))
    inputs.push({ part: key.name, at: value.start })
  }
  return { inputs, takes }
}

/** A function of the app's `.duo` files, for endpoints that call it. */
export interface DuoFunction {
  /** The name of the function that calls it with values of JavaScript's types. */
  readonly name: string
  readonly params: readonly Type[]
  readonly gives: Type
  /** It does something besides its result, such as a request, so nothing may call it twice. */
  readonly effects?: boolean
  /** The function itself, with what it needs. */
  readonly code?: (records: RecordNames) => readonly string[]
}

/** How the program writes the types of values. */
export interface RecordNames {
  /** What it calls a type. */
  readonly named: (type: Type) => string
  /** What a record that it makes has beside its fields. */
  readonly more: (type: RecordType) => readonly string[]
}

/** The type of a checked input: of all of it, or of the fields that are named. */
export function inputType({ at, fields }: Input, typeAt: (at: number) => Type): Type {
  if (!fields) return typeAt(at)
  const read = fields.map((of) => {
    const type = typeAt(of.at)
    return [of.name, of.filled ? maybe(type, 'undefined') : type] as const
  })
  return { is: 'record', name: undefined, fields: new Map(read) }
}
