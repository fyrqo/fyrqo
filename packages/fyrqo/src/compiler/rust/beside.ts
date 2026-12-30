/**
 * Code of an app that stays JavaScript beside a Rust program (RFC 0046 §4). It runs in a process of its own, which gets
 * plain data and gives plain data back.
 *
 * What stays is as little as gives the same result: an expression (`marked(text)`), else the function it is in, else the
 * function that calls that one. A constant that Rust can't make (`new Stripe(key)`) stays with the code that uses it.
 * An endpoint's method, a loader or an action that is not made of such pieces stays as a whole, with its request:
 * `auth.handler(ctx.request)`.
 */
import { type AnyNode, asNode, unwrapTs } from '../ast.ts'
import { usedNames, walkCode } from '../module-parts.ts'
import type { Refusal } from '../targets/rule.ts'
import { EXIT } from './answers.ts'
import { Changes } from './beside-changes.ts'
import {
  codeOf,
  FRAMEWORK,
  hasJsx,
  meet,
  missing,
  takesTransaction,
  type Use,
  useOf,
} from './beside-reach.ts'
import { besideSource } from './beside-source.ts'
import { declRust } from './decl-binding.ts'
import { type Binding, type Emitter, type Node, rustStr, Scope } from './emit.ts'
import { PortableError, position } from './errors.ts'
import type { Constant } from './fixed.ts'
import { objectTypes, typeOf } from './form-types.ts'
import { isFixed } from './known.ts'
import type { Decl, EmitOptions, ModuleScan } from './module.ts'
import { outline } from './outline.ts'
import { Reads } from './read-again.ts'
import { type Exported, exported, importOf } from './reexports.ts'
import { BESIDE } from './rules/beside.ts'

/** A piece of JavaScript that the program calls. */
export interface Unit {
  id: string
  /** The code of a function, in the scope of its module. */
  code: string
  /** What the build calls it: `slug()`, `marked(text)`. */
  label: string
  line: number
  /** Why it stays. */
  reason: string
  /** It answers a request, or loads for one. */
  route?: true
}

/** What gives another value each time, so two processes don't have the same. */
const CHANGING = /\b(Date|crypto|performance)\b|\bMath\s*\.\s*random\b/

/** Why something can't stay JavaScript either, for the message that stops the build. */
export const NOTES = {
  alone:
    "It can't stay JavaScript beside the program either: a function with `this`, `arguments` or `...rest` is not called from there.",
  either: (why: string): string => `It can't stay JavaScript beside the program either: ${why}`,
  hint: (why: string): string => `It can't stay JavaScript as it is: ${why}.`,
  again: (name: string): string =>
    `\`${name}\` is used again after this, and would not have what this changes in it`,
  copy: (code: string, name: string): string =>
    `\`${code}\` runs in JavaScript beside the program and gets a copy of \`${name}\`, which is used again after this. Should it change something in it, the request fails. Give it the text it needs, or a copy of its own: \`structuredClone(${name})\`.`,
  whole: (name: string, why: string): string =>
    `\`${name}\` can't stay JavaScript beside the program as a whole: ${why}`,
  handler:
    'Put this into a function of its own that takes and gives plain data: such a function can stay JavaScript beside the program.',
  transaction:
    'a transaction holds the connection of the program, which JavaScript beside it has not. Use `ctx.db.batch`, or do it in code that compiles.',
}

/** A handler of a route: what of it stays. */
interface Route {
  scan: ModuleScan
  decl: Decl
  unit: Unit
  uses: string[]
}

/** A value that the program and code beside it, `by`, both use. */
interface Shared {
  scan: ModuleScan
  decl: Decl
  by: string
}

/** What stays JavaScript of an app, by the files of its modules. */
export interface Staying {
  units: Map<string, Unit[]>
  /** The modules that the JavaScript starts with, in this order. */
  load: string[]
  /** What each module of the app is there. */
  sources: Map<string, string>
}

const CALL = 'fyrqo::beside::call'
/** How much of a call a warning shows. */
const LONGEST_SHOWN = 60

const ofApp = (from: Exported): from is Extract<Exported, { module: ModuleScan }> =>
  from.module !== undefined

const keyOf = (scan: ModuleScan, name: string): string => `${scan.file}\0${name}`

