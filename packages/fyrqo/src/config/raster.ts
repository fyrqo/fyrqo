/**
 * Just enough raster work for app icons, in plain TypeScript: PNG in and out, resizing, padding
 * onto a square, and the `.ico` and `.icns` containers (both hold PNGs). SVG sources are drawn by
 * resvg (`icons.ts`), straight at each size.
 */
import { deflateSync, inflateSync } from 'node:zlib'

/** RGBA pixels, 8 bits per channel, not premultiplied. */
export interface Image {
  width: number
  height: number
  data: Uint8Array
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** Undoes the PNG row filters of one (sub)image, in place; returns the raw rows. */
function unfilter(
  data: Uint8Array,
  at: number,
  height: number,
  bpp: number,
  stride: number,
): Uint8Array {
  const out = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const type = data[at + y * (stride + 1)] ?? 0
    const src = at + y * (stride + 1) + 1
    const row = y * stride
    for (let x = 0; x < stride; x++) {
      const raw = data[src + x] ?? 0
      const a = x >= bpp ? (out[row + x - bpp] ?? 0) : 0
      const b = y > 0 ? (out[row - stride + x] ?? 0) : 0
      const c = x >= bpp && y > 0 ? (out[row - stride + x - bpp] ?? 0) : 0
      const v =
        type === 0
          ? raw
          : type === 1
            ? raw + a
            : type === 2
              ? raw + b
              : type === 3
                ? raw + ((a + b) >> 1)
                : type === 4
                  ? raw + paeth(a, b, c)
                  : -1
      if (v < 0) throw new Error(`PNG: unknown row filter ${type}`)
      out[row + x] = v & 0xff
    }
  }
  return out
}

/** Parse the image header, optional palette and transparency, and compressed chunks without copying their views. */
function pngChunks(bytes: Uint8Array) {
  if (!SIGNATURE.every((b, i) => bytes[i] === b)) throw new Error('not a PNG file')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 8
  let width = 0
  let height = 0
  let depth = 0
  let color = 0
  let interlace = 0
  let palette: Uint8Array = new Uint8Array(0)
  let trns: Uint8Array | null = null
  const idat: Uint8Array[] = []
  while (at + 8 <= bytes.length) {
    const length = view.getUint32(at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    const body = bytes.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      width = view.getUint32(at + 8)
      height = view.getUint32(at + 12)
      depth = body[8] ?? 0
      color = body[9] ?? 0
      interlace = body[12] ?? 0
    } else if (type === 'PLTE') palette = body
    else if (type === 'tRNS') trns = body
    else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    at += 12 + length
  }
  if (width === 0 || height === 0) throw new Error('PNG: no image header')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color]
  if (channels === undefined) throw new Error(`PNG: unknown color type ${color}`)
  return { width, height, depth, color, interlace, palette, trns, idat, channels }
}

