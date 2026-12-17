import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { compressedSizes } from '../../src/cli/compressed-size.ts'

test('only reuse a byte-identical output, prune the cache and recover from interrupted writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sizes-'))
  try {
    const file = join(dir, 'cache', 'brotli.json')
    const text = 'é'.repeat(100)
    const bytes = Buffer.from(text)
    const expected = brotliCompressSync(bytes).byteLength
    const first = compressedSizes(dir)
    expect(await first.size(text)).toBe(expected)
    first.save()
    const stamp = statSync(file, { bigint: true }).mtimeNs
    const repeat = compressedSizes(dir)
    expect(await repeat.size(bytes)).toBe(expected)
    repeat.save()
    expect(statSync(file, { bigint: true }).mtimeNs).toBe(stamp)
    const previous = readFileSync(file, 'utf8')
    const changed = compressedSizes(dir)
    const edited = bytes.map((_, i) => i)
    expect(await changed.size(edited)).toBe(brotliCompressSync(edited).byteLength)
    changed.save()
    expect(readFileSync(file, 'utf8')).not.toContain(
      new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    )
    for (const bad of ['{', previous.replace(`${String(expected)}}`, '0}')]) {
      writeFileSync(file, bad)
      expect(await compressedSizes(dir).size(bytes)).toBe(expected)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('asynchronous measurements preserve order and handle duplicate content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chunks-'))
  try {
    const input = join(dir, 'app.ts')
    await Bun.write(input, 'console.log(42)')
    const result = await Bun.build({ entrypoints: [input], outdir: dir })
    const scripts = compressedSizes(dir)
    const data = await scripts.scripts([...result.outputs, ...result.outputs], dir, undefined)
    expect(data.length).toBe(2)
    expect(data[0]).toEqual(data[1])
    expect(data[0]?.brotli).toBe(
      brotliCompressSync((await result.outputs[0]?.text()) ?? '').byteLength,
    )
    const rewrite = join(dir, 'router.js')
    await Bun.write(rewrite, '// different bytes')
    const original = result.outputs[0]
    if (!original) throw new Error('missing script output')
    expect(await scripts.scripts(result.outputs, dir, [original.path, rewrite])).toEqual([
      { file: 'router.js', bytes: 18, brotli: brotliCompressSync('// different bytes').byteLength },
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
