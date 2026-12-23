/**
 * The app of `answers.test.ts`: one address for each kind of answer. Each body has a type: a runtime gives one of its
 * own to a body that has none.
 */

const text = 'text/plain; charset=utf-8'

const ANSWERS: Record<string, () => Response> = {
  '/text': () => new Response('hello', { headers: { 'content-type': text } }),
  '/long': () => new Response('hello '.repeat(20_000), { headers: { 'content-type': text } }),
  '/bytes': () =>
    new Response(new Uint8Array(200_000).fill(7), { headers: { 'content-type': 'image/png' } }),
  '/length': () =>
    new Response('12345', { headers: { 'content-type': text, 'content-length': '5' } }),
  '/pieces': () => {
    let left = 3
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(body) {
          await new Promise((resolve) => setTimeout(resolve, 5))
          if (left-- > 0) body.enqueue(new TextEncoder().encode(`${left} `))
          else body.close()
        },
      }),
      { headers: { 'content-type': text } },
    )
  },
  '/nothing': () => new Response(null),
  '/empty': () => new Response('', { headers: { 'content-type': text } }),
  '/cookies': () => {
    const headers = new Headers({ 'content-type': text })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2; Path=/')
    return new Response('two', { headers })
  },
  '/no-content': () => new Response(null, { status: 204 }),
  '/not-modified': () => new Response(null, { status: 304, headers: { etag: '"a"' } }),
  '/moved': () => new Response(null, { status: 302, headers: { location: '/text' } }),
  '/who': () =>
    new Response('who?', {
      status: 401,
      headers: { 'content-type': text, 'www-authenticate': 'Basic' },
    }),
  '/broken': () => new Response('broken', { status: 500, headers: { 'content-type': text } }),
}

const missing = (): Response =>
  new Response('missing', { status: 404, headers: { 'content-type': text } })

export const ADDRESSES: readonly string[] = [...Object.keys(ANSWERS), '/missing']

/** `?read` takes the request's body before the answer. */
export async function app(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url)
  const size = searchParams.has('read') ? (await request.arrayBuffer()).byteLength : 0
  const answer = ANSWERS[pathname]?.() ?? missing()
  answer.headers.set('x-read', String(size))
  if (request.method !== 'HEAD' || !answer.body) return answer
  // As Fyrqo's own handler: a runtime may not know that a `HEAD` has no body.
  void answer.body.cancel()
  return new Response(null, answer)
}