/** Decodes a PNG (every color type and bit depth, interlaced or not) to 8-bit RGBA. */
export function decodePng(bytes: Uint8Array): Image {
  const { width, height, depth, color, interlace, palette, trns, idat, channels } = pngChunks(bytes)
  const bits = depth * channels
  const bpp = Math.max(1, bits >> 3)
  const joined = new Uint8Array(idat.reduce((n, c) => n + c.length, 0))
  let o = 0
  for (const c of idat) {
    joined.set(c, o)
    o += c.length
  }
  const data = new Uint8Array(inflateSync(joined))
  const out = new Uint8Array(width * height * 4)
  const max = (1 << depth) - 1
  const sample = (row: Uint8Array, base: number, x: number, ch: number): number => {
    if (depth === 8) return row[base + x * channels + ch] ?? 0
    if (depth === 16) return row[base + (x * channels + ch) * 2] ?? 0 // the high byte
    const index = (x * channels + ch) * depth
    const byte = row[base + (index >> 3)] ?? 0
    return (byte >> (8 - depth - (index & 7))) & max
  }
  const transparent = (row: Uint8Array, base: number, x: number): boolean => {
    if (!trns) return false
    if (color === 0) {
      const v =
        depth === 16
          ? ((row[base + x * 2] ?? 0) << 8) | (row[base + x * 2 + 1] ?? 0)
          : sample(row, base, x, 0)
      return v === (((trns[0] ?? 0) << 8) | (trns[1] ?? 0))
    }
    if (color === 2) {
      const key = (i: number): number => ((trns?.[i * 2] ?? 0) << 8) | (trns?.[i * 2 + 1] ?? 0)
      const full = (ch: number): number =>
        depth === 16
          ? ((row[base + (x * 3 + ch) * 2] ?? 0) << 8) | (row[base + (x * 3 + ch) * 2 + 1] ?? 0)
          : (row[base + x * 3 + ch] ?? 0)
      return full(0) === key(0) && full(1) === key(1) && full(2) === key(2)
    }
    return false
  }
  const put = (
    rows: Uint8Array,
    stride: number,
    w: number,
    h: number,
    place: (x: number, y: number) => number,
  ): void => {
    for (let y = 0; y < h; y++) {
      const base = y * stride
      for (let x = 0; x < w; x++) {
        const p = place(x, y) * 4
        if (color === 3) {
          const i = sample(rows, base, x, 0)
          out[p] = palette[i * 3] ?? 0
          out[p + 1] = palette[i * 3 + 1] ?? 0
          out[p + 2] = palette[i * 3 + 2] ?? 0
          out[p + 3] = trns?.[i] ?? 255
          continue
        }
        const scale = (v: number): number => (depth >= 8 ? v : Math.round((v * 255) / max))
        if (color === 0 || color === 4) {
          const g = scale(sample(rows, base, x, 0))
          out[p] = g
          out[p + 1] = g
          out[p + 2] = g
          out[p + 3] = color === 4 ? sample(rows, base, x, 1) : transparent(rows, base, x) ? 0 : 255
        } else {
          out[p] = sample(rows, base, x, 0)
          out[p + 1] = sample(rows, base, x, 1)
          out[p + 2] = sample(rows, base, x, 2)
          out[p + 3] = color === 6 ? sample(rows, base, x, 3) : transparent(rows, base, x) ? 0 : 255
        }
      }
    }
  }
  if (interlace === 0) {
    const stride = Math.ceil((width * bits) / 8)
    put(unfilter(data, 0, height, bpp, stride), stride, width, height, (x, y) => y * width + x)
  } else {
    // Adam7: seven passes, each a smaller image on its own grid.
    const passes = [
      [0, 0, 8, 8],
      [4, 0, 8, 8],
      [0, 4, 4, 8],
      [2, 0, 4, 4],
      [0, 2, 2, 4],
      [1, 0, 2, 2],
      [0, 1, 1, 2],
    ] as const
    let offset = 0
    for (const [x0, y0, dx, dy] of passes) {
      const w = Math.ceil((width - x0) / dx)
      const h = Math.ceil((height - y0) / dy)
      if (w <= 0 || h <= 0) continue
      const stride = Math.ceil((w * bits) / 8)
      put(
        unfilter(data, offset, h, bpp, stride),
        stride,
        w,
        h,
        (x, y) => (y0 + y * dy) * width + x0 + x * dx,
      )
      offset += h * (stride + 1)
    }
  }
  return { width, height, data: out }
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(body, 8)
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)))
  return out
}

/** Encodes RGBA as an 8-bit PNG; each row takes the filter that leaves the smallest sum (as libpng does). */
export function encodePng(image: Image): Uint8Array {
  const { width, height, data } = image
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  const line = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    let bestSum = Number.POSITIVE_INFINITY
    for (let type = 0; type <= 4; type++) {
      let sum = 0
      for (let x = 0; x < stride; x++) {
        const v = data[y * stride + x] ?? 0
        const a = x >= 4 ? (data[y * stride + x - 4] ?? 0) : 0
        const b = y > 0 ? (data[(y - 1) * stride + x] ?? 0) : 0
        const c = x >= 4 && y > 0 ? (data[(y - 1) * stride + x - 4] ?? 0) : 0
        const f =
          (v -
            (type === 0
              ? 0
              : type === 1
                ? a
                : type === 2
                  ? b
                  : type === 3
                    ? (a + b) >> 1
                    : paeth(a, b, c))) &
          0xff
        line[x] = f
        sum += f < 128 ? f : 256 - f
      }
      if (sum < bestSum) {
        bestSum = sum
        raw[y * (stride + 1)] = type
        raw.set(line, y * (stride + 1) + 1)
      }
    }
  }
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  const parts = [
    new Uint8Array(SIGNATURE),
    chunk('IHDR', header),
    chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 9 }))),
    chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * Resizes by area averaging (every source pixel counts, by how much of it falls in each target
 * pixel): sharp, without moiré, for the large reductions icons need. Colors are averaged weighted
 * by alpha, so transparent pixels do not darken the edges.
 */
