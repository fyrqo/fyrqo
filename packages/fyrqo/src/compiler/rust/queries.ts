/**
 * `URLSearchParams` in the Rust build (`fyrqo::js::Pairs`): `ctx.url.searchParams`, also under a name of its own, and
 * those that a function makes. As a `Map` one belongs to its function, and what would hand it on is refused. That of an
 * address is only read: in JavaScript a change of it changes the address too.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import type { Step, Value } from '../targets/form.ts'
import { made } from '../targets/made.ts'
import { misuse } from './collections.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { typeNamed } from './instances.ts'
import { ADDRESS, isAddress, memberName, type Shape } from './members.ts'
import { ident } from './names.ts'
import { rust } from './print.ts'
import { QUERIES } from './rules/queries.ts'

/** The methods, with how many arguments they take, and their names in Rust. */
const READS: ReadonlyMap<string, readonly [takes: number, rust: string]> = new Map([
  ['get', [1, 'get']],
  ['getAll', [1, 'get_all']],
  ['has', [1, 'has']],
  ['toString', [0, 'text']],
])
const CHANGES: Readonly<Record<string, number>> = { set: 2, append: 2, delete: 1 }
const LISTS = /^(keys|values|entries)$/

type QueryEmitter = Pick<
  Emitter,
  'arity' | 'body' | 'checkIterable' | 'expr' | 'fail' | 'iterated' | 'shown' | 'texts' | 'unused'
>

/** The object of `url.searchParams`, where `url` is an address. */
function addressOf(e: Node, scope: Scope): Node | undefined {
  const isAsked = e.type === 'MemberExpression' && memberName(e) === 'searchParams'
  return isAsked && isAddress(e.object, scope) ? e.object : undefined
}

const isMade = (e: Node, scope: Scope): boolean =>
  e.type === 'NewExpression' &&
  nameOf(e.callee) === 'URLSearchParams' &&
  !scope.get('URLSearchParams')

/** Whether `node` is one, or a call that lists what is in it. */
export function isQuery(node: Node | undefined, scope: Scope): boolean {
  if (!node) return false
  const e = unwrapTs(node)
  const on = e.type === 'CallExpression' ? asNode(unwrapTs(e.callee).object) : e
  if (!on) return false
  const of = unwrapTs(on)
  const isOwn = of.type === 'Identifier' && scope.get(nameOf(of) ?? '')?.kind === 'query'
  return isOwn || isMade(of, scope) || addressOf(of, scope) !== undefined
}

/** The parameters of an address. That of the request is read where it is. */
function pairsAt(em: QueryEmitter, address: Node, scope: Scope): string {
  const e = unwrapTs(address)
  const of = e.type === 'MemberExpression' && !e.computed ? unwrapTs(e.object) : undefined
  const b =
    of?.type === 'Identifier' && nameOf(e.property) === 'url' ? scope.get(of.name) : undefined
  if (b?.kind === 'ctx') return `fyrqo::js::Pairs::from(&${b.variable}.url)`
  return `fyrqo::js::Pairs::of(&${em.expr(address, scope)})?`
}

/** What `node` is, when it is one: the variable that holds it, or the code that makes it. */
function queryAt(em: QueryEmitter, node: Node, scope: Scope) {
  const e = unwrapTs(node)
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  if (b?.kind === 'query') return { code: b.variable, fixed: b.fixed, own: false }
  const address = addressOf(e, scope)
  if (address) return { code: pairsAt(em, address, scope), fixed: true, own: true }
  if (!isMade(e, scope)) return undefined
  const [from]: Node[] = e.arguments
  if (!from) return { code: 'fyrqo::js::Pairs::default()', fixed: false, own: true }
  em.arity(e, 1, 'new URLSearchParams()')
  const of = unwrapTs(from)
  if (isQuery(of, scope) || (of.type === 'Identifier' && scope.get(of.name)?.kind === 'collection'))
    em.checkIterable(of, scope)
  return { code: `fyrqo::js::Pairs::made(&${em.expr(from, scope)})?`, fixed: false, own: true }
}

/** `const params = new URLSearchParams(…)`, `const params = ctx.url.searchParams`, `const { searchParams } = ctx.url`. */
export function queryDeclared(
  em: QueryEmitter,
  { id }: Node,
  init: Node,
  scope: Scope,
): { step: Step; rest?: Node } | undefined {
  const isAll = id.type === 'ObjectPattern' && isAddress(init, scope)
  const parts = isAll ? asNodes(id.properties) : []
  const part = parts.find(
    ({ computed, key }) => !computed && nameOf(asNode(key)) === 'searchParams',
  )
  const to = isAll ? asNode(part?.value) : id
  const from = part
    ? made(part, { type: 'MemberExpression', object: init, property: part.key, computed: false })
    : init
  const name = to && nameOf(to)
  if (!name || (isAll && !part)) return undefined
  const on = queryAt(em, from, scope)
  if (!on) return undefined
  const wrong = misuse(name, em.body ?? [])
  if (wrong) em.fail(wrong.at, wrong.why)
  const variable = ident(name)
  scope.set(name, { kind: 'query', variable, fixed: on.fixed })
  const step: Step = {
    op: 'rust',
    code: `let mut ${variable} = ${on.code}${on.own ? '' : '.clone()'};`,
  }
  const others = parts.filter((one) => one !== part)
  return others.length
    ? { step, rest: made(id, { ...id, type: id.type, properties: others }) }
    : { step }
}

