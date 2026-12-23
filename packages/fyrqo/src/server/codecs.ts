/**
 * The app's body codecs (`codecs` in `src/hooks.ts`, RFC 0031 §6), for one request: a body read by its
 * `Content-Type`, data written by `Accept`. JSON stays built in: it is the first type offered, so a client that
 * names no type, or accepts any, gets JSON, as `json()` writes it. The Rust runtime does the same (`fyrqo::codec`).
 */
import { mediaType, negotiate, problemJson, statusTitle } from '#config/http'
import { unlessError } from '#router/answers'
import type { Codec, RequestCodecs } from '#router/codecs'

const JSON_TYPE = 'application/json'
/** The types every server reads without a codec: JSON is parsed, forms are fields, text and bytes as they are. */
const FORM_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data']

/** Whether a request body of this type is one the server reads itself (the built-in types, as before codecs). */
function builtIn(type: string): boolean {
  return (
    type === JSON_TYPE ||
    (type.startsWith('application/') && type.endsWith('+json')) ||
    FORM_TYPES.includes(type) ||
    type.startsWith('text/') ||
    type === 'application/octet-stream'
  )
}

const MEDIA_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/

const isFn = (o: object, key: string): boolean => typeof Reflect.get(o, key) === 'function'

/** Whether `c` is a `{ type, decode, encode }` with a media type. */
function isCodec(c: unknown): c is Codec {
  if (typeof c !== 'object' || c === null) return false
  const type: unknown = Reflect.get(c, 'type')
  return (
    typeof type === 'string' &&
    MEDIA_TYPE.test(mediaType(type)) &&
    isFn(c, 'decode') &&
    isFn(c, 'encode')
  )
}

/** `codecs` from `src/hooks.ts`, checked once: each a `{ type, decode, encode }`, no type twice. */
export function checkCodecs(list: unknown): readonly Codec[] {
  if (!Array.isArray(list))
    throw new TypeError(
      '[fyrqo] `codecs` in src/hooks.ts must be a list of { type, decode, encode }',
    )
  const items: unknown[] = list
  const seen = new Set<string>()
  const out: Codec[] = []
  for (const [i, c] of items.entries()) {
    if (!isCodec(c))
      throw new TypeError(
        `[fyrqo] codec #${i} in src/hooks.ts is not a { type, decode, encode }: \`type\` a media type (\`application/…\`), \`decode\` and \`encode\` functions`,
      )
    const type = mediaType(c.type)
    if (seen.has(type)) throw new TypeError(`[fyrqo] two codecs in src/hooks.ts are for ${type}`)
    seen.add(type)
    out.push(c)
  }
  return out
}

/** An RFC 9457 problem, the bytes `problem()` writes (and the Rust runtime's `schema::problem`). */
const problem = (status: number, detail: string): Response =>
  problemJson({ type: 'about:blank', title: statusTitle(status), status, detail }, status)

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The types this app writes, JSON first, and the codec for each (`undefined`: the built-in JSON). */
function offers(codecs: readonly Codec[]): { types: string[]; codecs: (Codec | undefined)[] } {
  const own = codecs.find((c) => mediaType(c.type) === JSON_TYPE)
  const rest = codecs.filter((c) => c !== own)
  return { types: [JSON_TYPE, ...rest.map((c) => c.type)], codecs: [own, ...rest] }
}

/**
 * The type data is written in for `accept` (JSON or a codec's, lowercase, without parameters); `undefined` when
 * `Accept` names none (the 406). What the response cache keys an endpoint's copy by.
 */
export function responseType(codecs: readonly Codec[], accept: string | null): string | undefined {
  const { types } = offers(codecs)
  const type = types[negotiate(accept, types)]
  return type === undefined ? undefined : mediaType(type)
}

/**
 * How the server writes a body: `json` as its `json()` does (the same bytes), `buffered` a body it holds whole. Both
 * are buffered, so with `app.etag` a GET answer gets an ETag computed over the encoded body, as the Rust runtime's.
 */
export interface Writers {
  json(data: unknown): Response
  buffered(body: string | Uint8Array<ArrayBuffer>, init: ResponseInit): Response
}

/** The app's codecs for `request`: data a client asks for in a codec's type is written with `write.buffered`. */
export function requestCodecs(
  codecs: readonly Codec[],
  request: Request,
  write: Writers,
): RequestCodecs {
  return {
    async read(req) {
      const type = mediaType(req.headers.get('content-type'))
      const codec = codecs.find((c) => mediaType(c.type) === type)
      if (codec) {
        const body = new Uint8Array(await req.arrayBuffer())
        if (body.length === 0) return { value: undefined }
        try {
          return { value: unlessError(await codec.decode(body)) }
        } catch (e) {
          return { issue: `Invalid ${codec.type}: ${messageOf(e)}` }
        }
      }
      if (type === '' || builtIn(type)) return undefined
      const types = [JSON_TYPE, ...FORM_TYPES, ...codecs.map((c) => c.type)]
      return {
        unsupported: problem(
          415,
          `Content-Type ${type} is not supported: send ${types.join(', ')}.`,
        ),
      }
    },
    async respond(data) {
      const offered = offers(codecs)
      const at = negotiate(request.headers.get('accept'), offered.types)
      const response = await answer(offered, at, data, write)
      response.headers.set('vary', 'Accept')
      return response
    },
  }
}

async function answer(
  offered: { types: string[]; codecs: (Codec | undefined)[] },
  at: number,
  data: unknown,
  write: Writers,
): Promise<Response> {
  if (at < 0)
    return problem(406, `Accept names none of the types sent here: ${offered.types.join(', ')}.`)
  // Nothing returned is nothing to write, whatever the type.
  if (data === undefined) return new Response(null, { status: 204 })
  const codec = offered.codecs[at]
  if (!codec) return write.json(data)
  const body = unlessError(await codec.encode(data))
  // Copied when bytes: a view of a shared buffer is no body.
  const init = { headers: { 'content-type': codec.type } }
  return write.buffered(typeof body === 'string' ? body : new Uint8Array(body), init)
}
