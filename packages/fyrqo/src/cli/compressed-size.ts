import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, relative } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress } from 'node:zlib'
import type { BuildArtifact } from 'bun'
import { writeIfChanged } from '#config/fs'

const compress = promisify(brotliCompress)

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
  const measuring = new Map<string, Promise<number>>()
  const size = async (data: Uint8Array | string) => {
    const key = new Bun.CryptoHasher('sha256').update(data).digest('hex')
    const bytes = current.get(key) ?? previous.get(key)
    if (bytes !== undefined) {
      current.set(key, bytes)
      return bytes
    }
    const existing = measuring.get(key)
    if (existing) return existing
    const work = compress(data)
      .then((result) => {
        current.set(key, result.byteLength)
        return result.byteLength
      })
      .finally(() => measuring.delete(key))
    measuring.set(key, work)
    return work
  }
  return {
    size,
    async scripts(
      outputs: readonly BuildArtifact[],
      dir: string,
      moved: [string, string] | undefined,
      progress?: (message: string) => void,
    ) {
      const scripts = outputs.filter((o) => o.path.endsWith('.js'))
      const results: { file: string; bytes: number; brotli: number }[] = []
      let cursor = 0
      let done = 0
      let last = performance.now()
      const measure = async () => {
        while (cursor < scripts.length) {
          const index = cursor++
          const script = scripts[index]
          if (!script) return
          // The router's relative imports are rewritten after bundling.
          const target = moved && script.path === moved[0] ? moved[1] : undefined
          const bytes = target ? readFileSync(target) : new Uint8Array(await script.arrayBuffer())
          results[index] = {
            file: relative(dir, target ?? script.path),
            bytes: bytes.byteLength,
            brotli: await size(bytes),
          }
          done++
          if (progress && performance.now() - last >= 1000) {
            progress(`compressed JavaScript ${done}/${scripts.length} files`)
            last = performance.now()
          }
        }
      }
      // Avoid holding every chunk and its encoder in memory on large builds.
      const workers = Math.min(scripts.length, availableParallelism(), 2)
      await Promise.all(Array.from({ length: workers }, measure))
      return results
    },
    save() {
      // Drop removed outputs, and keep one small file per service instead of one file per chunk.
      if (
        current.size === previous.size &&
        [...current].every(([key, value]) => previous.get(key) === value)
      )
        return
      writeIfChanged(
        file,
        JSON.stringify({
          version,
          sizes: Object.fromEntries([...current].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
        }),
      )
    },
  }
}
