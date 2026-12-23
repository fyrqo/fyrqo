/**
 * The reactivity benchmark (RFC 0017): cases after js-reactivity-benchmark (creation, wide and deep propagation, a
 * diamond, dependencies that change, many effects) and keyed `For` over 1,000 and 10,000 rows, in happy-dom.
 *
 *   bun --define __FYRQO_BROWSER__:true benchmarks/reactivity.ts [--src <a checkout's packages/fyrqo/src>] [--json]
 *
 * The constant is what the browser build defines: the runtime as a page gets it. Without it, as a server has it.
 * `--src` measures another checkout's runtime with these same cases: `scripts/bench-compare.ts` runs it against
 * `main`'s and compares the two as ratios, which hold from one machine to another where milliseconds do not. A case
 * a runtime cannot run is left out of its results, with the reason on stderr.
 */
import '../packages/fyrqo/test/dom/setup.ts'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const at = argv.indexOf('--src')
const src = resolve(at >= 0 ? (argv[at + 1] ?? '') : join(import.meta.dir, '../packages/fyrqo/src'))
const core: typeof import('../packages/fyrqo/src/core/index.ts') = await import(
  join(src, 'core/index.ts')
)
const dom: typeof import('../packages/fyrqo/src/dom/runtime.ts') = await import(
  join(src, 'dom/runtime.ts')
)
const { batch, computed, createRoot, effect, For, signal } = core

interface Row {
  id: number
  label: string
}
const rows = (n: number, from = 0): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: from + i, label: `row ${from + i}` }))

/** Renders a keyed `For` of `list` into a detached element; each row's text follows its item. */
function table(list: { value: Row[] }): { host: HTMLElement; dispose: () => void } {
  const host = document.createElement('table')
  const dispose = dom.render(
    () =>
      For({
        get each() {
          return list.value
        },
        key: (row: Row) => row.id,
        children: (row: () => Row) => {
          const tr = document.createElement('tr')
          effect(() => {
            tr.textContent = row().label
          })
          return tr
        },
      }),
    host,
  )
  return { host, dispose }
}

/** A table case that drew nothing would time an empty loop: each checks what it drew. */
function rendered(host: HTMLElement, n: number): void {
  if (host.childElementCount !== n)
    throw new Error(`${host.childElementCount} rows drawn, not ${n}`)
}

/** Each case is one run, set up and torn down within it: a regression anywhere in its path shows. */
export const CASES: Record<string, () => void> = {
  // 10k: a case under a few milliseconds is within the timer's own noise.
  'create: 10k signals, computeds and effects': () =>
    createRoot((dispose) => {
      for (let i = 0; i < 10_000; i++) {
        const s = signal(i)
        const c = computed(() => s.value * 2)
        effect(() => {
          c.value
        })
      }
      dispose()
    }),
  'propagate wide: 1 signal → 1k computeds → 1k effects, 100 writes': () =>
    createRoot((dispose) => {
      const s = signal(0)
      for (let i = 0; i < 1000; i++) {
        const c = computed(() => s.value + i)
        effect(() => {
          c.value
        })
      }
      for (let i = 1; i <= 100; i++) s.value = i
      dispose()
    }),
  'propagate deep: a chain of 1k computeds, 100 writes': () =>
    createRoot((dispose) => {
      const s = signal(0)
      let last: { readonly value: number } = s
      for (let i = 0; i < 1000; i++) {
        const prev = last
        last = computed(() => prev.value + 1)
      }
      const end = last
      effect(() => {
        end.value
      })
      for (let i = 1; i <= 100; i++) s.value = i
      dispose()
    }),
  'diamond: 1 signal → 100 computeds → 1 effect, 1k writes': () =>
    createRoot((dispose) => {
      const s = signal(0)
      const middle = Array.from({ length: 100 }, (_, i) => computed(() => s.value * i))
      effect(() => {
        let sum = 0
        for (const m of middle) sum += m.value
        return void sum
      })
      for (let i = 1; i <= 1000; i++) s.value = i
      dispose()
    }),
  'unstable: 1k effects whose sources change, 100 writes': () =>
    createRoot((dispose) => {
      const which = signal(true)
      const a = signal(0)
      const b = signal(0)
      for (let i = 0; i < 1000; i++)
        effect(() => {
          which.value ? a.value : b.value
        })
      for (let i = 0; i < 100; i++) {
        which.value = !which.value
        a.value = i
      }
      dispose()
    }),
  'many effects: 10k on one signal, 10 writes': () =>
    createRoot((dispose) => {
      const s = signal(0)
      for (let i = 0; i < 10_000; i++)
        effect(() => {
          s.value
        })
      for (let i = 1; i <= 10; i++) s.value = i
      dispose()
    }),
  'batch: 1k signals written in one batch, 1 effect reading all, 100 batches': () =>
    createRoot((dispose) => {
      const all = Array.from({ length: 1000 }, () => signal(0))
      effect(() => {
        for (const s of all) s.value
      })
      for (let n = 1; n <= 100; n++)
        batch(() => {
          for (const s of all) s.value = n
        })
      dispose()
    }),
  'keyed For: 1k rows made, every 10th changed, two swapped, all removed': () => {
    const list = signal(rows(1000))
    const { host, dispose } = table(list)
    rendered(host, 1000)
    list.value = list.value.map((r, i) => (i % 10 === 0 ? { ...r, label: `${r.label} !` } : r))
    const swapped = [...list.value]
    const first = swapped[1]
    const second = swapped[998]
    if (first && second) {
      swapped[1] = second
      swapped[998] = first
    }
    list.value = swapped
    list.value = []
    rendered(host, 0)
    dispose()
  },
  'keyed For: 10k rows made, then all replaced': () => {
    const list = signal(rows(10_000))
    const { host, dispose } = table(list)
    list.value = rows(10_000, 10_000)
    rendered(host, 10_000)
    dispose()
  },
}

/** Milliseconds a case takes: the median of samples after a warm-up, until 300 ms or 50 samples have run. */
function measure(run: () => void): number {
  for (let i = 0; i < 3; i++) run()
  Bun.gc(true)
  const samples: number[] = []
  const start = performance.now()
  while (samples.length < 5 || (samples.length < 50 && performance.now() - start < 300)) {
    const t = performance.now()
    run()
    samples.push(performance.now() - t)
  }
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length / 2)] ?? 0
}

if (import.meta.main) {
  const results: Record<string, number> = {}
  for (const [name, run] of Object.entries(CASES)) {
    try {
      results[name] = measure(run)
    } catch (e) {
      // Left out of the results: the comparison fails a case the runtime under test cannot run, and shows one the
      // runtime it is compared with cannot (an export it does not have yet) as new.
      console.error(`${name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  if (argv.includes('--json')) console.log(JSON.stringify(results))
  else
    for (const [name, ms] of Object.entries(results))
      console.log(`${ms.toFixed(3).padStart(9)} ms  ${name}`)
}