/** What stays JavaScript in one app. The app is compiled again until nothing more is found. */
export class Beside {
  /** The functions and constants that stay whole, by module and name. */
  private readonly staying = new Map<string, { scan: ModuleScan; decl: Decl; why: PortableError }>()
  private readonly expressions = new Map<ModuleScan, Unit[]>()
  /** The names that each expression uses, by the id of its unit. */
  private readonly used = new Map<string, readonly string[]>()
  /** Where the expressions are, for `holds`. */
  private readonly taken = new Map<number, { scan: ModuleScan; why: PortableError }>()
  private readonly statements = new Map<
    ModuleScan,
    { node: AnyNode; names: string[]; why: PortableError }[]
  >()
  /** Why the code of an error can't be taken out. */
  private readonly hints = new WeakMap<PortableError, string>()
  /** Where a component gives away what is read again. It can't stay JavaScript with it, so the build says so. */
  readonly warnings = new Set<string>()
  /** The handlers that stay as a whole. */
  private readonly routes = new Map<string, Route>()
  /** What neither compiles nor stays by itself, but can be part of a route that stays. */
  private readonly unusable = new Map<string, PortableError>()
  /** The code of each expression that stays, by the id of its unit. */
  private readonly nodes = new Map<string, AnyNode>()
  private readonly changes: Changes
  /** Something was found that other modules have to know. */
  changed = false

  constructor(private readonly resolve: EmitOptions['resolve']) {
    this.changes = new Changes(resolve)
  }

  /** Starts a round: what stays whole is known from the last one, expressions are found anew. */
  round(): void {
    this.changed = false
    this.expressions.clear()
    this.statements.clear()
    this.used.clear()
    this.nodes.clear()
    this.taken.clear()
    this.routes.clear()
    this.warnings.clear()
  }

  /** What stops the build at `error`, with why the code can't stay JavaScript as it is, and what to do. */
  stop(error: PortableError): PortableError {
    if (error.rule.mistake || error.noted) return error
    const hint = this.hints.get(error)?.replace(/\.$/, '')
    return error.and(hint ? `${NOTES.hint(hint)} ${NOTES.handler}` : NOTES.handler)
  }

  why(scan: ModuleScan, name: string): PortableError | undefined {
    return this.staying.get(keyOf(scan, name))?.why
  }

  /** Lets a declaration stay whole. Throws `why` where it can't. */
  keep(scan: ModuleScan, decl: Decl, why: PortableError): void {
    if (why.rule.mistake || this.why(scan, decl.name)) throw why
    if (decl.kind !== 'fn' && decl.kind !== 'const') throw why
    if (decl.kind === 'fn' && !standsAlone(decl.fn)) throw why.and(NOTES.alone)
    const without = this.without(scan, [decl.name])
    if (without) throw why.and(NOTES.either(without))
    this.staying.set(keyOf(scan, decl.name), { scan, decl, why })
    this.changed = true
  }

  /**
   * Under which name code that is compiled still reads `value` after `call` gave it to the JavaScript. A component is
   * always compiled, and most of what it calls changes nothing: there it is a warning. The JavaScript compares what it
   * was given after each call, and answers with an error when that is another.
   */
  again(scan: ModuleScan, call: AnyNode, value: AnyNode, scope: Scope): string | undefined {
    const at = [...scan.locals.values()].find(
      ({ fn, node }) => fn && node.start <= call.start && call.end <= node.end,
    )
    if (!at?.fn) return undefined
    // The props of a component are of the page, which may show them again. Those of a page are its own.
    const called =
      scan.kind === 'module' ||
      ![...scan.exports.values()].includes(at.name) ||
      (at.kind === 'component' &&
        (scan.exports.get('default') !== at.name || this.changes.reaches(scan, at.fn)))
    const constant = (name: string): Constant | undefined => {
      const from = this.origin(scan, name)
      const decl = from?.module?.locals.get(from.local)
      if (!from?.module || decl?.kind !== 'const') return undefined
      const objects = objectTypes(from.module.program)
      return { type: typeOf(asNode(decl.node.id)), init: asNode(decl.node.init), objects }
    }
    const reads = new Reads(at.fn, objectTypes(scan.program), scope, called, constant)
    const again = reads.again(value, call)
    if (again === undefined || at.kind !== 'component') return again
    const { line, column } = position(scan.source, call.start)
    const code = scan.source.slice(call.start, call.end).replace(/\s+/g, ' ')
    const shown = code.length > LONGEST_SHOWN ? `${code.slice(0, LONGEST_SHOWN)}…` : code
    this.warnings.add(`${scan.file}:${line}:${column}: ${NOTES.copy(shown, again)}`)
    return undefined
  }

