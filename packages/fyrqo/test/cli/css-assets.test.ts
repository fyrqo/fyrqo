import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractDataUrls, fontFallbacks, latinFonts } from '../../src/cli/css-assets.ts'

const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64')

describe('extractDataUrls', () => {
  test('moves large fonts and images out to hashed files, keeps small or unknown ones inline', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fyrqo-css-'))
    const css = [
      `@font-face{src:url(data:font/woff2;base64,${b64(4096)})format("woff2")}`,
      `.a{background:url("data:image/png;base64,${b64(3000)}")}`,
      `.b{mask:url(data:image/png;base64,${b64(16)})}`,
      `.c{mask:url(data:image/svg+xml;base64,${b64(5000)})}`,
      `.d{mask:url(data:application/octet-stream;base64,${b64(5000)})}`,
    ].join('')
    const out = extractDataUrls(css, dir, '/_fyrqo/')
    const files = readdirSync(dir).sort()
    expect(files).toHaveLength(3)
    expect(files.some((f) => f.endsWith('.woff2'))).toBe(true)
    expect(files.some((f) => f.endsWith('.png'))).toBe(true)
    for (const f of files) expect(out).toContain(`url(/_fyrqo/${f})`)
    expect(out).toContain(`url(data:image/png;base64,${b64(16)})`)
    expect(files.some((f) => f.endsWith('.svg'))).toBe(true)
    expect(out).toContain('data:application/octet-stream')
    const font = files.find((f) => f.endsWith('.woff2')) as string
    expect(readFileSync(join(dir, font)).byteLength).toBe(4096)
    // Same bytes, same name: deterministic for caching.
    expect(extractDataUrls(css, dir, '/_fyrqo/')).toBe(out)
  })
})

describe('latinFonts', () => {
  test('picks upright basic-Latin woff2 subsets, in order, up to a maximum', () => {
    const face = (url: string, range: string, style = 'normal') =>
      `@font-face{font-family:X;font-style:${style};src:url(${url})format("woff2");unicode-range:${range}}`
    const css = [
      face('/_fyrqo/ext.woff2', 'U+100-2ba,U+2bd-2c5'),
      face('/_fyrqo/a.woff2', 'U+??,U+131,U+152-153'),
      face('/_fyrqo/italic.woff2', 'U+??,U+131', 'italic'),
      face("'/_fyrqo/b.woff2'", 'U+0000-00FF, U+0131'),
      face('/_fyrqo/c.woff2', 'U+??'),
      face('/_fyrqo/d.woff2', 'U+??'),
      face('/_fyrqo/legacy.ttf', 'U+??'),
    ].join('')
    expect(latinFonts(css)).toEqual(['/_fyrqo/a.woff2', '/_fyrqo/b.woff2', '/_fyrqo/c.woff2'])
    expect(latinFonts(css, 1)).toEqual(['/_fyrqo/a.woff2'])
    // `fontPreloads: 0` turns preloading off (it used to preload every font).
    expect(latinFonts(css, 0)).toEqual([])
    expect(latinFonts('body{color:red}')).toEqual([])
  })
})

test('font aliases cannot inject CSS or close an inline style', () => {
  expect(fontFallbacks(false)).toBe('')
  for (const name of ['</style>', 'x"}', ' ', 'a\\b', 'a\nb']) {
    expect(() => fontFallbacks({ [name]: { local: 'Arial' } })).toThrow('css.fontFallbacks')
    expect(() => fontFallbacks({ Body: { local: name } })).toThrow('css.fontFallbacks')
  }
  for (const sizeAdjust of [-1, Infinity, NaN]) {
    expect(() => fontFallbacks({ Body: { local: 'Arial', sizeAdjust } })).toThrow('percentage')
  }
})
