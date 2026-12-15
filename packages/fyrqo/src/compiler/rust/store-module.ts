/**
 * Store modules in portable code (RFC 0016): `defineStore(id, setup, options)` compiled to a `fyrqo::store::Def`,
 * its signals' first values, and its computeds, getters, plain values and synchronous actions as functions over the
 * instance's slots. Use sites are `./store.ts`. What the Rust runtime has no equivalent of yet (async actions,
 * resources, `reactive`, history, an `app` store saved by a driver) stops the build with its name.
 *
 * Also `preference()` of `fyrqo/store`, read from the render context.
 */
import { STORE_VERSION } from '#config/defaults'
import { type EmitContext, Emitter, type Node, rustStr, type Scope, unwrapTs } from './emit.ts'
import { PortableError } from './errors.ts'
import type { Decl, ModuleScan } from './module.ts'
import type { StoreMember, StoreShape } from './store.ts'

const STORE_SOURCES = new Set(['fyrqo/store', '@fyrqo/store'])
/** Where `signal` and `computed` come from. */
const REACTIVE_SOURCES = new Set(['fyrqo', '@fyrqo/core', ...STORE_SOURCES])
const TS_ONLY = 'Keep this store on the TS runtime with `portable: false`.'
const SETUP =
  "A store's setup is portable as `const` signals, computeds, functions and values, then `return { … }`."

/** The name `local` was imported as from one of `sources`, or undefined. */
function importedName(scan: ModuleScan, local: string, sources: Set<string>): string | undefined {
  for (const i of scan.imports) {
    if (!sources.has(i.source)) continue
    const specs: Node[] = i.node.specifiers ?? []
    for (const s of specs)
      if (s.type === 'ImportSpecifier' && s.local.name === local)
        return String(s.imported.name ?? s.imported.value)
  }
  return undefined
}

/** The `fyrqo` function `node` calls (`signal`, `defineStore`…), or undefined. */
function builtinCalled(scan: ModuleScan, node: Node, sources: Set<string>): string | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'CallExpression' || unwrapTs(e.callee).type !== 'Identifier') return undefined
  return importedName(scan, unwrapTs(e.callee).name, sources)
}

/** `const textSize = preference('textSize', …)`: the preference's name. */
export function preferenceName(scan: ModuleScan, d: Decl): string | undefined {
  const init = d.kind === 'const' && d.init ? unwrapTs(d.init) : undefined
  if (!init || builtinCalled(scan, init, STORE_SOURCES) !== 'preference') return undefined
  const name = init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (name?.type !== 'Literal' || typeof name.value !== 'string')
    throw new PortableError(
      '`preference()` takes its name as a string literal.',
      scan.file,
      scan.source,
      init.start,
    )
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
  /** Each signal's first value (`signal(init)`), by slot. */
  slots: { local: string; init: Node | undefined }[]
  /** Computeds, getters and actions: the Rust function and the JS function it compiles. */
  fns: { rust: string; kind: 'computed' | 'getter' | 'action'; node: Node }[]
  /** Plain values of the setup: the Rust function and the expression. */
  consts: { rust: string; local: string; init: Node }[]
  /** The setup's own names, as its functions see them. */
  locals: Map<string, StoreMember>
  /** The signals the store returns: name and slot, in order. */
  fields: [string, number][]
}

const isFn = (n: Node): boolean =>
  n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression'

const safe = (name: string): string => name.replace(/\$/g, '_d')

const read = new WeakMap<Node, StoreDecl | null>()

/** The store `d` defines (`export const cart = defineStore(…)`), or undefined when it is something else. */
export function storeOf(scan: ModuleScan, d: Decl): StoreDecl | undefined {
  const init = d.kind === 'const' && d.init ? unwrapTs(d.init) : undefined
  if (!init) return undefined
  const known = read.get(init)
  if (known !== undefined) return known ?? undefined
  const decl =
    builtinCalled(scan, init, STORE_SOURCES) === 'defineStore' ? analyze(scan, d, init) : null
  read.set(init, decl)
  return decl ?? undefined
}