  /** The parameters that a function which stays changes. */
  changesOf(scan: ModuleScan, decl: Decl): ReadonlySet<number> {
    return this.changes.parameters(scan, decl)
  }

  /** Why nothing but a route that stays can use a declaration. */
  unfit(scan: ModuleScan, name: string): PortableError | undefined {
    return this.unusable.get(keyOf(scan, name))
  }

  /** Leaves a declaration that can't stay by itself to the routes that stay. The build stops if none uses it. */
  leave(scan: ModuleScan, decl: Decl, why: PortableError): void {
    if (why.rule.mistake) throw why
    this.unusable.set(keyOf(scan, decl.name), why)
    this.changed = true
  }

  /**
   * The body of a handler: what `emit` makes, or a call of the JavaScript with the request, where Rust refuses
   * something in it that no smaller piece takes, or where it keeps what a package gives in a variable.
   */
  route(scan: ModuleScan, decl: Decl, kind: 'endpoint' | 'load', emit: () => string): string {
    let code: string | undefined
    let why: PortableError | undefined
    try {
      code = emit()
      why = this.kept(scan, decl)
      if (!why || this.keepsState(scan, decl)) return code
    } catch (error) {
      if (!(error instanceof PortableError) || error.rule.mistake) throw error
      why = error
    }
    const { fn } = decl
    if (!fn) throw why
    const label = exportOf(scan, decl)
    const itself = isItself(decl)
    const uses = itself ? [decl.name] : [...usedNames(fn)]
    const without = standsAlone(fn) ? this.without(scan, uses, fn) : NOTES.alone
    if (without !== undefined) {
      if (code !== undefined) return code
      throw why.noted ? why : why.and(NOTES.whole(label, without))
    }
    const id = `${scan.id}#${decl.name}`
    const { line } = position(scan.source, decl.node.start)
    const own = itself ? decl.name : scan.source.slice(fn.start, fn.end)
    const unit: Unit = { id, code: own, label, line, reason: why.reason, route: true }
    this.routes.set(keyOf(scan, decl.name), { scan, decl, unit, uses })
    return `fyrqo::beside::${kind}(${rustStr(id)}, ctx).await`
  }

  /**
   * Lets a function stay whole that keeps what a package gives in a variable: `const price = await stripe.prices…`. It
   * is often an object with methods, which only the JavaScript can hold. State of the module stays in the program.
   */
  holds(scan: ModuleScan, decl: Decl): boolean {
    if (decl.kind !== 'fn' || !standsAlone(decl.fn)) return false
    const why = this.kept(scan, decl)
    if (!why || this.without(scan, [decl.name]) || this.keepsState(scan, decl)) return false
    this.keep(scan, decl, why)
    return true
  }

  /** Why the first thing that a function keeps in a variable stays JavaScript, or `undefined` when none does. */
  private kept(scan: ModuleScan, decl: Decl): PortableError | undefined {
    let why: PortableError | undefined
    if (decl.fn)
      walkCode(decl.fn, (node) => {
        const value = heldIn(node)
        const taken = value && this.taken.get(value.start)
        if (taken?.scan === scan) why ??= taken.why
        return undefined
      })
    return why
  }

  /** Whether code uses state of the module, which belongs to the program. */
  private keepsState(scan: ModuleScan, decl: Decl): boolean {
    const own = this.reached(scan, [decl.name]).filter(ofApp)
    return own.some(({ module, local }) => this.isShared(module, module.locals.get(local)))
  }

