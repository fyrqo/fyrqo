/** Functions that are values, for a target with types: a property that draws something, a function in a function. */
import { unwrapTs } from '../ast.ts'
import { patternNames } from '../routes.ts'
import { PortableError } from '../targets/errors.ts'
import { held, type Step, type Value } from '../targets/form.ts'
import { operatorIn } from '../targets/operators.ts'
import { LANGUAGE } from '../targets/rules/language.ts'
import { VALUES } from '../targets/rules/values.ts'
import type { Binding, Emitter, Node, Scope } from './emit.ts'
import { functionOf, restOf } from './functions.ts'
import { browserOnly, changedAt, changesLater } from './later.ts'
import { memberFn } from './methods-of.ts'
import { variable } from './names.ts'
import { namesIn } from './nodes.ts'

type FunctionValue = Extract<Value, { op: 'function' }>

/** A function in another one that runs on the server as well. */
export interface Ran {
  readonly node: Node
  readonly value: FunctionValue
  /** The variables of the functions around it that it reads. */
  readonly reads: readonly string[]
  /** The statements of the function around it. */
  readonly body: readonly Node[]
}

/**
 * The first variable that `made` has a copy of from when it was made, and that gets another value after that or in one of
 * the functions `ran`: JavaScript reads it as it is when the function runs. Functions for the browser don't count.
 */
export function changedCopy({ node, reads, body }: Ran, ran: readonly Ran[]): string | undefined {
  const nodes = new Set(ran.map((one) => one.node))
  const skips: typeof browserOnly = (of, parent) => !nodes.has(of) && browserOnly(of, parent)
  return reads.find((read) => changesLater(read, node, body, skips, changedAt))
}

/** A function as a value. */
export function functionValue(em: Emitter, node: Node, scope: Scope): FunctionValue {
  const reads = [...namesIn(node)].filter((name) => scope.get(name)?.kind === 'value')
  const value: FunctionValue = { op: 'function', fn: undefined, at: node.start }
  const { ran = [] } = em.ctx
  const before = ran.length
  ran.push({ node, value, reads, body: em.body ?? [] })
  em.calls = true
  try {
    if (node.async === true || node.generator === true) em.fail(node, LANGUAGE.functionValue())
    if (restOf(node) !== undefined) em.fail(node, LANGUAGE.restParameter())
    value.fn = functionOf(em.ctx, scope, node, 'made', false, undefined, em.fn.island)
  } catch (error) {
    if (!(error instanceof PortableError)) throw error
    // None of those in it runs either.
    ran.length = before + 1
    value.error = error
  }
  return value
}

/** The call of the function `b` of the app with values. */
function called(
  em: Emitter,
  b: Extract<Binding, { kind: 'fn' }>,
  args: readonly Value[],
  at: number,
): Value {
  em.ctx.uses.add(b.path)
  em.calls = true
  return { op: 'call', to: b.path, args, waits: false, at }
}

/** Why `run` has no form. */
export function failureIn(run: () => unknown): PortableError | undefined {
  try {
    run()
  } catch (error) {
    if (error instanceof PortableError) return error
    throw error
  }
  return undefined
}

/** `users.find` in `ids.map(users.find)`. */
export function memberValue(em: Emitter, e: Node, scope: Scope): Value | undefined {
  const fn = memberFn(e, scope)
  return fn && !fn.hasThis ? namedFunction(em, e.property, fn) : undefined
}

/** `twice` in `apply(twice)`: a function of the app as a value. */
export function namedFunction(em: Emitter, e: Node, b: Extract<Binding, { kind: 'fn' }>): Value {
  const { start: at, name } = e
  if (b.context?.size || b.takes?.size) return em.fail(e, LANGUAGE.functionValue())
  if (b.async) {
    // Code for the browser may be all that calls it.
    const error = failureIn(() => em.fail(e, LANGUAGE.functionValue()))
    return { op: 'function', fn: undefined, error, at }
  }
  const params = Array.from({ length: b.params }, () => em.uid('__p'))
  const gives = called(em, b, params.map(held), at)
  const body = { takes: [], does: { gives, ending: { from: 'function' } as const }, calls: true }
  return { op: 'function', fn: { name: String(name), params, body, waits: false, at }, at }
}

