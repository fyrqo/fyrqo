/** `text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')` for each letter that there is, in Duoryn and here. */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { typedApp } from '../cli/fixtures/app.ts'
import { COMPILER, compared } from './duoryn-run.ts'

const { root, remove } = typedApp()
const folder = mkdtempSync(join(root, 'letters-'))
afterAll(() => {
  rmSync(folder, { recursive: true, force: true })
  remove()
})

const SOURCE = `export const plain = (text: string) => text.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')
export const all = (text: string) => text.normalize('NFD').replace(/\\p{M}/gu, '')
`
const LAST = 0x10ffff
/** Up to here each letter is asked for alone, further on so many at once. */
const ALONE = 0x3100
const AT_ONCE = 256

/** The letters from `from` on, without the halves of one. */
const letters = (from: number, count: number): string =>
  Array.from({ length: Math.min(count, LAST + 1 - from) }, (_, i) => from + i)
    .filter((code) => code < 0xd800 || code > 0xdfff)
    .map((code) => String.fromCodePoint(code))
    .join('')

test.each(COMPILER ? ['every letter'] : [])(
  '%s loses its accents as in JavaScript, or is left to it',
  async () => {
    const calls: [string][] = Array.from({ length: ALONE }, (_, code) => [`a${letters(code, 1)}`])
    for (let from = ALONE; from <= LAST; from += AT_ONCE) calls.push([letters(from, AT_ONCE)])
    // Marks in another order than Unicode has them.
    calls.push(['e\u0302\u0323'], ['\u0301a'], ['Tiếng Việt'])
    const { differences, halves, outcomes } = await compared(root, folder, SOURCE, [
      { name: 'plain', calls },
      { name: 'all', calls },
    ])
    expect(outcomes.length).toBe(2 * calls.length)
    expect(differences.slice(0, 3)).toEqual([])
    const left = new Set(halves.map(({ args }) => String(args[0])))
    for (const text of ['é', 'ß', 'Ω', 'й', 'ệ', 'Ấ', '–', '€'])
      expect(left.has(`a${text}`)).toBe(false)
    // JavaScript takes the syllables of Korean and some signs of Japanese apart.
    expect(left.has(letters(0xac00, AT_ONCE))).toBe(true)
  },
  120_000,
)
