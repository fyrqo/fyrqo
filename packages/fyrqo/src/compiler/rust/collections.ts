/**
 * `Map` and `Set`: `const seen = new Set(ids); if (seen.has(id)) …`. Unlike lists and objects they change in place, and in
 * JavaScript everybody who holds one sees that. In the Rust build one belongs to the function that makes it and to nobody
 * else (`fyrqo::js::Keyed`), so there is nobody who could. What would hand it on is refused. One of a module,
 * `const LABELS = new Map(…)`, is there for all of the app, which only reads it: code that changes it stays JavaScript.
 */
import { type AnyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import type { Step } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Binding, Emitter, Node, Scope } from './emit.ts'
import { browserOnly, CHANGING } from './later.ts'
import { ident } from './names.ts'
import { COLLECTIONS } from './rules/collections.ts'

export type Kind = 'Map' | 'Set'

/** The methods, with how many arguments they take. */
const READS: Readonly<Record<string, number>> = { get: 1, has: 1 }
const CHANGES: Readonly<Record<string, number>> = { set: 2, add: 1, delete: 1, clear: 0 }
const LISTS: ReadonlySet<string> = new Set(['keys', 'values', 'entries'])
/** Those that only one of the two has. */
const ONLY: Readonly<Record<string, Kind>> = { get: 'Map', set: 'Map', add: 'Set' }

type CollectionEmitter = Pick<
  Emitter,
  'alone' | 'arity' | 'body' | 'checkIterable' | 'expr' | 'fail' | 'iterated' | 'texts' | 'unused'
>

/** `new Map()` or `new Set()`, unless the app has a name of its own for it. */
export function madeBy(node: Node, own: { get(name: string): unknown }): Kind | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'NewExpression') return undefined
  const name = nameOf(e.callee)
  return (name === 'Map' || name === 'Set') && !own.get(name) ? name : undefined
}

/** The Rust that makes one. */
export function making(em: CollectionEmitter, e: Node, is: Kind, scope: Scope): string {
  const [from, ...more]: Node[] = unwrapTs(e).arguments
  if (!from) return 'fyrqo::js::Keyed::default()'
  if (more.length > 0 || from.type === 'SpreadElement') em.arity(unwrapTs(e), 1, `new ${is}()`)
  em.checkIterable(from, scope)
  return `fyrqo::js::Keyed::${is === 'Map' ? 'map' : 'set_of'}(&${em.expr(from, scope)})?`
}

/** `const name = new Map(…)`: the statement that makes it, or `undefined` when it is something else. */
export function declared(
  em: CollectionEmitter,
  declarator: Node,
  init: Node,
  scope: Scope,
): string | undefined {
  const { id } = declarator
  const is = madeBy(init, scope)
  if (!is || id.type !== 'Identifier') return undefined
  const wrong = misuse(id.name, em.body ?? [])
  if (wrong) em.fail(wrong.at, wrong.why)
  const variable = ident(id.name)
  const code = `let mut ${variable} = ${making(em, init, is, scope)};`
  scope.set(id.name, { kind: 'collection', is, variable, alone: em.alone.has(declarator) })
  return code
}

/** What `node` is, when it is one: the variable that holds it, or the code that makes it. */
function collectionAt(em: CollectionEmitter, node: Node, scope: Scope) {
  const e = unwrapTs(node)
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  if (b?.kind === 'collection') return { is: b.is, code: b.variable, own: false, shared: b.shared }
  const is = madeBy(e, scope)
  return is && { is, code: making(em, e, is, scope), own: true, shared: undefined }
}

/** The list of what is in it, as `method` gives it. */
function listed(is: Kind, code: string, method?: string): string {
  if (is === 'Map') return `${code}.${method ?? 'entries'}()`
  return `${code}.${method === 'entries' ? 'doubles' : 'keys'}()`
}

/** `map.get(key)` and the like, or `undefined` when it is called on something else. */
export function collectionCall(em: CollectionEmitter, e: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(e.callee)
  if (callee.type !== 'MemberExpression' || callee.computed) return undefined
  const on = collectionAt(em, callee.object, scope)
  if (!on) return undefined
  const name: string = callee.property.name
  if (LISTS.has(name) && em.iterated.has(e)) {
    em.arity(e, 0, `.${name}()`)
    return listed(on.is, on.code, name)
  }
  const table = Object.hasOwn(READS, name) ? READS : CHANGES
  const takes = Object.hasOwn(table, name) ? table[name] : undefined
  if (takes === undefined || (ONLY[name] ?? on.is) !== on.is || (on.own && table === CHANGES))
    return em.fail(callee.property, COLLECTIONS.member(on.is, name))
  if (on.shared && table === CHANGES) em.fail(e, COLLECTIONS.ofModule(on.shared, on.is))
  if ((name === 'set' || name === 'add') && em.unused !== e) em.fail(e, COLLECTIONS.itself(name))
  em.arity(e, takes, `.${name}()`)
  const given = em.texts(e, scope)
  const args = Array.from({ length: takes }, (_, i) => given[i] ?? 'fyrqo::Value::Undefined')
  const call = `${on.code}.${name}(${args.join(', ')})`
  return name === 'get' || name === 'has' || name === 'delete'
    ? call
    : `{ ${call}; fyrqo::Value::Undefined }`
}

