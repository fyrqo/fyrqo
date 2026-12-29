/**
 * Stores for a target with types: `useStore(def)` while a page is drawn. Nothing there changes a store, so a signal of
 * it has its first value, and a function of the program gives that (`duoryn/stores.ts`).
 */
import { isNode, unwrapTs } from '../ast.ts'
import { PortableError } from '../targets/errors.ts'
import type { Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import { refused } from '../targets/rule.ts'
import { FUNCTIONS } from './answers.ts'
import type { Binding, EmitContext, Node, Scope } from './emit.ts'
import { namesIn } from './nodes.ts'
import { STORES } from './rules/stores.ts'

/** A store, or one of its members: what a name or an expression stands for. */
export type Stored = {
  readonly id: string
  readonly scope: string
} & (
  | { is: 'store'; members: ReadonlyMap<string, Stored> }
  /** Read with `.value` and `.peek()`. */
  | { is: 'signal'; path: string }
  /** Read by its name alone. */
  | { is: 'plain'; path: string }
  | { is: 'action' }
  /** An object that a function gives, with stores in it: `return { cart, total }`. */
  | { is: 'holder'; members: ReadonlyMap<string, Stored> }
  /** It has no form. */
  | { is: 'lost'; why: PortableError }
)

/** What this module needs of the emitter. */
interface StoredEmitter {
  readonly ctx: EmitContext
  calls: boolean
  fail(node: Node, refusal: Refusal): never
  value(node: Node, scope: Scope): Value
}

/** What a name means where the code stands. */
export type Look = (name: string) => Binding | undefined

export const STORE_SCOPE = refused(
  'a store whose state goes to the browser',
  {
    in: 'endpoint',
    code: "import { signal } from 'fyrqo'\nimport { json } from 'fyrqo/server'\nimport { defineStore, useStore } from 'fyrqo/store'\nconst cart = defineStore('cart', () => ({ items: signal(0) }))\nexport const GET = () => json({ items: useStore(cart).items.value })",
  },
  (id: string, scope: string) =>
    `The store \`${id}\` has the scope \`${scope}\`, so the page sends its state to the browser, which has no Duoryn form yet. One with \`scope: 'browser'\` has a form.`,
)

/** What `node` stands for, when that is a store or a member of one. */
export function storedOf(node: Node, look: Look): Stored | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Identifier') {
    const b = look(e.name)
    if (b?.kind === 'value') return b.stores
    return b?.kind === 'stored' && !b.defines ? b.of : undefined
  }
  if (e.type === 'CallExpression') {
    const callee = unwrapTs(e.callee)
    const b = callee.type === 'Identifier' ? look(callee.name) : undefined
    const [def, more]: (Node | undefined)[] = e.arguments
    if (b?.kind === 'fn') return b.stored
    if (b?.kind !== 'builtin' || b.name !== 'useStore' || !def || more) return undefined
    const name = unwrapTs(def)
    const of = name.type === 'Identifier' ? look(name.name) : undefined
    return of?.kind === 'stored' && of.defines ? of.of : undefined
  }
  if (e.type !== 'MemberExpression' || e.computed || e.optional) return undefined
  const of = storedOf(e.object, look)
  return of?.is === 'store' || of?.is === 'holder' ? of.members.get(e.property.name) : undefined
}

/**
 * What a call of the function `fn` stands for: the store that it gives, or an object with stores in it. A store is found
 * by its name, so what the function is called with does not matter.
 */
