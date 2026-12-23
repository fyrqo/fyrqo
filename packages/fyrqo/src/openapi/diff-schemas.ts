/**
 * Compares two schemas of the same place in two OpenAPI documents (`diff.ts`). A schema is a set of alternatives, one
 * when it has no union. What a client could send must still be taken: every old alternative needs a new one. What it
 * receives must be something it could receive before: every new alternative needs an old one. What can't be shown to
 * fit is breaking. Two schemas with a name are compared once, so the work grows with the documents.
 */
import {
  type Alternative,
  about,
  common,
  covers,
  fits,
  has,
  isMax,
  kinds,
  LIMITS,
  type Node,
  node,
  open,
  type Shape,
  Shapes,
  sure,
  text,
} from './shapes.ts'

type Json = Record<string, unknown>

/** Which way a schema's values go: sent by the client, or received by it. */
export type Direction = 'request' | 'response'

interface Change {
  breaking: boolean
  at: string
  change: string
}
/** Two schemas, and what changed between them. Those inside that have a name are only named there. */
interface Pair {
  a: Node
  b: Node
  found?: Found
}
interface Found {
  changes: Change[]
  inside: { at: string; a: Node; b: Node; pair?: Pair }[]
}

/** How much a comparison of two documents looks at, in schemas and fields. What is left then counts as breaking. */
const LIMIT = 1_000_000
/** What a look at types and single values counts. */
const QUICK = 0.1
/** How many changes one body reports, breaking or not. */
const LINES = 100
const TOO_LARGE = 'too large to compare'

/** The side that the values come from, and the side that must take them. */
const turn = <T>(dir: Direction, a: T, b: T): [T, T] => (dir === 'request' ? [a, b] : [b, a])

export class SchemaDiff {
  private readonly a: Shapes
  private readonly b: Shapes
  /** Whether what a `$ref` names is the same on both sides, with all that it names in turn. */
  private readonly known = new Map<string, boolean>()
  private readonly pairs = new Map<string, Pair>()
  private found: Found = { changes: [], inside: [] }
  private steps = 0

  constructor(
    before: Json,
    after: Json,
    private readonly report: (breaking: boolean, at: string, change: string) => void,
    private readonly limit = LIMIT,
  ) {
    this.a = new Shapes(before, limit)
    this.b = new Shapes(after, limit)
  }

  /** Reports what changed between the schemas of a parameter or a body: a pair of named ones once, at its nearest place. */
  compare(before: unknown, after: unknown, dir: Direction, at: string): void {
    const [a, b] = [node(before), node(after)]
    if (this.same(a, b)) return
    const places = [{ at, pair: this.pair(a, b, dir) }]
    const seen = new Set<Pair>()
    const more = { breaking: -LINES, other: -LINES }
    for (const { at, pair } of places) {
      if (seen.has(pair)) continue
      seen.add(pair)
      pair.found ??= this.collect(() => this.schemas(pair.a, pair.b, dir, ''))
      for (const c of pair.found.changes)
        if (more[c.breaking ? 'breaking' : 'other']++ < 0)
          this.report(c.breaking, at + c.at, c.change)
      for (const next of pair.found.inside) {
        next.pair ??= this.pair(next.a, next.b, dir)
        places.push({ at: at + next.at, pair: next.pair })
      }
    }
    if (more.breaking > 0) this.report(true, at, `${more.breaking} more changes inside`)
    if (more.other > 0) this.report(false, at, `${more.other} more changes inside`)
  }

  private pair(a: Node, b: Node, dir: Direction): Pair {
    const key = `${dir} ${this.a.text(a)} ${this.b.text(b)}`
    const pair = this.pairs.get(key) ?? { a, b }
    this.pairs.set(key, pair)
    return pair
  }

  /** Runs a comparison and returns what it found, apart from the rest. */
  private collect(run: () => void): Found {
    const before = this.found
    const found: Found = { changes: [], inside: [] }
    this.found = found
    run()
    this.found = before
    // Two alternatives can lead to the same line.
    const lines = new Map(found.changes.map((c) => [`${c.breaking} ${c.at}: ${c.change}`, c]))
    return { changes: [...lines.values()], inside: found.inside }
  }

  private add(breaking: boolean, at: string, change: string): void {
    this.found.changes.push({ breaking, at, change })
  }

  /** A change that narrows or widens what a value may be: breaking in one direction only. */
  private range(dir: Direction, narrower: boolean, at: string, change: string): void {
    this.add(narrower === (dir === 'request'), at, change)
  }

  private full(): boolean {
    return this.steps + this.a.work + this.b.work > this.limit
  }

