/**
 * The JavaScript of an app beside its Rust server (RFC 0046 §4): code that does not compile to Rust, in a Bun process
 * that the server starts (`crates/fyrqo-server/src/beside.rs`). The build's `beside.js` gives `serveBeside` the
 * functions, and the server calls them over one socket: many at once, each answered when it is done.
 */
import { setPriority } from 'node:os'
import process from 'node:process'
import { BESIDE_FRAME_BYTES, BESIDE_SOCKET_ENV } from '#config/defaults-beside'
import { ASIDE_PRIORITY, ENV_ASIDE } from '#config/defaults-hosts'
import { logError } from '#config/log'
import { HttpError, isAnswer } from '#router/answers'
import { busyWatch } from './beside-busy.ts'
import { CallsApart, Holding, type Watch } from './beside-long.ts'
import {
  HALF,
  HEAD,
  isThenable,
  kindOf,
  Reader,
  Refused,
  TOO_DEEP,
  Writer,
} from './beside-values.ts'
import { threadClock } from './hosts/allowance.ts'
import { Timed } from './timed.ts'

/** The app's functions by the names the build gave them: `src/lib/slug.ts#slug`, or `src/routes/+page.tsx#0`. */
export type Units = Record<string, (...args: unknown[]) => unknown>

/** Where the frames of answers are written, and `send`, which says that there is one. */
export interface Answers {
  readonly out: Writer
  send: () => void
  readonly watch?: Watch | undefined
}

/** Runs the handlers of routes (`besideRoutes`): takes each frame that has the number of one. */
export type RouteCalls = (answers: Answers) => (call: number, payload: Buffer) => void

/** The bit that the number of a route's call has. */
const ROUTE = 0x80000000

/** What the first byte of an answer says of the rest. The numbers are those of `crates/fyrqo/src/beside.rs`. */
export const VALUE = 0
/** `error()`, `notFound()` or `redirect()`, returned. */
const RETURNED = 1
/** The same, thrown. */
export const THROWN = 2
/** Any other error: its name and message, and `failed` when it has that. */
export const FAILED = 3

/** Answers of one turn go together, up to this many bytes. */
const AT_ONCE = 256 * 1024

/** Signals that a terminal or a service manager sends to every process: the server ends this one after its last request. */
const SERVER_ONLY = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const

/**
 * `src/lib/slug.ts#slug` as errors name it: `slug()`. An expression has a number there, which says nothing: its file
 * does.
 */
export function nameOf(id: string): string {
  const at = id.indexOf('#')
  const name = id.slice(at + 1)
  return /^\d*$/.test(name) ? `the JavaScript of ${id.slice(0, at)}` : `${name}()`
}

/** What a message says at most of why a value can't cross. */
const LONGEST_WHY = 1000

const HALVES = new RegExp(HALF, 'gu')

/** What `read` gives as text, or `or` where it throws or gives none. */
export function textOr(read: () => unknown, or: string): string {
  try {
    return String(read()).replace(HALVES, '\ufffd')
  } catch {
    return or
  }
}

/** What crosses of an error. */
interface Said {
  name: string
  message: string
  /** Of a function in another language: whether it stopped. */
  failed?: boolean
}

/** What crosses of `error`, which can be anything that code throws. */
export function saidOf(error: unknown): Said {
  if (!(error instanceof Error)) return { name: 'Error', message: textOr(() => error, 'an object') }
  const said = {
    name: textOr(() => error.name, 'Error'),
    message: textOr(() => error.message, 'an object'),
  }
  // A field of its own: no getter of the app runs.
  const failed: unknown = Object.getOwnPropertyDescriptor(error, 'failed')?.value
  return typeof failed === 'boolean' ? { ...said, failed } : said
}

/** One call: its frame, and what is needed to answer it. */
interface Call {
  number: number
  /** Errors name it (`nameOf`). */
  id: string
  /** The arguments as they came, and as the function got them. `undefined` when it can't have changed them. */
  given: { bytes: Buffer; args: readonly unknown[] } | undefined
}

/** Answers calls with `units`. `send` is told each time an answer is in `out`. */
export class Beside {
  readonly out = new Writer()
  readonly #units: ReadonlyMap<string, Units[string]>
  readonly #send: () => void
  readonly #watch: Watch | undefined
  constructor(units: Units, send: () => void, watch?: Watch) {
    this.#units = new Map(Object.entries(units))
    this.#send = send
    this.#watch = watch
  }

