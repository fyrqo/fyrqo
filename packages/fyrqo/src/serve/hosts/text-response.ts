/**
 * A `Response` of a text on the Node host. Node makes a stream for each body, and most texts go out without one being
 * read: the stream took longer than the rest of the answer. Here it is made when something asks for it. All else is
 * Node's own: to anything that takes a `Response` it is one.
 */

const Native = globalThis.Response

/** With these a body is an error, which Node finds. */
const NO_BODY = new Set([101, 204, 205, 304])

class TextResponse extends Native {
  readonly #text: string
  /** The same with a stream, from when something has asked for it. */
  #streamed: Response | undefined

  constructor(text: string, init: ResponseInit | undefined, type: string) {
    super(null, init)
    this.#text = text
    if (!this.headers.has('content-type')) this.headers.set('content-type', type)
  }

  /** The text, while nobody has asked for its stream. */
  static untouched(response: Response): string | undefined {
    return #text in response && !response.#streamed ? response.#text : undefined
  }

  #real(): Response {
    this.#streamed ??= new Native(this.#text)
    // `blob` and `formData` go by the type that the answer has now.
    const type = this.headers.get('content-type')
    if (type === null) this.#streamed.headers.delete('content-type')
    else this.#streamed.headers.set('content-type', type)
    return this.#streamed
  }
  override get body(): Response['body'] {
    return this.#real().body
  }
  override get bodyUsed(): boolean {
    return this.#streamed?.bodyUsed ?? false
  }
  override arrayBuffer(): Promise<ArrayBuffer> {
    return this.#real().arrayBuffer()
  }
  override blob(): Promise<Blob> {
    return this.#real().blob()
  }
  override bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return this.#real().bytes()
  }
  override formData(): Promise<FormData> {
    return this.#real().formData()
  }
  override json(): Promise<unknown> {
    return this.#real().json()
  }
  override text(): Promise<string> {
    return this.#real().text()
  }
  override clone(): Response {
    return new Native(this.#real().clone().body, this)
  }
}
// An app sees the class that it knows, which `Response` names (`noteResponses`).
Reflect.deleteProperty(TextResponse.prototype, 'constructor')

/** A `Response` of `text`, whose type is `type` where `init` names none. */
export const textResponse = (
  text: string,
  init: ResponseInit | undefined,
  type: string,
): Response =>
  text === '' || NO_BODY.has(init?.status ?? 200)
    ? new Native(text, init)
    : new TextResponse(text, init, type)

/** The text of an answer whose body nobody has touched. */
export const untouchedText = TextResponse.untouched
