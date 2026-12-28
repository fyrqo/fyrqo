/**
 * The `Request` of the Node host: its address, method, headers and signal are at hand, and Node's own `Request` is made
 * when something needs one. Node makes it in JavaScript, which took longer than most apps take for the answer, and few
 * of them read more than these four.
 *
 * It is a `Request` to an app (`instanceof`, every field and method). Only Node's own functions look inside of one:
 * `fetch` and `new Request` get the one that Node made (`takeLate`).
 */
import { READDRESS_KEY } from '#config/keys-server'
import type { RequestBody } from './request-body.ts'
import { visitorRequest } from './visitor-request.ts'

const Native = globalThis.Request

/** What a request is made of. */
interface Source {
  readonly method: string
  readonly headers: () => Headers
  readonly body: RequestBody | undefined
  /** Aborts when the visitor leaves. */
  readonly visitor: AbortController
}

const isRequest = (value: unknown): value is Request => value instanceof Native

class LateRequest {
  readonly url: string
  readonly method: string
  #source: Source
  #headers: Headers | undefined
  #made: Request | undefined

  constructor(url: string, source: Source) {
    this.url = url
    this.method = source.method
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
    const init = { method, headers, ...(body ? { body: body.stream(), duplex: 'half' } : {}) }
    this.#made = visitorRequest(this.url, init, visitor)
    return this.#made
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
    return this.#made?.bodyUsed ?? false
  }

  /** The same request for another address, as `new Request(url, request)` makes it: its body goes over to that one. */
  [READDRESS_KEY](url: string): Request {
    if (this.#made) return new Native(url, this.#made)
    const source = this.#source
    this.#source = { ...source, body: undefined }
    return shown(new LateRequest(url, { ...source, headers: () => new Headers(this.headers) }))
  }
}

/** All else that Node's own has, on Node's own. */
for (const name of Reflect.ownKeys(Native.prototype)) {
  const { get, value } = Object.getOwnPropertyDescriptor(Native.prototype, name) ?? {}
  if (name === 'constructor' || Object.hasOwn(LateRequest.prototype, name)) continue
  if (name === 'url' || name === 'method' || (!get && typeof value !== 'function')) continue
  const own = (of: unknown): object => Object(LateRequest.native(of))
  Object.defineProperty(LateRequest.prototype, name, {
    configurable: true,
    enumerable: true,
    ...(get
      ? {
          get() {
            return Reflect.get(own(this), name)
          },
        }
      : {
          writable: true,
          value(...args: unknown[]) {
            const made = own(this)
            return Reflect.apply(Reflect.get(made, name), made, args)
          },
        }),
  })
}
Reflect.deleteProperty(LateRequest.prototype, 'constructor')
Object.setPrototypeOf(LateRequest.prototype, Native.prototype)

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
  // A function and no `Proxy`, as for `Response` (`#config/made`).
  function Request(...given: unknown[]): unknown {
    if (new.target === undefined) throw new TypeError("Request is a class: call it with 'new'")
    const args = given.map((value, at) => (at === 0 ? LateRequest.native(value) : value))
    return Reflect.construct(Native, args, new.target === Request ? Native : new.target)
  }
  Object.setPrototypeOf(Request, Native)
  Object.defineProperties(Request, {
    prototype: { value: Native.prototype },
    name: { value: 'Request', configurable: true },
  })
  const own = { writable: true, configurable: true }
  Object.defineProperty(Native.prototype, 'constructor', { ...own, value: Request })
  Object.defineProperty(globalThis, 'Request', { ...own, value: Request })
  const late = (input: unknown, init: RequestInit | undefined = undefined): unknown =>
    Reflect.apply(send, undefined, [LateRequest.native(input), init])
  // A build may write another name for a function.
  Object.defineProperty(late, 'name', { value: 'fetch', configurable: true })
  Object.defineProperty(globalThis, 'fetch', { ...own, enumerable: true, value: late })
}