  /** Whether two schemas say the same in the same words, and so do all that they name. */
  private same(a: Node, b: Node): boolean {
    const words = this.a.text(a)
    return words === this.b.text(b) && refs(words).every((ref) => this.unchanged(ref))
  }

  private unchanged(ref: string): boolean {
    const all = new Set([ref])
    for (const one of all) {
      const known = this.known.get(one)
      if (known) continue
      const words = known === undefined ? this.a.behind(one) : ''
      if (known === false || words !== this.b.behind(one)) {
        this.known.set(ref, false).set(one, false)
        return false
      }
      for (const next of refs(words)) all.add(next)
    }
    for (const one of all) this.known.set(one, true)
    return true
  }

  /** Two schemas of the same place inside others. With a name, or put together from several, they wait their turn. */
  private inside(a: Node, b: Node, dir: Direction, at: string): void {
    this.steps++
    if (this.same(a, b)) return
    const waits = (n: Node): boolean => typeof n === 'object' && ('$ref' in n || 'allOf' in n)
    if (waits(a) || waits(b)) this.found.inside.push({ at, a, b })
    else this.schemas(a, b, dir, at)
  }

  private schemas(a: Node, b: Node, dir: Direction, at: string): void {
    if (this.full()) {
      this.add(true, at, TOO_LARGE)
      return
    }
    const [x, y] = [this.a.shape(a), this.b.shape(b)]
    if (x.union || y.union) this.unions(this.a.alternatives(a), this.b.alternatives(b), dir, at)
    else this.shapes(x, y, dir, at)
  }

  private unions(a: Alternative[], b: Alternative[], dir: Direction, at: string): void {
    const [from, to] = turn(dir, a, b)
    const [lost, won] = turn(dir, 'removed', 'added')
    const free = new Set(to)
    const alone: Alternative[] = []
    for (const f of from) {
      if (this.full()) {
        this.add(true, at, TOO_LARGE)
        return
      }
      const { values } = f.shape
      const takes = (x: Shape): boolean =>
        !x.values && values?.every((v) => v !== null && sure(x, v)) === true
      const t = values ? to.find((x) => takes(x.shape)) : this.closest(f, to, free, dir)
      if (t) {
        free.delete(t)
        const [x, y] = turn(dir, f, t)
        const where = at + (y.at || x.at)
        const { changes } = this.found
        const n = changes.length
        if (x.node !== undefined && y.node !== undefined) this.inside(x.node, y.node, dir, where)
        else this.shapes(x.shape, y.shape, dir, where)
        if (!changes.slice(n).some((c) => c.breaking) && !this.only(f, t, dir))
          this.add(true, where, 'can match another branch of oneOf as well')
      } else if (values) {
        this.steps += QUICK * to.length * values.length
        for (const v of values) {
          const one = { ...f, shape: { ...f.shape, values: [v] } }
          if (!to.some((t) => sure(t.shape, v) && this.only(one, t, dir)))
            this.add(true, at, `${lost} the value ${text(v)}`)
        }
      } else alone.push(f)
    }
    this.list(alone, true, at, lost)
    for (const t of free)
      for (const v of t.shape.values ?? [])
        if (!from.some((f) => sure(f.shape, v))) this.add(false, at, `${won} the value ${text(v)}`)
    const added = [...free].filter((t) => !t.shape.values)
    this.list(added, false, at, won)
  }

  /** Alternatives that only one side has. */
  private list(all: Alternative[], breaking: boolean, at: string, what: string): void {
    for (const x of all)
      if (!x.key) this.add(breaking, at, `${what} the type ${says(kinds(x.shape))}`)
    for (const key of ['oneOf', 'anyOf']) {
      const branches = new Set(all.flatMap((x) => (x.key === key ? [x.at] : [])))
      if (branches.size) this.add(breaking, at, `${key}: ${what} ${branches.size} branch(es)`)
    }
  }

  /** The alternative to compare one with: that of the same name, else the one with the fewest changes that break. */
  private closest(
    f: Alternative,
    to: Alternative[],
    free: Set<Alternative>,
    dir: Direction,
  ): Alternative | undefined {
    const near = to.filter((t) => !this.apart(f.shape, t.shape, dir))
    const named = (t: Alternative): boolean => f.name !== undefined && f.name === t.name
    const all = [near.filter(named), to.filter(named), near].find((some) => some.length) ?? []
    if (all.length < 2) return all[0]
    let best = all[0]
    let least = Number.POSITIVE_INFINITY
    for (const t of all) {
      if (this.full()) break
      const [a, b] = turn(dir, f.shape, t.shape)
      const { changes, inside } = this.collect(() => this.shapes(a, b, dir, ''))
      const other = inside.filter((p) => this.a.text(p.a) !== this.b.text(p.b)).length
      const breaking = changes.filter((c) => c.breaking).length + other
      const cost = breaking * 1000 + changes.length + (free.has(t) ? 0 : 0.5)
      if (cost < least) [best, least] = [t, cost]
    }
    return best
  }