export function resize(image: Image, width: number, height: number): Image {
  const sx = image.width / width
  const sy = image.height / height
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const y0 = y * sy
    const y1 = y0 + sy
    for (let x = 0; x < width; x++) {
      const x0 = x * sx
      const x1 = x0 + sx
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let area = 0
      for (let py = Math.floor(y0); py < Math.min(Math.ceil(y1), image.height); py++) {
        const wy = Math.min(py + 1, y1) - Math.max(py, y0)
        for (let px = Math.floor(x0); px < Math.min(Math.ceil(x1), image.width); px++) {
          const w = (Math.min(px + 1, x1) - Math.max(px, x0)) * wy
          const i = (py * image.width + px) * 4
          const alpha = (image.data[i + 3] ?? 0) * w
          r += (image.data[i] ?? 0) * alpha
          g += (image.data[i + 1] ?? 0) * alpha
          b += (image.data[i + 2] ?? 0) * alpha
          a += alpha
          area += w
        }
      }
      const o = (y * width + x) * 4
      if (a > 0) {
        out[o] = Math.round(r / a)
        out[o + 1] = Math.round(g / a)
        out[o + 2] = Math.round(b / a)
      }
      out[o + 3] = area > 0 ? Math.round(a / area) : 0
    }
  }
  return { width, height, data: out }
}

/** A CSS hex color (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) or `transparent`, as RGBA. */
export function parseColor(color: string): [number, number, number, number] {
  if (color === 'transparent') return [0, 0, 0, 0]
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim())?.[1]
  if (!hex)
    throw new Error(`icon background: use a hex color like #0b0b0f, not ${JSON.stringify(color)}`)
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex
  const n = (i: number): number => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16)
  return [n(0), n(1), n(2), full.length === 8 ? n(3) : 255]
}

/**
 * Places `image` (already sized to fit `size - 2 * padding`) in the middle of a `size` square
 * filled with `background`, blending its edges over it.
 */
export function compose(
  image: Image,
  size: number,
  background: [number, number, number, number],
): Image {
  const data = new Uint8Array(size * size * 4)
  const [br, bg, bb, ba] = background
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = br
    data[i * 4 + 1] = bg
    data[i * 4 + 2] = bb
    data[i * 4 + 3] = ba
  }
  const left = Math.floor((size - image.width) / 2)
  const top = Math.floor((size - image.height) / 2)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const s = (y * image.width + x) * 4
      const d = ((top + y) * size + left + x) * 4
      const sa = (image.data[s + 3] ?? 0) / 255
      const da = (data[d + 3] ?? 0) / 255
      const oa = sa + da * (1 - sa)
      for (let c = 0; c < 3; c++) {
        const sc = image.data[s + c] ?? 0
        const dc = data[d + c] ?? 0
        data[d + c] = oa > 0 ? Math.round((sc * sa + dc * da * (1 - sa)) / oa) : 0
      }
      data[d + 3] = Math.round(oa * 255)
    }
  }
  return { width: size, height: size, data }
}

/** Fits a (possibly not square) image inside `box × box`, keeping its proportions. */
export function fitSize(width: number, height: number, box: number): [number, number] {
  const scale = box / Math.max(width, height)
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
}

/** An `.ico` holding PNGs (read by every browser, and by Windows since Vista). */
export function ico(pngs: { size: number; png: Uint8Array }[]): Uint8Array {
  const header = 6 + 16 * pngs.length
  const out = new Uint8Array(header + pngs.reduce((n, p) => n + p.png.length, 0))
  const view = new DataView(out.buffer)
  view.setUint16(2, 1, true) // icon
  view.setUint16(4, pngs.length, true)
  let at = header
  pngs.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i
    out[e] = size >= 256 ? 0 : size // 0 means 256
    out[e + 1] = size >= 256 ? 0 : size
    view.setUint16(e + 4, 1, true) // planes
    view.setUint16(e + 6, 32, true) // bits per pixel
    view.setUint32(e + 8, png.length, true)
    view.setUint32(e + 12, at, true)
    out.set(png, at)
    at += png.length
  })
  return out
}

/** The `.icns` entry type for a PNG of each size (macOS 10.7+ reads PNG in all of them). */
const ICNS_TYPES: Record<number, string[]> = {
  16: ['icp4'],
  32: ['icp5', 'ic11'],
  64: ['icp6', 'ic12'],
  128: ['ic07'],
  256: ['ic08', 'ic13'],
  512: ['ic09', 'ic14'],
  1024: ['ic10'],
}

/** An `.icns` (macOS app icon) holding PNGs. */
export function icns(pngs: { size: number; png: Uint8Array }[]): Uint8Array {
  const entries: { type: string; png: Uint8Array }[] = []
  for (const { size, png } of pngs)
    for (const type of ICNS_TYPES[size] ?? []) entries.push({ type, png })
  const total = 8 + entries.reduce((n, e) => n + 8 + e.png.length, 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  const tag = (at: number, s: string): void => {
    for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i)
  }
  tag(0, 'icns')
  view.setUint32(4, total)
  let at = 8
  for (const { type, png } of entries) {
    tag(at, type)
    view.setUint32(at + 4, 8 + png.length)
    out.set(png, at + 8)
    at += 8 + png.length
  }
  return out
}
