/** The app of `remembering.test.ts`: everything that remembers earlier requests, in `ctx.kv`. */
import type { DataOptions } from '#data'
import type { EndpointModule, RouteDef } from '#router'
import { createHandler, verifyWebhook } from '../../src/server/index.ts'

export const WEBHOOK_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'

const endpoint = (id: string, module: EndpointModule): RouteDef => ({
  id,
  pattern: id,
  layouts: [],
  endpoint: module,
})

export const app = (data: DataOptions) =>
  createHandler({
    manifest: { islands: {}, loader: '' },
    options: {
      data,
      session: { store: 'kv' },
      rateLimit: { '/limited': { limit: 5, window: 3600 } },
    },
    routes: [
      endpoint('/orders', {
        idempotent: {},
        POST: () => new Response(`order ${crypto.randomUUID()}`),
      }),
      endpoint('/limited', { GET: () => new Response('ok') }),
      endpoint('/me', {
        POST({ session }) {
          session.set('user', 'ann')
          return new Response()
        },
        GET: ({ session }) => new Response(String(session.get('user'))),
      }),
      endpoint('/hooks', {
        async POST(ctx) {
          await verifyWebhook(ctx.request, WEBHOOK_SECRET, { store: ctx.kv })
          return new Response('ok')
        },
      }),
    ],
  })
