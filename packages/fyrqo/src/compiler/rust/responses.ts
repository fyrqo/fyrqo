/** What an endpoint or a hook answers with, in portable code: `json()`, `problem()`, `new Response()` and the like. */

import { unwrapTs } from '../ast.ts'
import type { Failure } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { ANSWERS } from './answers.ts'
import { ctxName } from './context.ts'
import type { Node, Scope } from './emit.ts'
import { failure, redirectTo } from './print.ts'
import { CONTEXT } from './rules/context.ts'

/** What this module needs of the emitter. */
export interface ResponseEmitter {
  fail(node: Node, refusal: Refusal): never
  expr(node: Node, scope: Scope): string
  texts(call: Node, scope: Scope): string[]
  failureOf(e: Node, scope: Scope): Failure | undefined
  returnAnswer(result: string): string
}

const U = 'fyrqo::Value::Undefined'

/** Whether `node` is a response `response()` compiles (`json()`, `problem()`, `new Response()`, one bound). */
export function isResponse(node: Node, scope: Scope): boolean {
  const e = unwrapTs(node)
  if (e.type === 'AwaitExpression') return isResponse(e.argument, scope)
  if (e.type === 'ConditionalExpression')
    return isResponse(e.consequent, scope) && isResponse(e.alternate, scope)
  const callee =
    e.type === 'CallExpression' || e.type === 'NewExpression' ? unwrapTs(e.callee) : undefined
  if (callee && e.type === 'CallExpression' && isStandardJson(callee, scope)) return true
  if (callee?.type !== 'Identifier')
    return e.type === 'Identifier' && scope.get(e.name)?.kind === 'response'
  if (e.type === 'NewExpression') return callee.name === 'Response'
  const b = scope.get(callee.name)
  return (
    b?.kind === 'builtin' &&
    ['json', 'problem', 'openapi.file', 'openapi.paginate', 'openapi.stream'].includes(b.name)
  )
}

/** Whether `callee` is `Response.json`. */
function isStandardJson(callee: Node, scope: Scope): boolean {
  if (callee.type !== 'MemberExpression' || callee.computed || callee.optional) return false
  const of = unwrapTs(callee.object)
  return (
    callee.property.name === 'json' &&
    of.type === 'Identifier' &&
    of.name === 'Response' &&
    !scope.get('Response')
  )
}

/** Whether `response()` compiles `node`: a response, `redirect()`, `error()`, `notFound()`, a hook's `resolve(ctx)`. */
export function answers(node: Node, scope: Scope): boolean {
  if (isResponse(node, scope)) return true
  const e = unwrapTs(node)
  if (e.type === 'ConditionalExpression')
    return answers(e.consequent, scope) && answers(e.alternate, scope)
  const call = e.type === 'AwaitExpression' ? unwrapTs(e.argument) : e
  if (call.type !== 'CallExpression' || unwrapTs(call.callee).type !== 'Identifier') return false
  const b = scope.get(unwrapTs(call.callee).name)
  return b?.kind === 'resolve' || (b?.kind === 'builtin' && ANSWERS.has(b.name))
}

/** An endpoint's return value: `json(data, init?)`, `new Response(body, init?)`, `redirect(url)`. */
export function responseOf(em: ResponseEmitter, node: Node, scope: Scope): string {
  const e = unwrapTs(node)
  if (e.type === 'AwaitExpression') return responseOf(em, e.argument, scope)
  if (e.type === 'ConditionalExpression')
    return `if ${em.expr(e.test, scope)}.truthy() { ${responseOf(em, e.consequent, scope)} } else { ${responseOf(em, e.alternate, scope)} }`
  if (e.type === 'CallExpression' && unwrapTs(e.callee).type === 'Identifier') {
    const b = scope.get(unwrapTs(e.callee).name)
    if (b?.kind === 'resolve') return `__next.resolve(${ctxName(em, scope, e)}.clone()).await`
    if (b?.kind === 'builtin' && b.name === 'openapi.file') {
      const source = e.arguments[0]
      if (!source || !isResponse(source, scope)) return em.fail(e, CONTEXT.fileAnswer())
      const options = e.arguments[1] ? em.expr(e.arguments[1], scope) : U
      return `fyrqo::download::file(&${ctxName(em, scope, e)},${responseOf(em, source, scope)},&${options})`
    }
    if (b?.kind === 'builtin' && b.name === 'openapi.paginate')
      return `fyrqo::response::paginate(&${ctxName(em, scope, e)},&${em.texts(e, scope)[0] ?? U})?`
    if (b?.kind === 'builtin' && b.name === 'openapi.stream')
      return `fyrqo::response::stream(&${em.texts(e, scope)[0] ?? U})?`
    if (b?.kind === 'builtin' && b.name === 'json') {
      const [data, init] = em.texts(e, scope)
      return `fyrqo::bridge::json_response(&${data}, &${init ?? 'fyrqo::Value::Undefined'})?`
    }
    if (b?.kind === 'builtin' && b.name === 'problem') {
      const [status, details] = em.texts(e, scope)
      return `fyrqo::schema::problem_value(&${status ?? 'fyrqo::Value::Number(500.0)'}, &${details ?? 'fyrqo::Value::Undefined'})`
    }
    const error = em.failureOf(e, scope)
    if (error?.is === 'redirect') return `fyrqo::response::try_redirect(${redirectTo(error)})?`
    // `error()` and `notFound()`: the error page, or problem JSON, as when thrown.
    if (error) return `{ ${em.returnAnswer(`Err(${failure(error)})`)} }`
  }
  if (e.type === 'CallExpression' && isStandardJson(unwrapTs(e.callee), scope)) {
    const [data, init] = em.texts(e, scope)
    if (!data) return em.fail(e, CONTEXT.jsonValue())
    return `fyrqo::bridge::standard_json(&${data}, &${init ?? 'fyrqo::Value::Undefined'})?`
  }
  if (
    e.type === 'NewExpression' &&
    unwrapTs(e.callee).type === 'Identifier' &&
    unwrapTs(e.callee).name === 'Response'
  ) {
    const [body, init] = em.texts(e, scope)
    return `fyrqo::bridge::response(&${body ?? 'fyrqo::Value::Null'}, &${init ?? 'fyrqo::Value::Undefined'})?`
  }
  if (e.type === 'Identifier' && scope.get(e.name)?.kind === 'response')
    return (scope.get(e.name) as { variable: string }).variable
  return em.fail(e, CONTEXT.answer())
}
