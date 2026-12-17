import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { compressedSizes } from '../../src/cli/compressed-size.ts'

test('only reuse a byte-identical output, prune the cache and recover from interrupted writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sizes-'))
  try {
    const file = join(dir, 'cache', 'brotli.json')
    const text = 'é'.repeat(100)
    const bytes = Buffer.from(text)
    const expected = brotliCompressSync(bytes).byteLength
    const first = compressedSizes(dir)
    expect(first.size(text)).toBe(expected)
    first.save()
    const stamp = statSync(file, { bigint: true }).mtimeNs
    const repeat = compressedSizes(dir)
    expect(repeat.size(bytes)).toBe(expected)
    repeat.save()
    expect(statSync(file, { bigint: true }).mtimeNs).toBe(stamp)
    const previous = readFileSync(file, 'utf8')
    const changed = compressedSizes(dir)
    const edited = bytes.map((_, i) => i)
    expect(changed.size(edited)).toBe(brotliCompressSync(edited).byteLength)
    changed.save()
    expect(readFileSync(file, 'utf8')).not.toContain(
      new Bun.CryptoHasher('sha256').update(bytes).digest('hex'),
    )
    for (const bad of ['{', previous.replace(`${String(expected)}}`, '0}')]) {
      writeFileSync(file, bad)
      expect(compressedSizes(dir).size(bytes)).toBe(expected)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
