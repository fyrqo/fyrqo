/**
 * Random programs of signals, computeds, effects and pages that overlap, compared after every step with the plainest
 * way to know a value: work it out anew from the signals.
 */
import { expect, test } from 'bun:test'
import {
  batch,
  computed,
  currentScope,
  effect,
  type ReadonlySignal,
  runInScope,
  type Scope,
  type Signal,
  signal,
} from '../../src/core/index.ts'

const PROGRAMS = 400
const STEPS = 40
const SIGNALS = 4
const NOBODY = 50

/** The same numbers in every run (mulberry32). */
function dice(seed: number): (sides: number) => number {
  let a = seed
  return (sides) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % sides
  }
}

/** Where a computed takes a number from. `local`: another computed of the same page. */
interface Part {
  of: 'signal' | 'computed' | 'visitor' | 'local'
  at: number
}
/** Adds up `yes` or `no`, as a signal tells; a small `mod` gives equal results often, and some sums throw. */
interface Formula {
  when: number
  yes: Part[]
  no: Part[]
  mod: number
  fails: boolean
}
interface Page {
  scope: Scope
  visitor: number
  locals: ReadonlySignal<number>[]
}

function program(seed: number): string[] {
  const roll = dice(seed)
  const wrong: string[] = []
  const signals = Array.from({ length: SIGNALS }, () => signal(roll(4)))
  const part = (computeds: number, locals: number): Part => {
    const kind = roll(10)
    if (locals && kind < 3) return { of: 'local', at: roll(locals) }
    if (computeds && kind < 7) return { of: 'computed', at: roll(computeds) }
    return kind === 9 ? { of: 'visitor', at: 0 } : { of: 'signal', at: roll(SIGNALS) }
  }
  const formula = (computeds: number, locals = 0): Formula => ({
    when: roll(SIGNALS),
    yes: [part(computeds, locals), part(computeds, locals)],
    no: [part(computeds, locals)],
    mod: 2 + roll(9),
    fails: roll(8) === 0,
  })
  const shared = Array.from({ length: 3 + roll(5) }, (_, i) => formula(i))
  const own = Array.from({ length: 3 }, (_, i) => formula(shared.length, i))

  const work = (f: Formula, test: number, take: (p: Part) => number): number => {
    const sum = (test % 2 ? f.yes : f.no).reduce((all, p) => all + take(p), 0)
    if (f.fails && sum % 5 === 3) throw new Error(`failed at ${sum}`)
    return sum % f.mod
  }
  // As an app has it: each formula a computed.
  const sources: Record<'signal' | 'computed', ReadonlySignal<number>[]> = {
    signal: signals,
    computed: [],
  }
  const node = (f: Formula, locals: ReadonlySignal<number>[]): ReadonlySignal<number> =>
    computed(() =>
      work(f, signals[f.when]?.value ?? 0, (p) => {
        if (p.of === 'visitor') return Number(currentScope()?.data.get('visitor') ?? NOBODY)
        return (p.of === 'local' ? locals : sources[p.of])[p.at]?.value ?? 0
      }),
    )
  for (const f of shared) sources.computed.push(node(f, []))
  // And the plainest way to know what it should be.
  const plain = (p: Part, visitor: number): number => {
    if (p.of === 'visitor') return visitor
    if (p.of === 'signal') return signals[p.at]?.peek() ?? 0
    const f = (p.of === 'local' ? own : shared)[p.at]
    return f ? work(f, signals[f.when]?.peek() ?? 0, (q) => plain(q, visitor)) : 0
  }
  const caught = (fn: () => number): number | string => {
    try {
      return fn()
    } catch (error) {
      return String(error)
    }
  }
  const compare = (what: string, is: unknown, p: Part, visitor: number): void => {
    const should = caught(() => plain(p, visitor))
    if (is !== should)
      wrong.push(`program ${seed}, ${what} (${p.of} ${p.at}): ${is}, not ${should}`)
  }

  const followed = roll(shared.length)
  let seen: unknown
  const stop = effect(() => {
    seen = caught(() => sources.computed[followed]?.value ?? 0)
  })
  const pages: Page[] = []
  for (let step = 0; step < STEPS; step++) {
    if (roll(4) === 0) {
      const visitor = step + 1
      const scope = { data: new Map([['visitor', visitor]]) }
      const locals: ReadonlySignal<number>[] = []
      runInScope(scope, () => {
        for (const f of own) locals.push(node(f, locals))
      })
      pages.push({ scope, visitor, locals })
      if (pages.length > 3) pages.shift()
    }
    const current = pages[roll(pages.length + 1)]
    const act = (): void => {
      batch(() => {
        for (let writes = roll(3); writes > 0; writes--) {
          const target: Signal<number> | undefined = signals[roll(SIGNALS)]
          if (target) target.value = roll(4)
        }
      })
      for (let reads = roll(4); reads > 0; reads--) {
        const p: Part =
          current && roll(2)
            ? { of: 'local', at: roll(own.length) }
            : { of: 'computed', at: roll(shared.length) }
        const read = p.of === 'local' ? current?.locals[p.at] : sources.computed[p.at]
        const where = current ? `page ${current.visitor}` : 'outside'
        compare(
          where,
          caught(() => read?.value ?? 0),
          p,
          current?.visitor ?? NOBODY,
        )
      }
    }
    if (current) runInScope(current.scope, act)
    else act()
    compare('the effect', seen, { of: 'computed', at: followed }, NOBODY)
  }
  stop()
  // Outside, a computed goes on being told of what it read; a page's never is.
  const outside = new Set<unknown>(sources.computed)
  for (const source of [...signals, ...sources.computed])
    for (const observer of (source as Signal<number>).observers)
      if (!outside.has(observer)) wrong.push(`program ${seed}: a page left something behind`)
  return wrong
}

test('every value is what working it out anew gives, for each visitor and for effects', () => {
  const wrong: string[] = []
  for (let seed = 0; seed < PROGRAMS; seed++) wrong.push(...program(seed))
  expect(wrong.slice(0, 5)).toEqual([])
})
