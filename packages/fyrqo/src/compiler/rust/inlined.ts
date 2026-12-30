/**
 * Functions in another function that are written where they are called: `function next() { return (seed = step(seed)) }`.
 * Neither target has a form for a function that changes a variable around it, and the Rust build has none for a function
 * in another one at all. What its code does at the place of the call is the same: its parameters are variables there.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf, patternNames, scopeNames } from '../routes.ts'
import { held, type Step, type Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { LANGUAGE } from '../targets/rules/language.ts'
import { isAlone, partsOf } from './assigned.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { argumentsFor, paramsOf, restOf } from './functions.ts'
import { isChanging } from './lists-alone.ts'
import { giveQueries } from './queries.ts'

/** How often functions may be written once more in one function: each one may call others twice. */
const MOST = 64

/** A function in another one, and the names that there are where it stands. */
export interface Inner {
  readonly node: Node
  readonly scope: Scope
  /** The statements of the block that it is in. */
  readonly block: readonly AnyNode[]
}

/** The variable that an assignment, or a call of `push()` and the like, changes something in. */
function changedIn(at: AnyNode): string | undefined {
  const callee = at.type === 'CallExpression' ? unwrapTs(asNode(at.callee) ?? at) : undefined
  const isCall = callee?.type === 'MemberExpression' && isChanging(nameOf(callee.property))
  const isSet = /^(Assignment|Update)Expression$/.test(at.type) || at.operator === 'delete'
  const target = isCall ? callee : isSet ? asNode(at.left ?? at.argument) : undefined
  let on = target && unwrapTs(target)
  while (on?.type === 'MemberExpression') on = unwrapTs(asNode(on.object) ?? at)
  return on?.type === 'Identifier' ? nameOf(on) : undefined
}

/** Whether a variable has a list or an object that changes where it is: see `lists-alone.ts`. */
type Inside = (name: string) => boolean

/**
 * The names that `node` has from around it, each with whether its code gives it another value, or changes what is in one
 * that `inside` tells of.
 */
function namesAround(node: Node, inside: Inside): Map<string, boolean> {
  const names = new Map<string, boolean>()
  const visit = (at: AnyNode, bound: ReadonlySet<string>): void => {
    const name = at.type === 'Identifier' ? nameOf(at) : undefined
    if (name !== undefined && !bound.has(name)) names.set(name, names.get(name) ?? false)
    const own = scopeNames(at)
    const inner = own.length > 0 ? new Set([...bound, ...own]) : bound
    for (const part of partsOf(at)) visit(part, inner)
    const target = /^(Assignment|Update)Expression$/.test(at.type) && asNode(at.left ?? at.argument)
    if (target)
      for (const one of patternNames(unwrapTs(target), []))
        if (!inner.has(one)) names.set(one, true)
    const changed = changedIn(at)
    if (changed !== undefined && !inner.has(changed) && inside(changed)) names.set(changed, true)
  }
  visit(node, new Set(node.type === 'FunctionDeclaration' ? [nameOf(node.id) ?? ''] : []))
  return names
}

/** The variables around the function `node` that its code gives another value. */
const changesAround = (node: Node, inside: Inside): string[] =>
  [...namesAround(node, inside)].flatMap(([name, changes]) => (changes ? [name] : []))

/** Whether `node` can be no function of its own: it changes what is around it, or reads what changes there. */
export function isInPlace(node: Node, scope: Scope): boolean {
  const inside = changesInside(scope)
  return [...namesAround(node, inside)].some(([name, changes]) => changes || inside(name))
}

/** The variables of `scope` that change where they are. */
const changesInside =
  (scope: Scope): Inside =>
  (name) => {
    const b = scope.get(name)
    return b?.kind === 'value' && b.grows === true
  }

export class Inlines {
  /** The functions that are written now: one that calls itself has no end. */
  private readonly open = new Set<Node>()
  private written = 0
  constructor(private readonly em: Emitter) {}

  /** The value of the call `e` when it calls a function in this one that is written in place. */
  call(e: Node, scope: Scope): Value | undefined {
    const callee = asNode(e.callee)
    const name = callee?.type === 'Identifier' ? nameOf(callee) : undefined
    const b = name === undefined ? undefined : scope.get(name)
    if (name === undefined || b?.kind !== 'closure' || !b.inner) return undefined
    const { node, scope: around, block } = b.inner
    if (b.use && !isInPlace(node, around)) return undefined
    const no = (refusal: Refusal): never => this.em.fail(e, refusal)
    if (node.async || node.generator || this.open.has(node) || ++this.written > MOST)
      no(LANGUAGE.calledHere(name))
    const names = [...namesAround(node, () => false).keys()]
    // A name that means something else where it is called, or that is not there yet.
    if (names.some((one) => around.get(one) !== scope.get(one))) no(LANGUAGE.calledHere(name))
    const later = block.filter(
      ({ type, start }) => type === 'VariableDeclaration' && start > e.start,
    )
    const early = later.flatMap((s) =>
      asNodes(s.declarations).flatMap((d) => patternNames(d.id, [])),
    )
    if (early.some((one) => names.includes(one))) no(LANGUAGE.functionEarly(name))
    if (!changesAround(node, changesInside(around)).every((one) => isAlone(this.em, e, one)))
      no(LANGUAGE.assignmentValue())
    const params = paramsOf(node, true)
    if (restOf(node) === undefined) this.em.arity(e, params.length, `${name}()`)
    const all = argumentsFor(e, node)
    giveQueries(this.em, all, node.params, scope)
    const given = this.em.args({ ...e, arguments: all }, scope)
    const keeps = given.map((value, i): Step & { op: 'keep' } => {
      const { param } = params[i] ?? {}
      const says = param?.type === 'Identifier' ? param.start : undefined
      return { op: 'keep', name: this.em.uid('__a'), value, says }
    })
    const inner = around.child()
    this.open.add(node)
    try {
      const takes = params.flatMap(({ param, about }, i) => {
        const kept = keeps[i]
        return this.em.bind(param, kept ? held(kept.name) : { op: 'undefined' }, inner, about)
      })
      const value = this.says(this.em.fnBodyValue(node, inner), e.callee.start)
      return { ...value, steps: [...keeps, ...takes, ...value.steps] }
    } finally {
      this.open.delete(node)
    }
  }

  private says(value: Value, says: number): Value & { op: 'body' } {
    if (value.op === 'body') return { ...value, says }
    const label = this.em.uid('__in')
    const steps = [{ op: 'return', value, ending: { from: 'body', label } }] as const
    return { op: 'body', label, steps, says }
  }
}
