import { createReadStream, type Dirent, readdirSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'

/** How the server reads files. Bun, Node and Deno all support `node:fs`; hosts may swap in a faster one. */
export interface Files {
  /** Whether the folder can hold a file of this name (`/about.html`). Without it, the disk is asked for each name. */
  has?(name: string): boolean
  /** Whether it can hold neither a file of this name nor its page (`/about` and `/about.html`). */
  lacks?(name: string): boolean
  /** Size and modification time of a regular file, or `null`. */
  stat(path: string): Promise<{ size: number; mtimeMs: number } | null>
  /** The file's bytes from `start` to `end` (inclusive) as a response body. */
  body(path: string, start: number, end: number): BodyInit
}

/**
 * The stream `Readable.toWeb` gives. Node's types name `stream/web`'s own class, which is the global
 * `ReadableStream` at run time on Node, Bun and Deno: checked here rather than cast.
 */
export function webStream(stream: unknown): ReadableStream<Uint8Array> {
  if (stream instanceof ReadableStream) return stream
  throw new TypeError('Readable.toWeb did not give a web ReadableStream')
}

export const nodeFiles: Files = {
  async stat(path) {
    const info = await stat(path).catch(() => null)
    return info?.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
  },
  body(path, start, end) {
    if (end < start) return new Uint8Array(0)
    return webStream(Readable.toWeb(createReadStream(path, { start, end })))
  },
}

/**
 * `files`, with the names that `dir` holds now. The address of a page or of an endpoint has no ending and is seldom a
 * file's: this tells so without asking the disk at each request.
 */
export function listed(files: Files, dir: string): Files {
  const names = new Set<string>()
  // Where a name may come later (the challenge of a certificate), and folders that this does not look into: a link, and
  // one that cannot be read.
  const open = ['/.well-known/']
  const walk = (folder: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(join(dir, folder), { withFileTypes: true })
    } catch (e) {
      if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT')) open.push(folder)
      return
    }
    for (const entry of entries) {
      const name = `${folder}${entry.name}`
      if (entry.isDirectory()) walk(`${name}/`)
      else names.add(name)
      if (entry.isSymbolicLink()) open.push(`${name}/`)
    }
  }
  walk('/')
  const pages = new Set<string>()
  for (const name of names) if (name.endsWith('.html')) pages.add(name.slice(0, -'.html'.length))
  const mayCome = (name: string): boolean => {
    for (const folder of open) if (name.startsWith(folder)) return true
    return false
  }
  return {
    ...files,
    has: (name) => names.has(name) || mayCome(name),
    // Every request for an answer of the app asks this.
    lacks: (name) => !names.has(name) && !pages.has(name) && !mayCome(name),
  }
}
