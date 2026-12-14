import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

/** How the server reads files. Bun, Node and Deno all support `node:fs`; hosts may swap in a faster one. */
export interface Files {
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
