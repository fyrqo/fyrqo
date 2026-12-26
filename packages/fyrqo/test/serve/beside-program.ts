/** Plays the Rust server for a handler that is JavaScript beside it: `crates/fyrqo/src/beside/route.rs`. */
import { expect } from 'bun:test'
import { besideRoutes, type Handlers } from '#serve/beside-route'
import { HEAD, Reader, Writer } from '#serve/beside-values'

const KINDS = [
  ...['answer', 'chunk', 'end', 'broken', 'pull', 'ask', 'do', 'defer', 'settled', 'over'],
] as const
const HOW = ['value', 'returned', 'thrown', 'failed', 'response'] as const
export const TO = { CHUNK: 0, END: 1, BROKEN: 2, REPLY: 3, READ: 4, UNWANTED: 5, HEAD: 6 }
export const CALL = 0x80000001

/** What the program tells of a request; the rest is as for `GET http://acme.test/desk` without anything else. */
export interface Told {
  endpoint?: boolean
  body?: 'unread' | 'read'
  codecs?: boolean
  method?: string
  url?: string
  headers?: Record<string, string>
  params?: Record<string, string>
  nonce?: string
  cookies?: string[]
  session?: unknown
  dialects?: Record<string, unknown>
  channels?: string[]
  /** A value that is no plain data is told by a function that gives its name. */
  locals?: Record<string, unknown>
  derived?: Record<string, unknown>
  input?: unknown
}

export interface Answered {
  how: string
  /** The data, or the error. */
  value?: unknown
  status?: number
  bits?: number
  /** The length of a body that follows. */
  length?: number
  headers?: [string, string][]
  body?: string
}

export const TRACE = { traceId: 'a1', spanId: 'b2', sampled: true, traceparent: '00-a1-b2-01' }

/** The first frame of a call, as `crates/fyrqo/src/beside/head.rs` writes it. */
export function writeHead(out: Writer, id: string, told: Told): void {
  out.byte(TO.HEAD)
  out.text(id)
  const { endpoint = true, body, codecs } = told
  const bits = [endpoint && 1, body === 'unread' && 2, body === 'read' && 4, codecs && 8]
  out.byte(bits.reduce<number>((sum, bit) => sum + (bit || 0), 0))
  const url = told.url ?? 'http://acme.test/desk'
  for (const text of [told.method ?? 'GET', url, url, new URL(url).pathname, 'en', 'request-1'])
    out.text(text)
  const headers = Object.entries(told.headers ?? {})
  out.length(headers.length)
  for (const [name, value] of headers) {
    out.text(name)
    out.text(value)
  }
  const { params = {}, nonce, cookies = [], session, dialects = {}, channels = [] } = told
  const search = Object.fromEntries(new URL(url).searchParams)
  for (const value of [
    ...[params, search, { id: '/desk' }, nonce, cookies, '192.0.2.1', TRACE, undefined],
    ...[session, dialects, channels],
  ])
    out.whole(value)
  for (const values of [told.locals ?? {}, told.derived ?? {}]) {
    out.length(Object.keys(values).length)
    for (const [name, value] of Object.entries(values)) {
      out.text(name)
      const lost = typeof value === 'function'
      out.byte(lost ? 0 : 1)
      if (lost) out.text(String(value()))
      else out.whole(value)
    }
  }
  out.whole(told.input)
}

/** One call of a handler, and what has come of it. */
export class Asked {
  /** What the JavaScript did, in order: `['do', 'header', 'a', 'b']`, `['pull']`. */
  readonly done: unknown[][] = []
  answer: Answered | undefined
  /** The pieces of the answer's body. */
  readonly pieces: string[] = []
  readonly #out = new Writer()
  readonly #to: (payload: Buffer) => void
  readonly #replies: (what: string, args: unknown[]) => unknown