  /** The call of an expression that stays, or `undefined` where it can't. */
  expression(
    em: Emitter,
    node: Node,
    scope: Scope,
    scan: ModuleScan,
    why: PortableError,
    unused: boolean,
  ): string | undefined {
    if (why.rule.mistake || !em.fn.async || em.fn.island || em.fn.store) return undefined
    const found = outline(em, node, scope, (name) => this.origin(scan, name), unused)
    if (typeof found !== 'string' && found.uses.some((name) => this.isUnfit(scan, name)))
      return undefined
    const without = typeof found === 'string' ? found : this.without(scan, found.uses)
    if (typeof found === 'string' || without) {
      if (without) this.hints.set(why, without)
      return undefined
    }
    const own = [...usedNames(node)].filter((name) => scope.get(name) && !scope.topLevel(name))
    const changed = this.changes.locals(scan, node, own)
    for (const given of found.given) {
      if (![...usedNames(given)].some((name) => changed.has(name))) continue
      const again = this.again(scan, node, given, scope)
      if (again === undefined) continue
      this.hints.set(why, NOTES.again(again))
      return undefined
    }
    const units = this.expressions.get(scan) ?? []
    this.expressions.set(scan, units)
    const id = `${scan.id}#${units.length}`
    const { line } = position(scan.source, node.start)
    this.used.set(id, found.uses)
    this.nodes.set(id, node)
    this.taken.set(node.start, { scan, why })
    units.push({ id, code: found.code, label: found.label, line, reason: why.reason })
    return `${CALL}(${rustStr(id)}, vec![${found.values.join(', ')}]).await?`
  }

  /**
   * Lets a statement at the top level stay: one that only sets up a package, `dayjs.extend(utc)`. Compiled code can't
   * see that it ran.
   */
  statement(scan: ModuleScan, node: AnyNode, why: PortableError): boolean {
    if (node.type !== 'ExpressionStatement') return false
    const names = [...usedNames(node)]
    const ofPackage = names.some((name) => {
      const from = this.origin(scan, name)
      return from && !from.module && !FRAMEWORK.test(from.source)
    })
    if (!ofPackage || hasJsx(node) || this.without(scan, names)) return false
    const list = this.statements.get(scan) ?? []
    this.statements.set(scan, [...list, { node, names, why }])
    return true
  }

  private isUnfit(scan: ModuleScan, name: string): boolean {
    const from = this.origin(scan, name)
    return !!from?.module && this.unfit(from.module, from.local) !== undefined
  }

  /** What code with these names needs and the JavaScript has not. `route`: the handler that it is, with its request. */
  private without(scan: ModuleScan, names: Iterable<string>, route?: Node): string | undefined {
    const reached = this.reached(scan, names)
    for (const from of reached) {
      const why = missing(from, route !== undefined)
      if (why) return why
    }
    if (!route) return undefined
    const all = [route, ...reached.filter(ofApp).map((from) => codeOf(from.module, from.local))]
    return all.some((code) => code && takesTransaction(code)) ? NOTES.transaction : undefined
  }

  /** What the JavaScript is made of, or `undefined` where nothing stays. `compiled`: the program. */
  result(modules: readonly ModuleScan[], compiled: string): Staying | undefined {
    const units = this.units(modules, compiled)
    this.checkUnusable()
    const [first] = [...this.statements.values()].flat()
    // A package that nothing uses on the server needs no JavaScript there: the statement is what stops the build.
    if (units.size === 0) {
      if (first) throw first.why
      return undefined
    }
    this.checkShared(modules, units)
    const names = new Map<ModuleScan, Set<string>>()
    for (const { scan, uses } of this.users(units))
      for (const from of this.reached(scan, uses))
        if (from.module) {
          const of = names.get(from.module) ?? new Set()
          names.set(from.module, of.add(from.local))
        }
    const statements = new Map(
      [...this.statements].map(([scan, list]) => [scan, list.map((s) => s.node)]),
    )
    const kept = { names, statements, units }
    return {
      units: new Map([...units].map(([scan, list]) => [scan.file, list])),
      // A package is set up before anything uses it.
      load: [...new Set([...statements.keys(), ...units.keys()])].map((scan) => scan.file),
      sources: new Map(modules.map((m) => [m.file, besideSource(m, kept, this.resolve)])),
    }
  }

  /** All code that runs as JavaScript, with the names of its module that it uses. */
  private users(units: Map<ModuleScan, Unit[]>) {
    const calls = [...units].flatMap(([scan, list]) =>
      list.map((unit) => ({
        scan,
        uses: this.usesOf(scan, unit),
        by: unit.label,
        node: this.nodeOf(scan, unit),
        handler: unit.route === true,
      })),
    )
    const loads = [...this.statements].flatMap(([scan, list]) =>
      list.map(({ names, node }) => ({
        scan,
        uses: names,
        by: scan.source.slice(node.start, node.end),
        node,
        handler: false,
      })),
    )
    return [...calls, ...loads]
  }

