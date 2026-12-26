/**
 * Posted forms in portable code: `await ctx.request.formData()` gives an object of fields on the Rust runtime, whose
 * fields are read by name with `form.get(name)` and by nothing else.
 */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import { VALUES } from '../targets/rules/values.ts'
import type { Node, Receiver, Scope } from './emit.ts'
import { borrow, receiver, rustStr } from './print.ts'

/** What this module needs of the emitter. */
export interface FormEmitter {
  uid(prefix: string): string
  fail(node: Node, refusal: Refusal): never
  texts(call: Node, scope: Scope): string[]
  arity(call: Node, max: number, name: string): void
  link(obj: Node, optional: unknown, scope: Scope, at: Node): Receiver
  calleeOf(callee: Node): string
}

const U = 'fyrqo::Value::Undefined'

/** `form.get(name)`: of a posted form, whose fields portable code reads by name. */
export function formGet(em: FormEmitter, e: Node, callee: Node, scope: Scope): string {
  // What is wrong with the value itself is said first.
  const on = em.link(callee.object, callee.optional, scope, callee)
  if (!isForm(callee.object, scope)) em.fail(callee.property, VALUES.get())
  em.arity(e, 1, '.get()')
  const name = `&${em.texts(e, scope)[0] ?? U}`
  const form = borrow(receiver(on.value))
  if (on.known) return `fyrqo::js::get_or_null(${form}, ${name})`
  const f = em.uid('__f')
  return `{ let ${f} = ${form}; ${f}.there(${rustStr(em.calleeOf(callee))})?; fyrqo::js::get_or_null(${f}, ${name}) }`
}

/** Stops the build where a form is read as an object: Rust would give its fields, and JavaScript gives nothing. */
export function notAsObject(em: FormEmitter, node: Node | undefined, scope: Scope): void {
  if (node && isForm(node, scope)) em.fail(node, VALUES.formFields())
}

export function isForm(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  const member = e.type === 'MemberExpression' && !e.computed ? unwrapTs(e.object) : e
  const b = member.type === 'Identifier' ? scope.get(member.name) : undefined
  if (b?.kind === 'value' && (member === e ? b.form : b.forms?.has(e.property.name))) return true
  return formRead(e, scope) !== undefined
}

/** A field of a posted form: `form.get(name)`, or a variable that holds one. */
export function formField(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    return b?.kind === 'value' && b.field === true
  }
  if (e.type === 'MemberExpression') return formField(e.object, scope)
  if (e.type !== 'CallExpression') return false
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'get')
    return false
  const form = unwrapTs(callee.object)
  const b = form.type === 'Identifier' ? scope.get(form.name) : undefined
  return b?.kind === 'value' && b.form === true
}

/** `await ctx.request.formData()`: the Rust name of its `ctx`. */
export function formRead(node: Node, scope: Scope): string | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'AwaitExpression') return undefined
  const call = unwrapTs(e.argument)
  if (call.type !== 'CallExpression') return undefined
  const callee = unwrapTs(call.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  if (callee.property.name !== 'formData') return undefined
  const req = unwrapTs(callee.object)
  if (req.type !== 'MemberExpression' || req.computed || req.property.name !== 'request')
    return undefined
  const root = unwrapTs(req.object)
  const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
  return b?.kind === 'ctx' ? b.variable : undefined
}