export function givenBy(fn: Node, look: Look): Stored | undefined {
  const own = new Map<string, Binding | undefined>()
  const params: Node[] = fn.params
  for (const param of params) for (const name of namesIn(param)) own.set(name, undefined)
  const inner: Look = (name) => (own.has(name) ? own.get(name) : look(name))
  const of = (node: Node): Stored | undefined => {
    const object = unwrapTs(node)
    if (object.type !== 'ObjectExpression') return storedOf(object, inner)
    const members = new Map<string, Stored>()
    const properties: Node[] = object.properties
    for (const p of properties) {
      const stored = storedOf(p.type === 'SpreadElement' ? p.argument : p.value, inner)
      if (p.type === 'SpreadElement') {
        if (stored?.is !== 'holder') members.clear()
        else for (const [name, one] of stored.members) members.set(name, one)
      } else if (p.computed || p.kind !== 'init') return undefined
      else if (stored) members.set(String(p.key.name ?? p.key.value), stored)
      else members.delete(String(p.key.name ?? p.key.value))
    }
    return members.size ? { is: 'holder', id: '', scope: '', members } : undefined
  }
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody') return of(fn.body)
  const statements: Node[] = fn.body.body
  for (const s of statements) {
    if (s.type === 'FunctionDeclaration') own.set(s.id.name, undefined)
    // Only one `return`, at the end: what is given is the same each time.
    if (s.type === 'ReturnStatement')
      return s === statements.at(-1) && s.argument ? of(s.argument) : undefined
    if (s.type !== 'VariableDeclaration') {
      if (returnsIn(s)) return undefined
      continue
    }
    const made: Node[] = s.declarations
    for (const { id, init } of made) {
      const stored = id.type === 'Identifier' && s.kind === 'const' && init && storedOf(init, inner)
      for (const name of namesIn(id)) own.set(name, undefined)
      if (stored) own.set(id.name, { kind: 'stored', of: stored })
    }
  }
  return undefined
}

/** Whether a statement has a `return` of the function that it is in. */
function returnsIn(node: Node): boolean {
  if (FUNCTIONS.has(node.type)) return false
  if (node.type === 'ReturnStatement') return true
  return Object.entries(node).some(
    ([key, child]) => key !== 'parent' && [child].flat().some((n) => isNode(n) && returnsIn(n)),
  )
}

/** What the expression `e` reads of a store, when it does. */
export function storedValue(em: StoredEmitter, e: Node, scope: Scope): Value | undefined {
  const look: Look = (name) => scope.get(name)
  const read = ({ path, ...of }: Extract<Stored, { path: string }>, at: number): Value => {
    if (of.scope !== 'browser') em.fail(e, STORE_SCOPE(of.id, of.scope))
    em.ctx.uses.add(path)
    em.calls = true
    return { op: 'stored', to: path, at }
  }
  const callee = e.type === 'CallExpression' ? unwrapTs(e.callee) : undefined
  const peeks = callee?.type === 'MemberExpression' && !callee.computed && e.arguments.length === 0
  const member = peeks && callee.property.name === 'peek' ? callee : e
  if (member.type === 'MemberExpression' && !member.computed) {
    const of = storedOf(member.object, look)
    const takes = member === callee || member.property.name === 'value'
    if (of?.is === 'lost') em.fail(e, { rule: of.why.rule, text: of.why.reason })
    if (of?.is === 'signal' && takes) return read(of, member.property.start)
    if (of?.is === 'store' && String(member.property.name).startsWith('$'))
      em.fail(member.property, STORES.member(member.property.name, of.id))
  }
  const def = callee?.type === 'Identifier' && look(callee.name)
  const given =
    def && def.kind === 'builtin' && def.name === 'useStore' ? e.arguments[0] : undefined
  const name = given && unwrapTs(given)
  // One that has no form says why.
  if (name?.type === 'Identifier' && look(name.name)?.kind !== 'stored')
    return em.value(name, scope)
  const whole = storedOf(e, look)
  if (whole?.is === 'plain' || whole?.is === 'signal')
    return read(whole, e.property?.start ?? e.start)
  if (whole?.is === 'store' || whole?.is === 'action') {
    // It may be handed on in an object, where nothing but the browser and its name reads it.
    const why = whole.is === 'store' ? STORES.value(whole.id) : STORES.keep()
    const error = new PortableError(why, em.ctx.file, em.ctx.source, e.start)
    return { op: 'function', fn: undefined, error, at: e.start }
  }
  if (whole?.is === 'lost') em.fail(e, { rule: whole.why.rule, text: whole.why.reason })
  return undefined
}