/**
 * What a method of a list gets from its callback `node` when that is not written in place: `rows.map(line)`. `given`: what
 * the method gives a callback.
 */
export function namedCallback(
  em: Emitter,
  node: Node,
  { method, given, scope }: { method: string; given: readonly Value[]; scope: Scope },
): Value | undefined {
  // `Promise.all(ids.map(load))` waits for what each call gives.
  const isWaited = node.type === 'AwaitExpression'
  const e: Node = unwrapTs(isWaited ? node.argument : node)
  const at = e.start
  const b = e.type === 'Identifier' ? scope.get(e.name) : memberFn(e, scope)
  const make = !b && operatorIn(['String', 'Number', 'Boolean'], e.name)
  if (make) return { op: 'builtin', name: make, args: given.slice(0, 1), known: undefined, at }
  if (b?.kind === 'fn')
    return b.hasThis || b.takes?.size || (b.async && !isWaited) || b.params > given.length
      ? undefined
      : called(em, b, given.slice(0, b.params), at)
  if (!b && e.type !== 'MemberExpression') return undefined
  const why = VALUES.callbackForm(method)
  return { op: 'apply', fn: em.value(e, scope), args: given, loose: true, why, at }
}

/** Where the functions in a body are made: each after the variables and the functions that it reads. */
export class Body {
  /** The statement that is written now. */
  private now = -1
  private readonly steps: Step[][] = []
  /** The functions that are made after each statement, or before the first one. */
  private readonly made: Step[][] = [[]]
  /** After which statement each name is there. */
  private readonly names = new Map<string, number>()

  constructor(stmts: readonly Node[]) {
    for (const [i, s] of stmts.entries())
      if (s.type === 'VariableDeclaration')
        for (const d of s.declarations)
          for (const name of patternNames(d.id, [])) this.names.set(name, i)
  }

  /** Writes the next statement. */
  add(write: () => readonly Step[]): void {
    this.now++
    this.made.push([])
    this.steps.push([...write()])
  }

  /** All steps, in order. */
  all(): Step[] {
    return [
      ...(this.made[0] ?? []),
      ...this.steps.flatMap((s, i) => [...s, ...(this.made[i + 1] ?? [])]),
    ]
  }

  /** Whether `name` of this body is there by now. */
  has(name: string): boolean {
    return (this.names.get(name) ?? -1) < this.now
  }

  /** Puts the function `name`, which stands in the statement `own` and reads `reads`, where all of these are there. */
  put(name: string, own: number, reads: Iterable<string>, step: Step): void {
    const places = [...reads].map((read) => this.names.get(read) ?? -1)
    const at = Math.max(own < this.now ? own : -1, ...places)
    this.made[at + 1]?.push(step)
    this.names.set(name, at)
  }

  /** The number of the statement that is written now. */
  get at(): number {
    return this.now
  }
}

/** The function `node` with the name `name` in another one. Code for the browser may be all that calls it. */
export function localFunction(
  em: Emitter,
  { node, id, name, own }: { node: Node; id: Node; name: string; own: number },
  body: Body,
  scope: Scope,
): (from: Node) => Value {
  const place = variable(name)
  const reads = namesIn(node)
  let state: 'closed' | 'open' | 'made' = 'closed'
  return (from) => {
    const isInside = from.start >= node.start && from.start < node.end
    if (state === 'closed') {
      state = 'open'
      try {
        const early = [...reads].some((read) => read !== id.name && !body.has(read))
        if (early) em.fail(from, LANGUAGE.functionEarly(id.name))
        const value = functionValue(em, node, scope)
        value.named = true
        value.rests = node.rests === true
        body.put(id.name, own, reads, { op: 'let', place, changes: false, value, at: id.start })
      } finally {
        state = 'closed'
      }
      state = 'made'
    } else if (state === 'open' && !isInside) em.fail(from, LANGUAGE.functionEarly(id.name))
    return { op: 'name', place, changes: false, at: from.start }
  }
}
