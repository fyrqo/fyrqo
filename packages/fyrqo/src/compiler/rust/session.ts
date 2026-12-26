/**
 * The calls about whose a session is (RFC 0045) in portable code: `await ctx.session.regenerate({ owner, others })`,
 * `ctx.session.destroy({ everywhere })` and `await endSessions(ctx, owner)`. The runtime side is
 * `crates/fyrqo/src/session/owner.rs` (`packages/fyrqo/src/server/session-owner.ts` on the TS runtime).
 */

import { unwrapTs } from '../ast.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Node, Scope } from './emit.ts'
import { CONTEXT } from './rules/context.ts'

/** What this module needs of the emitter. */
export interface SessionEmitter {
  expr(node: Node, scope: Scope): string
  fail(node: Node, refusal: Refusal): never
}

/** The Rust name of the handler's context when `node` is it. */
function contextOf(node: Node | undefined, scope: Scope): string | undefined {
  const root = node && unwrapTs(node)
  const b = root?.type === 'Identifier' ? scope.get(root.name) : undefined
  return b?.kind === 'ctx' ? b.variable : undefined
}

/** `await <call>` when it is one of these: its Rust. */
export function sessionWait(em: SessionEmitter, call: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(call.callee)
  const args: Node[] = call.arguments
  const [first, second] = args
  if (callee.type === 'Identifier') {
    const b = scope.get(callee.name)
    if (b?.kind !== 'builtin' || b.name !== 'endSessions') return undefined
    const ctx = contextOf(first, scope)
    if (!ctx || !second || second.type === 'SpreadElement' || args.length > 2)
      return em.fail(call, CONTEXT.endSessions())
    return `${ctx}.end_sessions_of(&${em.expr(second, scope)}).await?`
  }
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const holder = unwrapTs(callee.object)
  if (callee.property.name !== 'regenerate' || !first || first.type === 'SpreadElement')
    return undefined
  if (holder.type !== 'MemberExpression' || holder.computed || holder.property.name !== 'session')
    return undefined
  const ctx = contextOf(holder.object, scope)
  return ctx && `${ctx}.session_regenerate_with(&${em.expr(first, scope)}).await?`
}
