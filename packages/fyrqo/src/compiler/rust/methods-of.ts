/** Calls of the methods of an app's own classes, which only a target with types knows (`duoryn/classes.ts`). */
import { unwrapTs } from '../ast.ts'
import type { Call, Value } from '../targets/form.ts'
import type { Binding, EmitContext, Node, Scope } from './emit.ts'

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
}

const methodAt = (em: Walk, callee: Node): MethodOf | undefined =>
  callee.type === 'MemberExpression' && !callee.computed
    ? em.ctx.method?.(callee.property.start)
    : undefined

/** The call `e` of a method of the object that `callee` names. */
function calledOn(em: Walk, e: Node, callee: Node, fn: OwnFn, scope: Scope): Value {
  const { value } = em.link(callee.object, callee.optional, scope, e)
  const call = em.ownCall(e, fn, scope)
  return { ...call, args: [value, ...call.args] }
}

/** `cart.total(rate)` as a call of the function of its class. */
export function methodCallOf(em: Walk, e: Node, scope: Scope): Value | undefined {
  const callee = unwrapTs(e.callee)
  const method = methodAt(em, callee)
  if (!method || method.is === 'getter') return undefined
  if (method.is === 'method') return calledOn(em, e, callee, method.fn, scope)
  return callee.optional ? undefined : em.ownCall(e, method.fn, scope)
}

/** `cart.count`, where that is a getter. */
export function getterOf(em: Walk, e: Node, scope: Scope): Value | undefined {
  const method = methodAt(em, e)
  return method?.is === 'getter'
    ? calledOn(em, { ...e, arguments: [] }, e, method.fn, scope)
    : undefined
}
