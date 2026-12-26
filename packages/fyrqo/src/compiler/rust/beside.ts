/**
 * Code of an app that stays JavaScript beside a Rust program (RFC 0046 §4). It runs in a process of its own, which gets
 * plain data and gives plain data back.
 *
 * What stays is as little as gives the same result: an expression (`marked(text)`), else the function it is in, else the
 * function that calls that one. A constant that Rust can't make (`new Stripe(key)`) stays with the code that uses it.
 */
import { type AnyNode, asNode, unwrapTs } from '../ast.ts'
import { usedNames, walkCode } from '../module-parts.ts'
import type { Refusal } from '../targets/rule.ts'
import { EXIT } from './answers.ts'
import { besideSource } from './beside-source.ts'
import { type Binding, type Emitter, type Node, rustStr, type Scope } from './emit.ts'
import { PortableError, position } from './errors.ts'
import { type Decl, declRust, type EmitOptions, type ModuleScan } from './module.ts'
import { outline } from './outline.ts'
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
}

/** What the JavaScript may use of Fyrqo: what needs no request and no running server. */
const WITHOUT_REQUEST: ReadonlyMap<string, readonly string[]> = new Map([
  ['fyrqo/server', ['error', 'notFound', 'redirect', 'sleep']],
])
const FRAMEWORK = /^(@?fyrqo(\/|$)|rust:)/
/** A path of the app that names no module (an image, a file that isn't there), or an alias, which may name one. */
const UNKNOWN = /^([./#~$]|@\/)/

/** What gives another value each time, so two processes don't have the same. */
const CHANGING = /\b(Date|crypto|performance)\b|\bMath\s*\.\s*random\b/

/** Why something can't stay JavaScript either, for the message that stops the build. */
export const NOTES = {
  alone:
    "It can't stay JavaScript beside the program either: a function with `this`, `arguments` or `...rest` is not called from there.",
  either: (why: string): string => `It can't stay JavaScript beside the program either: ${why}`,
  hint: (why: string): string => `It can't stay JavaScript as it is: ${why}.`,
  handler:
    'Put this into a function of its own that takes and gives plain data: such a function can stay JavaScript beside the program.',
}

/** Why the JavaScript can't use what a name stands for, or `undefined` where it can. */
function missing(from: Exported): string | undefined {
  if (from.module) {
    const decl = from.module.locals.get(from.local)
    const code = decl && (decl.fn ?? decl.init)
    return code && hasJsx(code)
      ? `\`${from.local}\` makes HTML. Let it give the data, and make the HTML where it is used.`
      : undefined
  }
  const { source, imported } = from
  const name = `\`${imported}\` of "${source}"`
  if (FRAMEWORK.test(source))
    return source === 'fyrqo/schema' || WITHOUT_REQUEST.get(source)?.includes(imported)
      ? undefined
      : `${name} needs the request or the server. Pass on what it gives.`
  return UNKNOWN.test(source) && !/^\..*\.json$/.test(source)
    ? `${name} is no module that it can load.`
    : undefined
}

function hasJsx(code: Node): boolean {
  let found = false
  walkCode(code, (node) => {
    if (/^JSX(Element|Fragment)$/.test(node.type)) found = true
    return found ? false : undefined
  })
  return found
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
  /** Something was found that other modules have to know. */
  changed = false

  constructor(private readonly resolve: EmitOptions['resolve']) {}

  /** Starts a round: what stays whole is known from the last one, expressions are found anew. */
  round(): void {
    this.changed = false
    this.expressions.clear()
    this.statements.clear()
    this.used.clear()
    this.taken.clear()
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
   * Lets a function stay whole that keeps what a package gives in a variable: `const price = await stripe.prices…`. It
   * is often an object with methods, which only the JavaScript can hold. State of the module stays in the program.
   */
  holds(scan: ModuleScan, decl: Decl): boolean {
    if (decl.kind !== 'fn' || !decl.fn || !standsAlone(decl.fn)) return false
    let why: PortableError | undefined
    walkCode(decl.fn, (node) => {
      const value = heldIn(node)
      const taken = value && this.taken.get(value.start)
      if (taken?.scan === scan) why ??= taken.why
      return undefined
    })
    if (!why || this.without(scan, [decl.name])) return false
    const own = this.reached(scan, [decl.name]).filter(ofApp)
    if (own.some(({ module, local }) => this.isShared(module, module.locals.get(local))))
      return false
    this.keep(scan, decl, why)
    return true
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
    const without = typeof found === 'string' ? found : this.without(scan, found.uses)
    if (typeof found === 'string' || without) {
      if (without) this.hints.set(why, without)
      return undefined
    }
    const units = this.expressions.get(scan) ?? []
    this.expressions.set(scan, units)
    const id = `${scan.id}#${units.length}`
    const { line } = position(scan.source, node.start)
    this.used.set(id, found.uses)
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

  private without(scan: ModuleScan, names: Iterable<string>): string | undefined {
    for (const from of this.reached(scan, names)) {
      const why = missing(from)
      if (why) return why
    }
    return undefined
  }

  /** What the JavaScript is made of, or `undefined` where nothing stays. `compiled`: the program. */
  result(modules: readonly ModuleScan[], compiled: string): Staying | undefined {
    const units = this.units(modules, compiled)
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
        uses: this.used.get(unit.id) ?? [unit.code],
        by: unit.label,
      })),
    )
    const loads = [...this.statements].flatMap(([scan, list]) =>
      list.map(({ names, node }) => ({
        scan,
        uses: names,
        by: scan.source.slice(node.start, node.end),
      })),
    )
    return [...calls, ...loads]
  }

  /** The units of each module that has some. An attempt that was given up left some that the program never calls. */
  private units(modules: readonly ModuleScan[], compiled: string): Map<ModuleScan, Unit[]> {
    const out = new Map<ModuleScan, Unit[]>()
    for (const scan of modules) {
      const whole = [...this.staying.values()]
        .filter((s) => s.scan === scan && s.decl.kind === 'fn')
        .map(({ decl, why }) => ({
          id: `${scan.id}#${decl.name}`,
          code: decl.name,
          label: `${decl.name}()`,
          line: position(scan.source, decl.node.start).line,
          reason: why.reason,
        }))
      const all = [...whole, ...(this.expressions.get(scan) ?? [])].filter(({ id }) =>
        compiled.includes(`${CALL}(${rustStr(id)},`),
      )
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
      const decl = from.module?.locals.get(from.local)
      const code = decl && (decl.fn ?? decl.init)
      if (from.module && code)
        for (const name of usedNames(code)) waiting.push({ scan: from.module, name })
    }
    return out
  }

  /** Stops the build where a value would live twice: a `let`, or a constant that no two processes make the same. */
  private checkShared(modules: readonly ModuleScan[], units: Map<ModuleScan, Unit[]>): void {
    const kept = new Map<string, { scan: ModuleScan; decl: Decl; by: string }>()
    for (const { scan, uses, by } of this.users(units))
      for (const { module, local } of this.reached(scan, uses).filter(ofApp)) {
        const decl = module.locals.get(local)
        if (!decl || this.why(module, decl.name)) continue
        if (this.isShared(module, decl))
          kept.set(keyOf(module, decl.name), { scan: module, decl, by })
      }
    // From what the runtime calls, through what is compiled: code that only the JavaScript uses keeps nothing.
    const seen = new Set<Decl>()
    const waiting = modules
      .filter((scan) => scan.kind !== 'module')
      .flatMap((scan) => [...scan.locals.values()].map((decl) => ({ scan, decl })))
    for (const { scan, decl } of waiting) {
      const both = kept.get(keyOf(scan, decl.name))
      if (both) throw this.sharedError(both)
      const code = decl.fn ?? decl.init
      if (!code || seen.has(decl) || this.why(scan, decl.name)) continue
      seen.add(decl)
      for (const name of usedNames(code)) {
        const from = this.origin(scan, name)
        const next = from?.module?.locals.get(from.local)
        if (from?.module && next) waiting.push({ scan: from.module, decl: next })
      }
    }
  }

  private sharedError({ scan, decl, by }: { scan: ModuleScan; decl: Decl; by: string }) {
    const refusal: Refusal = BESIDE.shared(decl.name, by.replace(/\(.*$/s, ''))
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

/** What code calls a function that stays as. */
export const stayingBinding = (scan: ModuleScan, d: Decl): Binding => ({
  kind: 'fn',
  path: `super::${scan.rust}::${declRust(d)}`,
  async: !!d.async,
  params: d.params ?? 0,
  stays: true,
})

/** The Rust function in place of one that stays: it asks the JavaScript. A constant has none. */
export function stayingFn(scan: ModuleScan, d: Decl): string[] {
  if (d.kind !== 'fn') return []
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
    beside.keep(scan, d, error)
    return stayingFn(scan, d)
  }
}
