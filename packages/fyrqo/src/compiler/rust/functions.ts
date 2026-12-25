/** The Rust functions made of an app's own functions. */
import { EXIT } from './answers.ts'
import { type About, type EmitContext, Emitter, type Node, type Scope } from './emit.ts'
import type { given } from './members.ts'
import { boxedName } from './recursion.ts'

/** A function of the app. `runs`: what the runtime gives it, for one that it calls. */
export function plainFn(
  ctx: EmitContext,
  scope: Scope,
  fn: Node,
  rustName: string,
  waits: boolean,
  runs: ReturnType<typeof given>,
  boxed: boolean,
): string[] {
  const list: Node[] = fn.params
  // What the runtime gives is a parameter of the Rust function whether the app's takes it or not.
  const params = Array.from(
    { length: Math.max(list.length, runs ? 1 : 0) },
    (_, i) => `p${i}: fyrqo::Value`,
  )
  if (runs?.ctx) params.unshift('ctx: std::sync::Arc<fyrqo::Ctx>')
  const async = waits || runs?.ctx !== undefined
  const em = new Emitter(ctx, { async, ret: [{ kind: 'own' }], island: false })
  const inner = scope.child()
  if (runs?.ctx) inner.set('\0ctx', { kind: 'ctx', rust: 'ctx', app: runs.ctx === 'app' })
  const about: About = runs ? { shape: runs.shape, known: 'object' } : {}
  const binds = list.map((p, i) => em.bindPattern(p, `p${i}`, inner, i === 0 ? about : {}))
  const result = `fyrqo::Result<fyrqo::Value, ${EXIT}>`
  const body = fnBody(em, fn, inner, binds.join(''))
  return [
    `pub ${async ? 'async ' : ''}fn ${rustName}(${params.join(', ')}) -> ${result} { ${runs ? 'load()?; ' : ''}${body} }`,
    ...(!runs?.ctx && boxed ? [boxedFn(rustName, params, result)] : []),
  ]
}

/** `fn boxed_f_tree(…) -> BoxFuture<…>`: its future is `Send` or not, which Rust can't ask inside `f_tree`. */
export const boxedFn = (rustName: string, params: readonly string[], result: string): string => {
  const names = params.map((p) => p.slice(0, p.indexOf(':'))).join(', ')
  return `pub fn ${boxedName(rustName)}(${params.join(', ')}) -> fyrqo::BoxFuture<'static, ${result}> { Box::pin(${rustName}(${names})) }`
}

/** A function's body. `binds`: its parameters, whose defaults run after the check, as they may call it again. */
export function fnBody(em: Emitter, fn: Node, scope: Scope, binds = ''): string {
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody') {
    em.keep(fn.body)
    em.gives(fn.body)
    return em.guarded(`${binds} ${em.result(em.expr(fn.body, scope))}`)
  }
  return em.guarded(
    `${binds} ${em.block(fn.body.body, scope)}\n#[allow(unreachable_code)] Ok(fyrqo::Value::Undefined)`,
  )
}
