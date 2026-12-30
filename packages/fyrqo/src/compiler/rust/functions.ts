/** The Rust functions made of an app's own functions. */
import { asNodes, unwrapTs, walk } from '../ast.ts'
import { patternNames } from '../routes.ts'
import type { Contexts } from '../targets/checker.ts'
import type { Body, Fn, Step } from '../targets/form.ts'
import { made, named } from '../targets/made.ts'
import { EXIT } from './answers.ts'
import { type About, type EmitContext, Emitter, type Node, type Scope } from './emit.ts'
import { isAloneIn } from './lists-alone.ts'
import type { given } from './members.ts'
import { functionBody } from './print.ts'
import { boxedName } from './recursion.ts'
import { bindBehind } from './request.ts'

const NO_CONTEXT: Contexts = new Map()
const NO_ANSWERS: ReadonlySet<number> = new Set()

/** What the runtime gives a function that it calls. */
type Runs = ReturnType<typeof given>

/** A function of the app. `runs`: what the runtime gives it, for one that it calls. */
export function plainFn(
  ctx: EmitContext,
  scope: Scope,
  fn: Node,
  rustName: string,
  waits: boolean,
  runs: Runs,
  boxed: boolean,
): string[] {
  const {
    name,
    params: names,
    body,
    waits: async,
  } = functionOf(ctx, scope, fn, rustName, waits, runs)
  const params: Param[] = names.map((p) => ({ name: p, type: 'fyrqo::Value' }))
  if (runs?.ctx) params.unshift({ name: 'ctx', type: 'std::sync::Arc<fyrqo::Ctx>' })
  const result = `fyrqo::Result<fyrqo::Value, ${EXIT}>`
  return [
    `pub ${async ? 'async ' : ''}fn ${name}(${signature(params)}) -> ${result} { ${runs ? 'load()?; ' : ''}${functionBody(body)} }`,
    ...(!runs?.ctx && boxed ? [boxedFn(name, params, result)] : []),
  ]
}

/** What the code of `fn` gives another value. */
function assignedIn(fn: Node): ReadonlySet<string> {
  const names = new Set<string>()
  walk(fn, (node: Node) => {
    const to = node.type === 'AssignmentExpression' ? node.left : undefined
    const target = node.type === 'UpdateExpression' ? node.argument : to
    if (target) for (const name of patternNames(unwrapTs(target), [])) names.add(name)
    return true
  })
  return names
}

/** The place of `...xs` among the parameters of `fn`. */
export function restOf(fn: Node | undefined): number | undefined {
  const at = asNodes(fn?.params).findIndex(({ type }) => type === 'RestElement')
  return at < 0 ? undefined : at
}

/** The arguments of a call of `fn`. What its `...xs` takes is one list. `before`: how many parameters are no arguments. */
export function argumentsFor(e: Node, fn: Node | undefined, before = 0): Node[] {
  const [all, at]: [Node[], number | undefined] = [e.arguments, restOf(fn)]
  if (at === undefined) return all
  const rest = at - before
  const first = all.slice(0, rest)
  while (first.length < rest) first.push(named(e, 'undefined'))
  return [...first, made(e, { type: 'ArrayExpression', elements: all.slice(rest) })]
}

/**
 * What is known of each parameter of `fn`: one that its code gives another value is like a `let`. `rest`: its callers
 * give `...xs` as a list (`argumentsFor`).
 */
export function paramsOf(
  fn: Node,
  rest = false,
): readonly { param: Node; about: Pick<About, 'mutable'> }[] {
  const list: Node[] = fn.params.map((one: Node) =>
    rest && one.type === 'RestElement' ? one.argument : one,
  )
  const assigned = list.length ? assignedIn(fn) : new Set<string>()
  return list.map((param) => {
    const mutable = patternNames(param, []).some((name) => assigned.has(name))
    return { param, about: mutable ? { mutable } : {} }
  })
}

/** What a function of the app means. `taken`: the parameters that are answers whose headers it changes. */
export function functionOf(
  ctx: EmitContext,
  scope: Scope,
  fn: Node,
  name: string,
  waits: boolean,
  runs: Runs,
  island = false,
  context: Contexts = NO_CONTEXT,
  taken: ReadonlySet<number> = NO_ANSWERS,
): Fn {
  const all = paramsOf(fn, !runs && !ctx.typed)
  const list = all.filter((_, i) => !context.has(i))
  // What the runtime gives is a parameter of the Rust function whether the app's takes it or not.
  const params = Array.from({ length: Math.max(list.length, runs ? 1 : 0) }, (_, i) => `p${i}`)
  const async = waits || runs?.ctx !== undefined
  const em = new Emitter(ctx, { async, ret: [{ kind: 'own' }], island })
  const inner = scope.child()
  if (runs?.ctx) inner.set('\0ctx', { kind: 'ctx', variable: 'ctx', app: runs.ctx === 'app' })
  const about: About = runs ? { shape: runs.shape, known: 'object' } : {}
  if (context.size) inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const first = all.flatMap((p, i) => {
    const part = context.get(i)
    return part === undefined ? [] : (bindBehind(em, p.param, part, inner) ?? [])
  })
  const others = list.flatMap((p, i) =>
    em.bind(p.param, param(`p${i}`), inner, {
      ...(i === 0 ? about : {}),
      ...p.about,
      ...(taken.has(all.indexOf(p)) ? { mutable: true } : {}),
    }),
  )
  for (const i of taken) {
    const { name }: Node = fn.params[i]
    const b = inner.get(name)
    if (b?.kind === 'value' && isAloneIn(name, fn.body.body ?? [fn.body], fn))
      inner.set(name, { ...b, grows: true, answers: true })
  }
  const takes = [...first, ...others]
  return { name, params, body: bodyOf(em, fn, inner, takes), waits: async, at: fn.start }
}

/** The value of a parameter of the function, which is read once. */
export const param = (name: string) => ({ op: 'helper', name, last: true }) as const

/** A parameter of a Rust function. */
export interface Param {
  name: string
  type: string
}

const signature = (params: readonly Param[]): string =>
  params.map(({ name, type }) => `${name}: ${type}`).join(', ')

/** `fn boxed_f_tree(…) -> BoxFuture<…>`: its future is `Send` or not, which Rust can't ask inside `f_tree`. */
export const boxedFn = (rustName: string, params: readonly Param[], result: string): string => {
  const names = params.map(({ name }) => name).join(', ')
  return `pub fn ${boxedName(rustName)}(${signature(params)}) -> fyrqo::BoxFuture<'static, ${result}> { Box::pin(${rustName}(${names})) }`
}

/** A function's body. `takes`: its parameters. */
export function bodyOf(em: Emitter, fn: Node, scope: Scope, takes: readonly Step[]): Body {
  const body = em.placed(fn.body)
  if (body.type !== 'BlockStatement' && body.type !== 'FunctionBody') {
    em.keep(body)
    em.gives(body)
    const gives = em.given(body, scope)
    return { takes, does: { gives, ending: em.ending() }, calls: em.calls }
  }
  const steps = em.steps(body.body, scope)
  return { takes, does: { steps }, calls: em.calls }
}
