/**
 * Stores in portable code (RFC 0016): what the Rust build makes of `useStore(def)` and of a store's members, where
 * they are used and inside the store's own computeds and actions. The store module itself is compiled by
 * `./store-module.ts`. The runtime side is `fyrqo::store`.
 *
 * Portable: a store's signals (`.value`, `.peek()`, writes), computeds, getters, plain values and synchronous
 * actions, and `$id`, `$snapshot()`, `$patch()` and `$reset()`. Anything else of a store stops the build with its
 * name, never compiled to something else.
 */
import { unwrapTs } from '../ast.ts'
import type { Binding, FnState, Node, Scope } from './emit.ts'

/** One name a store returns (or keeps to itself), as the Rust build compiles it. */
export type StoreMember =
  /** A signal: its slot in the instance. */
  | { kind: 'signal'; slot: number }
  /** A computed (read with `.value`) or a getter (read bare): a function over the slots. */
  | { kind: 'computed' | 'getter'; fn: string }
  /** A synchronous action: a function over the slots, which it may write. */
  | { kind: 'action'; fn: string; params: number }
  /** A plain value of the setup, made with the instance: its slot. */
  | { kind: 'const'; slot: number }

/** What a use site knows of a store definition. */
export interface StoreShape {
  /** The store's id (`defineStore('cart', …)`). */
  id: string
  /** The Rust path of its `fyrqo::store::Def`. */
  def: string
  /** What `useStore` returns, by name. */
  members: Map<string, StoreMember>
}

/** What this module needs of the emitter. */
export interface StoreEmitter {
  readonly fn: FnState
  calls: boolean
  expr(node: Node, scope: Scope): string
  fail(node: Node, message: string): never
}

const U = 'fyrqo::Value::Undefined'
const OPS: Record<string, string> = {
  '+=': 'add',
  '-=': 'sub',
  '*=': 'mul',
  '/=': 'div',
  '%=': 'rem',
}
const PORTABLE =
  'A store is portable through its fields (`.value`, `.peek()`), computeds, getters, plain values and synchronous actions, and `$id`, `$snapshot()`, `$patch()` and `$reset()`.'
const TS_ONLY = 'Keep the code that needs it on the TS runtime with `portable: false`.'

type StoreBinding = Extract<Binding, { kind: 'store' }>
type LocalBinding = Extract<Binding, { kind: 'storeLocal' }>

const named = (node: Node): string | undefined =>
  !node.computed && node.property?.type === 'Identifier' ? node.property.name : undefined

/** The store binding an identifier names: an instance (`cart`) or a name inside the store's own functions. */
function bound(node: Node, scope: Scope): StoreBinding | LocalBinding | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'Identifier') return undefined
  const b = scope.get(e.name)
  return b?.kind === 'store' || b?.kind === 'storeLocal' ? b : undefined
}

/** A member of a store instance, or a refusal that names it. */
function memberOf(em: StoreEmitter, b: StoreBinding, prop: Node): StoreMember {
  const name = String(prop.name)
  const m = b.shape.members.get(name)
  if (m) return m
  if (name.startsWith('$'))
    return em.fail(
      prop,
      `\`${name}\` of a store is not portable yet (store '${b.shape.id}'). ${PORTABLE} ${TS_ONLY}`,
    )
  return em.fail(prop, `Store '${b.shape.id}' has no \`${name}\`.`)
}

/** A signal or a computed, read: `__s` is the store's own slots inside its functions. */
function read(m: StoreMember, slots: string): string | undefined {
  if (m.kind === 'signal') return `${slots}.get(${m.slot})`
  if (m.kind === 'computed') return `${m.fn}(${slots})?`
  return undefined
}

/** `x.value` / `x.peek()` where `x` is a signal or a computed: the store member, or undefined. */
function reactive(em: StoreEmitter, node: Node, scope: Scope): string | undefined {
  const e = unwrapTs(node)
  // Inside the store: `items` of `items.value`.
  const local = bound(e, scope)
  if (local?.kind === 'storeLocal') {
    const code = read(local.member, '__s')
    em.calls ||= local.member.kind === 'computed'
    return code ?? em.fail(e, '`.value` reads a signal or a computed of the store.')
  }
  // Where it is used: `cart.items` of `cart.items.value`.
  if (e.type !== 'MemberExpression' || !named(e)) return undefined
  const b = bound(e.object, scope)
  if (b?.kind !== 'store') return undefined
  const m = memberOf(em, b, e.property)
  if (m.kind === 'signal') return `${b.rust}.get(${m.slot})`
  if (m.kind === 'computed') return `${b.rust}.read(|__s| ${m.fn}(__s))?`
  return em.fail(e.property, `\`${e.property.name}\` of store '${b.shape.id}' has no \`.value\`.`)
}

