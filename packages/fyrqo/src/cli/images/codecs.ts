/**
 * The codecs behind the image pipeline, behind one small interface so another implementation
 * (`@img/sharp-wasm32`, say) replaces this file only. jSquash: the Squoosh codecs as WebAssembly,
 * installed by the app (RFC 0013) and loaded from it on first use (a build without PNGs never loads
 * the PNG encoder). Build-time only.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type FEATURE_PACKAGES, missingPackages } from '#config/packages'
import { resolveFrom } from '../packages.ts'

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

/** The codec packages in the order their versions make `Codec.version` (part of every cache key). */
const VERSIONED = [
  '@jsquash/avif',
  '@jsquash/webp',
  '@jsquash/jpeg',
  '@jsquash/png',
  '@jsquash/oxipng',
  '@jsquash/resize',
] as const satisfies readonly (typeof FEATURE_PACKAGES.images.packages)[number][]

/** A package's version from its package.json. */
function versionOf(file: string): string {
  const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'))
  const version = typeof pkg === 'object' && pkg !== null ? Reflect.get(pkg, 'version') : undefined
  return typeof version === 'string' ? version : '?'
}

/** A module's default export, from a file of an installed codec package. */
async function load<T>(file: string): Promise<T> {
  const mod: { default: T } = await import(file)
  return mod.default
}

/** Which steps lead to a picture (`worker.ts`). Other steps give other pixels, so the names of the files change too. */
const STEPS = 2

const codecs = new Map<string, Codec>()

/**
 * jSquash, from the app at `root`: MozJPEG, libwebp, libavif (aom), the png crate with oxipng, and Lanczos3
 * resizing. Throws the install command when a codec package is missing.
 */
export function jsquash(root: string, packages: readonly string[] = VERSIONED): Codec {
  const known = codecs.get(root)
  if (known) return known
  const found = new Map<string, string>()
  const missing: string[] = []
  for (const name of packages) {
    const file = resolveFrom(root, `${name}/package.json`)
    if (file) found.set(name, file)
    else missing.push(name)
  }
  if (missing.length > 0) throw new Error(missingPackages('images', missing))
  /** A file of a codec package, such as `@jsquash/png` `encode.js`. */
  const file = (name: string, path: string): string => {
    const manifest = found.get(name)
    if (!manifest) throw new Error(`[fyrqo] images: no codec package ${name}`)
    return join(dirname(manifest), path)
  }
  const codec: Codec = {
    version: [STEPS, ...[...found].map(([name, file]) => `${name}@${versionOf(file)}`)].join(','),
    async decode(format, bytes) {
      const buffer = bytes.slice().buffer
      const decode = await load<Fn<[ArrayBuffer], Pixels>>(file(`@jsquash/${format}`, 'decode.js'))
      return decode(buffer)
    },
    async resize(image, width, height) {
      const resize = await load<Fn<[Pixels, Record<string, unknown>], Pixels>>(
        file('@jsquash/resize', 'index.js'),
      )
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
        const encode = await load<Fn<[Pixels], ArrayBuffer>>(file('@jsquash/png', 'encode.js'))
        const optimise = await load<Fn<[ArrayBuffer, Record<string, unknown>], ArrayBuffer>>(
          file('@jsquash/oxipng', 'optimise.js'),
        )
        return new Uint8Array(await optimise(await encode(image), { level: 2 }))
      }
      const encode = await load<Fn<[Pixels, Record<string, unknown>], ArrayBuffer>>(
        file(`@jsquash/${format}`, 'encode.js'),
      )
      const options =
        format === 'avif'
          ? { quality: s.quality.avif, speed: s.avifSpeed }
          : format === 'webp'
            ? { quality: s.quality.webp }
            : { quality: s.quality.jpeg, progressive: true }
      return new Uint8Array(await encode(image, options))
    },
  }
  codecs.set(root, codec)
  return codec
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