  /** Stops the build at code that Rust refuses, unless only routes use it that stay. */
  private checkUnusable(): void {
    if (this.unusable.size === 0) return
    const used = new Set(
      [...this.routes.values()].flatMap(({ scan, uses }) =>
        this.reached(scan, uses)
          .filter(ofApp)
          .map((from) => keyOf(from.module, from.local)),
      ),
    )
    for (const [key, why] of this.unusable) if (!used.has(key)) throw why
  }

  /**
   * Stops the build where the loaders of a route work on the same part of its request at once, and one of them has a copy
   * of it: a loader that stays gets `ctx.locals`, the session and the cookies as they are when it begins.
   */
  checkTogether(loaders: readonly { scan: ModuleScan; name: string }[]): void {
    const stays = (l: (typeof loaders)[number]): boolean => this.routes.has(keyOf(l.scan, l.name))
    if (loaders.length < 2 || !loaders.some(stays)) return
    const all = loaders.map((l) => ({ ...l, stays: stays(l), use: this.useOf(l.scan, l.name) }))
    for (const a of all.filter((l) => l.stays))
      for (const b of all) {
        const shared = a === b ? undefined : meet(a.use, b.use)
        const decl = shared && a.scan.locals.get(a.name)
        if (!decl) continue
        const refusal = BESIDE.together(shared, b.scan.id)
        throw new PortableError(refusal, a.scan.file, a.scan.source, decl.node.start)
      }
  }

  private useOf(scan: ModuleScan, name: string): Use {
    const all: Use = { reads: new Set(), writes: new Set() }
    for (const { module, local } of this.reached(scan, [name]).filter(ofApp)) {
      const code = codeOf(module, local)
      if (!code) continue
      const use = useOf(code, (name) => {
        const from = this.origin(module, name)
        // A client that is made here is the package's too: `const auth = betterAuth(…)`.
        return !!from && (!from.module || this.why(from.module, from.local) !== undefined)
      })
      for (const read of use.reads) all.reads.add(read)
      for (const write of use.writes) all.writes.add(write)
    }
    return all
  }

  private usesOf(scan: ModuleScan, { id, route }: Unit): readonly string[] {
    const name = id.slice(id.lastIndexOf('#') + 1)
    return route ? (this.routes.get(keyOf(scan, name))?.uses ?? []) : (this.used.get(id) ?? [name])
  }

  /** The units of each module that has some. An attempt that was given up left some that the program never calls. */
  private units(modules: readonly ModuleScan[], compiled: string): Map<ModuleScan, Unit[]> {
    const out = new Map<ModuleScan, Unit[]>()
    for (const scan of modules) {
      const whole = [...this.staying.values()]
        .filter((s) => s.scan === scan && s.decl.kind === 'fn')
        .map(({ decl, why }) => ({
          id: `${scan.id}#${decl.name}`,
          code: decl.of ? `(...all) => ${decl.of.path}(...all)` : decl.name,
          label: `${decl.of?.path ?? decl.name}()`,
          line: position(scan.source, decl.node.start).line,
          reason: why.reason,
        }))
      const called = [...whole, ...(this.expressions.get(scan) ?? [])].filter(({ id }) =>
        compiled.includes(`${CALL}(${rustStr(id)},`),
      )
      const routes = [...this.routes.values()].filter((r) => r.scan === scan).map((r) => r.unit)
      const all = [...routes, ...called]
      if (all.length > 0) out.set(scan, all)
    }
    return out
  }

  /** Where a name of `scan` comes from. */
  private origin(scan: ModuleScan, name: string): Exported | undefined {
    if (scan.locals.has(name)) return { module: scan, local: name }
    const from = importOf(scan, name)
    if (!from) return undefined
    const target = this.resolve(scan, from.source)
    return target ? exported(target, from.imported, this.resolve) : from
  }