function analyze(scan: ModuleScan, d: Decl, call: Node): StoreDecl {
  const fail = (n: Node, message: string): never => {
    throw new PortableError(message, scan.file, scan.source, n.start)
  }
  const [idNode, setupNode, optionsNode]: (Node | undefined)[] = call.arguments
  const id = idNode ? unwrapTs(idNode) : undefined
  if (id?.type !== 'Literal' || typeof id.value !== 'string')
    return fail(idNode ?? call, '`defineStore()` takes its id as a string literal.')
  const setup = setupNode ? unwrapTs(setupNode) : undefined
  if (!setup || !isFn(setup))
    return fail(
      setupNode ?? call,
      '`defineStore()` takes its setup as a function written in place.',
    )
  if (setup.async) fail(setup, `An async setup is not portable. ${TS_ONLY}`)
  const base = `super::${scan.rust}::st_${safe(d.name)}`
  const decl: StoreDecl = {
    shape: { id: id.value, def: `super::${scan.rust}::ST_${safe(d.name)}`, members: new Map() },
    ...options(optionsNode, call, fail),
    slots: [],
    fns: [],
    consts: [],
    locals: new Map(),
    fields: [],
  }
  /** Declares `local` (a setup name, or a returned key written in place) from its initializer. */
  const declare = (local: string, init: Node, prefix: string): StoreMember => {
    const rust = `${base}__${prefix}${safe(local)}`
    const made = builtinCalled(scan, init, REACTIVE_SOURCES)
    if (made === 'signal') {
      decl.slots.push({ local, init: init.arguments[0] })
      return { kind: 'signal', slot: decl.slots.length - 1 }
    }
    if (made === 'computed') {
      const fn = init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
      if (!fn || !isFn(fn) || fn.params.length > 0)
        return fail(
          init,
          '`computed()` in a store takes a function of no arguments, written in place.',
        )
      decl.fns.push({ rust, kind: 'computed', node: fn })
      return { kind: 'computed', fn: rust }
    }
    if (made !== undefined)
      return fail(init, `\`${made}()\` in a store is not portable yet. ${TS_ONLY}`)
    if (isFn(init)) return actionOf(local, init, prefix)
    decl.consts.push({ rust, local, init })
    return { kind: 'const', fn: rust }
  }
  const actionOf = (local: string, fn: Node, prefix: string): StoreMember => {
    if (fn.async || fn.generator)
      fail(
        fn,
        `\`${local}\` is async: async actions (and \`$queue\`) are not portable yet; an action runs on the Rust runtime when it is synchronous. ${TS_ONLY}`,
      )
    const rust = `${base}__${prefix}${safe(local)}`
    decl.fns.push({ rust, kind: 'action', node: fn })
    return { kind: 'action', fn: rust, params: fn.params.length }
  }
  const body = setup.body.type === 'FunctionBody' || setup.body.type === 'BlockStatement'
  const stmts: Node[] = body
    ? setup.body.body
    : [{ ...setup.body, type: 'ReturnStatement', argument: setup.body }]
  stmts.forEach((s, i) => {
    if (s.type === 'FunctionDeclaration' && s.id) {
      decl.locals.set(s.id.name, actionOf(s.id.name, s, 'l_'))
      return
    }
    if (s.type === 'VariableDeclaration') {
      if (s.kind !== 'const') fail(s, `\`${s.kind}\` in a store's setup is not portable: ${SETUP}`)
      const list: Node[] = s.declarations
      for (const v of list) {
        if (v.id.type !== 'Identifier' || !v.init) fail(v, SETUP)
        decl.locals.set(v.id.name, declare(v.id.name, unwrapTs(v.init), 'l_'))
      }
      return
    }
    if (s.type === 'ReturnStatement' && i === stmts.length - 1 && s.argument) {
      returned(unwrapTs(s.argument))
      return
    }
    fail(s, `${SETUP} Effects and other statements are not portable yet. ${TS_ONLY}`)
  })
  function returned(o: Node): void {
    if (o.type !== 'ObjectExpression') fail(o, `${SETUP} Return an object literal.`)
    const props: Node[] = o.properties
    for (const p of props) {
      if (p.type !== 'Property' || p.computed || p.kind === 'set')
        fail(
          p,
          `Spreads, computed keys and setters in a store's object are not portable. ${TS_ONLY}`,
        )
      const key = String(p.key.name ?? p.key.value)
      const value = unwrapTs(p.value)
      let m: StoreMember
      if (p.kind === 'get') {
        const rust = `${base}__g_${safe(key)}`
        decl.fns.push({ rust, kind: 'getter', node: value })
        m = { kind: 'getter', fn: rust }
      } else if (value.type === 'Identifier') {
        m =
          decl.locals.get(value.name) ??
          fail(value, `\`${value.name}\` must be declared in the store's setup.`)
      } else m = declare(key, value, 'r_')
      decl.shape.members.set(key, m)
      if (m.kind === 'signal') decl.fields.push([key, m.slot])
    }
  }
  if (decl.shape.members.size === 0 && !stmts.some((s) => s.type === 'ReturnStatement'))
    fail(setup, `${SETUP} It returns nothing.`)
  return decl
}

