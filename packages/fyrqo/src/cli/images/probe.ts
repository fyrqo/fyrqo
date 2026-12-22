/**
 * Image dimensions from file headers, without decoding: JPEG (with EXIF orientation), PNG, GIF,
 * WebP, AVIF and SVG. Fast enough to run on every import in dev.
 */

export type SourceFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'gif' | 'svg'

export interface Probe {
  format: SourceFormat
  /** Display size: after EXIF orientation. */
  width: number
  height: number
  /** EXIF orientation (1–8); 1 when absent. */
  orientation: number
}

const ascii = (b: Uint8Array, at: number, n: number): string =>
  String.fromCharCode(...b.subarray(at, at + n))

function fail(file: string, why: string): never {
  throw new Error(`[fyrqo] ${file}: ${why}`)
}

/** Reads a file's format and size from its header. */
export function probe(bytes: Uint8Array, file = 'image'): Probe {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const plain = (format: SourceFormat, width: number, height: number): Probe => ({
    format,
    width,
    height,
    orientation: 1,
  })
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes, v, file)
  if (
    bytes.length >= 33 &&
    ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n' &&
    v.getUint32(8) === 13 &&
    ascii(bytes, 12, 4) === 'IHDR'
  )
    return plain('png', v.getUint32(16), v.getUint32(20))
  if (bytes.length >= 13 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6)))
    return plain('gif', v.getUint16(6, true), v.getUint16(8, true))
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    const chunk = ascii(bytes, 12, 4)
    if (chunk === 'VP8X')
      return plain(
        'webp',
        1 + (v.getUint32(24, true) & 0xffffff),
        1 + (v.getUint32(27, true) & 0xffffff),
      )
    if (chunk === 'VP8L') {
      const b = v.getUint32(21, true)
      return plain('webp', 1 + (b & 0x3fff), 1 + ((b >> 14) & 0x3fff))
    }
    if (chunk === 'VP8 ')
      return plain('webp', v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff)
    fail(file, `unknown WebP chunk ${chunk}`)
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp') return avif(bytes, v, file)
  const text = new TextDecoder().decode(bytes.subarray(0, 4096))
  if (/<svg[\s>]/.test(text)) return svg(text, file)
  return fail(file, 'not a JPEG, PNG, GIF, WebP, AVIF or SVG image')
}

function jpeg(b: Uint8Array, v: DataView, file: string): Probe {
  let orientation = 1
  let at = 2
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) fail(file, 'broken JPEG')
    const marker = b[at + 1] as number
    if (marker === 0xff) {
      at++
      continue
    }
    const len = v.getUint16(at + 2)
    // APP1 "Exif\0\0": a TIFF header, then IFD0, which holds the orientation (tag 0x0112).
    if (marker === 0xe1 && ascii(b, at + 4, 4) === 'Exif') orientation = exif(v, at + 10)
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC), carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = v.getUint16(at + 5)
      const width = v.getUint16(at + 7)
      const turned = orientation >= 5
      return {
        format: 'jpeg',
        width: turned ? height : width,
        height: turned ? width : height,
        orientation,
      }
    }
    at += 2 + len
  }
  return fail(file, 'JPEG without a frame header')
}

function exif(v: DataView, tiff: number): number {
  if (tiff + 8 > v.byteLength) return 1
  const le = v.getUint16(tiff) === 0x4949
  const ifd = tiff + v.getUint32(tiff + 4, le)
  if (ifd + 2 > v.byteLength) return 1
  const count = v.getUint16(ifd, le)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > v.byteLength) break
    if (v.getUint16(entry, le) === 0x0112) {
      const o = v.getUint16(entry + 8, le)
      return o >= 1 && o <= 8 ? o : 1
    }
  }
  return 1
}

/** AVIF (ISOBMFF): the `ispe` property box holds the image size. */
function avif(b: Uint8Array, v: DataView, file: string): Probe {
  const brand = ascii(b, 8, 4)
  if (brand !== 'avif' && brand !== 'avis') fail(file, `unsupported ISOBMFF brand ${brand}`)
  for (let at = 12; at + 20 <= b.length; at++)
    if (b[at] === 0x69 && ascii(b, at, 4) === 'ispe')
      return {
        format: 'avif',
        width: v.getUint32(at + 8),
        height: v.getUint32(at + 12),
        orientation: 1,
      }
  return fail(file, 'AVIF without an image size (ispe)')
}

function svg(text: string, file: string): Probe {
  const tag = /<svg\b[^>]*>/.exec(text)?.[0] ?? ''
  const attr = (name: string): string | undefined =>
    new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1]
  const px = (s: string | undefined): number | undefined => {
    const m = s ? /^\s*([\d.]+)\s*(px)?\s*$/.exec(s) : null
    return m ? Math.round(Number(m[1])) : undefined
  }
  const box = attr('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  const width = px(attr('width')) ?? (box && box.length === 4 ? Math.round(box[2] as number) : 0)
  const height = px(attr('height')) ?? (box && box.length === 4 ? Math.round(box[3] as number) : 0)
  if (!width || !height)
    fail(file, 'an SVG needs a `viewBox` or a `width` and `height` in px, so its size is known')
  return { format: 'svg', width, height, orientation: 1 }
}
