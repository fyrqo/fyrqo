/** A server for `aside.test.ts`: answers that take no time, one that calculates, and ones that wait. */
import process from 'node:process'
import type { EndpointModule, RouteDef } from '../../src/router/index.ts'
import { createHandler, json } from '../../src/server/index.ts'

/** So many milliseconds of processor time. */
function calculate(ms: number): number {
  const until = performance.now() + ms
  let sum = 0
  while (performance.now() < until) for (let i = 0; i < 1000; i++) sum += i % 7
  return sum
}

/** This process, or this thread of one. */
const me = `${process.pid}-${crypto.randomUUID()}`
const where = (): { me: string } => ({ me })
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const endpoint = (pattern: string, module: EndpointModule): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  endpoint: module,
})

export const app = createHandler({
  manifest: { islands: {}, loader: '' },
  routes: [
    endpoint('/quick', { GET: () => json(where()) }),
    endpoint('/long/[ms]', {
      GET: async (ctx) => {
        // As most routes: something is read first.
        await pause(1)
        calculate(Number(ctx.params.ms))
        return json({
          ...where(),
          url: ctx.url.href,
          address: ctx.platform.clientAddress,
          id: ctx.platform.requestId,
          headers: [...ctx.request.headers.keys()].sort(),
        })
      },
      POST: async (ctx) => {
        const body = await ctx.request.text()
        calculate(Number(ctx.params.ms))
        const answer = json({ ...where(), size: body.length })
        answer.headers.append('set-cookie', 'a=1')
        answer.headers.append('set-cookie', 'b=2')
        return answer
      },
    }),
    endpoint('/waits', { GET: () => pause(300).then(() => json(where())) }),
    endpoint('/leaves', {
      GET: async (ctx) => {
        calculate(60)
        if (ctx.url.search !== '?wait') return json(where())
        await new Promise<void>((resolve) =>
          ctx.request.signal.addEventListener('abort', () => resolve()),
        )
        console.log(`left ${me}`)
        return json(where())
      },
    }),
    endpoint('/ends', {
      POST: (ctx) => {
        calculate(60)
        if (ctx.url.search === '?now') process.kill(process.pid, 'SIGKILL')
        return json(where())
      },
      GET: (ctx) => {
        calculate(60)
        if (ctx.url.search === '?now') process.kill(process.pid, 'SIGKILL')
        return json(where())
      },
    }),
  ],
})