  /** Runs the function that the frame of a call names. */
  call(number: number, payload: Buffer): void {
    const reader = new Reader(payload)
    const id = reader.text()
    const call: Call = { number, id, given: undefined }
    this.#watch?.began(number, id)
    let result: unknown
    let read = false
    try {
      const unit = this.#units.get(id)
      if (!unit) throw new Error(`The build has no JavaScript for ${id}`)
      const args: unknown[] = []
      let left = reader.length()
      const start = reader.at
      reader.changeable = false
      while (left-- > 0) args.push(reader.value())
      // The function gets a list of its own: what it does to its parameters changes no argument.
      if (reader.changeable) call.given = { bytes: payload.subarray(start), args: [...args] }
      read = true
      result = unit(...args)
      if (isThenable(result)) {
        Promise.resolve(result).then(
          (value) => this.#done(call, value),
          (error: unknown) => this.#failed(call, error),
        )
        return
      }
    } catch (error) {
      // The arguments go deeper than this stack.
      if (!read && error instanceof RangeError)
        this.#answer(call, 'was given', () => {
          throw new Refused(TOO_DEEP)
        })
      else this.#failed(call, error)
      return
    }
    this.#done(call, result)
  }

  /** Answers with what the function returned. */
  #done(call: Call, value: unknown): void {
    this.#answer(call, 'returned', () => {
      if (isAnswer(value)) this.#httpAnswer(RETURNED, value)
      else {
        this.out.byte(VALUE)
        this.out.whole(value)
      }
    })
  }

  /** Answers with what the function threw. Its stack is for the log alone. */
  #failed(call: Call, error: unknown): void {
    this.#answer(call, 'threw', () => {
      if (isAnswer(error)) {
        this.#httpAnswer(THROWN, error)
        return
      }
      logError(undefined, `${nameOf(call.id)} failed`, error)
      this.#error(saidOf(error))
    })
  }

  #error(said: Said): void {
    this.out.byte(FAILED)
    this.out.whole(said)
  }

  #httpAnswer(how: number, answer: Response | HttpError): void {
    this.out.byte(how)
    if (answer instanceof HttpError) {
      const { status, message } = answer
      this.out.whole({ status, message })
      return
    }
    if (answer.body) throw new Refused('a Response with a body', [])
    this.out.whole({ status: answer.status, headers: [...answer.headers] })
  }

  /** Writes the frame of an answer, or why there is none. */
  #answer(call: Call, did: string, write: () => void): void {
    const { out } = this
    out.begin(call.number)
    try {
      const changed = this.#changed(call)
      if (changed > 0)
        this.#error({
          name: 'TypeError',
          message: `${nameOf(call.id)} changed argument ${changed}: Rust keeps the value as it was`,
        })
      else write()
    } catch (e) {
      out.again()
      const refused = e instanceof Refused
      const why = refused
        ? `${nameOf(call.id)} ${did} ${e.message}`
        : // A getter of the app, or one of its proxies.
          textOr(() => (e instanceof Error ? e.message : e), kindOf(e))
      // It names what the app made up, and has to cross whatever that is.
      const short = textOr(() => why.slice(0, LONGEST_WHY), '')
      this.#error({ name: refused ? e.kind : 'Error', message: short })
    }
    out.end()
    this.#watch?.ended(call.number, call.id)
    this.#send()
  }

  /** The first argument, counted from 1, that is not what came in: Rust's copy of it still is. 0 without one. */
  #changed({ given }: Call): number {
    if (!given) return 0
    const { out } = this
    let at = 0
    for (const [i, arg] of given.args.entries()) {
      const start = out.at
      try {
        out.whole(arg)
      } catch {
        // It holds something now that can't cross.
        out.again()
        return i + 1
      }
      const size = out.at - start
      const now = out.bytes.subarray(start, out.at)
      const same = now.equals(given.bytes.subarray(at, at + size))
      out.again()
      if (!same) return i + 1
      at += size
    }
    return 0
  }
}

