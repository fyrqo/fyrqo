import { type EmitContext, Emitter, type Node, type Scope } from './emit.ts'
import { PortableError } from './errors.ts'
import { CTX_OPAQUE, shapeOfName } from './members.ts'

/** An after hook may rename the response it receives. Keep that binding for implicit returns. */
function bindAfter(ctx: EmitContext, p: Node, inner: Scope): { given: string; binds: string } {
  let given = 'response'
  let binds = ''
  const pat = p.type === 'TSParameterProperty' ? p.parameter : p
  if (pat.type !== 'ObjectPattern')
    throw new PortableError(
      'Write an `after` hook as `({ ctx, response }) => …` to be portable.',
      ctx.file,
      ctx.source,
      pat.start,
    )
  const props: Node[] = pat.properties
  for (const prop of props) {
    const key = prop.key?.name
    const local = prop.value?.type === 'Identifier' ? prop.value.name : undefined
    if (key === 'ctx' && local) inner.set(local, { kind: 'ctx', rust: 'ctx' })
    else if (key === 'response' && local) {
      given = `res_${local}`
      inner.set(local, { kind: 'response', rust: given })
      binds += `let mut ${given} = response;`
    } else
      throw new PortableError(
        'An `after` hook receives `{ ctx, response }`.',
        ctx.file,
        ctx.source,
        prop.start,
      )
  }
  return { given, binds }
}

/** Loaders, actions and endpoints take `ctx`; `handle` takes `{ ctx, resolve }`; `after` hooks `{ ctx, response }`. */
export function handler(
  ctx: EmitContext,
  fn: Node,
  scope: Scope,
  kind: 'data' | 'response' | 'hook' | 'before' | 'after' | 'job',
): string {
  const em = new Emitter(ctx, {
    async: true,
    ret: [
      {
        kind: kind === 'data' || kind === 'job' ? 'fn' : kind === 'before' ? 'before' : 'endpoint',
      },
    ],
    island: false,
  })
  const inner = scope.child()
  inner.set('\0ctx', { kind: 'ctx', rust: 'ctx' })
  const p = fn.params[0] as Node | undefined
  let binds = ''
  /** In an `after` hook: the response it was given, which it returns when it returns nothing else. */
  let given = 'response'
  if (p && kind === 'after') {
    const after = bindAfter(ctx, p, inner)
    given = after.given
    binds = after.binds
  } else if (p) {
    const pat = p.type === 'TSParameterProperty' ? p.parameter : p
    if (kind === 'hook') {
      if (pat.type !== 'ObjectPattern')
        throw new PortableError(
          'Write `handle` as `async ({ ctx, resolve }) => …` to be portable.',
          ctx.file,
          ctx.source,
          pat.start,
        )
      for (const prop of pat.properties as Node[]) {
        const key = prop.key?.name
        const local = prop.value?.type === 'Identifier' ? prop.value.name : undefined
        if (key === 'ctx' && local) inner.set(local, { kind: 'ctx', rust: 'ctx' })
        else if (key === 'resolve' && local) inner.set(local, { kind: 'resolve' })
        else
          throw new PortableError(
            '`handle` receives `{ ctx, resolve }`.',
            ctx.file,
            ctx.source,
            prop.start,
          )
      }
    } else if (pat.type === 'Identifier') inner.set(pat.name, { kind: 'ctx', rust: 'ctx' })
    else {
      // Ctx.to_value holds data fields only. Opaque capabilities must be accessed directly.
      if (
        pat.type !== 'ObjectPattern' ||
        pat.properties.some((p: Node) => {
          const key = p.key?.name ?? p.key?.value
          return (
            p.computed ||
            typeof key !== 'string' ||
            CTX_OPAQUE.has(key) ||
            key === 'requestId' ||
            key === 'nonce'
          )
        })
      )
        throw new PortableError(
          'Destructure only context data fields. Use session, stores and request directly on ctx.',
          ctx.file,
          ctx.source,
          pat.start,
        )
      const shape = shapeOfName('\0ctx', inner)
      binds = em.bindPattern(pat, 'ctx.to_value()', inner, { shape, known: 'object' })
    }
  }
  // `route(spec, async (ctx, { params, query, body }) => …)`: the validated input (a method's `before` and a page
  // action made with `implement()` or `route()` get it too); a job's payload.
  const input = fn.params[1] as Node | undefined
  if (input && kind !== 'hook' && kind !== 'after') {
    const existing = new Set(inner.vars.keys())
    binds += em.bindPattern(
      input.type === 'TSParameterProperty' ? input.parameter : input,
      kind === 'job' ? 'payload' : 'ctx.input()',
      inner,
    )
    // A validated multipart input may hold files. The runtime verifies the value on file.text().
    if (kind !== 'job')
      for (const [name, binding] of inner.vars)
        if (!existing.has(name) && binding.kind === 'value') binding.field = true
  }
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody') {
    em.keep(fn.body)
    em.waits(fn.body)
    if (kind === 'data' || kind === 'job') return `${binds} Ok(${em.expr(fn.body, inner)})`
    const answers = em.answers(fn.body, inner)
    if (kind === 'before')
      return answers
        ? `${binds} Ok(fyrqo::app::Before::Answer(${em.response(fn.body, inner)}))`
        : `${binds} Ok(fyrqo::app::Before::Next(${em.expr(fn.body, inner)}))`
    // An `after` arrow without a block returns what its expression is only when that is an answer.
    if (kind === 'after' && !answers)
      return `${binds} let __v = ${em.expr(fn.body, inner)}; fyrqo::answers::decision(__v).await?; Ok(${given})`
    return `${binds} Ok(${em.response(fn.body, inner)})`
  }
  const tail =
    kind === 'data' || kind === 'job'
      ? 'Ok(fyrqo::Value::Undefined)'
      : kind === 'before'
        ? 'Ok(fyrqo::app::Before::Next(fyrqo::Value::Undefined))'
        : kind === 'after'
          ? `Ok(${given})`
          : 'Err(fyrqo::other("The handler returned no response"))'
  return `${binds} ${em.block(fn.body.body, inner)}\n#[allow(unreachable_code)] ${tail}`
}