/** Whether the pattern `{ searchParams }` takes it from an address, as what is known of the value or its type says. */
export const isAddressIn = (pattern: Node, shape: Shape | undefined): boolean =>
  shape === ADDRESS || typeNamed(pattern.typeAnnotation) === 'URL'

/** Lets a function whose parameter is a `URLSearchParams` take the pairs that are in one. */
export function giveQueries(
  em: Pick<Emitter, 'checkIterable'>,
  given: readonly Node[],
  params: readonly Node[],
  scope: Scope,
): void {
  for (const [i, one] of given.entries()) {
    const param = params[i]?.type === 'TSParameterProperty' ? params[i]?.parameter : params[i]
    const takes = param?.type === 'AssignmentPattern' ? param.left : param
    if (typeNamed(takes?.typeAnnotation) === 'URLSearchParams' && isQuery(one, scope))
      em.checkIterable(one, scope)
  }
}

/**
 * `(params: URLSearchParams) => …`: the function gets the pairs that are in one. Who called it would see a change of
 * them in JavaScript.
 */
export function queryBound(
  em: QueryEmitter,
  name: string,
  from: Value | string,
  scope: Scope,
): Step {
  const wrong = misuse(name, em.body ?? [])
  if (wrong) em.fail(wrong.at, wrong.why)
  const variable = ident(name)
  scope.set(name, { kind: 'query', variable, fixed: true })
  const code = typeof from === 'string' ? from : `fyrqo::js::Pairs::made(&${rust(from)})?`
  return { op: 'rust', code: `let ${variable} = ${code};` }
}

/** `params.get(name)` and the like, or `undefined` when it is called on something else. */
export function queryCall(em: QueryEmitter, e: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const name: string = callee.property.name
  // One value of an address is found without a list of all (`context.ts givenGet`).
  if (name === 'get' && unwrapTs(callee.object).type === 'MemberExpression') return undefined
  const on = queryAt(em, callee.object, scope)
  if (!on) return undefined
  if (LISTS.test(name)) {
    if (!em.iterated.has(e)) em.fail(callee.property, QUERIES.member(name))
    em.arity(e, 0, `.${name}()`)
    return `${on.code}.${name}()`
  }
  const read = READS.get(name)
  const changes = Object.hasOwn(CHANGES, name) ? CHANGES[name] : undefined
  const takes = read?.[0] ?? changes
  if (takes === undefined) return em.fail(callee.property, QUERIES.member(name))
  if (!read && on.fixed) em.fail(e, QUERIES.ofAddress(name))
  if (!read && (on.own || em.unused !== e)) em.fail(callee.property, QUERIES.member(name))
  em.arity(e, takes, `.${name}()`)
  const given = em.texts(e, scope)
  const args = Array.from({ length: takes }, (_, i) => given[i] ?? 'fyrqo::Value::Undefined')
  const call = `${on.code}.${read?.[1] ?? name}(${args.join(', ')})`
  return read ? call : `{ ${call}; fyrqo::Value::Undefined }`
}

/** `params.size`, or `undefined` when it is read of something else. */
export function queryMember(em: QueryEmitter, e: Node, scope: Scope): string | undefined {
  const all = queryValue(em, e, scope)
  if (all !== undefined) return all
  const on = !e.computed && nameOf(e.property) === 'size' ? queryAt(em, e.object, scope) : undefined
  return on && `${on.code}.size()`
}

/** One as a value: the pairs in it where something goes over them, and its text where a text is wanted. */
export function queryValue(em: QueryEmitter, e: Node, scope: Scope): string | undefined {
  if (e.type === 'CallExpression' || !isQuery(e, scope)) return undefined
  const [isOver, isShown] = [em.iterated.has(e), em.shown.has(e)]
  if (!isOver && !isShown) em.fail(e, QUERIES.leaves())
  const on = queryAt(em, e, scope)
  return on && `${on.code}.${isOver ? 'entries' : 'text'}()`
}

/** Notes that code takes the text of `node`: `/search?${params}`. */
export function showsQuery(em: Pick<Emitter, 'shown'>, node: AnyNode, scope: Scope): void {
  const e = unwrapTs(node)
  if (e.type !== 'CallExpression' && isQuery(e, scope)) em.shown.add(e)
}

/** `params.forEach((value, name) => …)` as `[...params].forEach(([name, value]) => …)`. */
export function queryLoop(em: QueryEmitter, e: Node, scope: Scope): Node {
  const callee = unwrapTs(e.callee)
  const on = callee.type === 'MemberExpression' ? unwrapTs(callee.object) : undefined
  if (!on || on.type === 'CallExpression' || !isQuery(on, scope)) return e
  const [callback, more]: Node[] = e.arguments
  const f = callback && unwrapTs(callback)
  if (!f || more || !/^(Arrow)?FunctionExpression$/.test(f.type) || f.params.length > 2)
    return em.fail(e, QUERIES.member('forEach'))
  const [value, name]: Node[] = f.params
  const pair = made(f, { type: 'ArrayPattern', elements: [name ?? null, value ?? null] })
  const spread = made(on, { type: 'SpreadElement', argument: on })
  const all = made(on, { type: 'ArrayExpression', elements: [spread] })
  const params = value ? [pair] : []
  return { ...e, callee: { ...callee, object: all }, arguments: [{ ...f, params }] }
}
