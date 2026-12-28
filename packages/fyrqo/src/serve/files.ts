import {
  closeSync,
  constants,
  type Dirent,
  fstatSync,
  openSync,
  read,
  readdirSync,
  readSync,
} from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { STATIC_AT_ONCE_BYTES } from '#config/defaults-hosts'

/** How the server reads files. Bun, Node and Deno all support `node:fs`. */
export interface Files {
  /** Whether the folder can hold a file of this name (`/about.html`). Without it, the disk is asked for each name. */
  has?(name: string): boolean
  /** Whether it can hold neither a file of this name nor its page (`/about` and `/about.html`). */
  lacks?(name: string): boolean
  /** Size and modification time of a regular file, or `null`. */
  stat(path: string): Promise<{ size: number; mtimeMs: number } | null>
  /** Opens a regular file, or gives `null`. Another one that takes its name later changes nothing here. */
  open(path: string): OpenFile | null
}

/** A file whose size, date and bytes belong together. Whoever opened it closes it, or takes its bytes. */
export interface OpenFile {
  readonly size: number
  readonly mtimeMs: number
  /** Its bytes from `start` to `end` (inclusive) as a response body, which then closes it. */
  body(start: number, end: number): BodyInit
  /** Nothing after `body`. */
  close(): void
}

/** How many parts there are that nobody has begun to read, taken or closed. */
let untouched = 0

/** A part of an open file, and how far it is sent. */
export class FilePart {
  #at: number
  #untouched = true
  #reading = false
  #over = false
  #closed = false

  constructor(
    /** The name it was opened by. */
    readonly path: string,
    readonly fd: number,
    readonly start: number,
    readonly end: number,
  ) {
    this.#at = start
    untouched++
  }

  /** Whether nobody has read of it yet, or closed it. */
  get whole(): boolean {
    return this.#untouched
  }

  #touch(): void {
    if (this.#untouched) untouched--
    this.#untouched = false
  }

  /** Whoever calls this sends the bytes in another way than the stream, and then closes `fd`. */
  take(): void {
    this.#touch()
    this.#over = true
    this.#closed = true
  }

  /** Not while a read is under way: another file could get the number. */
  close(): void {
    this.#touch()
    this.#over = true
    if (this.#reading || this.#closed) return
    this.#closed = true
    closeSync(this.fd)
  }

  /** The next bytes, for a stream that asks for them one after the other. */
  next(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
    this.#touch()
    const bytes = new Uint8Array(Math.min(this.end - this.#at + 1, STATIC_AT_ONCE_BYTES))
    this.#reading = true
    return new Promise((resolve, reject) => {
      read(this.fd, bytes, 0, bytes.length, this.#at, (error, count) => {
        this.#reading = false
        const left = this.#over
        this.#at += count || 0
        if (left || error || !count || this.#at > this.end) this.close()
        if (left) return resolve()
        if (error || !count)
          return reject(error ?? new Error('[fyrqo] a file became shorter while it was sent'))
        controller.enqueue(bytes.subarray(0, count))
        if (this.#over) controller.close()
        resolve()
      })
    })
  }
}

const parts = new WeakMap<ReadableStream, FilePart>()
/** Of streams that nobody can read any more. The part must not lead to its stream, which would then stay for ever. */
const forgotten = new FinalizationRegistry<FilePart>((part) => part.close())

/**
 * The part of a file that the body of `answer` is the stream of, unless somebody reads it already. Also of an answer that
 * was made anew around that body. To look at `body` costs as much as the answer itself, so it is left alone while there
 * is no such part anywhere.
 */
export function partOf(answer: { readonly body: ReadableStream | null }): FilePart | undefined {
  if (untouched === 0) return undefined
  const { body } = answer
  const part = body && !body.locked ? parts.get(body) : undefined
  return part?.whole ? part : undefined
}

/** The bytes of a part, read as they are taken. The stream closes the file. */
function streamOf(part: FilePart): ReadableStream<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>(
    { pull: (controller) => part.next(controller), cancel: () => part.close() },
    // Nothing is read before somebody asks for it.
    { highWaterMark: 0 },
  )
  parts.set(stream, part)
  forgotten.register(stream, part)
  return stream
}

/** All of a small part at once. */
function readNow(fd: number, start: number, length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  let at = 0
  while (at < length) {
    const count = readSync(fd, bytes, at, length - at, start + at)
    if (!count) break
    at += count
  }
  return bytes.subarray(0, at)
}

function openFile(path: string): OpenFile | null {
  let open: number | undefined
  const close = (): void => {
    if (open !== undefined) closeSync(open)
    open = undefined
  }
  try {
    // Without `O_NONBLOCK` a pipe that nobody writes to would hold up the server. Windows has neither.
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    open = fd
    const info = fstatSync(fd)
    if (info.isFile())
      return {
        size: info.size,
        mtimeMs: info.mtimeMs,
        close,
        body(start, end) {
          const length = Math.max(end - start + 1, 0)
          if (length > STATIC_AT_ONCE_BYTES) {
            open = undefined
            return streamOf(new FilePart(path, fd, start, end))
          }
          try {
            return readNow(fd, start, length)
          } finally {
            close()
          }
        },
      }
  } catch {
    // Not there, or not for us to read.
  }
  close()
  return null
}

export const nodeFiles: Files = {
  async stat(path) {
    const info = await stat(path).catch(() => null)
    return info?.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
  },
  open: openFile,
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
