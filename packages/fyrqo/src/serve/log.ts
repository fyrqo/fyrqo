/**
 * The log of a server on Bun, Node or Deno: how a line is written, what happens to one that can't be, and what a
 * path may show of its query.
 */
import { constants, fstatSync, openSync, writeSync } from 'node:fs'
import process from 'node:process'
import { LOG_BUFFER_BYTES, LOG_REDACT, LOG_REDACTED } from '#config/defaults'
import { LOG_FLUSH_MS } from '#config/defaults-logs'
import type { LogStream } from '#config/log'

const DENO = 'Deno' in globalThis
/** Node's pipes never wait for their reader: only the stream keeps what the pipe has no room for. */
const NODE = !DENO && !('Bun' in globalThis)

let lost = 0
/** The error of the last line `writeLine` lost: the stream's `error` event brings it a second time. */
let counted: unknown
let kept = false

/** The log lines this process could not write: the disk was full, or the reader of the pipe ended. */
export const linesLost = (): number => lost

/**
 * Keeps a standard stream that fails from ending the server or a request; every host calls it before it logs. On Node
 * and Deno an `error` of `process.stdout` that nobody listens to ends the process, and Deno's console throws at its
 * caller. Bun's console drops the line by itself, and touching `process.stdout` there would change how pipes work.
 */
export function keepLogging(): void {
  if (kept) return
  kept = true
  if (NODE || DENO)
    for (const to of ['stdout', 'stderr'] as const)
      process[to].on('error', (e) => {
        if (e !== counted) lost++
      })
  if (DENO)
    for (const name of ['debug', 'log', 'info', 'warn', 'error'] as const) {
      const write = console[name]
      console[name] = (...args: unknown[]) => {
        try {
          write(...args)
        } catch {
          lost++
        }
      }
    }
}

const encoder = new TextEncoder()
const pause = new Int32Array(new SharedArrayBuffer(4))

/** Writes what `fd` takes of `bytes` without waiting: the rest, when it is full. A line that can't be written is lost. */
function put(fd: number, bytes: Uint8Array): Uint8Array | undefined {
  let left = bytes
  while (left.length > 0)
    try {
      left = left.subarray(writeSync(fd, left))
    } catch (e) {
      if (e instanceof Error && 'code' in e && e.code === 'EAGAIN') return left
      lost++
      return undefined
    }
  return undefined
}

/** `put`, waiting for a slow reader as Bun's console does: until it took everything, or until `until`. */
function putAll(fd: number, bytes: Uint8Array, until = Number.POSITIVE_INFINITY): void {
  for (let left = put(fd, bytes); left; left = put(fd, left)) {
    if (performance.now() > until) return
    Atomics.wait(pause, 0, 0, 1)
  }
}

/** How long a full pipe is left alone, in ms: longer each time that nothing was read from it. */
const RETRY_MS = { first: 1, most: 32 }

/**
 * A standard stream that is a pipe, on Bun: written through a descriptor of this process alone, which says that the
 * pipe is full where the shared one waits for the reader, and every visitor with it. The lines are kept meanwhile.
 */
class Pipe {
  readonly #fd: number
  #held: Uint8Array[] = []
  #size = 0
  #wait = RETRY_MS.first
  #exits = false

  constructor(fd: number) {
    this.#fd = fd
  }

  write(bytes: Uint8Array): void {
    if (this.#held.length > 0) {
      // A reader that stopped reading: its lines are not kept without end.
      if (this.#size > LOG_BUFFER_BYTES) lost++
      else this.#hold(bytes)
      return
    }
    const left = put(this.#fd, bytes)
    if (!left) return
    this.#hold(left)
    this.#later()
    if (this.#exits) return
    this.#exits = true
    // The process ends: what is left has no later.
    process.on('exit', () => {
      for (const line of this.#held.splice(0)) {
        const until = performance.now() + LOG_FLUSH_MS
        putAll(this.#fd, line, until)
        // A reader that stopped does not keep the process from its end.
        if (performance.now() > until) return
      }
    })
  }

  #hold(bytes: Uint8Array): void {
    this.#held.push(bytes)
    this.#size += bytes.length
  }

  #later(): void {
    setTimeout(() => this.#drain(), this.#wait)
  }

  /** Writes the kept lines, in order, for as long as the pipe takes them, and a millisecond at most. */
  #drain(): void {
    const until = performance.now() + 1
    const before = this.#size
    let written = 0
    let left: Uint8Array | undefined
    for (const line of this.#held) {
      left = put(this.#fd, line)
      this.#size -= line.length - (left?.length ?? 0)
      if (left) break
      written++
      if (performance.now() > until) break
    }
    this.#held.splice(0, written)
    if (left) this.#held[0] = left
    if (this.#held.length === 0) {
      this.#wait = RETRY_MS.first
      return
    }
    this.#wait = this.#size < before ? RETRY_MS.first : Math.min(this.#wait * 2, RETRY_MS.most)
    this.#later()
  }
}

/** Opens standard stream `fd` a second time when it is a pipe and the system can (Linux). */
function pipeOf(fd: number): Pipe | null {
  try {
    if (!fstatSync(fd).isFIFO()) return null
    return new Pipe(openSync(`/proc/self/fd/${fd}`, constants.O_WRONLY | constants.O_NONBLOCK))
  } catch {
    // Another system, or a pipe of another user's.
    return null
  }
}

const pipes: Record<LogStream, Pipe | null | undefined> = { stdout: undefined, stderr: undefined }

/**
 * Writes one line to a standard stream. One that can't be written is lost and counted: nothing is thrown, and the
 * process goes on. It costs what `console.log` does, which can't say whether the line arrived.
 */
export function writeLine(line: string, to: LogStream = 'stdout'): void {
  if (NODE) {
    keepLogging()
    const stream = process[to]
    // A reader that stopped reading: its lines are not kept without end.
    if (stream.writableLength > LOG_BUFFER_BYTES) lost++
    else
      stream.write(`${line}\n`, (e) => {
        if (!e) return
        counted = e
        lost++
      })
    return
  }
  writeBytes(encoder.encode(`${line}\n`), to)
}

/** Whole lines that another process of this server has written, where the host is Bun or Deno. */
export function writeBytes(bytes: Uint8Array, to: LogStream): void {
  const fd = to === 'stdout' ? 1 : 2
  // Deno asks for a permission to open a file, so its lines go the way of its console.
  if (!DENO && pipes[to] === undefined) pipes[to] = pipeOf(fd)
  const pipe = pipes[to]
  if (pipe) pipe.write(bytes)
  // The app used `process.stdout`, after which Bun's pipes don't wait for a slow reader: wait here, as its console does.
  else putAll(fd, bytes)
}

/** The names `logs.redact` adds to the defaults, lowercased for matching in any case. */
export function redactNames(extra: readonly string[] = []): Set<string> {
  return new Set([...LOG_REDACT, ...extra].map((n) => n.toLowerCase()))
}

/** `path?query` with the values of the named query parameters replaced; the rest is kept byte for byte. */
export function redactQuery(target: string, names: ReadonlySet<string>): string {
  const q = target.indexOf('?')
  if (q < 0 || names.size === 0) return target
  const parts = target
    .slice(q + 1)
    .split('&')
    .map((part) => {
      const eq = part.indexOf('=')
      if (eq < 0) return part
      let name = part.slice(0, eq)
      try {
        name = decodeURIComponent(name.replaceAll('+', ' '))
      } catch {}
      return names.has(name.toLowerCase()) ? `${part.slice(0, eq)}=${LOG_REDACTED}` : part
    })
  return `${target.slice(0, q)}?${parts.join('&')}`
}