/** `obj.prop` on a store: its value, or undefined when `obj` is no store. */
export function storeMember(em: StoreEmitter, e: Node, scope: Scope): string | undefined {
  const prop = named(e)
  if (prop === undefined) {
    if (bound(e.object, scope)) em.fail(e, `Computed keys on a store are not portable. ${PORTABLE}`)
    return undefined
  }
  if (prop === 'value') {
    const code = reactive(em, e.object, scope)
    if (code !== undefined) return code
  }
  const b = bound(e.object, scope)
  if (!b) return undefined
  if (b.kind === 'storeLocal')
    return em.fail(e, `Read a signal or a computed of the store with \`.value\`. ${PORTABLE}`)
  if (prop === '$id') return `fyrqo::Value::str(${b.rust}.id())`
  const m = memberOf(em, b, e.property)
  if (m.kind === 'getter') return `${b.rust}.read(|__s| ${m.fn}(__s))?`
  if (m.kind === 'const') return `${b.rust}.get(${m.slot})`
  if (m.kind === 'action') return em.fail(e, `\`${prop}\` is an action: call it. ${PORTABLE}`)
  return em.fail(
    e,
    `\`${prop}\` of store '${b.shape.id}' is a signal: read \`.value\`. ${PORTABLE}`,
  )
}

/** The arguments of a call, in order; a spread stops the build. */
function args(em: StoreEmitter, e: Node, scope: Scope, max: number): string[] {
  const list: Node[] = e.arguments
  const extra = list[max]
  if (extra) em.fail(extra, `This takes ${max} argument${max === 1 ? '' : 's'} at most here.`)
  return list.map((a) => {
    if (a.type === 'SpreadElement') em.fail(a, 'Spread arguments are not portable.')
    return em.expr(a, scope)
  })
}

/** An action called with `slots`, its arguments padded to its parameters. */
function action(
  m: Extract<StoreMember, { kind: 'action' }>,
  slots: string,
  values: string[],
): string {
  const all = [...values]
  while (all.length < m.params) all.push(U)
  return `${m.fn}(${[slots, ...all].join(', ')})`
}

/** A call on a store (`cart.add(x)`, `cart.$patch(…)`, `items.peek()`), or undefined when it is not one. */
export function storeCall(em: StoreEmitter, e: Node, scope: Scope): string | undefined {
  const callee = unwrapTs(e.callee)
  // Inside the store: `add(x)`, another of its actions.
  if (callee.type === 'Identifier') {
    const local = bound(callee, scope)
    if (local?.kind !== 'storeLocal') return undefined
    const m = local.member
    if (m.kind !== 'action')
      return em.fail(callee, `\`${callee.name}\` is not a function of the store. ${PORTABLE}`)
    if (em.fn.store !== 'write')
      em.fail(e, 'A computed or a getter only reads: an action is called from an action.')
    em.calls = true
    return `${action(m, '__s', args(em, e, scope, Number.POSITIVE_INFINITY))}?`
  }
  if (callee.type !== 'MemberExpression') return undefined
  const method = named(callee)
  if (method === 'peek') {
    const code = reactive(em, callee.object, scope)
    if (code !== undefined) {
      args(em, e, scope, 0)
      return code
    }
  }
  if (method === 'update' && bound(callee.object, scope)?.kind === 'storeLocal')
    return em.fail(
      callee,
      'Write the new value: `items.value = next` (`signal.update` is not portable in a store yet).',
    )
  const b = bound(callee.object, scope)
  if (!b || method === undefined) return undefined
  if (b.kind === 'storeLocal')
    return em.fail(callee, `\`.${method}()\` is not portable on a store's own names. ${PORTABLE}`)
  const values = (max: number): string[] => args(em, e, scope, max)
  switch (method) {
    case '$snapshot':
      values(0)
      return `${b.rust}.snapshot()`
    case '$patch':
      return `{ ${b.rust}.patch(&${values(1)[0] ?? U}); ${U} }`
    case '$reset':
      return `{ ${b.rust}.reset(&${values(1)[0] ?? U}); ${U} }`
  }
  const m = memberOf(em, b, callee.property)
  if (m.kind !== 'action')
    return em.fail(callee.property, `\`${method}\` of store '${b.shape.id}' is not a function.`)
  // The arguments first, outside the lock: they may read the store.
  const given = values(Number.POSITIVE_INFINITY)
  const names = given.map((_, i) => `__a${i}`)
  const lets = given.map((code, i) => `let ${names[i]} = ${code};`).join(' ')
  return `{ ${lets} ${b.rust}.write(move |__s| ${action(m, '__s', names)})? }`
}

