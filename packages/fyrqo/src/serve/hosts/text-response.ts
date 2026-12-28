/**
 * The `Response` of a text on the Node host. Node makes its own in JavaScript, with a stream for each body, and most
 * texts go out without the stream being read: that took longer than the rest of the answer. This one has its status, its
 * headers and its text at hand, and Node's own is made when something reads the body.
 *
 * It is a `Response` to an app (`instanceof`, every field and method). No function of Node's looks inside of one that it
 * gets: `new Response(response.body, response)` reads the fields.
 */
import { standIn } from './stand-in.ts'

const Native = globalThis.Response

const isResponse = (value: unknown): value is Response => value instanceof Native

class TextResponse {
  readonly #text: string
  readonly #status: number
  readonly #headers: Headers
  /** Node's own, from when something has asked for its stream. */
  #made: Response | undefined

  constructor(text: string, status: number, headers: Headers) {
    this.#text = text
    this.#status = status
    this.#headers = headers
  }

  /** The text, while nobody has asked for its stream. */
  static untouched(response: Response): string | undefined {
    return #text in response && !response.#made ? response.#text : undefined
  }
  static native(of: unknown): object {
    return typeof of === 'object' && of !== null && #text in of ? of.#native() : Object(of)
  }

  #native(): Response {
    this.#made ??= new Native(this.#text)
    // `blob` and `formData` go by the type that the answer has now.
    const type = this.#headers.get('content-type')
    if (type === null) this.#made.headers.delete('content-type')
    else this.#made.headers.set('content-type', type)
    return this.#made
  }
  get status(): number {
    return this.#status
  }
  get ok(): boolean {
    return this.#status < 300
  }
  get statusText(): string {
    return ''
  }
  get headers(): Headers {
    return this.#headers
  }
  get bodyUsed(): boolean {
    return this.#made?.bodyUsed ?? false
  }
  clone(): Response {
    return new Native(this.#native().clone().body, { status: this.#status, headers: this.#headers })
  }
}
standIn(TextResponse.prototype, Native.prototype, TextResponse.native)

/** Whether Node would take the status for an answer with a body. */
const takes = (status: number): boolean =>
  Number.isInteger(status) &&
  status >= 200 &&
  status < 600 &&
  status !== 204 &&
  status !== 205 &&
  status !== 304

/**
 * A `Response` of `text`, whose type is `type` where `init` names none. Nothing for one that is an error, is empty or has
 * a reason of its own: that is Node's to make.
 */
export function textResponse(
  text: string,
  init: ResponseInit | undefined,
  type: string,
): Response | undefined {
  const status = init?.status ?? 200
  if (text === '' || !takes(status) || init?.statusText) return undefined
  const headers = new Headers(init?.headers)
  if (!headers.has('content-type')) headers.set('content-type', type)
  const made = new TextResponse(text, status, headers)
  if (!isResponse(made)) throw new TypeError('A response of a text is a Response')
  return made
}

/** The text of an answer whose body nobody has touched. */
export const untouchedText = TextResponse.untouched