/** `defineStore`'s options: its scope and handoff; those without a Rust equivalent yet stop the build. */
function options(
  node: Node | undefined,
  at: Node,
  fail: (n: Node, message: string) => never,
): Pick<StoreDecl, 'scope' | 'handoff' | 'sync' | 'version'> {
  const o = node ? unwrapTs(node) : undefined
  if (o && o.type !== 'ObjectExpression')
    fail(o, "A store's options are portable as an object literal.")
  const props = new Map<string, Node>()
  const list: Node[] = o?.properties ?? []
  for (const p of list) {
    if (p.type !== 'Property' || p.computed)
      fail(p, "A store's options are portable as plain keys.")
    props.set(String(p.key.name ?? p.key.value), p)
  }
  const lit = (name: string): unknown => {
    const v = props.get(name)?.value
    const e = v ? unwrapTs(v) : undefined
    return e?.type === 'Literal'
      ? e.value
      : e
        ? fail(e, `\`${name}\` is portable as a literal.`)
        : undefined
  }
  const scopeName = lit('scope') ?? 'request'
  const scope = typeof scopeName === 'string' ? SCOPES.get(scopeName) : undefined
  if (!scope) return fail(props.get('scope') ?? at, '`scope` is request, session, app or browser.')
  for (const [name, p] of props) {
    if (name === 'history') fail(p, `\`history\` (undo and redo) is not portable yet. ${TS_ONLY}`)
    if (name === 'schema' && scope === 'Session')
      fail(
        p,
        `\`schema\` on a \`session\` store is not portable yet: the Rust runtime reads its copy unchecked. ${TS_ONLY}`,
      )
    if (name === 'persist' && scope === 'App') {
      const v = unwrapTs(p.value)
      const saved: Node[] = v.type === 'ObjectExpression' ? v.properties : []
      const storage = saved.find((s) => s.key?.name === 'storage')
      if (storage && unwrapTs(storage.value).type !== 'Literal')
        fail(
          p,
          `An \`app\` store saved by a \`persist.storage\` driver is not portable yet: on the Rust runtime it would live in memory only. ${TS_ONLY}`,
        )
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
      fail(p, `\`${name}\` is not a store option the Rust build knows.`)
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
        : fail(x ?? hv, '`handoff` lists fields as string literals.')
    })
  else if (hv) fail(hv, '`handoff` is portable as `true`, `false` or a list of fields.')
  const sync = lit('sync') ?? false
  if (typeof sync !== 'boolean')
    return fail(props.get('sync') ?? at, '`sync` is `true` or `false`.')
  return { scope, handoff, sync, version: persistVersion(props.get('persist'), fail) }
}

