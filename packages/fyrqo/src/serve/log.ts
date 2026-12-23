/**
 * The log of a server on Bun, Node or Deno: how a line is written, what happens to one that can't be, and what a
 * path may show of its query.
 */
import { writeSync } from 'node:fs'
import process from 'node:process'
import { LOG_BUFFER_BYTES, LOG_REDACT, LOG_REDACTED } from '#config/defaults'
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
  const bytes = encoder.encode(`${line}\n`)
  for (let at = 0; at < bytes.length; )
    try {
      at += writeSync(to === 'stdout' ? 1 : 2, bytes, at)
    } catch (e) {
      // The app used `process.stdout`, after which Bun's pipes don't wait for a slow reader: wait here, as its console does.
      if (!(e instanceof Error && 'code' in e && e.code === 'EAGAIN')) {
        lost++
        return
      }
      Atomics.wait(pause, 0, 0, 1)
    }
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