  constructor(
    handlers: Handlers,
    id: string,
    told: Told,
    replies: (what: string, args: unknown[]) => unknown = () => undefined,
  ) {
    const out = new Writer()
    let read = 0
    const route = besideRoutes(handlers)({
      out,
      send: () => {
        while (read < out.at) {
          const size = out.bytes.readUInt32LE(read)
          expect(out.bytes.readUInt32LE(read + 4)).toBe(CALL)
          this.#frame(Buffer.from(out.bytes.subarray(read + HEAD, read + HEAD + size)))
          read += HEAD + size
        }
      },
    })
    this.#to = (payload) => route(CALL, payload)
    this.#replies = replies
    this.send((head) => writeHead(head, id, told))
  }

  get over(): boolean {
    return this.done.some(([what]) => what === 'over')
  }

  /** Sends a frame. */
  send(write: (out: Writer) => void): void {
    this.#out.clear()
    this.#out.begin(CALL)
    write(this.#out)
    this.#to(Buffer.from(this.#out.bytes.subarray(HEAD, this.#out.at)))
  }

  /** The next piece of the request's body, or its end. */
  piece(text?: string): void {
    this.send((out) => {
      out.byte(text === undefined ? TO.END : TO.CHUNK)
      if (text !== undefined) out.raw(Buffer.from(text))
    })
  }

  /** Waits until `so`. */
  async until(so: () => boolean): Promise<this> {
    const end = performance.now() + 4000
    while (!so()) {
      if (performance.now() > end) throw new Error(`nothing more came: ${Bun.inspect(this.done)}`)
      await Bun.sleep(1)
    }
    return this
  }
  /** Waits for the answer. */
  async answered(): Promise<Answered> {
    await this.until(() => this.answer !== undefined)
    return this.answer ?? { how: 'none' }
  }
  ended = (): Promise<this> => this.until(() => this.over)

  #frame(frame: Buffer): void {
    const reader = new Reader(frame)
    const kind = KINDS[reader.byte()] ?? 'unknown'
    if (kind === 'answer') this.answer = this.#answered(reader)
    else if (kind === 'chunk') this.pieces.push(reader.rest().toString())
    else if (kind === 'do') this.done.push([kind, ...listOf(reader.value())])
    else if (kind === 'ask') {
      const number = reader.length()
      const [what, ...args] = listOf(reader.value())
      this.done.push([kind, what, ...args])
      // The program answers later.
      setTimeout(() => this.#reply(number, String(what), args), 0)
    } else if (kind === 'settled')
      this.done.push([kind, reader.length(), HOW[reader.byte()], reader.value()])
    else if (kind === 'defer') this.done.push([kind, reader.length()])
    else this.done.push(kind === 'broken' ? [kind, reader.value()] : [kind])
  }

  #reply(number: number, what: string, args: unknown[]): void {
    this.send((out) => {
      out.byte(TO.REPLY)
      out.length(number)
      try {
        const value = this.#replies(what, args)
        out.byte(0)
        out.whole(value)
      } catch (e) {
        out.byte(3)
        out.whole({ name: 'TypeError', message: e instanceof Error ? e.message : '' })
      }
    })
  }

  #answered(reader: Reader): Answered {
    const how = HOW[reader.byte()] ?? 'unknown'
    if (how !== 'response') return { how, value: readValue(reader) }
    const bits = reader.byte()
    const status = reader.byte() + reader.byte() * 256
    const length = bits & 32 ? { length: reader.length() + reader.length() * 2 ** 32 } : {}
    const headers: [string, string][] = []
    for (let left = reader.length(); left > 0; left--) headers.push([reader.text(), reader.text()])
    return { how, bits, status, ...length, headers, body: reader.rest().toString() }
  }
}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** The number of a promise in the data. */
export class Later {
  readonly number: number
  constructor(number: number) {
    this.number = number
  }
}

/** Promises are read in an object's fields only: the tests have them nowhere else. */
function readValue(reader: Reader): unknown {
  const PROMISE = 9
  const OBJECT = 7
  const rest = reader.rest()
  if (rest[0] !== OBJECT || !rest.includes(PROMISE)) return new Reader(rest).value()
  const inner = new Reader(rest)
  inner.byte()
  const value: Record<string, unknown> = {}
  for (let left = inner.length(); left > 0; left--) {
    const name = inner.text()
    if (rest[inner.at] !== PROMISE) value[name] = inner.value()
    else {
      inner.byte()
      value[name] = new Later(inner.length())
    }
  }
  return value
}
