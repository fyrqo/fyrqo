/**
 * The reactive core lets go of what is disposed (RFC 0017): effects, computeds and their scopes, created and
 * disposed many times against a signal that lives on, leave the heap where it was.
 */
import { describe, expect, test } from 'bun:test'
import {
  computed,
  createRoot,
  effect,
  onCleanup,
  runInScope,
  signal,
} from '../../src/core/index.ts'
import { growth, MAX_GROWTH, released } from './leak.ts'

describe('leaks (RFC 0017)', () => {
  test('the check sees a leak: a run that keeps one object goes over the bound', async () => {
    const kept: object[] = []
    // The engine may free its own records (coverage's, under `--coverage`) during a measurement, which reads as
    // thousands of objects fewer: noise only ever lowers the count, and a leak shows on every try, so the most of three.
    let seen = Number.NEGATIVE_INFINITY
    for (let i = 0; i < 3 && seen <= MAX_GROWTH; i++)
      seen = Math.max(seen, await growth(() => kept.push({ a: 1, b: 2 })))
    expect(seen).toBeGreaterThan(MAX_GROWTH)
  })

  test('effects and computeds read from a signal that lives on, disposed with their scope, leave nothing', async () => {
    const source = signal(0)
    let runs = 0
    const objects = await growth(() =>
      createRoot((dispose) => {
        const double = computed(() => source.value * 2)
        effect(() => {
          runs += double.value
        })
        onCleanup(() => {})
        dispose()
      }),
    )
    expect(objects).toBeLessThan(MAX_GROWTH)
    // And the disposed ones no longer run.
    const before = runs
    source.value = 1
    expect(runs).toBe(before)
  })

  test('pages leave nothing on a signal and a computed that live on, each with computeds of its own', async () => {
    const source = signal(0)
    const shared = computed(() => source.value * 2)
    const objects = await growth(() =>
      runInScope({ data: new Map() }, () => {
        const own = computed(() => shared.value + source.value)
        const before = own.value
        source.value++
        return own.value - before
      }),
    )
    expect(objects).toBeLessThan(MAX_GROWTH)
  })

  test('a disposed scope and what it made are collected while the signal they read lives on', async () => {
    const source = signal(0)
    expect(
      await released(() =>
        createRoot((dispose) => {
          const double = computed(() => source.value * 2)
          effect(() => double.value)
          dispose()
          return double
        }),
      ),
    ).toBe(true)
    // Not disposed, the signal's subscribers hold the effect, and the effect the computed: the check sees that.
    expect(
      await released(() =>
        createRoot(() => {
          const double = computed(() => source.value * 2)
          effect(() => double.value)
          return double
        }),
      ),
    ).toBe(false)
  })
})
