/** What a program beside the server writes to standard error, and how much of it the server keeps (RFC 0046). */
import { expect, test } from 'bun:test'
import { DUORYN_MARK, DUORYN_SAID } from '#config/defaults-duoryn'
import { Said } from '#serve/said'

function said() {
  const shown: string[] = []
  return { shown, said: new Said((text) => shown.push(text)) }
}

test('a mark can come in two pieces', () => {
  const { shown, said: it } = said()
  it.add('careful\n\u0001')
  expect(shown).toEqual([])
  it.add('\nnow')
  it.add(`${DUORYN_MARK}again${DUORYN_MARK}rest`)
  expect(shown).toEqual(['careful\n', 'nowagain'])
  expect(it.kept).toBe('rest')
  it.end()
  expect([shown.at(-1), it.kept]).toEqual(['rest', ''])
})

// With lines, and one line without an end, whose characters are two units each.
test.each(['line \u{1f600}\n', '\u{1f600}'])(
  'a lot of %j is shown as it comes, and nothing is lost',
  (unit) => {
    const { shown, said: it } = said()
    const all = unit.repeat(4_000_000 / unit.length)
    for (let at = 0; at < all.length; at += 4093) {
      it.add(all.slice(at, at + 4093))
      expect(it.kept.length).toBeLessThanOrEqual(DUORYN_SAID)
    }
    // Not for each line again.
    expect(shown.length).toBeLessThanOrEqual((2 * all.length) / DUORYN_SAID)
    for (const text of shown) expect(text).not.toMatch(/\p{Surrogate}/u)
    if (unit.endsWith('\n')) for (const text of shown) expect(text).toEndWith('\n')
    expect([...shown, it.kept].join('') === all).toBe(true)
  },
)
