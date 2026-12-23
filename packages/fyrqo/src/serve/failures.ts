/** What fails on a server with nobody there to hear of it. */
import process from 'node:process'
import { finished } from 'node:stream'
import { ReadableStream as WebStream } from 'node:stream/web'
import { logError } from '#config/log'
import type { FyrqoServer } from './server.ts'

/**
 * Calls `failed` with the error that breaks an answer's body half-way, on Bun and Node. The body stays as it is: a copy
 * of it would have no `Content-Length`, and a file would lose its fast way out.
 */
export function watchBody(body: ReadableStream, failed: (error: unknown) => void): void {
  // The global class by the name that Node's types know it by.
  if (body instanceof WebStream)
    finished(body, (error) => {
      if (error) failed(error)
    })
}

/** A server of this process, or the main one of several workers, which has no app to tell. */
interface Hearer {
  server: Pick<FyrqoServer, 'failed' | 'log'> | undefined
  /** Stops it gracefully, then ends its process or its thread, for another to take its place. */
  end(): Promise<void>
}

/** Those that hear what nobody caught here. Each error is told once: to the app whose request it came from. */
const hearers = new Set<Hearer>()
let ending = false

function tell(error: unknown, what: string): void {
  const servers = [...hearers].flatMap(({ server }) => server ?? [])
  if (servers.some((server) => server.failed(error, 'background', what))) return
  const [first] = servers
  if (first) first.log(error, what)
  else logError(undefined, what, error)
}

/** It was one task that failed. What else the server does goes on. */
const rejected = (error: unknown): void => tell(error, 'a promise failed that nobody awaits')

/** It left its call at some point, with everything around it half done: nobody can say that the rest is sound. */
function thrown(error: unknown): void {
  tell(error, 'an error that nobody caught')
  if (ending) return
  ending = true
  console.error('[fyrqo] this server finishes its requests and ends, as after any such error')
  for (const hearer of hearers) void hearer.end()
}

/**
 * Hears what nobody caught in this process: a promise that fails with nobody to await it, an error that a timer or an
 * event throws. Bun, Node and Deno end the process for either at once, with every request in flight, and say no more
 * than the error. Returns how to stop hearing.
 */
export function hearFailures(hearer: Hearer): () => void {
  if (hearers.size === 0) {
    process.on('unhandledRejection', rejected)
    process.on('uncaughtException', thrown)
  }
  hearers.add(hearer)
  return () => {
    hearers.delete(hearer)
    if (hearers.size > 0) return
    process.off('unhandledRejection', rejected)
    process.off('uncaughtException', thrown)
  }
}
