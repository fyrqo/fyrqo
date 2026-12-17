import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { writeIfChanged } from '#config/fs'

/** Reuse the exact Brotli measurement for unchanged output bytes across production builds. */
export function compressedSizes(workDir: string) {
  const file = join(workDir, 'cache', 'brotli.json')
  const previous = new Map<string, number>()
  const current = new Map<string, number>()
  const version = [Bun.version, process.versions.brotli].join('/')
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (
      data &&
      typeof data === 'object' &&
      'version' in data &&
      data.version === version &&
      'sizes' in data &&
      data.sizes &&
      typeof data.sizes === 'object'
    ) {
      for (const [key, size] of Object.entries(data.sizes)) {
        if (typeof size === 'number' && Number.isSafeInteger(size) && size > 0)
          previous.set(key, size)
      }
    }
  } catch {
    // First build or interrupted cache write. Compute from the emitted bytes.
  }
  return {
    size(data: Uint8Array | string) {
      const key = new Bun.CryptoHasher('sha256').update(data).digest('hex')
      const bytes = current.get(key) ?? previous.get(key) ?? brotliCompressSync(data).byteLength
      current.set(key, bytes)
      return bytes
    },
    save() {
      // Drop removed outputs, and keep one small file per service instead of one file per chunk.
      if (
        current.size === previous.size &&
        [...current].every(([key, value]) => previous.get(key) === value)
      )
        return
      writeIfChanged(file, JSON.stringify({ version, sizes: Object.fromEntries(current) }))
    },
  }
}
