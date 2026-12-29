/**
 * Store modules in portable code (RFC 0016): `defineStore(id, setup, options)` compiled to a `fyrqo::store::Def`,
 * its signals' first values, and its computeds, getters, plain values and synchronous actions as functions over the
 * instance's slots. Use sites are `./store.ts`. What the Rust runtime has no equivalent of yet (async actions,
 * resources, `reactive`, history, an `app` store saved by a driver) stops the build with its name.
 *
 * Also `preference()` of `fyrqo/store`, read from the render context.
 */

import { STORE_VERSION } from '#config/defaults'
import { isNode } from '../ast.ts'
import { PortableError } from '../targets/errors.ts'
import type { Refusal } from '../targets/rule.ts'
import { type EmitContext, Emitter, type Node, rustStr, type Scope, unwrapTs } from './emit.ts'
import { param } from './functions.ts'
import type { Decl, ModuleScan } from './module.ts'
import { OWN, rustName, variable } from './names.ts'
import { taking } from './print.ts'
import { STORES } from './rules/stores.ts'
import type { StoreMember, StoreShape } from './store.ts'

const STORE_SOURCES = new Set(['fyrqo/store', '@fyrqo/store'])
/** Where `signal` and `computed` come from. */
const REACTIVE_SOURCES = new Set(['fyrqo', '@fyrqo/core', ...STORE_SOURCES])

/** A file that may define stores, as the scan of a target knows it. */
export interface StoreFile {
  readonly file: string
  readonly source: string
  /** The name of its module in Rust. */
  readonly rust: string
  /** Only the first values of a store matter, as it is read while a page is drawn: nothing there runs an action. */
  readonly drawn?: true
  /** What the import `local` is, and from where. */
  taken(local: string): { source: string; name: string } | undefined
}

const fileOf = (scan: ModuleScan): StoreFile => ({
  file: scan.file,
  source: scan.source,
  rust: scan.rust,
  taken: (local) => {
    for (const { source, node } of scan.imports) {
      const specs: Node[] = node.specifiers ?? []
      for (const s of specs)
        if (s.type === 'ImportSpecifier' && s.local.name === local)
          return { source, name: String(s.imported.name ?? s.imported.value) }
    }
    return undefined
  },
})

/** The `fyrqo` function `node` calls (`signal`, `defineStore`…), or undefined. */
function builtinCalled(file: StoreFile, node: Node, sources: Set<string>): string | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'CallExpression' || unwrapTs(e.callee).type !== 'Identifier') return undefined
  const taken = file.taken(unwrapTs(e.callee).name)
  return taken && sources.has(taken.source) ? taken.name : undefined
}

/** `const textSize = preference('textSize', …)`: the preference's name. */
export function preferenceName(scan: ModuleScan, d: Decl): string | undefined {
  const init = d.kind === 'const' && d.init ? unwrapTs(d.init) : undefined
  if (!init || builtinCalled(fileOf(scan), init, STORE_SOURCES) !== 'preference') return undefined
  const name = init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (name?.type !== 'Literal' || typeof name.value !== 'string')
    throw new PortableError(STORES.preferenceName(), scan.file, scan.source, init.start)
  return name.value
}

type Handoff = 'All' | 'Never' | 'Unset' | string[]

const SCOPES = new Map<string, StoreDecl['scope']>([
  ['request', 'Request'],
  ['session', 'Session'],
  ['app', 'App'],
  ['browser', 'Browser'],
])

/** A store module's `defineStore`, read. */
export interface StoreDecl {
  shape: StoreShape
  scope: 'Request' | 'Session' | 'App' | 'Browser'
  handoff: Handoff
  /** `sync: true`: kept in step with the other server instances. */
  sync: boolean
  /** `persist.version`: changes from other instances are taken from the same version only. */
  version: number
  /** The first value of each signal (`signal(init)`), and each plain value of the setup, by slot. */
  slots: { local: string; at: number; init: Node | undefined; signal: boolean }[]
  /** The Rust path of its module, and the names of its `Def` and of its setup there. */
  path: string
  def: string
  setup: string
  /** Computeds, getters and actions: the Rust function's name and the JS function it compiles. */
  fns: { name: string; at: number; kind: 'computed' | 'getter' | 'action'; node: Node }[]
  /** The setup's own names, as its functions see them. */
  locals: Map<string, StoreMember>
  /** The signals the store returns: name and slot, in order. */
  fields: [string, number][]
}

const isFn = (n: Node): boolean =>
  n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression'

const read = new WeakMap<Node, StoreDecl | null>()

/** The store `d` defines (`export const cart = defineStore(…)`), or undefined when it is something else. */
export function storeOf(scan: ModuleScan, d: Decl): StoreDecl | undefined {
  return d.kind === 'const' && d.init ? readStore(fileOf(scan), d.name, d.init) : undefined
}

