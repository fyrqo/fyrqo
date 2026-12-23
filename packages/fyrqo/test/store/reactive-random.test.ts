import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { isDeepStrictEqual as equal } from 'node:util'
import { computed, createRoot, effect, For } from '#core'
import {
  defineStore,
  history,
  mutation,
  reactive,
  set,
  toRaw,
  useStore,
} from '../../src/store/index.ts'

/*
 * Reactive state against plain JavaScript: the same random changes are made to both, and after each one they must
 * hold the same. A failure prints its seed.
 */

type Fields = Record<string, unknown>
type Box = unknown[] | Fields | Map<unknown, unknown> | Set<unknown>

/** Random numbers from a seed. */
function random(seed: number) {
  let s = seed
  const next = (): number => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { int: (n: number): number => Math.floor(next() * n) }
}
type Random = ReturnType<typeof random>

const KEYS = ['a', 'b', 'c', 'd']
const LEAVES = [1, 2, 3, 'x', 'y', null, true, undefined, 0]

/** A random value: plain values, objects, lists (some with ids), a `Map` or a `Set`, up to `depth` levels. */
function tree(r: Random, depth: number): unknown {
  const kind = depth <= 0 ? 0 : r.int(10)
  if (kind < 2) return LEAVES[r.int(LEAVES.length)]
  if (kind < 5) return fields(r, depth)
  if (kind < 8)
    return Array.from({ length: r.int(4) }, () =>
      r.int(2) ? { id: r.int(6), v: r.int(9), w: tree(r, depth - 2) } : tree(r, depth - 1),
    )
  if (kind < 9) return new Map(KEYS.slice(0, 1 + r.int(3)).map((k) => [k, tree(r, depth - 1)]))
  return new Set([r.int(5), 'x', r.int(2) ? { id: r.int(4) } : r.int(9)])
}
const fields = (r: Random, depth: number): Fields =>
  Object.fromEntries(KEYS.slice(0, 1 + r.int(4)).map((k) => [k, tree(r, depth - 1)]))

const isBox = (v: unknown): v is Box =>
  Array.isArray(v) ||
  v instanceof Map ||
  v instanceof Set ||
  (typeof v === 'object' && v !== null && !(v instanceof Date))

const inside = (box: Box): unknown[] =>
  box instanceof Map
    ? [...box].flat()
    : box instanceof Set || Array.isArray(box)
      ? [...box]
      : Object.values(box)

const kindOf = (box: Box): unknown => (isBox(box) ? Object.getPrototypeOf(toRaw(box)) : undefined)

/** Another object of the same kind with the same items, the last one first. */
const turned = (box: Box): Box =>
  box instanceof Map
    ? new Map([...box].reverse())
    : box instanceof Set
      ? new Set([...box].reverse())
      : Array.isArray(box)
        ? [...box].reverse()
        : Object.fromEntries(Object.entries(box).reverse())

/** Every object in a value, each once, in one fixed order: the same place in two equal values has the same number. */
function boxes(value: unknown, out: Set<Box> = new Set()): Set<Box> {
  if (!isBox(value) || out.has(value)) return out
  out.add(value)
  for (const v of inside(value)) boxes(v, out)
  return out
}

/** The value read part by part, as a plain copy. */
function copy(value: unknown): unknown {
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [copy(k), copy(v)]))
  if (value instanceof Set) return new Set([...value].map(copy))
  if (Array.isArray(value)) return value.map(copy)
  if (!isBox(value)) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]))
}

const text = (v: unknown): string =>
  Bun.inspect(copy(v), { depth: 9, compact: true, sorted: false }).replace(/\s+/g, ' ')

/** What the app gave to a state, each with a copy of it from that moment. */
type Given = [value: unknown, before: unknown][]

/** What a change is made with: a random kind, two positions, a key, a new value and one the state holds already. */
interface Change {
  kind: number
  i: number
  j: number
  key: string
  give: () => unknown
  known: () => unknown
}

const byText = (a: unknown, b: unknown): number => text(a).localeCompare(text(b))