  /** All that code with these names uses, through the app's own functions and constants. */
  private reached(scan: ModuleScan, names: Iterable<string>): Exported[] {
    const out: Exported[] = []
    const seen = new Set<string>()
    const waiting = [...names].map((name) => ({ scan, name }))
    for (const at of waiting) {
      const from = this.origin(at.scan, at.name)
      if (!from) continue
      const key = from.module ? keyOf(from.module, from.local) : `${from.source}\0${from.imported}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(from)
      const code = from.module && codeOf(from.module, from.local)
      // `users.find` is called there as a member of its object.
      const object = from.module?.locals.get(from.local)?.of?.name
      if (from.module && object) waiting.push({ scan: from.module, name: object })
      if (from.module && code)
        for (const name of usedNames(code)) waiting.push({ scan: from.module, name })
    }
    return out
  }

  /** The code of a unit as it was written. */
  private nodeOf(scan: ModuleScan, { id }: Unit): AnyNode | undefined {
    return this.nodes.get(id) ?? scan.locals.get(id.slice(id.lastIndexOf('#') + 1))?.fn
  }

  /**
   * Once nothing more is found: lets a constant stay that code beside the program changes in place, `todos.push(todo)`,
   * and with it all that reads it.
   */
  settle(modules: readonly ModuleScan[], compiled: string): void {
    // An error of the JavaScript comes without its class, so a class of errors is in one of the two only.
    for (const { scan, uses } of this.users(this.units(modules, compiled)))
      for (const { module, local } of this.reached(scan, uses).filter(ofApp)) {
        const decl = module.locals.get(local)
        if (decl?.error && decl.refused && !this.why(module, local))
          this.keep(module, decl, decl.refused)
      }
    if (this.changed) return
    const byFile = new Map(modules.map((scan) => [scan.file, scan]))
    const changed = new Map<string, Shared>()
    for (const { scan, node, by, handler } of this.users(this.units(modules, compiled)))
      for (const key of node ? this.changes.constants(scan, node, handler) : []) {
        const [file = '', name = ''] = key.split('\0')
        const of = byFile.get(file)
        const decl = of?.locals.get(name)
        const fixed = decl?.init && isFixed(decl.init, new Scope())
        if (of && decl?.kind === 'const' && !fixed && !this.why(of, name) && !changed.has(key))
          changed.set(key, { scan: of, decl, by })
      }
    for (const both of this.compiledUses(modules, changed))
      this.keep(both.scan, both.decl, this.sharedError(both, 'changes'))
  }

  /** Stops the build where a value would live twice: a `let`, or a constant that no two processes make the same. */
  private checkShared(modules: readonly ModuleScan[], units: Map<ModuleScan, Unit[]>): void {
    const kept = new Map<string, Shared>()
    for (const { scan, uses, by } of this.users(units))
      for (const { module, local } of this.reached(scan, uses).filter(ofApp)) {
        const decl = module.locals.get(local)
        if (!decl || this.why(module, decl.name)) continue
        if (this.isShared(module, decl))
          kept.set(keyOf(module, decl.name), { scan: module, decl, by })
      }
    for (const both of this.compiledUses(modules, kept)) throw this.sharedError(both, 'uses')
  }

  /** Those of `kept` that the program uses too. */
  private compiledUses(modules: readonly ModuleScan[], kept: ReadonlyMap<string, Shared>) {
    if (kept.size === 0) return []
    const out = new Set<Shared>()
    // From what the runtime calls, through what is compiled: code that only the JavaScript uses keeps nothing.
    const seen = new Set<Decl>()
    const waiting = modules
      .filter((scan) => scan.kind !== 'module')
      .flatMap((scan) => [...scan.locals.values()].map((decl) => ({ scan, decl })))
    for (const { scan, decl } of waiting) {
      const both = kept.get(keyOf(scan, decl.name))
      if (both) out.add(both)
      const code = decl.fn ?? decl.init
      if (!code || seen.has(decl) || this.why(scan, decl.name)) continue
      if (this.routes.has(keyOf(scan, decl.name)) || this.unfit(scan, decl.name)) continue
      seen.add(decl)
      for (const name of usedNames(code)) {
        const from = this.origin(scan, name)
        const next = from?.module?.locals.get(from.local)
        if (from?.module && next) waiting.push({ scan: from.module, decl: next })
      }
    }
    return [...out]
  }

  private sharedError({ scan, decl, by }: Shared, how: 'uses' | 'changes') {
    const refusal: Refusal = BESIDE.shared(decl.name, by.replace(/\(.*$/s, ''), how)
    return new PortableError(refusal, scan.file, scan.source, decl.node.start)
  }

  /** Whether two processes would have two of it: a `let`, or a constant that each makes in its own way. */
  private isShared(scan: ModuleScan, decl: Decl | undefined): boolean {
    if (decl?.kind === 'const') return !this.why(scan, decl.name) && this.differs(scan, decl)
    return decl?.kind === 'state'
  }

  /** Whether a constant can have another value in each process. */
  private differs(scan: ModuleScan, decl: Decl): boolean {
    return this.reached(scan, [decl.name]).some((from) => {
      if (!from.module) return false
      const other = from.module.locals.get(from.local)
      const code = other && (other.fn ?? other.init)
      if (other?.kind === 'state') return true
      return !!code && CHANGING.test(from.module.source.slice(code.start, code.end))
    })
  }
}

/** What a node puts into a variable: `await f()` of `const a = await f()` and of `a = await f()`. */
function heldIn(node: AnyNode): AnyNode | undefined {
  const value =
    node.type === 'VariableDeclarator'
      ? asNode(node.init)
      : node.type === 'AssignmentExpression'
        ? asNode(node.right)
        : undefined
  return value && unwrapTs(value)
}

/** Whether a function gets all that it uses by its parameters and its module: no `this`, no `arguments`. */
function standsAlone(fn: Node | undefined): boolean {
  if (!fn || fn.generator || fn.params.some((p: Node) => p.type === 'RestElement')) return false
  let alone = !usedNames(fn).has('arguments')
  walkCode(fn, (node) => {
    if (node.type === 'ThisExpression') alone = false
    return undefined
  })
  return alone
}

/** Whether a function is what its name stands for, not the handler in `route(spec, handler)`. */
function isItself({ node, fn }: Decl): boolean {
  const init = node.type === 'VariableDeclarator' ? asNode(node.init) : undefined
  return !init || unwrapTs(init) === fn
}

const exportOf = (scan: ModuleScan, decl: Decl): string =>
  [...scan.exports].find(([, local]) => local === decl.name)?.[0] ?? decl.name

/** What code calls a function that stays as. */
const stayingBinding = (scan: ModuleScan, d: Decl, changes: ReadonlySet<number>): Binding => ({
  kind: 'fn',
  path: `super::${scan.rust}::${declRust(d)}`,
  async: !!d.async,
  params: d.params ?? 0,
  stays: true,
  ...(changes.size > 0 ? { changes } : {}),
})

/** What a declaration is that is not compiled, or `undefined` for one that is. */
export function bindingBeside(scan: ModuleScan, d: Decl, beside: Beside): Binding | undefined {
  const why = beside.unfit(scan, d.name)
  if (why) return { kind: 'stays', name: d.name, why }
  const stays = beside.why(scan, d.name)
  if (!stays) return undefined
  if (d.kind === 'fn') return stayingBinding(scan, d, beside.changesOf(scan, d))
  const { rule, reason } = stays
  const shared = rule === BESIDE.shared.rule ? { shared: { rule, text: reason } } : {}
  return { kind: 'stays', name: d.name, ...shared }
}

/** The Rust function in place of one that stays: it asks the JavaScript. A constant has none. */
export function stayingFn(scan: ModuleScan, d: Decl, beside?: Beside): string[] {
  if (d.kind !== 'fn' || beside?.unfit(scan, d.name)) return []
  const names = Array.from({ length: d.params ?? 0 }, (_, i) => `p${i}`)
  const params = names.map((name) => `${name}: fyrqo::Value`).join(', ')
  const call = `${CALL}(${rustStr(`${scan.id}#${d.name}`)}, vec![${names.join(', ')}])`
  return [
    // An `error()` or `notFound()` that it returns ends the function that calls it, as one of a compiled function does.
    `pub async fn ${declRust(d)}(${params}) -> fyrqo::Result<fyrqo::Value, ${EXIT}> { fyrqo::answers::given(${call}.await?) }`,
  ]
}

/** What `emit` makes of a declaration, or what stands for it where it stays JavaScript. */
export function orStays(
  scan: ModuleScan,
  d: Decl,
  beside: Beside | undefined,
  emit: () => string[],
): string[] {
  try {
    const code = emit()
    return beside?.holds(scan, d) ? stayingFn(scan, d) : code
  } catch (error) {
    if (!beside || !(error instanceof PortableError)) throw error
    try {
      beside.keep(scan, d, error)
    } catch (why) {
      if (!(why instanceof PortableError)) throw why
      beside.leave(scan, d, why)
      return []
    }
    return stayingFn(scan, d)
  }
}
