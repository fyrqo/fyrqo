import { json, type RequestContext } from 'fyrqo/server'

/** The variable this route reads (`fyrqo sync` types `ctx.platform.env` on Cloudflare only). */
interface Upstream {
  env: { UPSTREAM_URL?: string }
}

/**
 * Outbound HTTP (RFC 0025): a call to `UPSTREAM_URL` (scripts/rust-parity.ts's test server), or several at once,
 * with what each runtime answers or throws. `?path=` picks the upstream's path, `?refused=1` a port nothing listens on.
 */
export async function GET(ctx: RequestContext) {
  const base = ctx.url.searchParams.get('refused')
    ? 'http://127.0.0.1:1'
    : ((ctx.platform as unknown as Upstream).env.UPSTREAM_URL ?? 'http://127.0.0.1:1')
  const path = ctx.url.searchParams.get('path') ?? '/json'
  try {
    // Eight at once (scripts/bench.ts --outbound): they share the pool's connections.
    if (path === '/eight') {
      const u = `${base}/json`
      const all = await Promise.all([
        fetch(u),
        fetch(u),
        fetch(u),
        fetch(u),
        fetch(u),
        fetch(u),
        fetch(u),
        fetch(u),
      ])
      return json({ statuses: all.map((r) => r.status) })
    }
    if (path === '/both') {
      const [a, b] = await Promise.all([fetch(`${base}/json`), fetch(`${base}/text`)])
      return json({ a: await a.json(), b: await b.text(), statuses: [a.status, b.status] })
    }
    if (path === '/echo') {
      const res = await fetch(`${base}/echo`, {
        method: 'POST',
        headers: { authorization: 'Bearer parity', 'x-call': 'basic' },
        body: JSON.stringify({ n: 1 }),
      })
      return json({ status: res.status, body: await res.json() })
    }
    const res = await fetch(`${base}${path}`, {
      headers: { 'x-call': 'basic' },
      signal: AbortSignal.timeout(path === '/slow' ? 200 : 5000),
    })
    const type = res.headers.get('content-type')
    const body = type?.startsWith('application/json') ? await res.json() : await res.text()
    return json({ ok: res.ok, status: res.status, statusText: res.statusText, type, body })
  } catch (e) {
    const err = e as Error
    return json({ name: err.name, message: err.message }, { status: 502 })
  }
}
