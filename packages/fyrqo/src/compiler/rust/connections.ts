/** The realtime connection (`conn`) that the handlers of `src/channels/*.ts` get, in portable code. */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { CONTEXT } from './rules/context.ts'

/** What this module needs of the emitter. */
export interface ConnectionEmitter {
  fail(node: Node, refusal: Refusal): never
  texts(call: Node, scope: Scope): string[]
}

/** `conn.id`, `conn.data`, `conn.locals`, `conn.url.pathname`. */
export function connMember(em: ConnectionEmitter, e: Node, scope: Scope): string | undefined {
  const obj = unwrapTs(e.object)
  if (e.computed) return undefined
  const prop = e.property.name as string
  if (obj.type === 'Identifier') {
    const b = scope.get(obj.name)
    if (b?.kind !== 'conn') return undefined
    if (prop === 'id' || prop === 'data' || prop === 'locals') return `${b.variable}.${prop}()`
    if (prop === 'url') return `${b.variable}.url_value()`
    em.fail(e, CONTEXT.connection(prop))
  }
  return undefined
}

/** `conn.emit/join/leave/broadcast/set/presence(…)`, `conn.url.searchParams.get(k)`. */
export function connCall(
  em: ConnectionEmitter,
  e: Node,
  callee: Node,
  scope: Scope,
): string | undefined {
  const method = callee.property.name as string
  const obj = unwrapTs(callee.object)
  const args = (): string[] => em.texts(e, scope)
  const u = 'fyrqo::Value::Undefined'
  if (obj.type === 'Identifier') {
    const b = scope.get(obj.name)
    if (b?.kind !== 'conn') return undefined
    const a = args()
    switch (method) {
      case 'emit':
      case 'broadcast':
        return `{ ${b.variable}.${method}(&${a[0] ?? u}, &${a[1] ?? 'fyrqo::Value::Null'}); fyrqo::Value::Undefined }`
      case 'join':
      case 'leave':
      case 'set':
        return `{ ${b.variable}.${method}(&${a[0] ?? u}); fyrqo::Value::Undefined }`
      case 'presence':
        return `${b.variable}.presence(&${a[0] ?? u})`
    }
    em.fail(callee, CONTEXT.connectionMethod(method))
  }
  // conn.url.searchParams.get(name)
  if (
    method === 'get' &&
    obj.type === 'MemberExpression' &&
    !obj.computed &&
    obj.property.name === 'searchParams'
  ) {
    const url = unwrapTs(obj.object)
    if (url.type === 'MemberExpression' && !url.computed && url.property.name === 'url') {
      const root = unwrapTs(url.object)
      const b = root.type === 'Identifier' ? scope.get(root.name) : undefined
      if (b?.kind === 'conn') return `${b.variable}.query(&${args()[0] ?? u})`
    }
  }
  return undefined
}
