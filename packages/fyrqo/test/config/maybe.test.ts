import { describe, expect, test } from 'bun:test'
import {
  firstOf,
  given,
  type Maybe,
  thenOver,
  unlessFailed,
  whenHere,
} from '../../src/config/maybe.ts'

const later = <T>(value: T): Promise<T> => Bun.sleep(1).then(() => value)
const fail = (): never => {
  throw new Error('no')
}
const failLater = (): Promise<never> => Bun.sleep(1).then(fail)

describe('steps that wait only for what is not here', () => {
  test('a value goes on at once, a promise when it is there', async () => {
    expect(whenHere(1, (n) => n + 1)).toBe(2)
    expect(await whenHere(later(1), (n) => n + 1)).toBe(2)
    expect(await whenHere(1, (n) => later(n + 1))).toBe(2)
  })
  test('what an app gave is waited for as `await` does, also what is no `Promise`', async () => {
    // biome-ignore lint/suspicious/noThenProperty: a thenable is what this is about
    const thenable = { then: (ok: (n: number) => void) => ok(4) }
    const next = given<unknown, unknown>(thenable, (n) => n)
    expect(next).toBeInstanceOf(Promise)
    expect(await next).toBe(4)
    expect(given(null, (n) => n)).toBeNull()
  })
  test('an error is answered whether it comes now or later, and one of the answer itself is not', async () => {
    const said = (e: unknown): string => (e instanceof Error ? e.message : '')
    expect(unlessFailed((): Maybe<string> => fail(), said)).toBe('no')
    expect(await unlessFailed((): Maybe<string> => failLater(), said)).toBe('no')
    expect(unlessFailed(() => 'yes', said)).toBe('yes')
    expect(() => unlessFailed(fail, fail)).toThrow('no')
  })
  test('what comes over comes once, after the value or the error', async () => {
    let over = 0
    const count = (): void => void over++
    expect(thenOver(() => 1, count)).toBe(1)
    expect(over).toBe(1)
    expect(() => thenOver(fail, count)).toThrow('no')
    expect(over).toBe(2)
    const slow = thenOver(() => later(1), count)
    expect(over).toBe(2)
    expect(await slow).toBe(1)
    expect(over).toBe(3)
    expect(thenOver(failLater, count)).rejects.toThrow('no')
    await Bun.sleep(5)
    expect(over).toBe(4)
  })
  test('the first that gives something ends the list, `null` too, in turn also when one waits', async () => {
    const asked: number[] = []
    const ask =
      (at: number, gives: string | null, slow: readonly number[]) =>
      (n: number): Maybe<string | null | undefined> => {
        asked.push(n)
        const found = n === at ? gives : undefined
        return slow.includes(n) ? later(found) : found
      }
    const list = [0, 1, 2, 3, 4]
    expect(firstOf(list, ask(2, 'two', []))).toBe('two')
    expect(asked.splice(0)).toEqual([0, 1, 2])
    expect(await firstOf(list, ask(3, 'three', [0, 2]))).toBe('three')
    expect(asked.splice(0)).toEqual([0, 1, 2, 3])
    expect(await firstOf(list, ask(1, null, [1]))).toBeNull()
    expect(asked.splice(0)).toEqual([0, 1])
    expect(await firstOf(list, ask(9, 'none', [4]))).toBeUndefined()
    expect(asked).toEqual(list)
  })
})

test('what goes along with a value reaches the next step, now and later', async () => {
  const next = (value: string, a: number, b: string, c: boolean) => [value, a, b, c]
  expect(whenHere('x', next, 1, 'b', true)).toEqual(['x', 1, 'b', true])
  expect(await whenHere(Promise.resolve('x'), next, 1, 'b', true)).toEqual(['x', 1, 'b', true])
})
