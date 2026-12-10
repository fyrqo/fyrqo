import { afterAll, describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveImages } from '../../src/cli/config.ts'
import { jsquash } from '../../src/cli/images/codecs.ts'
import { ImagePipeline } from '../../src/cli/images/index.ts'
import { probe } from '../../src/cli/images/probe.ts'

const fixtures = join(import.meta.dir, 'fixtures', 'images')
const root = mkdtempSync(join(tmpdir(), 'fyrqo-images-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const settings = () => ({ ...resolveImages(root), widths: [16, 32], jobs: 1 })

describe('image pipeline', () => {
  test('encodes every width and format, upright, without metadata, through the cache', async () => {
    const src = join(root, 'rotated.jpg')
    copyFileSync(join(fixtures, 'rotated.jpg'), src)
    const pipeline = new ImagePipeline(settings(), join(root, 'public'))
    const source = pipeline.source(src)
    expect(source).toMatchObject({ width: 30, height: 40 })
    const client = join(root, 'client')
    const logs: string[] = []
    try {
      expect(await pipeline.write(client, (m) => logs.push(m))).toBe(6)
    } finally {
      pipeline.close()
    }
    expect(logs).toEqual(['images: encoding 6 files'])
    for (const [format, urls] of Object.entries(source.files ?? {}))
      for (const [w, url] of Object.entries(urls)) {
        const out = readFileSync(join(client, url))
        const p = probe(out)
        expect(p.format).toBe(format as typeof p.format)
        expect(p.width).toBe(Number(w))
        // Turned upright: portrait, and no EXIF left to turn it again.
        expect(p.height).toBe(Math.round((Number(w) * 40) / 30))
        expect(p.orientation).toBe(1)
        expect(new TextDecoder('latin1').decode(out)).not.toContain('Exif')
      }
    // Decodes back to the right pixels: the red half of the source is now on top.
    const top = await jsquash(root).decode(
      'jpeg',
      readFileSync(join(client, source.files?.jpeg?.['30'] ?? '')),
    )
    expect(top.width).toBe(30)
    expect((top.data[0] ?? 0) > 150).toBe(true)

    // A second build hits the cache: nothing is encoded.
    const again = new ImagePipeline(settings(), join(root, 'public'))
    again.source(src)
    const logs2: string[] = []
    await again.write(join(root, 'client2'), (m) => logs2.push(m))
    again.close()
    expect(logs2).toEqual([])
    expect(readdirSync(join(root, 'client2', '_fyrqo', 'img')).length).toBe(6)

    // Another quality is another file.
    const other = new ImagePipeline(
      { ...settings(), quality: { ...settings().quality, webp: 50 } },
      join(root, 'public'),
    )
    const s2 = other.source(src)
    const logs3: string[] = []
    await other.write(join(root, 'client3'), (m) => logs3.push(m))
    other.close()
    expect(s2.src).not.toBe(source.src)
    expect(logs3).toEqual(['images: encoding 2 files'])
  })

  test('PNG keeps transparency; public files are listed by path', async () => {
    const pub = join(root, 'public2')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(pub, 'photos'), { recursive: true })
    copyFileSync(join(fixtures, 'alpha.png'), join(pub, 'photos', 'alpha.png'))
    copyFileSync(join(fixtures, 'logo.svg'), join(pub, 'photos', 'logo.svg'))
    const pipeline = new ImagePipeline({ ...settings(), public: ['photos/**'] }, pub)
    const table = pipeline.publicSources()
    expect(Object.keys(table)).toEqual(['/photos/alpha.png', '/photos/logo.svg'])
    const client = join(root, 'client4')
    await pipeline.write(client)
    pipeline.close()
    const png = readFileSync(join(client, table['/photos/alpha.png']?.files?.png?.['24'] ?? ''))
    const decoded = await jsquash(root).decode('png', png)
    expect(decoded.data[3]).toBe(128)
    expect(readFileSync(join(client, table['/photos/logo.svg']?.src ?? ''), 'utf8')).toContain(
      '<svg',
    )
  })

  test('dev: serves a file on first request, encoding only that source', async () => {
    const src = join(root, 'photo.jpg')
    copyFileSync(join(fixtures, 'photo.jpg'), src)
    const pipeline = new ImagePipeline(settings(), join(root, 'public'))
    const source = pipeline.source(src)
    const url = source.files?.webp?.['16'] ?? ''
    try {
      const res = await pipeline.serve(url)
      expect(res?.headers.get('content-type')).toBe('image/webp')
      expect(probe(new Uint8Array(await (res as Response).arrayBuffer())).width).toBe(16)
      expect(await pipeline.serve('/_fyrqo/img/nope.jpg')).toBeNull()
      expect(await pipeline.serve('/other')).toBeNull()
    } finally {
      pipeline.close()
    }
  })

  test('prunes cache files no build used for maxAgeDays', () => {
    const cache = settings().cacheDir
    expect(existsSync(cache)).toBe(true)
    const before = readdirSync(cache).length
    const { utimesSync } = require('node:fs') as typeof import('node:fs')
    const old = new Date(Date.now() - 40 * 86_400_000)
    const victim = readdirSync(cache)[0] as string
    utimesSync(join(cache, victim), old, old)
    new ImagePipeline(settings(), root).prune()
    expect(readdirSync(cache).length).toBe(before - 1)
    expect(statSync(cache).isDirectory()).toBe(true)
  })
})