  /** Whether no value can be of both: other types or values, or a field that only one of them can have or have so. */
  private apart(f: Shape, t: Shape, dir: Direction, fields = true): boolean {
    this.steps += QUICK
    const none = (s: Shape, other: Shape): boolean =>
      s.values?.every((v) => fits(other, v) === false) === true ||
      (other.others === false &&
        !other.patterns.size &&
        [...s.required].some((k) => !other.fields.has(k)))
    if (common(kinds(f), kinds(t))?.length === 0 || none(f, t) || none(t, f)) return true
    if (!fields || this.full()) return false
    const [F, T] = turn(dir, this.a, this.b)
    return [...f.fields].some(([k, mine]) => {
      const other = t.fields.get(k)
      if (other === undefined || !(f.required.has(k) || t.required.has(k))) return false
      this.steps++
      const theirs = T.alternatives(other)
      return F.alternatives(mine).every((x) =>
        theirs.every((y) => this.apart(x.shape, y.shape, dir, false)),
      )
    })
  }

  /**
   * Whether a value of `f` fits no other branch of a `oneOf` around `t`: it would be refused then. A branch that
   * stood beside `f` already, and did not change, is no news.
   */
  private only(f: Alternative, t: Alternative, dir: Direction): boolean {
    const { shape, rivals } = f
    /** Whether it asks for a field that a value of `f` does not have. */
    const asks = (s: Shape): boolean =>
      !open(shape) && [...s.required].some((k) => !shape.fields.has(k) && !shape.required.has(k))
    return t.rivals.every(
      (r) =>
        r.all.every((x) => asks(x.shape) || this.apart(shape, x.shape, dir)) ||
        rivals.some((g) => this.same(...turn(dir, g.node, r.node))),
    )
  }

  /** Two alternatives. */
  private shapes(a: Shape, b: Shape, dir: Direction, at: string): void {
    const [from, to] = turn(dir, a, b)
    const types = common(kinds(a), kinds(b))
    if (!from.values || !to.values) {
      this.types(a, b, dir, at)
      // With no type in common, or any on the one side only, the rest says nothing more.
      if (types?.length === 0 || (!kinds(from) && kinds(to))) return
    }
    this.rules(a, b, dir, at)
    if (from.values || to.values) {
      this.values(from, to, dir, at)
      // Each value was tried, but for the fields and items of one.
      if (!from.values?.some((v) => typeof v === 'object' && v !== null)) return
    }
    for (const k of LIMITS.keys()) {
      const [x, y] = [a.limits.get(k), b.limits.get(k)]
      if (x === y || !about(k, kinds(from))) continue
      const narrower = y !== undefined && (x === undefined || (isMax(k) ? y < x : y > x))
      this.range(dir, narrower, at, `${k} ${x ?? 'none'} → ${y ?? 'none'}`)
    }
    for (const k of new Set([...a.parts.keys(), ...b.parts.keys()]))
      this.inside(a.parts.get(k) ?? true, b.parts.get(k) ?? true, dir, at + k)
    if (covers(types, 'object')) this.object(a, b, dir, at)
    if (!covers(types, 'array')) return
    for (let i = 0; i < Math.max(a.tuple.length, b.tuple.length); i++)
      this.inside(a.tuple[i] ?? a.items, b.tuple[i] ?? b.items, dir, `${at}[${i}]`)
    this.inside(a.items, b.items, dir, `${at}[]`)
  }

  private types(old: Shape, now: Shape, dir: Direction, at: string): void {
    const [a, b] = [kinds(old), kinds(now)]
    const narrower = (a ?? ['any']).some((t) => !covers(b, t))
    const wider = (b ?? ['any']).some((t) => !covers(a, t))
    const change = `the type from ${says(a)} to ${says(b)}`
    if (narrower && wider) this.add(true, at, `changed ${change}`)
    else if (narrower) this.range(dir, true, at, `narrowed ${change}`)
    else if (wider) this.range(dir, false, at, `widened ${change}`)
  }