function changeMap(map: Map<unknown, unknown>, { kind, i, key, give, known }: Change): void {
  if (kind < 8) map.set(key, give())
  else if (kind < 10) map.set(key, known())
  else if (kind < 12) map.set(known(), i)
  else if (kind < 19) map.delete([...map.keys()][i])
  else map.clear()
}

function changeSet(members: Set<unknown>, { kind, i, give, known }: Change): void {
  if (kind < 7) members.add(give())
  else if (kind < 11) members.add(known())
  else if (kind < 19) members.delete([...members][i])
  else members.clear()
}

function changeList(list: unknown[], { kind, i, j, give, known }: Change): void {
  const changes: (() => void)[] = [
    () => list.push(give(), i),
    () => list.push(known()),
    () => list.pop(),
    () => list.shift(),
    () => list.unshift(give()),
    () => list.splice(i, 1),
    () => list.splice(i, j, give(), known()),
    () => list.reverse(),
    () => list.sort(byText),
    () => list.fill(give(), i, i + 2),
    () => list.copyWithin(i, j),
    () => list.splice(0, list.length, ...list.filter((_, n) => n !== i)),
    () => {
      list.length = Math.min(i, list.length)
    },
    () => {
      if (list.length) list[i % list.length] = give()
    },
    () => {
      if (list.length) list[i % list.length] = known()
    },
  ]
  changes[kind % changes.length]?.()
}

function changeFields(fields: Fields, { kind, i, key, give, known }: Change): void {
  const list = fields[key]
  if (kind < 6) fields[key] = give()
  else if (kind < 9) fields[key] = known()
  else if (kind < 12) delete fields[key]
  else if (kind < 13) Object.assign(fields, { a: give(), d: known() })
  else if (kind < 14) fields[key] = { ...fields }
  // A list written again as a new one that holds the same items.
  else if (!Array.isArray(list)) fields[key] = i
  else if (kind < 16) fields[key] = list.filter((_, n) => n !== i)
  else if (kind < 17) fields[key] = [...list, give()]
  else if (kind < 18) fields[key] = list.map((v) => v)
  else if (kind < 19) fields[key] = [...list].sort(byText)
  else fields[key] = list.slice(i)
}

/** One random change, to be made to the state and to the plain value alike. */
function step(r: Random): (root: Box, given?: Given) => void {
  const [at, from, kind, i, j] = [r.int(1e6), r.int(1e6), r.int(20), r.int(5), r.int(5)]
  const key = KEYS[r.int(KEYS.length)] ?? 'a'
  const fresh = tree(r, 2)
  return (root, given = []) => {
    const all = [...boxes(root)]
    const box = all[at % all.length] ?? root
    /** A new value, one for each side. */
    const give = (): unknown => {
      const value = structuredClone(fresh)
      given.push([value, structuredClone(fresh)])
      return value
    }
    /** An object the value holds already, for a second place (never inside itself). */
    const known = (): unknown => {
      const other = all[from % all.length] ?? root
      return boxes(other).has(box) ? give() : other
    }
    const change = { kind, i, j, key, give, known }
    if (box instanceof Map) changeMap(box, change)
    else if (box instanceof Set) changeSet(box, change)
    else if (Array.isArray(box)) changeList(box, change)
    else changeFields(box, change)
  }
}

const start = (r: Random): Fields => ({
  list: [{ id: 1, v: 1 }, { id: 2, v: tree(r, 1) }, tree(r, 2)],
  ...fields(r, 3),
})

/** The rows a `For` over `state.list` shows, plain and with a key. */
function drawn(state: Fields): () => string[][] {
  const each = (): unknown[] => (Array.isArray(state.list) ? state.list : [])
  const views = createRoot(() => [
    For({
      get each() {
        return each()
      },
      children: (row: unknown) => () => text(row),
    }),
    For({
      get each() {
        return each()
      },
      key: (row: unknown) => (isBox(row) && 'id' in row ? row.id : row),
      children: (row: () => unknown) => () => text(row()),
    }),
  ])
  return () =>
    views.map((view) => {
      const rows: unknown = typeof view === 'function' ? view() : view
      return Array.isArray(rows) ? rows.map((row) => (typeof row === 'function' ? row() : row)) : []
    })
}

