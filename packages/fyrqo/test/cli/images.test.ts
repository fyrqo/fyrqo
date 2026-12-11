import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveImages } from '../../src/cli/config.ts'
import { describeImage, sourceWidths } from '../../src/cli/images/index.ts'
import { probe } from '../../src/cli/images/probe.ts'

const dir = join(import.meta.dir, 'fixtures', 'images')
const bytes = (f: string): Uint8Array => readFileSync(join(dir, f))
const images = resolveImages('/app')

describe('probe', () => {
  test('reads the size of each format from its header', () => {
    expect(probe(bytes('photo.jpg'))).toEqual({
      format: 'jpeg',
      width: 40,
      height: 30,
      orientation: 1,
    })
    expect(probe(bytes('alpha.png'))).toMatchObject({ format: 'png', width: 24, height: 16 })
    expect(probe(bytes('photo.webp'))).toMatchObject({ format: 'webp', width: 20, height: 10 })
    expect(probe(bytes('lossless.webp'))).toMatchObject({ format: 'webp', width: 21, height: 11 })
    expect(probe(bytes('photo.avif'))).toMatchObject({ format: 'avif', width: 16, height: 12 })
    expect(probe(bytes('anim.gif'))).toMatchObject({ format: 'gif', width: 3, height: 2 })
    expect(probe(bytes('logo.svg'))).toMatchObject({ format: 'svg', width: 120, height: 40 })
    expect(probe(bytes('sized.svg'))).toMatchObject({ format: 'svg', width: 64, height: 32 })
  })

  test('applies the EXIF orientation to the size', () => {
    expect(probe(bytes('rotated.jpg'))).toEqual({
      format: 'jpeg',
      width: 30,
      height: 40,
      orientation: 6,
    })
  })

  test('fails clearly on what it cannot measure', () => {
    expect(() => probe(new TextEncoder().encode('hello'), 'a.png')).toThrow(
      'a.png: not a JPEG, PNG, GIF, WebP, AVIF or SVG image',
    )
    expect(() => probe(new TextEncoder().encode('<svg></svg>'), 'b.svg')).toThrow('viewBox')
  })
})

describe('describeImage', () => {
  test('never upscales: widths up to the source, plus the source width', () => {
    expect(sourceWidths(3000, [640, 960, 1280, 1920, 2560])).toEqual([640, 960, 1280, 1920, 2560])
    expect(sourceWidths(2560, [640, 960, 1280, 1920, 2560])).toEqual([640, 960, 1280, 1920, 2560])
    expect(sourceWidths(1000, [640, 960, 1280])).toEqual([640, 960, 1000])
    expect(sourceWidths(300, [640, 960])).toEqual([300])
  })

  test('modern formats first, the source format last, with hashed names', () => {
    const { source, outputs } = describeImage('/app/src/hero image.jpg', bytes('photo.jpg'), {
      ...images,
      widths: [16, 32, 64],
    })
    expect(source.format).toBe('jpeg')
    expect(source.width).toBe(40)
    expect(Object.keys(source.files ?? {})).toEqual(['avif', 'webp', 'jpeg'])
    expect(Object.keys(source.files?.jpeg ?? {})).toEqual(['16', '32', '40'])
    expect(source.src).toMatch(/^\/_fyrqo\/img\/hero-image\.[0-9a-f]{8}\.40\.jpg$/)
    expect(outputs.size).toBe(9)
    // A PNG stays PNG (transparency); a WebP source is its own fallback.
    const png = describeImage('a.png', bytes('alpha.png'), images).source
    expect(Object.keys(png.files ?? {})).toEqual(['avif', 'webp', 'png'])
    const webp = describeImage('a.webp', bytes('photo.webp'), images).source
    expect(Object.keys(webp.files ?? {})).toEqual(['avif', 'webp'])
    expect(
      Object.keys(
        describeImage('a.jpg', bytes('photo.jpg'), { ...images, formats: [] }).source.files ?? {},
      ),
    ).toEqual(['jpeg'])
  })

  test('SVG and GIF are served as they are', () => {
    const svg = describeImage('/a/logo.svg', bytes('logo.svg'), images)
    expect(svg.source).toMatchObject({ format: 'svg', width: 120, height: 40, files: {} })
    expect(svg.source.src).toMatch(/^\/_fyrqo\/img\/logo\.[0-9a-f]{8}\.svg$/)
    expect([...svg.outputs.values()]).toEqual([{ kind: 'copy', source: '/a/logo.svg' }])
    expect(describeImage('/a/anim.gif', bytes('anim.gif'), images).source.files).toEqual({})
  })

  test('the hash follows the bytes and the settings, not the path', () => {
    const a = describeImage('/x/photo.jpg', bytes('photo.jpg'), images).source.src
    expect(describeImage('/y/photo.jpg', bytes('photo.jpg'), images).source.src).toBe(a)
    expect(
      describeImage('/x/photo.jpg', bytes('photo.jpg'), {
        ...images,
        quality: { ...images.quality, avif: 40 },
      }).source.src,
    ).not.toBe(a)
    expect(describeImage('/x/photo.jpg', bytes('rotated.jpg'), images).source.src).not.toBe(a)
  })

  test('refuses sources over IMAGE_MAX_PIXELS', () => {
    // A PNG header claiming 10 000 × 10 000.
    const png = new Uint8Array(bytes('alpha.png'))
    new DataView(png.buffer).setUint32(16, 10_000)
    new DataView(png.buffer).setUint32(20, 10_000)
    expect(() => describeImage('huge.png', png, images)).toThrow('more than 40,000,000 pixels')
    // `images.maxPixels` moves the limit, both ways.
    expect(() =>
      describeImage('huge.png', png, { ...images, maxPixels: 100_000_000 }),
    ).not.toThrow()
    const small = bytes('alpha.png')
    expect(() => describeImage('alpha.png', small, { ...images, maxPixels: 1 })).toThrow(
      'more than 1 pixels (`images.maxPixels`)',
    )
  })
})
