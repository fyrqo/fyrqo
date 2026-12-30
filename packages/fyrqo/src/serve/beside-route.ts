/**
 * Handlers of routes that are JavaScript beside a Rust server (RFC 0046 §4): an endpoint's method, a loader or an
 * action. The program routes the request, checks it and runs the hooks, then sends it here, and what comes back is the
 * answer or the data. `crates/fyrqo/src/beside/route.rs` is the other side.
 *
 * One call has many frames in both directions, and the first byte of each says what it is. A body crosses piece by
 * piece, when the side that reads it asks for more.
 */
import { BESIDE_WINDOW } from '#config/defaults-beside'
import { URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import { logError } from '#config/log'
import { madeOf } from '#config/made'
import { dataOf, HttpError, isAnswer, unlessError, wrongStatus } from '#router/answers'
import { answerFor, bindErrors, bodies } from '#router/codecs'
import { tellWorkers } from '#server/cache'
import { clientGone } from '#server/disconnect'
import { isResponse, noResponse } from '#server/endpoint-answer'
import { bodyInput } from '#server/rules'
import { requestScope, runInRequest } from '#server/runtime'
import {
  type Answers,
  FAILED,
  nameOf,
  type RouteCalls,
  saidOf,
  THROWN,
  textOr,
  VALUE,
} from './beside.ts'
import { contextOf, type Program } from './beside-context.ts'
import { type Head, readHead } from './beside-head.ts'
import { Reader, Refused, TOO_DEEP } from './beside-values.ts'

/** What a frame from the program is. The numbers are those of `crates/fyrqo/src/beside/route.rs`. */
const TO = { CHUNK: 0, END: 1, BROKEN: 2, REPLY: 3, READ: 4, UNWANTED: 5, HEAD: 6 } as const
/** What a frame to the program is. */
const FROM = {
  ANSWER: 0,
  CHUNK: 1,
  END: 2,
  BROKEN: 3,
  PULL: 4,
  ASK: 5,
  DO: 6,
  DEFER: 7,
  SETTLED: 8,
  OVER: 9,
} as const

/** The kind of an answer that is a response, after those of `beside.ts`. */
const RESPONSE = 4
/** The bits of a response. `LENGTH`: that of the body, which follows, comes after the status. */
const IS = { THROWN: 1, BUFFERED: 2, WHOLE: 4, STREAM: 8, SIZED: 16, LENGTH: 32 } as const

/** The largest piece of a body in one frame. */
const PIECE = 64 * 1024
/** A body up to this size goes with its head. */
const WITH_HEAD = 1024 * 1024

/** The handlers of an app by the names the build gave them: `src/routes/api/x/+server.ts#GET`. */
export type Handlers = Record<string, (ctx: never, input: never) => unknown>
type Handler = (ctx: unknown, input: unknown) => unknown

/** The calls at work, for what app code calls without its context. */
const calls = new WeakMap<object, Call>()
const current = (): Call | undefined => {
  const scope = requestScope()
  return scope && calls.get(scope)
}

/** `bindings` of the config: objects for `ctx.platform.env`. */
type Bindings = Readonly<Record<string, unknown>>

/** The part of `serveBeside` for routes: the build's `beside.js` passes it when some stay. */
export function besideRoutes(handlers: Handlers, bindings?: Bindings): RouteCalls {
  const env = bindings ? { ...process.env, ...bindings } : process.env
  // The copies of pages are the program's.
  tellWorkers(async (what, name) => {
    const ask = what === 'path' ? 'revalidatePath' : 'revalidateTag'
    const call = current()
    if (!call) throw new Error(`[fyrqo] ${ask}: outside of a request nobody knows the program`)
    await call.ask(ask, name)
  })
  const known = new Map<string, Handler>(
    Object.entries(handlers).map(([id, handler]) => [
      id,
      (ctx, input) => Reflect.apply(handler, undefined, [ctx, input]),
    ]),
  )
  const open = new Map<number, Call>()
  return (answers) => (number, payload) => {
    const call = open.get(number)
    if (call) {
      try {
        call.frame(payload)
      } catch (e) {
        // It is this request's error: the others go on.
        logError(undefined, 'a frame of the server failed', e)
      }
      return
    }
    const reader = new Reader(payload)
    // One that was on its way when the call ended.
    if (reader.byte() !== TO.HEAD) return
    let head: Head
    try {
      head = readHead(reader)
    } catch (e) {
      refuse(answers, number, e)
      return
    }
    const { watch } = answers
    const begun = new Call(number, head, env, answers, () => {
      open.delete(number)
      watch?.ended(number, head.id)
    })
    open.set(number, begun)
    watch?.began(number, head.id)
    void begun.run(known.get(head.id))
  }
}

/** Answers a call whose head can't be read: a value in it goes deeper than this stack. */
function refuse({ out, send }: Answers, number: number, error: unknown): void {
  const why = error instanceof RangeError ? TOO_DEEP : textOr(() => error, 'an object')
  out.begin(number)
  out.byte(FROM.ANSWER)
  out.byte(FAILED)
  out.whole({ name: 'RangeError', message: `The request has ${why}` })
  out.end()
  out.begin(number)
  out.byte(FROM.OVER)
  out.end()
  send()
}

interface Asked {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface Incoming {
  enqueue(piece: Uint8Array<ArrayBuffer>): void
  close(): void
  error(error: Error): void
}

/** What Bun and Node ask for with a body that is a stream. The type of the platform does not have it. */
interface StreamInit extends RequestInit {
  duplex: 'half'
}

/** One request at work. */
class Call implements Program {
  readonly #number: number
  readonly #head: Head
  readonly #name: string
  readonly #answers: Answers
  readonly #close: () => void
  readonly #gone = new AbortController()
  /** What the request still waits for. At 0 it is over. */
  #open = 1
  #over = false
  #last = 0
  readonly #asked = new Map<number, Asked>()
  /** Takes what comes of the request's body. */
  #body: Incoming | undefined
  /** Of the answer's body: how much may be sent, who waits for more, and what ends it. */
  #window = BESIDE_WINDOW
  #more: (() => void) | undefined
  #unwanted = false
  #stop: (() => void) | undefined

  constructor(
    number: number,
    head: Head,
    readonly env: object,
    answers: Answers,
    close: () => void,
  ) {
    this.#number = number
    this.#head = head
    this.#name = nameOf(head.id)
    this.#answers = answers
    this.#close = close
  }

  /* ---------------------------------------------------------------- frames */

  /** Sends one frame. What `write` throws leaves none behind. */
  #send(kind: number, write?: () => void): void {
    const { out } = this.#answers
    const start = out.at
    out.begin(this.#number)
    try {
      out.byte(kind)
      write?.()
    } catch (e) {
      out.at = start
      throw e
    }
    out.end()
    this.#answers.send()
  }

  #numbered(kind: number, number: number, write?: () => void): void {
    this.#send(kind, () => {
      this.#answers.out.length(number)
      write?.()
    })
  }

  frame(payload: Buffer): void {
    const reader = new Reader(payload)
    switch (reader.byte()) {
      case TO.CHUNK:
        this.#body?.enqueue(reader.rest())
        return
      case TO.END:
        this.#body?.close()
        this.#body = undefined
        return
      case TO.BROKEN: {
        const error = errorOf(reader)
        // The body tells of a visitor who left while sending it, before the program does.
        if (error.name === 'AbortError') this.#left()
        this.#body?.error(error)
        this.#body = undefined
        return
      }
      case TO.REPLY: {
        const number = reader.length()
        const asked = this.#asked.get(number)
        this.#asked.delete(number)
        const how = reader.byte()
        try {
          if (how === VALUE) asked?.resolve(reader.value())
          else asked?.reject(errorOf(reader, how))
        } catch {
          asked?.reject(new RangeError(`The program answered with ${TOO_DEEP}`))
        }
        this.#done()
        return
      }
      case TO.READ:
        this.#window += reader.length()
        this.#more?.()
        return
      case TO.UNWANTED:
        this.#unwanted = true
        if (reader.byte() === 1) this.#left()
        this.#stop?.()
        this.#more?.()
        return
    }
  }

  /** The visitor has left: aborts `ctx.request.signal`, as the TypeScript server does. */
  #left(): void {
    if (this.#gone.signal.aborted) return
    this.#gone.abort(new DOMException('The connection was closed.', 'AbortError'))
  }

  /** Logs an error of this request. What ended because its visitor has left is none. */
  #log(what: string, error: unknown): void {
    if (clientGone(error, this.#gone)) return
    logError(undefined, what, error, { requestId: this.#head.requestId })
  }

  /** Something that the request waited for is done. */
  #done(): void {
    if (--this.#open > 0) return
    this.#over = true
    this.#send(FROM.OVER)
    this.#close()
  }

  #check(what: string): void {
    if (this.#over)
      throw new Error(
        `[fyrqo] ctx.${what}: the request is over. Give work that goes on after the answer to \`ctx.defer\`.`,
      )
  }

  /* ---------------------------------------------------------------- what the context asks */

  ask = async (what: string, ...args: unknown[]): Promise<unknown> => {
    this.#check(what)
    const number = ++this.#last
    this.#numbered(FROM.ASK, number, () => this.#answers.out.whole([what, ...args]))
    this.#open++
    return new Promise((resolve, reject) => {
      this.#asked.set(number, { resolve, reject })
    })
  }

  tell = (what: string, ...args: unknown[]): void => {
    this.#check(what)
    this.#send(FROM.DO, () => this.#answers.out.whole([what, ...args]))
  }

  keep = (work: Promise<unknown>): void => {
    this.#check('platform.waitUntil')
    this.#open++
    work.catch((e: unknown) => this.#log('a waitUntil task failed', e)).finally(() => this.#done())
  }

  defer = (task: PromiseLike<unknown> | (() => unknown)): void => {
    this.#check('defer')
    const run = Promise.resolve().then(async () =>
      unlessError(await (typeof task === 'function' ? task() : task)),
    )
    const number = ++this.#last
    this.#numbered(FROM.DEFER, number)
    // What it gives is for nobody.
    this.#settles(
      number,
      run.then(() => undefined),
      'deferred work',
    )
  }

  /** Tells how `work` ends. */
  #settles(number: number, work: PromiseLike<unknown>, what: string): void {
    this.#open++
    Promise.resolve(work)
      .then(
        (value) =>
          this.#outcome(
            (write) => this.#numbered(FROM.SETTLED, number, write),
            () => {
              if (isAnswer(value)) throw value
              this.#value(value)
            },
            `${what} gave`,
          ),
        (error: unknown) =>
          this.#failed((write) => this.#numbered(FROM.SETTLED, number, write), error, what),
      )
      .finally(() => this.#done())
  }

  /* ---------------------------------------------------------------- the handler */

  /** Runs the handler, and answers with what it gives. */
  async run(handler: Handler | undefined): Promise<void> {
    const send = (write: () => void): void => this.#send(FROM.ANSWER, write)
    try {
      const request = this.#request()
      const { ctx, sync } = contextOf(this.#head, request, this)
      const scope = {
        data: new Map<unknown, unknown>([
          [URL_KEY, ctx.url],
          [WAIT_UNTIL_KEY, this.keep],
        ]),
      }
      calls.set(scope, this)
      bindErrors(request, (error) => this.#log(`${this.#name} failed`, error))
      await runInRequest(scope, async () => {
        const out: unknown = await this.#guarded(sync, async () => {
          if (!handler) throw new Error(`The build has no JavaScript for ${this.#head.id}`)
          const given = await handler(ctx, this.#head.input)
          if (!this.#head.endpoint) return dataOf(given)
          const answer: unknown = unlessError(given)
          if (isResponse(answer)) return answerFor(answer, request)
          if (this.#head.codecs) return answer
          throw noResponse(ctx, answer)
        })
        if (this.#head.endpoint && isResponse(out)) await this.#respond(out, false)
        else this.#outcome(send, () => this.#value(out), 'returned')
      })
    } catch (e) {
      if (e instanceof Response) {
        try {
          await this.#respond(e, true)
        } catch (failure) {
          this.#failed(send, failure)
        }
      } else this.#failed(send, e)
    } finally {
      this.#done()
    }
  }

  /** What `handler` gives, once the program knows all that it did, however it ends. */
  async #guarded(sync: () => void, handler: () => Promise<unknown>): Promise<unknown> {
    let out: unknown
    try {
      out = await handler()
    } catch (e) {
      try {
        sync()
      } catch {
        // What the handler threw says more.
      }
      throw e
    }
    sync()
    return out
  }

  #request(): Request {
    const { asked, method, headers, body } = this.#head
    const { signal } = this.#gone
    const streamed = (): StreamInit => ({
      method,
      headers,
      signal,
      body: this.#incoming(),
      duplex: 'half',
    })
    const request =
      body === 'unread' && method !== 'GET' && method !== 'HEAD'
        ? new Request(asked, streamed())
        : new Request(asked, {
            method,
            headers,
            signal,
            ...(body === 'read' && method !== 'GET' && method !== 'HEAD' ? { body: '-' } : {}),
          })
    // As it is for a handler whose `route()` has read it.
    if (request.body && body === 'read') void request.text()
    bodyInput(request)
    return request
  }

  /** The request's body: each piece is asked for when somebody reads it. */
  #incoming(): ReadableStream<Uint8Array<ArrayBuffer>> {
    let next: (() => void) | undefined
    return new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        start: (controller) => {
          const then = (): void => {
            next?.()
            next = undefined
          }
          this.#body = {
            enqueue(piece) {
              controller.enqueue(piece)
              then()
            },
            close() {
              controller.close()
              then()
            },
            error(e) {
              controller.error(e)
              then()
            },
          }
        },
        pull: () => {
          if (this.#over) throw new Error('[fyrqo] ctx.request: the request is over')
          this.#send(FROM.PULL)
          return new Promise<void>((resolve) => {
            next = resolve
          })
        },
        cancel: () => {
          this.#body = undefined
          // A piece that was asked for comes to nobody.
          next?.()
        },
      },
      { highWaterMark: 0 },
    )
  }

  /* ---------------------------------------------------------------- answers */

  /** A value. The promises in the data of a loader or an action settle later. */
  #value(value: unknown): void {
    const { out } = this.#answers
    const later: [number, PromiseLike<unknown>][] = []
    out.byte(VALUE)
    out.later = (promise) => {
      later.push([++this.#last, promise])
      return this.#last
    }
    try {
      out.whole(value)
    } finally {
      out.later = undefined
    }
    for (const [number, promise] of later) this.#settles(number, promise, 'a promise in its data')
  }

  /** Sends what `write` writes, or why it can't be written. */
  #outcome(send: (write: () => void) => void, write: () => void, did: string): void {
    try {
      send(write)
    } catch (e) {
      if (!(e instanceof Refused)) {
        this.#failed(send, e instanceof RangeError ? new Refused(TOO_DEEP) : e)
        return
      }
      this.#error(send, { name: e.kind, message: `${this.#name} ${did} ${e.message}` })
    }
  }

  /** Sends what was thrown. Its stack is for the log alone. */
  #failed(send: (write: () => void) => void, error: unknown, what?: string): void {
    if (error instanceof HttpError || error instanceof Response) {
      const { status } = error
      const message = error instanceof HttpError ? error.message : error.statusText
      const wrong = wrongStatus(error)
      if (!wrong) {
        send(() => {
          this.#answers.out.byte(THROWN)
          this.#answers.out.whole({ status, message: textOr(() => message, '') })
        })
        return
      }
      this.#failed(send, wrong, what)
      return
    }
    this.#log(`${what ? `${what} of ` : ''}${this.#name} failed`, error)
    this.#error(send, saidOf(error))
  }

  #error(send: (write: () => void) => void, said: ReturnType<typeof saidOf>): void {
    send(() => {
      this.#answers.out.byte(FAILED)
      this.#answers.out.whole(said)
    })
  }

  /** Sends a response, with its body when that is there at once. */
  async #respond(response: Response, thrown: boolean): Promise<void> {
    const wrong = wrongStatus(response)
    if (wrong) throw wrong
    const kept = bodies.get(response)
    let bits = thrown ? IS.THROWN : 0
    if (kept !== undefined) bits |= IS.BUFFERED
    const there = kept ?? (await this.#atHand(response))
    const length = typeof there === 'number' ? there : undefined
    const whole = typeof there === 'number' ? undefined : there
    const reader = whole === undefined ? response.body?.getReader() : undefined
    if (whole === undefined && !reader) {
      this.#responds(response, bits)
      return
    }
    const begun = reader ? await atOnce(reader) : { pieces: [bytesOf(whole)], over: true }
    const size = begun.pieces.reduce((sum, piece) => sum + piece.length, 0)
    if (begun.over && size <= WITH_HEAD) {
      this.#responds(response, bits | IS.WHOLE, begun.pieces)
      return
    }
    this.#responds(response, bits | IS.STREAM | (begun.over ? IS.SIZED : 0), [], length)
    this.#open++
    // The answer is on its way: what is left of its body goes on beside the rest.
    void this.#stream(begun.pieces, begun.over ? undefined : reader, begun.next).finally(() =>
      this.#done(),
    )
  }

  /** The body of a response that was made of a text or bytes, or the length of a large file, which goes in pieces. */
  async #atHand(response: Response): Promise<ArrayBuffer | number | undefined> {
    const of = madeOf(response)
    if (!of || !response.body) return undefined
    return of instanceof Blob && of.size > WITH_HEAD ? of.size : response.arrayBuffer()
  }

  #responds(
    response: Response,
    bits: number,
    pieces: readonly Uint8Array[] = [],
    length?: number,
  ): void {
    const headers = [...response.headers]
    this.#send(FROM.ANSWER, () => {
      const { out } = this.#answers
      out.byte(RESPONSE)
      out.byte(length === undefined ? bits : bits | IS.LENGTH)
      out.byte(response.status & 255)
      out.byte(response.status >> 8)
      if (length !== undefined) {
        out.length(length % 2 ** 32)
        out.length(Math.floor(length / 2 ** 32))
      }
      out.length(headers.length)
      for (const [name, value] of headers) {
        out.text(name)
        out.text(value)
      }
      for (const piece of pieces) out.raw(piece)
    })
  }

  /** Sends a body as fast as it is read, until it ends or nobody wants it. */
  async #stream(
    pieces: readonly Uint8Array[],
    reader: Body | undefined,
    next: Promise<Read> | undefined,
  ): Promise<void> {
    this.#stop = () => void reader?.cancel(this.#gone.signal.reason).catch(() => {})
    if (this.#unwanted) this.#stop()
    try {
      for (const piece of pieces) await this.#pieces(piece)
      let read = await (next ?? reader?.read())
      while (read && !read.done && !this.#unwanted) {
        await this.#pieces(bytesOf(read.value))
        read = await reader?.read()
      }
      if (!this.#unwanted) this.#send(FROM.END)
    } catch (e) {
      if (this.#unwanted) return
      this.#log(`the body of ${this.#name} broke off`, e)
      this.#send(FROM.BROKEN, () => this.#answers.out.whole(saidOf(e)))
    }
  }

  async #pieces(bytes: Uint8Array): Promise<void> {
    for (let at = 0; at < bytes.length; at += PIECE) {
      while (this.#window <= 0 && !this.#unwanted)
        await new Promise<void>((resolve) => {
          this.#more = resolve
        })
      if (this.#unwanted) return
      const piece = bytes.subarray(at, at + PIECE)
      this.#window -= piece.length
      this.#send(FROM.CHUNK, () => this.#answers.out.raw(piece))
    }
  }
}

type Body = ReadableStreamDefaultReader<unknown>
type Read = Awaited<ReturnType<Body['read']>>

const encoder = new TextEncoder()

/** The bytes of a piece of a body. */
function bytesOf(piece: unknown): Uint8Array {
  if (typeof piece === 'string') return encoder.encode(piece)
  if (piece instanceof Uint8Array) return piece
  if (piece instanceof ArrayBuffer) return new Uint8Array(piece)
  throw new TypeError('A piece of the body is neither bytes nor text')
}

/** The start of a body: a text or bytes come as one piece, and then it is over. */
interface Begun {
  pieces: Uint8Array[]
  over: boolean
  /** The read that has begun and gives what is next. */
  next?: Promise<Read>
}

/** What `reader` gives without a wait. */
async function atOnce(reader: Body): Promise<Begun> {
  const pieces: Uint8Array[] = []
  for (let n = 0; n < 2; n++) {
    const next = reader.read()
    // One that fails is asked for again below.
    const read = await Promise.race([next.catch(() => undefined), soon()])
    if (!read) return { pieces, over: false, next }
    if (read.done) return { pieces, over: true }
    pieces.push(bytesOf(read.value))
  }
  return { pieces, over: false }
}

/** Resolves once everything that needs no wait has run. */
const soon = (): Promise<undefined> =>
  new Promise((resolve) => {
    setImmediate(() => resolve(undefined))
  })

/** The error in a frame: `{ status, message }` or `{ name, message }`. */
function errorOf(reader: Reader, how: number = reader.byte()): Error {
  const value = reader.value()
  const field = (name: string): unknown =>
    typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined
  const message = String(field('message') ?? '')
  const status = field('status')
  if (how === THROWN && typeof status === 'number') return new HttpError(status, message)
  const error = new Error(message)
  const name = field('name')
  if (typeof name === 'string') error.name = name
  const failed = field('failed')
  return typeof failed === 'boolean' ? Object.assign(error, { failed }) : error
}
