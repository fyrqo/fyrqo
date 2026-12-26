import type { RequestContext } from 'fyrqo/server'

/**
 * A service with a router of its own, as packages for sign-in or payments have one: it is given a `Request` and gives a
 * `Response`. Rust has no classes, so what uses it stays JavaScript (docs/guide/rust-backend.md).
 */
class Desk {
  readonly #base: string
  constructor(base: string) {
    this.#base = base
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.slice(this.#base.length)
    switch (`${request.method.replace('HEAD', 'GET')} ${path}`) {
      case 'GET /asked':
        return Response.json({
          url: request.url,
          method: request.method,
          language: request.headers.get('accept-language'),
          names: [...request.headers.keys()].filter((name) => name.startsWith('x-')),
          tags: url.searchParams.getAll('tag'),
        })
      case 'GET /text':
        return new Response('Grüße 🎉\u2028\n', { headers: { 'x-desk': 'one, two' } })
      case 'GET /bytes':
        return new Response(new Uint8Array([0, 255]), { headers: { 'content-type': 'image/x' } })
      case 'GET /own':
        return new Own('ours')
      case 'GET /none':
        return new Response(null, { status: 204 })
      case 'GET /empty':
        return new Response('')
      case 'GET /large':
        return new Response('0123456789abcdef'.repeat(200_000))
      case 'GET /cookies': {
        const headers = new Headers({ location: '/desk?from=desk' })
        headers.append('set-cookie', 'a=1; Path=/')
        headers.append('set-cookie', 'b=2; Path=/; HttpOnly')
        return new Response(null, { status: 302, headers })
      }
      case 'GET /stream':
        return new Response(ticks(Number(url.searchParams.get('n') ?? 3)), {
          headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
        })
      case 'POST /text':
        return new Response([...(await request.text())].reverse().join(''), { status: 201 })
      case 'POST /json':
        return Response.json({ given: await request.json() })
      case 'POST /form': {
        const form = await request.formData()
        const fields = [...form].map(([name, value]) =>
          typeof value === 'string' ? [name, value] : [name, value.name, value.type, value.size],
        )
        return Response.json(fields)
      }
      // Each piece goes back when it has come.
      case 'POST /echo':
        return new Response(request.body)
      default:
        return new Response(`no ${path}`, { status: 404, headers: { 'x-desk': 'unknown' } })
    }
  }
}

/** A response of the service's own kind. */
class Own extends Response {}

function ticks(n: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let at = 0
  return new ReadableStream({
    async pull(controller) {
      if (at === n) return controller.close()
      if (at > 0) await new Promise((resolve) => setTimeout(resolve, 20))
      controller.enqueue(encoder.encode(`data: ${at++}\n\n`))
    },
  })
}

export const desk = new Desk('/api/desk')

/** The lines of a text, one after the other. */
export async function* linesOf(text: string) {
  for (const line of text.split('\n')) yield line.trim()
}

/** A file of 1.5 MB, or with `?ticks` a stream without an end. What becomes of the request is kept for `?seen`. */
export function fileOf(ctx: RequestContext): Response {
  if (!ctx.url.searchParams.has('ticks'))
    return new Response(new Blob(['0123456789abcdef'.repeat(100_000)], { type: 'image/x-desk' }))
  const { signal } = ctx.request
  ctx.defer(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    await ctx.kv.set('desk-files', { aborted: signal.aborted }, { ttl: 60 })
  })
  return new Response(ticks(Number.POSITIVE_INFINITY))
}