/** The store that `const name = value` of a file defines, if it is one. */
export function readStore(file: StoreFile, name: string, value: Node): StoreDecl | undefined {
  const init = unwrapTs(value)
  const known = read.get(init)
  if (known !== undefined) return known ?? undefined
  const decl =
    builtinCalled(file, init, STORE_SOURCES) === 'defineStore' ? analyze(file, name, init) : null
  read.set(init, decl)
  return decl ?? undefined
}

/** What `held` gives, or why that has no form. */
function orLost(held: () => StoreMember): StoreMember {
  try {
    return held()
  } catch (error) {
    if (!(error instanceof PortableError)) throw error
    return { kind: 'lost', why: error }
  }
}

/**
 * Whether the first value `init` of a name in the setup may change what is in the store: it calls one of the functions of
 * the setup, or assigns. A function that it makes does so later, but for one that a method such as `map` gets.
 */
function changesStore(init: Node, setup: readonly Node[]): boolean {
  const own = new Set(
    setup.flatMap((s) => {
      const made: Node[] = s.type === 'VariableDeclaration' ? s.declarations : []
      const fns = made.filter((v) => v.init && isFn(unwrapTs(v.init)))
      return [...(s.type === 'FunctionDeclaration' ? [s] : []), ...fns].map((f) => f.id?.name)
    }),
  )
  const visit = (node: Node, parent: Node): boolean => {
    const isMethod =
      parent.type === 'CallExpression' && unwrapTs(parent.callee).type === 'MemberExpression'
    if (isFn(node) && !isMethod) return false
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') return true
    if (node.type === 'CallExpression' && own.has(unwrapTs(node.callee).name)) return true
    return Object.entries(node).some(
      ([key, child]) => key !== 'parent' && [child].flat().some((n) => isNode(n) && visit(n, node)),
    )
  }
  return visit(init, init)
}

function analyze(scan: StoreFile, own: string, call: Node): StoreDecl {
  const fail = (n: Node, refusal: Refusal): never => {
    throw new PortableError(refusal, scan.file, scan.source, n.start)
  }
  const [idNode, setupNode, optionsNode]: (Node | undefined)[] = call.arguments
  const id = idNode ? unwrapTs(idNode) : undefined
  if (id?.type !== 'Literal' || typeof id.value !== 'string')
    return fail(idNode ?? call, STORES.id())
  const setup = setupNode ? unwrapTs(setupNode) : undefined
  if (!setup || !isFn(setup)) return fail(setupNode ?? call, STORES.setup())
  if (setup.async) fail(setup, STORES.asyncSetup())
  const path = `super::${scan.rust}`
  const base = `st_${rustName(own, OWN.part)}`
  const def = `ST_${rustName(own)}`
  const decl: StoreDecl = {
    shape: { id: id.value, def: `${path}::${def}`, members: new Map() },
    path,
    def,
    setup: `${base}${OWN.part.text}setup`,
    ...options(optionsNode, call, fail),
    slots: [],
    fns: [],
    locals: new Map(),
    fields: [],
  }
  /** Declares `local` (a setup name, or a returned key written in place) from its initializer. */
  const declare = (local: string, at: number, init: Node, prefix: string): StoreMember => {
    const name = `${base}${OWN.part.text}${prefix}${rustName(local)}`
    const made = builtinCalled(scan, init, REACTIVE_SOURCES)
    if (made === 'signal') {
      decl.slots.push({ local, at, init: init.arguments[0], signal: true })
      return { kind: 'signal', slot: decl.slots.length - 1 }
    }
    if (made === 'computed') {
      const fn = init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
      if (!fn || !isFn(fn) || fn.params.length > 0) return fail(init, STORES.computedForm())
      decl.fns.push({ name, at, kind: 'computed', node: fn })
      return { kind: 'computed', fn: `${path}::${name}` }
    }
    if (made !== undefined) return fail(init, STORES.otherBuiltin(made))
    if (isFn(init)) return actionOf(local, at, init, prefix)
    // Made with the instance, once, and out of reach of `$reset`.
    decl.slots.push({ local, at, init, signal: false })
    return { kind: 'const', slot: decl.slots.length - 1 }
  }
  const actionOf = (local: string, at: number, fn: Node, prefix: string): StoreMember => {
    if (!scan.drawn && (fn.async || fn.generator)) fail(fn, STORES.asyncAction(local))
    const name = `${base}${OWN.part.text}${prefix}${rustName(local)}`
    decl.fns.push({ name, at, kind: 'action', node: fn })
    return { kind: 'action', fn: `${path}::${name}`, params: fn.params.length }
  }
  const body = setup.body.type === 'FunctionBody' || setup.body.type === 'BlockStatement'
  const stmts: Node[] = body
    ? setup.body.body
    : [{ ...setup.body, type: 'ReturnStatement', argument: setup.body }]
  stmts.forEach((s, i) => {
    if (s.type === 'FunctionDeclaration' && s.id) {
      decl.locals.set(s.id.name, actionOf(s.id.name, s.id.start, s, 'l_'))
      return
    }
    if (s.type === 'VariableDeclaration') {
      const list: Node[] = s.declarations
      const changes = scan.drawn && list.find((v) => v.init && changesStore(v.init, stmts))
      if (changes) fail(changes, STORES.setupStatement())
      for (const v of list) {
        const { id, init } = v
        const held = (): StoreMember => {
          if (s.kind !== 'const') fail(s, STORES.setupVariable(s.kind))
          if (id.type !== 'Identifier' || !init) fail(v, STORES.setupPattern())
          return declare(id.name, id.start, unwrapTs(init), 'l_')
        }
        if (scan.drawn && id.type === 'Identifier') decl.locals.set(id.name, orLost(held))
        else decl.locals.set(id.name, held())
      }
      return
    }
    if (s.type === 'ReturnStatement' && i === stmts.length - 1 && s.argument) {
      returned(unwrapTs(s.argument))
      return
    }
    fail(s, STORES.setupStatement())
  })
  function returned(o: Node): void {
    if (o.type !== 'ObjectExpression') fail(o, STORES.setupReturn())
    const props: Node[] = o.properties
    for (const p of props) {
      if (p.type !== 'Property' || p.computed || p.kind === 'set') fail(p, STORES.setupKeys())
      const key = String(p.key.name ?? p.key.value)
      const value = unwrapTs(p.value)
      let m: StoreMember
      if (p.kind === 'get') {
        const name = `${base}${OWN.part.text}g_${rustName(key)}`
        decl.fns.push({ name, at: p.key.start, kind: 'getter', node: value })
        m = { kind: 'getter', fn: `${path}::${name}` }
      } else if (value.type === 'Identifier') {
        m = decl.locals.get(value.name) ?? fail(value, STORES.setupName(value.name))
      } else {
        const held = () => declare(key, p.key.start, value, 'r_')
        m = scan.drawn ? orLost(held) : held()
      }
      decl.shape.members.set(key, m)
      if (m.kind === 'signal') decl.fields.push([key, m.slot])
    }
  }
  if (decl.shape.members.size === 0 && !stmts.some((s) => s.type === 'ReturnStatement'))
    fail(setup, STORES.setupNothing())
  return decl
}