/** `byKind.get(kind)!.push(row)`: `e`, where `got` is the list of the group. */
export function collectionGroup(
  em: CollectionEmitter,
  e: Node,
  got: Node,
  on: Binding & { kind: 'collection' },
  scope: Scope,
): Step | undefined {
  const [item, more]: Node[] = e.arguments
  if (!on.alone || !item || more || item.type === 'SpreadElement') return undefined
  em.arity(got, 1, '.get()')
  const [key] = em.texts(got, scope)
  const grows = `${on.variable}.grow(__key, __new, ${unwrapTs(e.callee).optional === true})?;`
  const code = `{ let __key = ${key}; let __new = ${em.expr(item, scope)}; ${grows} }`
  return { op: 'rust', code }
}

/** Whether `node` is one, or a call that lists what is in it. */
export function isCollection(node: Node | undefined, scope: Scope): boolean {
  const e = node && unwrapTs(node)
  const on = e?.type === 'CallExpression' ? asNode(unwrapTs(e.callee).object) : e
  return on?.type === 'Identifier' && scope.get(nameOf(on) ?? '')?.kind === 'collection'
}

/** `map.size`, or `undefined` when it is read of something else. */
export function collectionMember(em: CollectionEmitter, e: Node, scope: Scope): string | undefined {
  const on = collectionAt(em, e.object, scope)
  if (!on) return undefined
  const name = e.computed ? undefined : nameOf(e.property)
  if (name !== 'size') em.fail(e.property, COLLECTIONS.member(on.is, name ?? '[…]'))
  return `${on.code}.size()`
}

/** One as a value: the list of what is in it where something goes over it, and nothing elsewhere. */
export function collectionValue(em: CollectionEmitter, e: Node, scope: Scope): string | undefined {
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  if (b?.kind === 'collection' && !em.iterated.has(e)) em.fail(e, COLLECTIONS.leaves(e.name, b.is))
  if (!em.iterated.has(e)) return undefined
  const on = collectionAt(em, e, scope)
  return on && listed(on.is, on.code)
}

/** Where code uses the variable `name` in a way that the Rust build can't have, and what is wrong with it. */
export function misuse(
  name: string,
  statements: readonly AnyNode[],
): { at: AnyNode; why: Refusal } | undefined {
  /** The name of the method that `node` calls on it. */
  const called = (node: AnyNode): string | undefined => {
    const callee = node.type === 'CallExpression' ? asNode(node.callee) : undefined
    const f = callee && unwrapTs(callee)
    const of = f?.type === 'MemberExpression' && !f.computed ? asNode(f.object) : undefined
    return of && nameOf(unwrapTs(of)) === name ? nameOf(f?.property) : undefined
  }
  const visit = (
    node: AnyNode,
    inside: { loop?: boolean; page?: boolean; later?: boolean },
  ): { at: AnyNode; why: Refusal } | undefined => {
    if (inside.later && node.type === 'Identifier' && node.name === name)
      return { at: node, why: COLLECTIONS.later(name) }
    const method = called(node)
    if (method !== undefined && CHANGING.has(method)) {
      if (inside.loop) return { at: node, why: COLLECTIONS.whileRead(name) }
      if (inside.page) return { at: node, why: COLLECTIONS.inPage(name) }
    }
    const callee = node.type === 'CallExpression' ? asNode(node.callee) : undefined
    const later = callee && (nameOf(callee) ?? nameOf(callee.property)) === 'defer'
    const right = node.type === 'ForOfStatement' ? asNode(node.right) : undefined
    const over = right && unwrapTs(right)
    const loops = over && (nameOf(over) === name || called(over) !== undefined)
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') continue
      const within = {
        ...inside,
        ...(later && key === 'arguments' ? { later } : {}),
        ...(loops && key === 'body' ? { loop: true } : {}),
        ...(node.type.startsWith('JSX') ? { page: true } : {}),
      }
      for (const one of [child].flat()) {
        if (!isNode(one) || browserOnly(one, node)) continue
        if (inside.later && scopeNames(one).includes(name)) continue
        const wrong = visit(one, within)
        if (wrong) return wrong
      }
    }
    return undefined
  }
  for (const statement of statements) {
    const wrong = visit(statement, {})
    if (wrong) return wrong
  }
  return undefined
}
