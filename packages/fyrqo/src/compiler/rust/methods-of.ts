/**
 * Calls of the functions of an object at the top of a file, and of the methods of an app's own classes, which only a target
 * with types knows (`targets/classes.ts`).
 */
import { unwrapTs } from '../ast.ts'
import type { Call, Value } from '../targets/form.ts'
import { LANGUAGE } from '../targets/rules/language.ts'
import type { Binding, EmitContext, Node, Scope } from './emit.ts'
import { handOn, instanceAt } from './instances.ts'

/** A function of the app. */
export type OwnFn = Extract<Binding, { kind: 'fn' }>

/** A method, a static one, or a getter. Its function takes the instance first, but for a static one. */
export interface MethodOf {
  /** Without the instance. */
  readonly fn: OwnFn
  readonly is: 'method' | 'static' | 'getter'
}

interface Walk {
  readonly ctx: EmitContext
  link(obj: Node, optional: unknown, scope: Scope, at: Node): { readonly value: Value }
  ownCall(e: Node, fn: OwnFn, scope: Scope): Call
  value(e: Node, scope: Scope): Value
  args(e: Node, scope: Scope): Value[]
}

function methodAt(em: Walk, callee: Node, scope: Scope): MethodOf | undefined {
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  if (em.ctx.typed) return em.ctx.method?.(callee.property.start)
  const name = String(callee.property.name)
  const on = unwrapTs(callee.object)
  const of = on.type === 'Identifier' ? scope.get(on.name) : undefined
  const method = (of?.kind === 'class' ? of.of : instanceAt(on, scope))?.method(name)
  if (!method || (method.is === 'static') !== (of?.kind === 'class')) return undefined
  handOn(on)
  return method
}

/** The call `e` of a method of the object that `callee` names. */
function calledOn(em: Walk, e: Node, callee: Node, fn: OwnFn, scope: Scope): Value {
  const { value } = em.link(callee.object, callee.optional, scope, e)
  const call = em.ownCall(e, fn, scope)
  return { ...call, args: [value, ...call.args] }
}

/** The object that `users.byId.find` begins with, and the names behind it. */
export function pathOf(node: Node): { of: Node; names: string[] } {
  const names: string[] = []
  let of = node
  for (; of.type === 'MemberExpression' && !of.computed; of = unwrapTs(of.object))
    names.unshift(String(of.property.name))
  return { of, names }
}

/** The function that `users.find` is, of an object at the top of a file. */
export function memberFn(callee: Node, scope: Scope): OwnFn | undefined {
  const { of, names } = pathOf(callee)
  const b = of.type === 'Identifier' && names.length ? scope.get(of.name) : undefined
  return b && (b.kind === 'value' || b.kind === 'stays') ? b.member?.(names) : undefined
}

/** `repo.find(id)`, where `find` is a function in a field of an object of the app: no method of a list. */
export function fieldCallOf(em: Walk, e: Node, scope: Scope): Value | undefined {
  const callee = unwrapTs(e.callee)
  const isField = callee.type === 'MemberExpression' && !callee.computed && !callee.optional
  if (!isField || !em.ctx.field?.(callee.property.start)) return undefined
  const why = LANGUAGE.calledHere(String(callee.property.name))
  return { op: 'apply', fn: em.value(callee, scope), args: em.args(e, scope), why, at: e.start }
}

/** `cart.total(rate)` as a call of the function of its class. */
export function methodCallOf(em: Walk, e: Node, scope: Scope): Value | undefined {
  const callee = unwrapTs(e.callee)
  const own = memberFn(callee, scope)
  if (own) return em.ownCall(e, own, scope)
  const method = methodAt(em, callee, scope)
  if (!method || method.is === 'getter') return undefined
  if (method.is === 'method') return calledOn(em, e, callee, method.fn, scope)
  return callee.optional ? undefined : em.ownCall(e, method.fn, scope)
}

/** `cart.count`, where that is a getter. */
export function getterOf(em: Walk, e: Node, scope: Scope): Value | undefined {
  const method = methodAt(em, e, scope)
  return method?.is === 'getter'
    ? calledOn(em, { ...e, arguments: [] }, e, method.fn, scope)
    : undefined
}