/** `persist.version` when the store gives one as a number, else the default. */
function persistVersion(p: Node | undefined, fail: (n: Node, message: string) => never): number {
  const v = p ? unwrapTs(p.value) : undefined
  const list: Node[] = v?.type === 'ObjectExpression' ? v.properties : []
  const given = list.find((x) => x.key?.name === 'version')
  if (!given) return STORE_VERSION
  const n = unwrapTs(given.value)
  return n.type === 'Literal' && typeof n.value === 'number'
    ? n.value
    : fail(n, '`persist.version` is portable as a number literal.')
}

/** An array literal's items (`null` for a hole). */
const elements = (array: Node): (Node | null)[] => array.elements

/** A function's body as the value it returns. */
function bodyOf(em: Emitter, fn: Node, scope: Scope): string {
  if (fn.body.type !== 'BlockStatement' && fn.body.type !== 'FunctionBody')
    return `Ok(${em.expr(fn.body, scope)})`
  return `${em.block(fn.body.body, scope)}\n#[allow(unreachable_code)] Ok(fyrqo::Value::Undefined)`
}

/** The Rust items of a store: its `Def`, its setup, and a function per computed, getter, value and action. */
export function emitStore(decl: StoreDecl, ctx: EmitContext, module: Scope): string[] {
  const own = (path: string): string => path.slice(path.lastIndexOf('::') + 2)
  const out: string[] = []
  const handoff = Array.isArray(decl.handoff)
    ? `fyrqo::store::Handoff::Fields(&[${decl.handoff.map(rustStr).join(', ')}])`
    : `fyrqo::store::Handoff::${decl.handoff}`
  const fields = decl.fields.map(([k, slot]) => `(${rustStr(k)}, ${slot}usize)`).join(', ')
  const setup = `${decl.shape.def.replace(/::ST_([^:]+)$/, '::st_$1')}__setup`
  out.push(
    `pub static ${own(decl.shape.def)}: fyrqo::store::Def = fyrqo::store::Def { id: ${rustStr(decl.shape.id)}, scope: fyrqo::store::Scope::${decl.scope}, handoff: ${handoff}, fields: &[${fields}], setup: ${setup}, sync: ${decl.sync}, version: ${decl.version}_f64 };`,
  )
  // The setup's plain values, read where they are used (as module constants are).
  const values = module.child()
  for (const c of decl.consts) values.set(c.local, { kind: 'value', rust: `${c.rust}()?` })
  for (const c of decl.consts) {
    const em = new Emitter(ctx, { async: false, ret: [{ kind: 'fn' }], island: false })
    out.push(
      `pub fn ${own(c.rust)}() -> fyrqo::Result<fyrqo::Value> { Ok(${em.expr(c.init, values.child())}) }`,
    )
  }
  // The first values, in order: a signal's may read the ones before it.
  const first = values.child()
  const em = new Emitter(ctx, { async: false, ret: [{ kind: 'fn' }], island: false })
  const lets = decl.slots.map(({ local, init }, i) => {
    const code = init ? em.expr(init, first) : 'fyrqo::Value::Undefined'
    first.set(local, { kind: 'signal', rust: `__slot${i}` })
    return `let __slot${i}: fyrqo::Value = ${code};`
  })
  out.push(
    `pub fn ${own(setup)}() -> fyrqo::Result<fyrqo::store::Slots> { ${lets.join(' ')} Ok(fyrqo::store::Slots::new(vec![${decl.slots.map((_, i) => `__slot${i}`).join(', ')}])) }`,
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
    const binds = given.map((p, i) => fe.bindPattern(p, `p${i}`, scope)).join(' ')
    const slots = write ? '__s: &mut fyrqo::store::Slots' : '__s: &fyrqo::store::Slots'
    out.push(
      `pub fn ${own(f.rust)}(${slots}${params}) -> fyrqo::Result<fyrqo::Value> { ${binds} ${bodyOf(fe, f.node, scope)} }`,
    )
  }
  return out
}