/** `defineStore`'s options: its scope and handoff; those without a Rust equivalent yet stop the build. */
function options(
  node: Node | undefined,
  at: Node,
  fail: (n: Node, refusal: Refusal) => never,
): Pick<StoreDecl, 'scope' | 'handoff' | 'sync' | 'version'> {
  const o = node ? unwrapTs(node) : undefined
  if (o && o.type !== 'ObjectExpression') fail(o, STORES.options())
  const props = new Map<string, Node>()
  const list: Node[] = o?.properties ?? []
  for (const p of list) {
    if (p.type !== 'Property' || p.computed) fail(p, STORES.optionKeys())
    props.set(String(p.key.name ?? p.key.value), p)
  }
  const lit = (name: string): unknown => {
    const v = props.get(name)?.value
    const e = v ? unwrapTs(v) : undefined
    return e?.type === 'Literal' ? e.value : e ? fail(e, STORES.optionLiteral(name)) : undefined
  }
  const scopeName = lit('scope') ?? 'request'
  const scope = typeof scopeName === 'string' ? SCOPES.get(scopeName) : undefined
  if (!scope) return fail(props.get('scope') ?? at, STORES.scope())
  for (const [name, p] of props) {
    if (name === 'history') fail(p, STORES.history())
    if (name === 'schema' && scope === 'Session') fail(p, STORES.sessionSchema())
    if (name === 'persist' && scope === 'App') {
      const v = unwrapTs(p.value)
      const saved: Node[] = v.type === 'ObjectExpression' ? v.properties : []
      const storage = saved.find((s) => s.key?.name === 'storage')
      if (storage && unwrapTs(storage.value).type !== 'Literal') fail(p, STORES.savedBy())
    }
    if (
      ![
        'scope',
        'handoff',
        'persist',
        'reconcile',
        'schema',
        'guard',
        'writable',
        'routes',
        'history',
        'sync',
      ].includes(name)
    )
      fail(p, STORES.unknownOption(name))
  }
  const h = props.get('handoff')
  const hv = h ? unwrapTs(h.value) : undefined
  let handoff: Handoff = scope === 'App' ? 'Unset' : 'All'
  if (hv?.type === 'Literal' && typeof hv.value === 'boolean') handoff = hv.value ? 'All' : 'Never'
  else if (hv?.type === 'ArrayExpression')
    handoff = elements(hv).map((e) => {
      const x = e ? unwrapTs(e) : undefined
      return x?.type === 'Literal' && typeof x.value === 'string'
        ? x.value
        : fail(x ?? hv, STORES.handoffFields())
    })
  else if (hv) fail(hv, STORES.handoff())
  const sync = lit('sync') ?? false
  if (typeof sync !== 'boolean') return fail(props.get('sync') ?? at, STORES.sync())
  return { scope, handoff, sync, version: persistVersion(props.get('persist'), fail) }
}