/** Cuts what the socket brings into frames, and gives `each` the call and the payload of every one. */
export function frames(each: (call: number, payload: Buffer) => void): (chunk: Buffer) => void {
  /** The head of a frame that comes in several pieces. */
  const head = Buffer.alloc(HEAD)
  let begun = 0
  let call = 0
  /** A frame that comes in several pieces. */
  let payload: Buffer | undefined
  let filled = 0
  return (chunk) => {
    let at = 0
    while (at < chunk.length) {
      if (payload) {
        const taken = chunk.copy(payload, filled, at)
        at += taken
        filled += taken
        if (filled < payload.length) return
        const whole = payload
        payload = undefined
        each(call, whole)
        continue
      }
      let size: number
      if (begun === 0 && chunk.length - at >= HEAD) {
        size = chunk.readUInt32LE(at)
        call = chunk.readUInt32LE(at + 4)
        at += HEAD
      } else {
        const taken = chunk.copy(head, begun, at)
        at += taken
        begun += taken
        if (begun < HEAD) return
        begun = 0
        size = head.readUInt32LE(0)
        call = head.readUInt32LE(4)
      }
      if (size > BESIDE_FRAME_BYTES) throw new Error(`[fyrqo] a frame of ${size} bytes`)
      if (chunk.length - at < size) {
        payload = Buffer.allocUnsafeSlow(size)
        filled = 0
        continue
      }
      each(call, chunk.subarray(at, at + size))
      at += size
    }
  }
}

/** The clock of a process apart. Small answers come first: its priority is lower. */
function timedApart(): Timed {
  try {
    setPriority(ASIDE_PRIORITY)
  } catch {
    // Not every system lets a program do that.
  }
  return new Timed(threadClock(), () => {})
}

/** Ends this process when the server's end of its standard input closes, however the server ended. */
async function endWithServer(): Promise<void> {
  for await (const _ of Bun.stdin.stream()) {
    // The server writes nothing.
  }
  process.exit(0)
}

/**
 * Runs `units` for the Rust server that started this process, until that server ends. The build's `beside.js` calls it
 * once every module is loaded: the server takes requests from then on.
 */
export async function serveBeside(units: Units, routes?: RouteCalls): Promise<void> {
  const unix = process.env[BESIDE_SOCKET_ENV]
  if (!unix)
    throw new Error(
      '[fyrqo] This file is the part of the app that its Rust server runs in Bun. Start the server, and it starts this.',
    )
  for (const signal of SERVER_ONLY) process.on(signal, () => {})
  // As on the TypeScript server: it was one task that failed, and the others go on.
  process.on('unhandledRejection', (error) =>
    logError(undefined, 'a promise failed that nobody awaits', error),
  )
  void endWithServer()

  let sent = 0
  let waiting = false
  /** The socket takes no more now. */
  let full = false
  const flush = (): void => {
    waiting = false
    const { out } = beside
    if (sent < out.at) sent += Math.max(0, socket.write(out.bytes.subarray(sent, out.at)))
    // The rest goes with `drain`.
    full = sent < out.at
    if (full) {
      if (sent < out.at - sent) return
      // A server that always has more to send would never come to the end of it.
      out.drop(sent)
    } else out.clear()
    sent = 0
  }
  const send = (): void => {
    if (!full && beside.out.at >= AT_ONCE) {
      flush()
      return
    }
    if (waiting) return
    waiting = true
    // The answers of one turn go together.
    queueMicrotask(flush)
  }
  // A frame of no call. With nothing in it the first one says that this is ready, and the others that it is busy.
  const said = (what?: number, ids: Iterable<string> = []): void => {
    beside.out.begin(0)
    if (what !== undefined) {
      beside.out.byte(what)
      beside.out.raw(Buffer.from([...ids].join('\n')))
    }
    beside.out.end()
    send()
  }
  const isApart = Boolean(process.env[ENV_ASIDE])
  // It says so of this process alone, and not of those that the app starts.
  delete process.env[ENV_ASIDE]
  const run = (number: number, payload: Buffer): void => {
    if (route && number >= ROUTE) route(number, payload)
    else beside.call(number, payload)
  }
  const apart = isApart ? new CallsApart(timedApart(), run, said) : undefined
  const holding = new Holding(said)
  const watch = apart ?? holding
  const beside = new Beside(units, send, watch)
  const route = routes?.({ out: beside.out, send, watch })
  const working = busyWatch(said, apart ? undefined : holding.looked)
  // The server says so before a call that nobody knows.
  let trial = false
  const receive = frames((number, payload) => {
    if (number === 0) {
      trial = true
      return
    }
    working()
    if (apart) apart.take(number, payload, trial)
    else run(number, payload)
    trial = false
  })
  const socket = await Bun.connect({
    unix,
    socket: {
      data: (_, chunk) => receive(chunk),
      drain: flush,
      close: () => process.exit(0),
    },
  })
  said()
}
