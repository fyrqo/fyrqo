/**
 * Code of an app that stays JavaScript beside a Rust program (RFC 0046 §4). It runs in a process of its own, which gets
 * plain data and gives plain data back.
 *
 * What stays is as little as gives the same result: an expression (`marked(text)`), else the function it is in, else the
 * function that calls that one. A constant that Rust can't make (`new Stripe(key)`) stays with the code that uses it.
 */
import { usedNames, walkCode } from '../module-parts.ts'
import type { Refusal } from '../targets/rule.ts'
import { EXIT } from './answers.ts'
import { type Binding, type Emitter, type Node, rustStr, type Scope } from './emit.ts'
import { PortableError, position } from './errors.ts'
import { type Decl, declRust, type EmitOptions, type ModuleScan } from './module.ts'
import { type Outline, outline } from './outline.ts'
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

/** What a function or an expression may use of Fyrqo there: what needs no request and no running server. */
const WITHOUT_REQUEST: ReadonlyMap<string, readonly string[]> = new Map([
  ['fyrqo/server', ['error', 'notFound', 'redirect', 'sleep']],
])
const usableThere = ({ source, imported }: { source: string; imported: string }): boolean =>
  /^(@?fyrqo(\/|$)|rust:)/.test(source)
    ? source === 'fyrqo/schema' || WITHOUT_REQUEST.get(source)?.includes(imported) === true
    : true

/** What gives another value each time, so two processes don't have the same. */
const CHANGING = /\b(Date|crypto|performance)\b|\bMath\s*\.\s*random\b/

/** Why something can't stay JavaScript either, for the message that stops the build. */
export const NOTES = {
  alone:
    "It can't stay JavaScript beside the program either: a function with `this`, `arguments` or `...rest` is not called from there.",
  request: ({ source, imported }: { source: string; imported: string }): string =>
    `It can't stay JavaScript beside the program either: \`${imported}\` of "${source}" needs the request or the server. Pass on what it gives.`,
  handler:
    'Put this into a function of its own that takes and gives plain data: such a function can stay JavaScript beside the program.',
}

const keyOf = (scan: ModuleScan, name: string): string => `${scan.file}\0${name}`

/** What stays JavaScript in one app. The app is compiled again until nothing more is found. */
export class Beside {
  /** The functions and constants that stay whole, by module and name. */
  private readonly staying = new Map<string, { scan: ModuleScan; decl: Decl; why: PortableError }>()
  private readonly expressions = new Map<ModuleScan, Unit[]>()
  /** The names that each expression uses, by the id of its unit. */
  private readonly used = new Map<string, readonly string[]>()
  /** Something was found that other modules have to know. */
  changed = false

  constructor(private readonly resolve: EmitOptions['resolve']) {}

  /** Starts a round: what stays whole is known from the last one, expressions are found anew. */
  round(): void {
    this.changed = false
    this.expressions.clear()
  }

  why(scan: ModuleScan, name: string): PortableError | undefined {
    return this.staying.get(keyOf(scan, name))?.why
  }

  /** Lets a declaration stay whole. Throws `why` where it can't. */
  keep(scan: ModuleScan, decl: Decl, why: PortableError): void {
    if (why.rule.mistake || this.why(scan, decl.name)) throw why
    if (decl.kind !== 'fn' && decl.kind !== 'const') throw why
    if (decl.kind === 'fn' && !standsAlone(decl.fn)) throw why.and(NOTES.alone)
    for (const from of this.reached(scan, [decl.name]))
      if (!from.module && !usableThere(from)) throw why.and(NOTES.request(from))
    this.staying.set(keyOf(scan, decl.name), { scan, decl, why })
    this.changed = true
  }

  /** The call of an expression that stays, or `undefined` where it can't. */
  expression(em: Emitter, node: Node, scope: Scope, scan: ModuleScan, why: PortableError) {
    if (why.rule.mistake || !em.fn.async || em.fn.island || em.fn.store) return undefined
    const found: Outline | undefined = outline(em, node, scope, (name) => this.origin(scan, name))
    if (!found) return undefined
    for (const from of this.reached(scan, found.uses))
      if (!from.module && !usableThere(from)) return undefined
    const units = this.expressions.get(scan) ?? []
    this.expressions.set(scan, units)
    const id = `${scan.id}#${units.length}`
    const { line } = position(scan.source, node.start)
    this.used.set(id, found.uses)
    units.push({ id, code: found.code, label: found.label, line, reason: why.reason })
    return `fyrqo::beside::call(${rustStr(id)}, vec![${found.values.join(', ')}]).await?`
  }

  /** The units of each module that has some, and the state that both sides would keep. */
  units(modules: readonly ModuleScan[]): Map<ModuleScan, Unit[]> {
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
      const all = [...whole, ...(this.expressions.get(scan) ?? [])]
      if (all.length > 0) out.set(scan, all)
    }
    this.checkShared(modules, out)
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
    for (const [scan, list] of units)
      for (const unit of list) {
        const own = scan.locals.get(unit.code)
        const names = own ? [own.name] : (this.used.get(unit.id) ?? [])
        for (const from of this.reached(scan, names)) {
          const module = from.module
          const decl = module?.locals.get(from.local)
          if (!module || !decl || this.why(module, decl.name)) continue
          if (decl.kind === 'state' || (decl.kind === 'const' && this.differs(module, decl)))
            kept.set(keyOf(module, decl.name), { scan: module, decl, by: unit.label })
        }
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
  const call = `fyrqo::beside::call(${rustStr(`${scan.id}#${d.name}`)}, vec![${names.join(', ')}])`
  return [
    `pub async fn ${declRust(d)}(${params}) -> fyrqo::Result<fyrqo::Value, ${EXIT}> { Ok(${call}.await?) }`,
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
    return emit()
  } catch (error) {
    if (!beside || !(error instanceof PortableError)) throw error
    beside.keep(scan, d, error)
    return stayingFn(scan, d)
  }
}
