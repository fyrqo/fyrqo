/** Fresh copies of routes with `revalidate`, as files that the program in Duoryn in front of this process sends itself. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { DUORYN_SHELF, DUORYN_SHELF_KEY, DUORYN_SHELVED } from '#config/defaults-duoryn'
import type { CopyShelf, ShelvedCopy } from '../types.ts'

/** The name of the file for a copy, or nothing for an address that the JavaScript answers each time. */
export function shelfName(key: string): string | undefined {
  if (key.includes('!') || Buffer.byteLength(key) > DUORYN_SHELF_KEY) return undefined
  return key.replaceAll('/', '!')
}

/**
 * The file of a copy: the length of its head in four bytes, the lines of the head, and the body (`shelf.duo` reads it).
 * Nothing where a header has more than ASCII: the head would not say it as the header does.
 */
export function shelfFile(key: string, copy: ShelvedCopy): Buffer | undefined {
  const headers = copy.headers.filter(([name]) => name !== 'content-type')
  const type = copy.headers.find(([name]) => name === 'content-type')?.[1] ?? ''
  const lines = [key, copy.time, copy.until, copy.status, type, ...headers.flat()].map(String)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a line of the head is a line.
  if (lines.some((line) => /[^\x20-\x7e]/.test(line))) return undefined
  const head = Buffer.from(lines.join('\n'))
  const size = Buffer.alloc(4)
  size.writeUInt32LE(head.length)
  return Buffer.concat([size, head, Buffer.from(copy.body)])
}

/** The copies in `folder`, which all workers and the program share. */
export function duorynShelf(folder: string): CopyShelf {
  const shelf = join(folder, DUORYN_SHELF)
  /** What this worker has put there, the oldest first. */
  const own = new Map<string, { file: string; time: number; tags: readonly string[] }>()
  /** The routes whose copies the program gives out. It says so before it takes its first request. */
  let routes: ReadonlySet<string> | undefined
  let failed = false
  const asked = (): ReadonlySet<string> => {
    const list = join(folder, DUORYN_SHELVED)
    return new Set(existsSync(list) ? readFileSync(list, 'utf8').split('\n') : [])
  }
  const take = (key: string): void => {
    const name = shelfName(key)
    own.delete(key)
    if (name !== undefined && routes?.size) rmSync(join(shelf, name), { force: true })
  }
  return {
    put(key, copy) {
      routes ??= asked()
      const name = routes.has(copy.route) ? shelfName(key) : undefined
      if (name === undefined) return
      const file = join(shelf, name)
      if (own.get(key)?.time === copy.time && existsSync(file)) return
      const data = shelfFile(key, copy)
      if (!data) return
      try {
        // No request sees half of a file.
        const unfinished = join(folder, `${DUORYN_SHELF}.${process.pid}`)
        mkdirSync(shelf, { recursive: true, mode: 0o700 })
        writeFileSync(unfinished, data, { mode: 0o600 })
        renameSync(unfinished, file)
      } catch (e) {
        // The disk is full, say. The JavaScript goes on with these answers.
        if (!failed) console.error('[fyrqo] the server in Duoryn gets no copies:', e)
        failed = true
        return
      }
      failed = false
      own.delete(key)
      own.set(key, { file, time: copy.time, tags: copy.tags })
      for (const oldest of own.keys()) {
        if (own.size <= copy.most) break
        take(oldest)
      }
    },
    take,
    drop(is) {
      for (const [key, { tags }] of [...own]) if (is(key, tags)) take(key)
    },
  }
}

/** A worker has ended, and nobody knows which copies were its own. */
export function clearShelf(folder: string): void {
  const shelf = join(folder, DUORYN_SHELF)
  if (existsSync(shelf))
    for (const name of readdirSync(shelf)) rmSync(join(shelf, name), { force: true })
}
