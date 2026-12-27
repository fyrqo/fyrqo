/** Bodies that are kept to answer with again: by the response cache, for an `Idempotency-Key`, and by the build. */
import { bodies, buffered } from '#router/codecs'

/** Refuses what is no UTF-8, and leaves the mark that a file may begin with. */
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The text that `bytes` are in UTF-8, or `undefined`: made a text all the same, they would come back damaged. */
export function utf8Text(bytes: ArrayBuffer): string | undefined {
  try {
    return utf8.decode(bytes)
  } catch {
    return undefined
  }
}

/** The headers of `response` with its type, which Bun names on the body alone when nobody set one. */
export function typedHeaders(response: Response, body: Blob): [string, string][] {
  const type = response.headers.has('content-type') ? '' : body.type
  return [...response.headers, ...(type ? [['content-type', type] satisfies [string, string]] : [])]
}

/** An answer with a kept body. Without a type in `headers` it has none, where a text would get one. */
export function again(body: string, { status, headers }: { status: number; headers: Headers }) {
  if (headers.has('content-type')) return buffered(body, { status, headers })
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (body) controller.enqueue(new TextEncoder().encode(body))
      controller.close()
    },
  })
  const response = new Response(stream, { status, headers })
  bodies.set(response, body)
  return response
}
