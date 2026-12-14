import { expect, test } from 'bun:test'
import { deflateSync } from 'node:zlib'
import {
  compose,
  decodePng,
  encodePng,
  fitSize,
  type Image,
  icns,
  ico,
  parseColor,
  resize,
} from '../../src/config/raster.ts'
import fixtures from './fixtures/png.json' with { type: 'json' }

const bytes = (b64: string): Uint8Array => new Uint8Array(Buffer.from(b64, 'base64'))

test('decodes every PNG color type the way libpng does (Pillow wrote these and read them back)', () => {
  for (const [name, f] of Object.entries(fixtures)) {
    const image = decodePng(bytes(f.png))
    expect([name, image.width, image.height]).toEqual([name, 5, 3])
    expect([name, ...image.data]).toEqual([name, ...f.rgba])
  }
})

test('encodes RGBA losslessly', () => {
  const data = new Uint8Array(7 * 5 * 4)
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + (i >> 3)) & 0xff
  const image = { width: 7, height: 5, data }
  expect(decodePng(encodePng(image))).toEqual(image)
})

/** A minimal interlaced (Adam7) encoder, to check the decoder against an independent writer. */
function interlaced(image: Image): Uint8Array {
  const plain = encodePng(image)
  const passes = [
    [0, 0, 8, 8],
    [4, 0, 8, 8],
    [0, 4, 4, 8],
    [2, 0, 4, 4],
    [0, 2, 2, 4],
    [1, 0, 2, 2],
    [0, 1, 1, 2],
  ] as const
  const rows: number[] = []
  for (const [x0, y0, dx, dy] of passes)
    for (let y = y0; y < image.height; y += dy) {
      if (x0 >= image.width) continue
      rows.push(0)
      for (let x = x0; x < image.width; x += dx)
        for (let c = 0; c < 4; c++) rows.push(image.data[(y * image.width + x) * 4 + c] ?? 0)
    }
  // Same chunks as the plain file, with the interlace flag set and the new pixel data.
  const ihdr = plain.slice(0, 33)
  ihdr[28] = 1
  const crcOf = (b: Uint8Array): number => {
    let c = 0xffffffff
    for (const x of b) {
      c ^= x
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    return (c ^ 0xffffffff) >>> 0
  }
  new DataView(ihdr.buffer).setUint32(29, crcOf(ihdr.subarray(12, 29)))
  const body = new Uint8Array(deflateSync(new Uint8Array(rows)))
  const idat = new Uint8Array(12 + body.length)
  const iv = new DataView(idat.buffer)
  iv.setUint32(0, body.length)
  idat.set([73, 68, 65, 84], 4)
  idat.set(body, 8)
  iv.setUint32(8 + body.length, crcOf(idat.subarray(4, 8 + body.length)))
  const iend = plain.slice(plain.length - 12)
  return new Uint8Array([...ihdr, ...idat, ...iend])
}

test('decodes interlaced (Adam7) PNGs', () => {
  for (const [w, h] of [
    [1, 1],
    [3, 2],
    [9, 9],
    [13, 6],
  ] as const) {
    const data = new Uint8Array(w * h * 4)
    for (let i = 0; i < data.length; i++) data[i] = (i * 53) & 0xff
    expect(decodePng(interlaced({ width: w, height: h, data }))).toEqual({
      width: w,
      height: h,
      data,
    })
  }
})

test('resizes by area, weighting color by alpha (no dark fringes from transparent pixels)', () => {
  const red = [255, 0, 0, 255]
  const clear = [0, 0, 0, 0]
  const image = { width: 2, height: 1, data: new Uint8Array([...red, ...clear]) }
  expect([...resize(image, 1, 1).data]).toEqual([255, 0, 0, 128])
  const grid = { width: 4, height: 4, data: new Uint8Array(64) }
  for (let i = 0; i < 16; i++) grid.data.set([i * 16, 0, 0, 255], i * 4)
  // Each 2×2 block averages to its mean.
  expect([...resize(grid, 2, 2).data.filter((_, i) => i % 4 === 0)]).toEqual([40, 72, 168, 200])
  expect(fitSize(1000, 500, 100)).toEqual([100, 50])
})

test('composes onto a background, centered', () => {
  const dot = { width: 1, height: 1, data: new Uint8Array([0, 0, 255, 128]) }
  const out = compose(dot, 3, parseColor('#fff'))
  expect([...out.data.slice(16, 20)]).toEqual([127, 127, 255, 255])
  expect([...out.data.slice(0, 4)]).toEqual([255, 255, 255, 255])
  expect(parseColor('#0b0b0f80')).toEqual([11, 11, 15, 128])
  expect(() => parseColor('red')).toThrow('hex color')
})

test('ico and icns hold the PNGs with valid headers', () => {
  const png = encodePng({ width: 1, height: 1, data: new Uint8Array(4) })
  const i = ico([
    { size: 16, png },
    { size: 256, png },
  ])
  const v = new DataView(i.buffer)
  expect([v.getUint16(2, true), v.getUint16(4, true)]).toEqual([1, 2])
  expect([i[6], i[22]]).toEqual([16, 0]) // 256 is written as 0
  expect(v.getUint32(6 + 12, true)).toBe(6 + 32)
  expect([...i.slice(38, 42)]).toEqual([137, 80, 78, 71])
  const n = icns([{ size: 512, png }])
  expect(new TextDecoder().decode(n.slice(0, 4))).toBe('icns')
  expect(new DataView(n.buffer).getUint32(4)).toBe(n.length)
  expect(new TextDecoder().decode(n.slice(8, 12))).toBe('ic09')
})
