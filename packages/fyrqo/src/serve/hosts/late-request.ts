/**
 * The `Request` of the Node host: its address, method, headers and signal are at hand, and Node's own `Request` is made
 * when something needs one. Node makes it in JavaScript, which took longer than most apps take for the answer, and few
 * of them read more than these four.
 *
 * It is a `Request` to an app (`instanceof`, every field and method). Only Node's own functions look inside of one:
 * `fetch` and `new Request` get the one that Node made (`takeLate`).
 */
import { BODY_ERRORS_KEY, HEADER_KEY, READDRESS_KEY } from '#config/keys-server'
import type { RequestBody } from './request-body.ts'
import { standIn, takePlace } from './stand-in.ts'
import { visitorRequest } from './visitor-request.ts'

const Native = globalThis.Request

/** What a request is made of. */
interface Source {
  readonly method: string
  readonly headers: () => Headers
  /** One header as the client sent it, `null` for none, `undefined` where only `headers` can tell. */
  readonly header: (name: string) => string | null | undefined
  readonly body: RequestBody | undefined
  /** Aborts when the visitor leaves. */
  readonly visitor: AbortController
}

/** What a failed read of the body is told as. */
interface BodyErrors {
  json(e: unknown): unknown
  formData(e: unknown, request: Request, read: boolean): unknown
}

const isRequest = (value: unknown): value is Request => value instanceof Native

class LateRequest {
  readonly #url: string
  #source: Source
  #headers: Headers | undefined
  #made: Request | undefined
  /** The whole body was read from the connection. */
  #read = false
  #errors: BodyErrors | undefined

  constructor(url: string, source: Source) {
    this.#url = url
    this.#source = source
  }

  /** Node's own, for a value that may be one of these. */
  static native(value: unknown): unknown {
    return typeof value === 'object' && value !== null && #source in value ? value.#native() : value
  }

  #native(): Request {
    const { headers } = this
    if (this.#made) {
      // Those of this request count: the app may hold on to them, and change them.
      for (const name of [...this.#made.headers.keys()]) this.#made.headers.delete(name)
      for (const [name, value] of headers) this.#made.headers.append(name, value)
      return this.#made
    }
    const { method, body, visitor } = this.#source
    const sent = this.#read ? new Blob().stream() : body?.stream()
    const init = { method, headers, ...(sent ? { body: sent, duplex: 'half' } : {}) }
    this.#made = visitorRequest(this.url, init, visitor)
    // A body is read once: of this one too.
    if (this.#read) void this.#made.text()
    return this.#made
  }

  get url(): string {
    return this.#url
  }
  get method(): string {
    return this.#source.method
  }
  get headers(): Headers {
    this.#headers ??= this.#source.headers()
    return this.#headers
  }
  get signal(): AbortSignal {
    return this.#source.visitor.signal
  }
  get body(): Request['body'] {
    return this.#source.body ? this.#native().body : null
  }
  get bodyUsed(): boolean {
    return this.#read || (this.#made?.bodyUsed ?? false)
  }

  /** The whole body from the connection, while nothing has asked for Node's own. */
  #whole(): Promise<Uint8Array<ArrayBuffer>> | undefined {
    const { body } = this.#source
    if (!body || this.#made || this.#read) return undefined
    this.#read = true
    return body.whole()
  }
  async #text(): Promise<string> {
    const whole = this.#whole()
    return whole ? new TextDecoder().decode(await whole) : this.#native().text()
  }
  async #buffer(): Promise<ArrayBuffer> {
    const whole = this.#whole()
    return whole ? (await whole).buffer : this.#native().arrayBuffer()
  }
  text(): Promise<string> {
    return this.#text()
  }
  async json(): Promise<unknown> {
    try {
      return JSON.parse(await this.#text())
    } catch (e) {
      throw this.#errors ? this.#errors.json(e) : e
    }
  }
  async formData(): Promise<FormData> {
    const read = this.bodyUsed
    try {
      return await this.#native().formData()
    } catch (e) {
      throw this.#errors ? this.#errors.formData(e, shown(this), read) : e
    }
  }
  [BODY_ERRORS_KEY](errors: BodyErrors): void {
    this.#errors = errors
  }
  /** The app may change `headers`, so they count from when they are there. */
  [HEADER_KEY](name: string): string | null {
    const sent = this.#headers ? undefined : this.#source.header(name)
    return sent === undefined ? this.headers.get(name) : sent
  }
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await this.#buffer())
  }
  arrayBuffer(): Promise<ArrayBuffer> {
    return this.#buffer()
  }

  /** The same request for another address, as `new Request(url, request)` makes it: its body goes over to that one. */
  [READDRESS_KEY](url: string): Request {
    if (this.#made || this.#read) return new Native(url, this.#native())
    const source = this.#source
    this.#source = { ...source, body: undefined }
    return shown(
      new LateRequest(url, {
        ...source,
        headers: () => new Headers(this.headers),
        header: (name) => this[HEADER_KEY](name),
      }),
    )
  }
}

standIn(LateRequest.prototype, Native.prototype, (of) => Object(LateRequest.native(of)))

function shown(late: LateRequest): Request {
  if (!isRequest(late)) throw new TypeError('A late request is a Request')
  return late
}

/** What `new Request` writes in another way than it is given: such a request is made at once. */
const PLAIN_METHOD = /^[A-Z-]+$/

/** A request to `url`, as `URL` writes it, that is made into Node's own when something needs that. */
export function lateRequest(url: string, source: Source): Request {
  const late = new LateRequest(url, source)
  const made = PLAIN_METHOD.test(source.method) ? late : LateRequest.native(late)
  return isRequest(made) ? made : shown(late)
}

/**
 * Lets `fetch` and `new Request` take one of these. Called before the app's modules load: they may keep `fetch`, and one
 * of their classes may extend `Request`.
 */
export function takeLate(): void {
  const { fetch: send } = globalThis
  const taken = (args: unknown[]): unknown[] =>
    args.map((value, at) => (at === 0 ? LateRequest.native(value) : value))
  takePlace('Request', Native, (args) => Reflect.construct(Native, taken(args)), taken)
  const late = (input: unknown, init: RequestInit | undefined = undefined): unknown =>
    Reflect.apply(send, undefined, [LateRequest.native(input), init])
  // A build may write another name for a function.
  Object.defineProperty(late, 'name', { value: 'fetch', configurable: true })
  Object.defineProperty(globalThis, 'fetch', {
    writable: true,
    configurable: true,
    enumerable: true,
    value: late,
  })
}
