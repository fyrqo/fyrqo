import type { Codec, Drivers, Ready, RequestContext } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { scratch } from './scratch.ts'
import { cartStore } from './stores/cart.ts'

export const drivers = { kvs: { scratch } } satisfies Drivers

/**
 * Runs first at every route: `locals` it returns are the request's, for its guards too (`routes/orgs/[orgId]` reads
 * `member`). The cart is the request's own (`scope: 'request'`): its loader and its islands see the note.
 */
async function tagApp(ctx: RequestContext) {
  const cart = useStore(cartStore)
  cart.note.value = 'tagged by a hook'
  return { locals: { app: 'rust-app', member: ctx.request.headers.get('x-member') } }
}

/** Runs on every response, pages and error pages included, after the route's and the layouts' own `after`. */
async function stampApp({ response }: { ctx: RequestContext; response: Response }) {
  response.headers.set('x-hooks', 'rust-app')
}

/** Asked by the readiness check (`/_fyrqo/ready`): while it throws, a load balancer sends no traffic here. */
export const ready: Ready = async ({ kvs }) => {
  if (await kvs.scratch.get('away')) throw new Error('told to be away')
}

export const before = [tagApp]
export const after = [stampApp]

/**
 * One JSON value per line (RFC 0031 §6): `route()` reads such bodies, and endpoints that return data write it when
 * `Accept` asks. Its Rust half is `server/src/codecs.rs` (`#[fyrqo::codec]`), with the same bytes and messages.
 */
const ndjson = {
  type: 'application/x-ndjson',
  decode(body: Uint8Array) {
    const lines = new TextDecoder()
      .decode(body)
      .split('\n')
      .filter((l) => l.trim() !== '')
    return lines.map((line, i) => {
      try {
        return JSON.parse(line)
      } catch {
        throw new Error(`line ${i + 1} is not JSON`)
      }
    })
  },
  encode(data: unknown) {
    return (Array.isArray(data) ? data : [data]).map((v) => `${JSON.stringify(v)}\n`).join('')
  },
} satisfies Codec

export const codecs = [ndjson]
