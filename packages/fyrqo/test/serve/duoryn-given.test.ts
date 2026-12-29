import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GIVEN_KEY } from '#config/keys-server'
import { givenText, tellGiven } from '../../src/serve/hosts/duoryn-given.ts'

const says = (values: Record<string, () => unknown>): unknown => {
  Reflect.set(globalThis, GIVEN_KEY, new Map(Object.entries(values)))
  const text = givenText()
  return text === undefined ? undefined : JSON.parse(text)
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, GIVEN_KEY)
})

describe('what the app says of its constants', () => {
  test('plain data as it is', () => {
    const data = { a: [1, 'two', null, { b: true }], left: undefined }
    expect(says({ 0: () => data, 1: () => 'x' })).toEqual({
      0: { a: [1, 'two', null, { b: true }] },
      1: 'x',
    })
  })

  test('nothing that JSON would change', () => {
    class Point {
      x = 1
    }
    const round: Record<string, unknown> = {}
    round.self = round
    const worked = Object.defineProperty({}, 'now', { get: () => 1, enumerable: true })
    const values = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -0,
      new Date(0),
      new Map(),
      new Point(),
      round,
      worked,
      { toJSON: () => 1 },
      [undefined],
      // biome-ignore lint/suspicious/noSparseArray: this is what it is about
      [1, , 2],
      () => 1,
      Symbol('s'),
      undefined,
    ]
    for (const value of values) expect(says({ 0: () => value, 1: () => [value] })).toEqual({})
    // The type says that it is a `bigint`.
    expect(says({ 0: () => 12345678901234567890n })).toEqual({ 0: '12345678901234567890' })
  })

  test('a value that can not be read leaves the others', () => {
    const none = (): unknown => {
      throw new TypeError('no such field')
    }
    expect(says({ 0: none, 1: () => 2 })).toEqual({ 1: 2 })
  })

  test('is a file that only this user can read, and no part of one is ever there', () => {
    const folder = mkdtempSync(join(tmpdir(), 'fyrqo-given-'))
    try {
      tellGiven(folder)
      expect(existsSync(join(folder, 'given'))).toBe(false)
      says({ 0: () => 'x' })
      tellGiven(folder)
      expect(readdirSync(folder)).toEqual(['given'])
      expect(readFileSync(join(folder, 'given'), 'utf8')).toBe('{"0":"x"}')
      expect(statSync(join(folder, 'given')).mode & 0o777).toBe(0o600)
    } finally {
      rmSync(folder, { recursive: true })
    }
  })
})
