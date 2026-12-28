/** The endpoints of a route file on their way to Duoryn: `export const GET = (ctx) => …`, also inside `route()`. */

import { unwrapTs } from '../ast.ts'
import { type EmitContext, Emitter, type Node, type Scope } from '../rust/emit.ts'
import { bodyOf, param } from '../rust/functions.ts'
import type { Fn, Step } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Type } from '../targets/types.ts'
import { DUORYN } from './rules.ts'
import type { Item, Scan } from './scan.ts'

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** The parts of the input that `route()` checks. */
export type InputPart = 'params' | 'query' | 'body'

const isPart = (name: unknown): name is InputPart =>
  name === 'params' || name === 'query' || name === 'body'

/** A checked input that an endpoint takes, and where the file names it. */
export interface Input {
  readonly part: InputPart
  readonly at: number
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

type Refuse = (refusal: Refusal, at: number) => never

const isFunction = (node: Node | undefined): boolean =>
  /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node?.type ?? '')

/** The function of an endpoint: itself, or the second argument of `route()`. */
export function functionIn({ imports }: Scan, node: Node, refuse: Refuse): Node {
  const of: Node = unwrapTs(node)
  if (isFunction(of)) return of
  const taken = of.type === 'CallExpression' ? imports.get(of.callee.name) : undefined
  const inner: Node | undefined =
    taken?.source === 'fyrqo/openapi' && taken.imported === 'route'
      ? unwrapTs(of.arguments[1])
      : undefined
  return inner && isFunction(inner)
    ? inner
    : refuse(DUORYN.builtin('an endpoint that is no function here'), of.start)
}

/** Binds the context, the first parameter of an endpoint. */
function bindContext(pat: Node, scope: Scope, refuse: Refuse): void {
  if (pat.type === 'Identifier') {
    scope.set(pat.name, { kind: 'ctx', variable: 'ctx' })
    return
  }
  if (pat.type !== 'ObjectPattern') refuse(DUORYN.builtin('this form of the context'), pat.start)
  for (const { key, value } of pat.properties) {
    if (value?.type !== 'Identifier') refuse(DUORYN.builtin('this form of the context'), pat.start)
    scope.set(value.name, { kind: 'field', name: key.name })
  }
}

/** What an endpoint does, with what it takes of its checked input. */
export function endpointOf(
  ctx: EmitContext,
  scope: Scope,
  fn: Node,
  name: string,
  refuse: Refuse,
): { fn: Fn; inputs: Input[] } {
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'own' }], island: false })
  const inner = scope.child()
  // What a name of `({ params }) => …` stands for is read from this one.
  inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const [context, input, more] = fn.params
  if (context) bindContext(context, inner, refuse)
  if (more || (input && input.type !== 'ObjectPattern'))
    refuse(DUORYN.builtin('this form of the input'), (more ?? input).start)
  const inputs: Input[] = []
  const takes: Step[] = []
  for (const { key, value } of input?.properties ?? []) {
    if (!isPart(key?.name) || value?.type !== 'Identifier')
      return refuse(DUORYN.builtin('this form of the input'), input.start)
    takes.push(...em.bind(value, param(`p${inputs.length}`), inner, {}))
    inputs.push({ part: key.name, at: value.start })
  }
  const params = inputs.map((_, i) => `p${i}`)
  const body = bodyOf(em, fn, inner, takes)
  return { fn: { name, params, body, waits: false, at: fn.start }, inputs }
}

/** A function of the app's `.duo` files, for endpoints that call it. */
export interface DuoFunction {
  /** The name of the function that calls it with values of JavaScript's types. */
  readonly name: string
  readonly params: readonly Type[]
  readonly gives: Type
  /** It does something besides its result, such as a request, so nothing may call it twice. */
  readonly effects?: boolean
}
