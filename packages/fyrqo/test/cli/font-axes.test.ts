import { expect, test } from 'bun:test'
import { hasAxes } from '../../src/cli/font-axes.ts'

/** The head of a font file with these tables. */
function sfnt(kind: 'ttf' | 'woff', tables: string[]): Buffer {
  const [start, size, count] = kind === 'woff' ? [44, 20, 12] : [12, 16, 4]
  const file = Buffer.alloc(start + size * tables.length + 48)
  if (kind === 'woff') file.write('wOFF')
  else file.writeUInt32BE(0x00010000)
  file.writeUInt16BE(tables.length, count)
  for (const [i, name] of tables.entries()) file.write(name, start + i * size, 'latin1')
  return file
}

/** A WOFF2 file: each table by its flags (or a name of its own), its size, and its size as stored when that differs. */
function woff2(tables: (number | string)[][]): Buffer {
  const head = Buffer.alloc(48)
  head.write('wOF2')
  head.writeUInt16BE(tables.length, 12)
  const list = tables.flatMap((table) =>
    table.flatMap((part) => (typeof part === 'string' ? [...Buffer.from(part)] : [part])),
  )
  return Buffer.concat([head, Buffer.from(list)])
}

test('a font with axes is told by its tables, in every format', () => {
  for (const kind of ['ttf', 'woff'] as const) {
    expect(hasAxes(sfnt(kind, ['cmap', 'fvar', 'glyf']))).toBe(true)
    expect(hasAxes(sfnt(kind, ['cmap', 'glyf', 'name']))).toBe(false)
  }
  // `glyf` (10) is stored in another form, so it has two sizes; the first of them takes two bytes, one of them 47.
  const before = [
    [0, 5],
    [10, 0x81, 47, 9],
    [63, 'DSIG', 47],
  ]
  expect(hasAxes(woff2([...before, [47, 5]]))).toBe(true)
  expect(hasAxes(woff2([...before, [5, 47]]))).toBe(false)
  // `loca` (11) as it is (version 3) has one size.
  expect(
    hasAxes(
      woff2([
        [11 | (3 << 6), 5],
        [47, 5],
      ]),
    ),
  ).toBe(true)
})

test('what is no font has none', () => {
  expect(hasAxes(Buffer.from('<svg/>'))).toBe(false)
  expect(hasAxes(woff2([]))).toBe(false)
})
