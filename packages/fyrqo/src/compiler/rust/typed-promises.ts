/** What a function hands on without `await`: whoever called it waits, so it is the value there. */

import { unwrapTs } from '../ast.ts'
import type { Node, Scope } from './emit.ts'
import { isFetchCall, isPromiseAll, isResponse } from './fetch.ts'
import { behindContext } from './request.ts'
import { type EnvBound, isBoundCall } from './typed-bound.ts'

interface PromiseEmitter {
  readonly ctx: { readonly bound?: EnvBound | undefined }
}

/** Whether `call` gives the promise of something outside of the app. */
function isPromise(em: PromiseEmitter, call: Node, scope: Scope): boolean {
  if (isFetchCall(call, scope) || isPromiseAll(call, scope) || isBoundCall(em, call, scope))
    return true
  const callee = unwrapTs(call.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return false
  const isBody = callee.property.name === 'json' || callee.property.name === 'text'
  return (
    isBody &&
    (behindContext(callee.object, scope) === 'request' || isResponse(callee.object, scope))
  )
}

/** `node`, which a function gives, with an `await` before each such call. */
export function waitedFor(em: PromiseEmitter, node: Node, scope: Scope): Node {
  const e = unwrapTs(node)
  if (e.type === 'ConditionalExpression') {
    const [consequent, alternate] = [e.consequent, e.alternate].map((n) => waitedFor(em, n, scope))
    const isSame = consequent === e.consequent && alternate === e.alternate
    return isSame ? node : { ...e, consequent, alternate }
  }
  if (e.type === 'LogicalExpression') {
    const right = waitedFor(em, e.right, scope)
    return right === e.right ? node : { ...e, right }
  }
  if (e.type !== 'CallExpression' || !isPromise(em, e, scope)) return node
  // Nothing else has its place at the end of the call, so the checker says there what the promise is of.
  return { type: 'AwaitExpression', argument: e, start: e.end - 1, end: e.end }
}