/** What differs between the state and the plain value, or `undefined`. `same` remembers which object is which. */
function differs(
  state: Fields,
  want: Fields,
  whole: () => unknown,
  rows: () => string[][],
  same: Map<Box, Box>,
): string | undefined {
  if (!equal(copy(state), want)) return `holds ${text(state)}`
  if (!equal(whole(), want)) return `what follows it shows ${text(whole())}`
  if (!equal(structuredClone(toRaw(state)), want)) return `toRaw gives ${text(toRaw(state))}`
  const list = (Array.isArray(want.list) ? want.list : []).map(text)
  for (const shown of rows()) if (!equal(shown, list)) return `For shows ${shown.join(' | ')}`
  const [mine, theirs] = [[...boxes(state)], [...boxes(want)]]
  if (mine.length !== theirs.length) return 'other places hold the same object'
  for (const [i, box] of theirs.entries()) {
    const now = mine[i]
    if (!now) continue
    if ((same.get(box) ?? now) !== now) return `another object where ${text(box)} is`
    same.set(box, now)
  }
  return undefined
}

describe('reactive state and plain JavaScript hold the same', () => {
  test('after every change: objects, lists, Maps and Sets, a computed over all of it, and For', () => {
    for (let seed = 1; seed <= 250; seed++) {
      const r = random(seed)
      const begin = start(r)
      const want = structuredClone(begin)
      const given: Given = [[begin, structuredClone(begin)]]
      const state = reactive(begin)
      const all = computed(() => copy(state))
      const stop = effect(() => void all.value)
      const rows = drawn(state)
      const same = new Map<Box, Box>()
      const check = (step: number): void => {
        const wrong = differs(state, want, () => all.value, rows, same)
        expect(wrong && `${wrong}, not ${text(want)}`, `seed ${seed}, step ${step}`).toBe(undefined)
      }
      check(0)
      for (let n = 1; n <= 8; n++) {
        const change = step(r)
        change(want)
        change(state, given)
        check(n)
      }
      // What the app gave is as it was, whatever the state did with it.
      for (const [value, before] of given) expect(equal(value, before), `seed ${seed}`).toBe(true)
      stop()
    }
  })

  test('after optimistic updates that the server took or refused, in any order: only the taken ones count', async () => {
    for (let seed = 1; seed <= 250; seed++) {
      const r = random(seed)
      const want = start(r)
      const state = reactive(want)
      const all = computed(() => copy(state))
      const stop = effect(() => void all.value)
      const rows = drawn(state)
      const updates = Array.from({ length: 1 + r.int(4) }, () => {
        const steps = Array.from({ length: 1 + r.int(3) }, () => step(r))
        const change = (root: Box): void => {
          for (const each of steps) each(root)
        }
        const taken = r.int(2) === 1
        let answer = (): void => {}
        const save = mutation(
          () =>
            new Promise<void>((resolve, reject) => {
              answer = taken ? resolve : () => reject(new Error('refused'))
            }),
          { optimistic: () => change(state) },
        )
        return { change, taken, run: save.run(undefined), answer: () => answer() }
      })
      for (const u of [...updates].sort(() => r.int(3) - 1)) {
        u.answer()
        await u.run
      }
      for (const u of updates) if (u.taken) u.change(want)
      const wrong = differs(state, want, () => all.value, rows, new Map())
      expect(wrong && `${wrong}, not ${text(want)}`, `seed ${seed}`).toBe(undefined)
      stop()
    }
  })

  test('through the life of a store: set, undo, redo, commit, revert and reset', () => {
    for (let seed = 1; seed <= 250; seed++) {
      const r = random(seed)
      const first = start(r)
      const def = defineStore(`random-life-${seed}`, () => ({ doc: reactive(first) }), {
        history: history({ groupMs: 0 }),
      })
      const store = useStore(def)
      let now = structuredClone(first)
      let base = structuredClone(first)
      const given: Given = []
      const past: Fields[] = []
      const next: Fields[] = []
      const go = (to: Fields): void => {
        if (equal(to, now)) return
        past.push(now)
        next.length = 0
        now = structuredClone(to)
      }
      const back = (from: Fields[], to: Fields[]): void => {
        const step = from.pop()
        if (!step) return
        to.push(now)
        now = step
      }
      const log: string[] = []
      /** Changes the state and the plain value alike, unless no difference shows (then it is not a step). */
      const both = (to: Fields, change: () => void): void => {
        if (equal(to, now)) return
        store.$batch(change)
        go(to)
      }
      const acts: Record<string, () => void> = {
        change: () => {
          const change = step(r)
          const to = structuredClone(now)
          change(to)
          both(to, () => change(store.doc))
        },
        // A part of a snapshot put in once more: an object of its own.
        copy: () => {
          const i = r.int(1e6)
          const part = (of: unknown): unknown => [...boxes(of)][i % boxes(of).size]
          const to = { ...structuredClone(now), copy: part(structuredClone(now)) }
          both(to, () => Object.assign(store.doc, { copy: part(store.$snapshot().doc) }))
        },
        set: () => {
          const to = structuredClone(now)
          step(r)(to)
          const answer = structuredClone(to)
          given.push([answer, structuredClone(to)])
          both(to, () => set(store.doc, answer))
        },
        undo: () => {
          store.$undo()
          back(past, next)
        },
        redo: () => {
          store.$redo()
          back(next, past)
        },
        commit: () => {
          store.$commit()
          base = structuredClone(now)
        },
        revert: () => {
          store.$revert()
          go(base)
        },
        reset: () => {
          store.$reset()
          go(first)
        },
      }
      const names = Object.keys(acts)
      for (let n = 0; n < 12; n++) {
        const name = (r.int(2) && names[r.int(names.length)]) || 'change'
        acts[name]?.()
        log.push(name)
        const at = `seed ${seed}: ${log.join(', ')}`
        expect(equal(copy(store.doc), now) || `${text(store.doc)}, not ${text(now)}`, at).toBe(true)
        expect(equal(store.$snapshot().doc, now), at).toBe(true)
        // A Set of objects in another order is another one for the store and the same one here: this life ends.
        if ([base, first].some((b) => equal(now, b) && text(now) !== text(b))) break
        expect(store.$dirty.value, at).toBe(!equal(now, base))
      }
      for (const [value, before] of given) expect(equal(value, before), `seed ${seed}`).toBe(true)
      store.$dispose()
    }
  })

  test('after `set` on a part of it: that part holds the value, and nothing else changes', () => {
    for (let seed = 1; seed <= 250; seed++) {
      const r = random(seed)
      const def = defineStore(`random-set-${seed}`, () => ({ doc: reactive(start(r)) }))
      const { doc, $snapshot, $dispose } = useStore(def)
      const old = $snapshot().doc
      for (let n = 0; n < 4; n++) step(r)(doc)
      const parts = [...boxes(doc)]
      const part = parts[r.int(parts.length)] ?? doc
      const like = [...boxes(old)].filter((box) => kindOf(box) === kindOf(part))
      const data = structuredClone(toRaw(part))
      step(r)(data)
      // Data from elsewhere, a part of an older snapshot, or the state's own objects in another order.
      const value = [data, like[r.int(like.length)] ?? data, turned(part)][r.int(3)] ?? data
      const want = copy(value)
      const shared = boxes(value).size
      const all = computed(() => copy(doc))
      const stop = effect(() => void all.value)
      const within = boxes(toRaw(part))
      const others = [...boxes(toRaw(doc))]
        .filter((box) => !within.has(box))
        .map((box): [Box, unknown[]] => [box, inside(box)])

      set(part, value)
      const at = `seed ${seed}, ${text(want)}`
      expect(copy(part), at).toEqual(want)
      expect(copy(value), at).toEqual(want)
      expect(boxes(part).size, at).toBe(shared)
      expect(all.value, at).toEqual(copy(doc))
      for (const [box, items] of others)
        expect(inside(box).every((v, i) => Object.is(v, items[i])) && box, at).toBe(box)
      stop()
      $dispose()
    }
  })
})
