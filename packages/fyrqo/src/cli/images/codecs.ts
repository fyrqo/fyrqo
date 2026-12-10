/**
 * The codecs behind the image pipeline, behind one small interface so another implementation
 * (`@img/sharp-wasm32`, say) replaces this file only. jSquash: the Squoosh codecs as WebAssembly,
 * loaded on first use (a build without PNGs never loads the PNG encoder). Build-time only.
 */
import avifPkg from '@jsquash/avif/package.json' with { type: 'json' }
import jpegPkg from '@jsquash/jpeg/package.json' with { type: 'json' }
import oxipngPkg from '@jsquash/oxipng/package.json' with { type: 'json' }
import pngPkg from '@jsquash/png/package.json' with { type: 'json' }
import resizePkg from '@jsquash/resize/package.json' with { type: 'json' }
import webpPkg from '@jsquash/webp/package.json' with { type: 'json' }

/** RGBA pixels, 8 bits per channel. */
export interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

export type DecodeFormat = 'jpeg' | 'png' | 'webp' | 'avif'
export type EncodeFormat = 'avif' | 'webp' | 'jpeg' | 'png'

export interface EncodeSettings {
  quality: { avif: number; webp: number; jpeg: number }
  avifSpeed: number
}

export interface Codec {
  /** Changes whenever an output could: part of every cache key. */
  version: string
  decode(format: DecodeFormat, bytes: Uint8Array): Promise<Pixels>
  resize(image: Pixels, width: number, height: number): Promise<Pixels>
  encode(format: EncodeFormat, image: Pixels, settings: EncodeSettings): Promise<Uint8Array>
}

// jSquash returns and expects `ImageData`, which Bun does not have.
const g = globalThis as { ImageData?: unknown }
g.ImageData ??= class ImageData {
  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}
}

type Fn<A extends unknown[], R> = (...args: A) => Promise<R>
const load = <T>(spec: string): Promise<{ default: T }> => import(spec)

/** jSquash: MozJPEG, libwebp, libavif (aom), the png crate with oxipng, and Lanczos3 resizing. */
export const jsquash: Codec = {
  version: [avifPkg, webpPkg, jpegPkg, pngPkg, oxipngPkg, resizePkg]
    .map((p) => `${p.name}@${p.version}`)
    .join(','),
  async decode(format, bytes) {
    const buffer = bytes.slice().buffer
    const decode = (await load<Fn<[ArrayBuffer], Pixels>>(`@jsquash/${format}/decode.js`)).default
    return decode(buffer)
  },
  async resize(image, width, height) {
    const resize = (await load<Fn<[Pixels, Record<string, unknown>], Pixels>>('@jsquash/resize'))
      .default
    // Lanczos3 in linear light, premultiplied: no dark fringes on edges or transparency.
    return resize(image, {
      width,
      height,
      method: 'lanczos3',
      fitMethod: 'stretch',
      premultiply: true,
      linearRGB: true,
    })
  },
  async encode(format, image, s) {
    if (format === 'png') {
      const encode = (await load<Fn<[Pixels], ArrayBuffer>>('@jsquash/png/encode.js')).default
      const optimise = (
        await load<Fn<[ArrayBuffer, Record<string, unknown>], ArrayBuffer>>(
          '@jsquash/oxipng/optimise.js',
        )
      ).default
      return new Uint8Array(await optimise(await encode(image), { level: 2 }))
    }
    const encode = (
      await load<Fn<[Pixels, Record<string, unknown>], ArrayBuffer>>(`@jsquash/${format}/encode.js`)
    ).default
    const options =
      format === 'avif'
        ? { quality: s.quality.avif, speed: s.avifSpeed }
        : format === 'webp'
          ? { quality: s.quality.webp }
          : { quality: s.quality.jpeg, progressive: true }
    return new Uint8Array(await encode(image, options))
  },
}

/** Turns decoded pixels upright, per their EXIF orientation (2–8). */
export function orient(image: Pixels, orientation: number): Pixels {
  if (orientation <= 1 || orientation > 8) return image
  const { width: w, height: h, data } = image
  const turned = orientation >= 5
  const ow = turned ? h : w
  const oh = turned ? w : h
  const out = new Uint8ClampedArray(data.length)
  const src = new Uint32Array(data.buffer, data.byteOffset, w * h)
  const dst = new Uint32Array(out.buffer)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Where source pixel (x, y) goes in the upright image.
      let dx: number
      let dy: number
      switch (orientation) {
        case 2:
          dx = w - 1 - x
          dy = y
          break
        case 3:
          dx = w - 1 - x
          dy = h - 1 - y
          break
        case 4:
          dx = x
          dy = h - 1 - y
          break
        case 5:
          dx = y
          dy = x
          break
        case 6:
          dx = h - 1 - y
          dy = x
          break
        case 7:
          dx = h - 1 - y
          dy = w - 1 - x
          break
        default:
          dx = y
          dy = w - 1 - x
      }
      dst[dy * ow + dx] = src[y * w + x] as number
    }
  return { data: out, width: ow, height: oh }
}
