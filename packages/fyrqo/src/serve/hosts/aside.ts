/** The processes beside the workers of a JavaScript server that do its long calculations (RFC 0052), on every host. */
import { type ClientRequest, type IncomingMessage, request as open } from 'node:http'
import { isRecord } from '#config/guards'
import {
  type AsideAnswer,
  AsideError,
  type Asides,
  HANDED_HEADER,
  type Handed,
  HOP,
  type Outcome,
  TOOK_HEADER,
  writeHanded,
} from '../aside.ts'

function headersFrom(res: IncomingMessage): Headers {
  const headers = new Headers()
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    const name = res.rawHeaders[i] ?? ''
    if (!HOP.has(name.toLowerCase())) headers.append(name, res.rawHeaders[i + 1] ?? '')
  }
  return headers
}

/** The body of an answer, read as the visitor takes it. */
function bodyOf(res: IncomingMessage): ReadableStream<Uint8Array> {
  const chunks: AsyncIterator<Uint8Array> = res[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: () => void res.destroy(),
  })
}

/** Sends `body` with `out`, as fast as the other process reads it. */
async function send(body: ReadableStream<Uint8Array>, out: ClientRequest): Promise<void> {
  const reader = body.getReader()
  let closed = false
  let go = (): void => {}
  out
    .on('drain', () => go())
    .once('close', () => {
      closed = true
      go()
    })
  for (;;) {
    const { done, value } = await reader.read()
    if (done || closed) break
    if (!out.write(value))
      await new Promise<void>((resolve) => {
        go = resolve
        if (closed) resolve()
      })
  }
  if (closed) await reader.cancel()
  else out.end()
}

/** `request`, answered by the process at `socketPath`. */
export function askAside(
  socketPath: string,
  request: Request,
  handed: Handed,
  acted?: Outcome,
): Promise<AsideAnswer> {
  const { method, signal, body } = request
  const { pathname, search } = new URL(request.url)
  const headers: Record<string, string> = {}
  const hop: Record<string, string> = {}
  for (const [name, value] of request.headers) (HOP.has(name) ? hop : headers)[name] = value
  headers[HANDED_HEADER] = writeHanded({ ...handed, hop })
  return new Promise((resolve, reject) => {
    let begun = false
    const out = open({ socketPath, method, path: pathname + search, headers }, (res) => {
      const answered = headersFrom(res)
      const took = answered.get(TOOK_HEADER)
      answered.delete(TOOK_HEADER)
      const status = res.statusCode ?? 500
      const none = method === 'HEAD' || status === 204 || status === 205 || status === 304
      if (none) res.resume()
      resolve({
        response: new Response(none ? null : bodyOf(res), { status, headers: answered }),
        took: took === null ? undefined : Number(took),
      })
    })
    // By hand: Deno does not end the request for the `signal` of its options.
    const leave = (): void => {
      out.destroy()
      reject(signal.reason)
    }
    /** A body that breaks off, or is too large: its reader has the reason. */
    const failed = (error: unknown): void => {
      out.destroy()
      reject(error)
    }
    out.once('close', () => signal.removeEventListener('abort', leave))
    out.on('error', (cause) => reject(new AsideError(!begun, cause)))
    if (signal.aborted) return leave()
    signal.addEventListener('abort', leave, { once: true })
    if (!body) {
      out.once('finish', () => {
        begun = true
      })
      if (acted) acted().then((outcome) => out.end(JSON.stringify(outcome)), failed)
      else out.end()
      return
    }
    begun = true
    send(body, out).catch(failed)
  })
}

/** What a process beside the workers asks its supervisor for, and hears from it. */
export type AsideMessage =
  /** Of a worker, or of one that has more to do than it can: another process, if there may be one. */
  | { fyrqo: 'aside' }
  /** Of a process beside the workers: it listens. */
  | { fyrqo: 'beside'; path: string }
  /** It ends soon, for want of work. */
  | { fyrqo: 'leaves' }
  /** To the workers: where such processes listen now. */
  | { fyrqo: 'asides'; paths: string[] }

/** `m`, when it is one of these messages. */
export function asideMessage(m: unknown): AsideMessage | undefined {
  if (!isRecord(m)) return undefined
  if (m.fyrqo === 'aside' || m.fyrqo === 'leaves') return { fyrqo: m.fyrqo }
  if (m.fyrqo === 'beside' && typeof m.path === 'string') return { fyrqo: m.fyrqo, path: m.path }
  if (m.fyrqo !== 'asides' || !Array.isArray(m.paths)) return undefined
  return { fyrqo: m.fyrqo, paths: m.paths.filter((path) => typeof path === 'string') }
}

/** The processes that a worker knows of. The one with the least to do of this worker's has the next request. */
export class KnownAsides implements Asides {
  readonly #running = new Map<string, number>()
  #first = 0
  readonly #want: () => void

  constructor(want: () => void) {
    this.#want = want
  }

  /** Whether there is one. */
  get any(): boolean {
    return this.#running.size > 0
  }

  /** `first`: where this worker begins, so that all workers do not begin with the same one. */
  are(paths: readonly string[], first = 0): void {
    this.#first = first
    for (const path of this.#running.keys()) if (!paths.includes(path)) this.#running.delete(path)
    for (const path of paths) if (!this.#running.has(path)) this.#running.set(path, 0)
  }

  ask(request: Request, handed: Handed, acted?: Outcome): Promise<AsideAnswer> | undefined {
    const paths = [...this.#running.keys()]
    let best: string | undefined
    for (let i = 0; i < paths.length; i++) {
      const path = paths[(i + this.#first) % paths.length] ?? ''
      if (best === undefined || this.#at(path) < this.#at(best)) best = path
    }
    if (best === undefined || this.#at(best) > 0) this.#want()
    if (best === undefined) return undefined
    const path = best
    this.#running.set(path, this.#at(path) + 1)
    return askAside(path, request, handed, acted).finally(() => {
      if (this.#running.has(path)) this.#running.set(path, this.#at(path) - 1)
    })
  }

  #at(path: string): number {
    return this.#running.get(path) ?? 0
  }
}
