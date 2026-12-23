/**
 * Outbound HTTP in the parity run (RFC 0025): a local upstream, and examples/basic's `/api/upstream` asked the same
 * things on both runtimes (status, headers, JSON, a timeout, a body over the limit, redirect chains, a refused
 * connection, two calls at once). Each answer, or the error each runtime throws, must be the same.
 */

/** The test server the example calls (`UPSTREAM_URL`). */
export function startUpstream(): { url: string; stop: () => void } {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url)
      const hop = /^\/hop\/(\d+)$/.exec(url.pathname)
      if (hop) {
        const n = Number(hop[1])
        return new Response(null, {
          status: 302,
          headers: { location: n > 0 ? `/hop/${n - 1}` : '/json' },
        })
      }
      switch (url.pathname) {
        case '/json':
          return Response.json({ items: [1, 2, 3], name: 'upstream' }, { headers: { 'x-a': '1' } })
        case '/text':
          return new Response('plain text', { headers: { 'content-type': 'text/plain' } })
        case '/echo':
          return Response.json({
            method: req.method,
            type: req.headers.get('content-type'),
            agent: req.headers.get('user-agent'),
            authorization: req.headers.get('authorization'),
            call: req.headers.get('x-call'),
            body: await req.text(),
          })
        case '/utf-8': {
          // The address as its UTF-8 bytes, not percent-encoded.
          const location = Buffer.from('/ü').toString('latin1')
          return new Response(null, { status: 302, headers: { location } })
        }
        case '/%C3%BC':
          return new Response('found')
        case '/slow':
          await Bun.sleep(1000)
          return new Response('late')
        case '/big':
          return new Response('x'.repeat(200_000))
        default:
          return new Response('no such path', { status: 404, statusText: 'Not Found' })
      }
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
}

const CASES = [
  '/api/upstream',
  '/api/upstream?path=/text',
  '/api/upstream?path=/nothing',
  '/api/upstream?path=/echo',
  '/api/upstream?path=/slow',
  '/api/upstream?path=/big',
  '/api/upstream?path=/hop/2',
  '/api/upstream?path=/hop/6',
  '/api/upstream?path=/utf-8',
  '/api/upstream?path=/both',
  '/api/upstream?refused=1',
]

/** Asks both runtimes; returns how many cases differ. */
export async function compareOutbound(
  handler: (r: Request, platform?: unknown) => Promise<Response>,
  origin: string,
  upstream: string,
): Promise<number> {
  let failed = 0
  for (const path of CASES) {
    const ts = await handler(new Request(`http://localhost${path}`), {
      env: { UPSTREAM_URL: upstream },
    })
    const rs = await fetch(`${origin}${path}`, { headers: { host: 'localhost' } })
    const [a, b] = [await ts.text(), await rs.text()]
    const problems: string[] = []
    if (ts.status !== rs.status) problems.push(`status ${ts.status} ≠ ${rs.status}`)
    if (a !== b) problems.push(`ts:   ${a.slice(0, 300)}`, `rust: ${b.slice(0, 300)}`)
    console.log(
      `${problems.length ? '✗' : '✓'} fetch: GET ${path}${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
    )
    if (problems.length) failed++
  }
  return failed
}