  /** `enum` and `const`: each value must fit the side that takes it. */
  private values(from: Shape, to: Shape, dir: Direction, at: string): void {
    const [lost, won] = turn(dir, 'removed', 'added')
    const all = from.values ?? []
    for (const v of all) if (!fits(to, v)) this.add(true, at, `${lost} the value ${text(v)}`)
    if (from.values && to.values) {
      for (const v of to.values)
        if (!has(all, v)) this.add(false, at, `${won} the value ${text(v)}`)
      return
    }
    const limited = (dir === 'request') === (to.values !== undefined)
    const values = (from.values ?? to.values ?? []).map(text).join(', ')
    const change = limited ? `limited to ${values}` : 'no longer limited to a list of values'
    this.add(!from.values, at, change)
  }

  /** Rules compared as they are: one added narrows, one removed widens, a changed one can do both. */
  private rules(a: Shape, b: Shape, dir: Direction, at: string): void {
    const [from] = turn(dir, a, b)
    for (const k of new Set([...a.rules.keys(), ...b.rules.keys()])) {
      // Single values were tried with the patterns.
      if (!about(k, kinds(from)) || (k === 'pattern' && from.values)) continue
      const [xs, ys] = [a.rules.get(k) ?? [], b.rules.get(k) ?? []]
      const old = xs.filter((x) => !ys.some((y) => this.same(x, y)))
      const now = ys.filter((y) => !xs.some((x) => this.same(x, y)))
      const says = (rules: Json[]): string => rules.map((rule) => String(rule[k])).join(', ')
      const said = ['pattern', 'format', 'multipleOf'].includes(k)
      if (old.length && now.length) {
        const change = said ? `the ${k} from ${says(old)} to ${says(now)}` : `the rule ${k}`
        this.add(true, at, `changed ${change}`)
      } else if (old.length || now.length) {
        const rule = said ? `${k} ${says([...old, ...now])}` : `rule ${k}`
        this.range(dir, now.length > 0, at, `${now.length ? 'added' : 'removed'} the ${rule}`)
      }
    }
  }

  private object(a: Shape, b: Shape, dir: Direction, at: string): void {
    const request = dir === 'request'
    const [from] = turn(dir, a, b)
    const names = (s: Shape): Set<string> => new Set([...s.fields.keys(), ...s.required])
    /** The schema of a field that a side does not name. Where the values come from, a pattern may name it. */
    const rest = (s: Shape): Node => (s === from && s.patterns.size ? true : (s.others ?? true))
    const [old, now, restA, restB] = [names(a), names(b), rest(a), rest(b)]
    for (const k of new Set([...old, ...now])) {
      const where = `${at}.${k}`
      const must = b.required.has(k)
      if (old.has(k) && now.has(k)) {
        if (must !== a.required.has(k))
          this.range(dir, must, where, must ? 'made required' : 'made optional')
        this.inside(a.fields.get(k) ?? restA, b.fields.get(k) ?? restB, dir, where)
      } else if (now.has(k)) {
        const change = must ? 'added, required' : 'added'
        if (!request && restA === false)
          this.add(true, where, `${change}, and no other field was allowed`)
        else this.add(request && must, where, change)
        // Without a list of fields a client may send any, also this one.
        if (restA !== false && (restA !== true || (request && open(a))))
          this.inside(restA, b.fields.get(k) ?? true, dir, where)
      } else if (request && restB === false)
        this.add(true, where, 'removed, and no other field is taken')
      else {
        // A client still sends it: the server ignores it, or takes it like any other field.
        this.add(!request, where, 'removed')
        if (request && restB !== true) this.inside(a.fields.get(k) ?? true, restB, dir, where)
      }
    }
    const patterns = (s: Shape): string => [...s.patterns.keys()].sort().join()
    if (patterns(a) !== patterns(b)) this.add(true, at, 'changed the rule patternProperties')
    else
      for (const [p, x] of a.patterns)
        this.inside(x, b.patterns.get(p) ?? true, dir, `${at}[/${p}/]`)
    if (a.others !== false && b.others === false)
      this.range(dir, true, at, 'no longer takes other fields')
    else if (a.others === false && b.others !== false)
      this.range(dir, false, at, 'takes other fields')
    else this.inside(a.others ?? true, b.others ?? true, dir, `${at}[*]`)
  }
}

const says = (types: string[] | undefined): string =>
  types ? types.join(' | ') || 'nothing' : 'any'
/** The references in a schema's text. */
const refs = (words: string): string[] =>
  [...words.matchAll(/"\$(?:dynamicR|recursiveR|r)ef":("(?:[^"\\]|\\.)*")/g)].map((m) =>
    String(JSON.parse(m[1] ?? '""')),
  )