/** The slot `x.value` writes, and where: inside the store (`__s`) or on an instance; undefined when not a store. */
function target(
  em: StoreEmitter,
  left: Node,
  scope: Scope,
): { slot: number; on?: string } | undefined {
  const t = unwrapTs(left)
  if (t.type !== 'MemberExpression' || named(t) !== 'value') return undefined
  const local = bound(t.object, scope)
  if (local?.kind === 'storeLocal') {
    if (local.member.kind !== 'signal') em.fail(t, 'Only a signal of the store can be written.')
    if (em.fn.store !== 'write')
      em.fail(t, 'A computed or a getter only reads: write in an action.')
    return { slot: local.member.slot }
  }
  const field = unwrapTs(t.object)
  if (field.type !== 'MemberExpression' || !named(field)) return undefined
  const b = bound(field.object, scope)
  if (b?.kind !== 'store') return undefined
  const m = memberOf(em, b, field.property)
  if (m.kind !== 'signal')
    em.fail(t, `\`${field.property.name}\` of store '${b.shape.id}' is not a signal.`)
  return { slot: m.slot, on: b.rust }
}

/** `x.value = v`, `x.value += v`, `x.value++` on a store's signal: the statement, or undefined. */
export function storeAssign(em: StoreEmitter, e: Node, scope: Scope): string | undefined {
  const update = e.type === 'UpdateExpression'
  const where = target(em, update ? e.argument : e.left, scope)
  if (!where) return undefined
  // `++` counts, also on text: `'5'` becomes 6, where `+= 1` makes it `'51'`.
  const op = update ? (e.operator === '++' ? 'increment' : 'sub') : OPS[e.operator as string]
  if (!update && e.operator !== '=' && !op)
    em.fail(e, `\`${e.operator}\` is not portable on a store's signal.`)
  const value = update ? 'fyrqo::Value::Number(1.0)' : em.expr(e.right, scope)
  const next = (v: string): string => (op ? `fyrqo::js::${op}(&__s.get(${where.slot}), &${v})` : v)
  if (!where.on)
    return `{ let __v = ${value}; let __n = ${next('__v')}; __s.set(${where.slot}, __n); }`
  // From outside the store: the value first (it may read the store), then the write, with the instance locked.
  return `{ let __v = ${value}; ${where.on}.write(move |__s| { let __n = ${next('__v')}; __s.set(${where.slot}, __n); Ok(${U}) })?; }`
}

/**
 * `const cart = useStore(def)` or `useStore(def, { key })`: the instance, from the render (`r`, which hands it to
 * the browser) in a component, from `ctx` in a loader, an action, an endpoint or a hook. Undefined when `init` is no
 * `useStore` call.
 */
export function storeUse(
  em: StoreEmitter,
  init: Node,
  scope: Scope,
  ctx: string | undefined,
): { code: string; shape: StoreShape } | undefined {
  const call = unwrapTs(init)
  if (call.type !== 'CallExpression') return undefined
  const callee = unwrapTs(call.callee)
  const b = callee.type === 'Identifier' ? scope.get(callee.name) : undefined
  if (b?.kind !== 'builtin' || b.name !== 'useStore') return undefined
  const [defNode, options, extra]: (Node | undefined)[] = call.arguments
  if (extra) em.fail(extra, '`useStore` takes a store and `{ key }`.')
  const def = defNode ? unwrapTs(defNode) : undefined
  const d = def?.type === 'Identifier' ? scope.get(def.name) : undefined
  if (d?.kind !== 'storeDef')
    return em.fail(
      def ?? call,
      '`useStore()` takes a store definition (`defineStore`) by its name.',
    )
  let key = U
  if (options) {
    const o = unwrapTs(options)
    const props: Node[] = o.type === 'ObjectExpression' ? o.properties : []
    const only = props[0]
    if (props.length !== 1 || only?.type !== 'Property' || only.computed || only.key.name !== 'key')
      em.fail(o, '`useStore(def, options)` is portable with `{ key }` only.')
    key = em.expr(only.value, scope)
  }
  const host = em.fn.render ? 'r' : ctx
  if (!host)
    return em.fail(
      call,
      '`useStore()` is portable in components, loaders, actions, endpoints and hooks, which have the request.',
    )
  return { code: `${host}.use_store(&${d.shape.def}, &${key})?`, shape: d.shape }
}

/** A store's plain value named inside its own functions (`max`), or undefined. */
export const storeConst = (b: Binding): string | undefined =>
  b.kind === 'storeLocal' && b.member.kind === 'const' ? `__s.get(${b.member.slot})` : undefined

/** Why a store, a store definition or a store's own name can't be used as a plain value. */
export function storeValueError(b: Binding, name: string): string | undefined {
  if (b.kind === 'storeDef')
    return `\`${name}\` is a store definition: get its instance with \`useStore(${name})\`.`
  if (b.kind === 'store')
    return `\`${name}\` is a store: read its members (\`${name}.field.value\`), it can't be passed whole. ${PORTABLE}`
  if (b.kind === 'storeLocal')
    return `\`${name}\` belongs to the store: read it with \`.value\`, or call it. ${PORTABLE}`
  return undefined
}