/** `persist.version` when the store gives one as a number, else the default. */
function persistVersion(p: Node | undefined, fail: (n: Node, refusal: Refusal) => never): number {
  const v = p ? unwrapTs(p.value) : undefined
  const list: Node[] = v?.type === 'ObjectExpression' ? v.properties : []
  const given = list.find((x) => x.key?.name === 'version')
  if (!given) return STORE_VERSION
  const n = unwrapTs(given.value)
  return n.type === 'Literal' && typeof n.value === 'number' ? n.value : fail(n, STORES.version())
}

/** An array literal's items (`null` for a hole). */
const elements = (array: Node): (Node | null)[] => array.elements

/** A function's body as the value it returns. */
function bodyOf(em: Emitter, fn: Node, scope: Scope, binds: string): string {
  // The defaults of its parameters may call it again: they run after the check.
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody')
    return em.guarded(`${binds} Ok(${em.expr(fn.body, scope)})`)
  return em.guarded(
    `${binds} ${em.block(fn.body.body, scope)}\n#[allow(unreachable_code)] Ok(fyrqo::Value::Undefined)`,
  )
}

/** The Rust items of a store: its `Def`, its setup, and a function per computed, getter, value and action. */
export function emitStore(decl: StoreDecl, ctx: EmitContext, module: Scope): string[] {
  const out: string[] = []
  const handoff = Array.isArray(decl.handoff)
    ? `fyrqo::store::Handoff::Fields(&[${decl.handoff.map(rustStr).join(', ')}])`
    : `fyrqo::store::Handoff::${decl.handoff}`
  const fields = decl.fields.map(([k, slot]) => `(${rustStr(k)}, ${slot}usize)`).join(', ')
  out.push(
    `pub static ${decl.def}: fyrqo::store::Def = fyrqo::store::Def { id: ${rustStr(decl.shape.id)}, scope: fyrqo::store::Scope::${decl.scope}, handoff: ${handoff}, fields: &[${fields}], setup: ${decl.path}::${decl.setup}, sync: ${decl.sync}, version: ${decl.version}_f64 };`,
  )
  // The values of the setup, in order: one may read those before it.
  const first = module.child()
  const em = new Emitter(ctx, { async: false, ret: [{ kind: 'fn' }], island: false })
  const lets = decl.slots.map(({ local, init, signal }, i) => {
    const code = init ? em.expr(init, first) : 'fyrqo::Value::Undefined'
    const slot = `__slot${i}`
    first.set(
      local,
      signal ? { kind: 'signal', variable: slot } : { kind: 'value', at: variable(slot) },
    )
    return `let __slot${i}: fyrqo::Value = ${code};`
  })
  out.push(
    `pub fn ${decl.setup}() -> fyrqo::Result<fyrqo::store::Slots> { ${lets.join(' ')} Ok(fyrqo::store::Slots::new(vec![${decl.slots.map((_, i) => `__slot${i}`).join(', ')}])) }`,
  )
  // Computeds, getters and actions see the store's names as its own.
  const inside = module.child()
  for (const [local, member] of decl.locals) inside.set(local, { kind: 'storeLocal', member })
  for (const f of decl.fns) {
    const write = f.kind === 'action'
    const fe = new Emitter(ctx, {
      async: false,
      ret: [{ kind: 'fn' }],
      island: false,
      store: write ? 'write' : 'read',
    })
    const scope = inside.child()
    const given: Node[] = f.node.params
    const params = given.map((_, i) => `, p${i}: fyrqo::Value`).join('')
    const binds = given.map((p, i) => taking(fe.bind(p, param(`p${i}`), scope))).join(' ')
    const slots = write ? '__s: &mut fyrqo::store::Slots' : '__s: &fyrqo::store::Slots'
    out.push(
      `pub fn ${f.name}(${slots}${params}) -> fyrqo::Result<fyrqo::Value> { ${bodyOf(fe, f.node, scope, binds)} }`,
    )
  }
  return out
}
