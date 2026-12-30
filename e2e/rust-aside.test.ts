/** Long calculations that stay JavaScript beside a Rust server (RFC 0052): they hold up nobody, and answer the same. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Both, bothServers, hasDuoryn, hasRust } from './fixtures/duoryn-both.ts'

/** A whole route stays JavaScript with `eval`. The time is the processor's: a full machine makes no calculation short. */
const LONG = `const since = process.threadCpuUsage()
  const used = (): number => {
    const { user, system } = process.threadCpuUsage(since)
    return (user + system) / 1000
  }
  while (used() < Number(eval('60'))) {}`

const FILES = {
  'src/routes/api/quick/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = () => json({ me: Number(eval('process.pid')) })
`,
  'src/routes/api/long/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => {
  ${LONG}
  ctx.setHeader('x-made', 'here')
  return json({ me: process.pid, url: ctx.url.href, ip: ctx.ip, host: ctx.request.headers.get('host') })
}
export const POST: EndpointHandler = async (ctx) => {
  ${LONG}
  return json({ me: process.pid, text: await ctx.request.text() })
}
`,
  'src/routes/api/parts/+server.ts': `import type { EndpointHandler } from 'fyrqo/server'
export const GET: EndpointHandler = () => {
  ${LONG}
  const me = \`{"me":\${process.pid}}\\n\`
  return new Response(
    new ReadableStream({
      async start(to) {
        for (let i = 0; i < 3; i++) {
          to.enqueue(new TextEncoder().encode(me))
          await Bun.sleep(5)
        }
        to.close()
      },
    }),
    { headers: { 'content-type': 'text/plain' } },
  )
}
`,
  // The route is Rust, and this one function is not.
  'src/lib/hash.ts': `declare const Bun: { password: { hashSync(text: string, how: { algorithm: 'bcrypt'; cost: number }): string } }
export function made(text: string): string {
  const hash = Bun.password.hashSync(text, { algorithm: 'bcrypt', cost: 10 })
  return \`\${hash.length} \${process.pid}\`
}
`,
  'src/routes/api/piece/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
import { made } from '../../../lib/hash'
export const GET: EndpointHandler = () => {
  const [length = '', me = ''] = made('x').split(' ')
  return json({ length, me: Number(me) })
}
`,
}

const runs = hasDuoryn && hasRust
const app = bothServers('rust-aside', FILES, 'rust')
let both: Both
beforeAll(async () => {
  if (runs) both = await app.serve('rust-aside', '', { FYRQO_WORKERS: '2' })
}, 600_000)
afterAll(app.end)

const POSTED = {
  method: 'POST',
  body: 'some text',
  headers: { 'content-type': 'application/json' },
}
/** What an answer says, but for who made it, and who that was. */
async function asked(path: string, init: RequestInit = {}) {
  const answer = await fetch(both.alone + path, init)
  const text = await answer.text()
  return {
    status: answer.status,
    type: answer.headers.get('content-type'),
    made: answer.headers.get('x-made'),
    text: text.replace(/"me":\d+/g, '"me":…'),
    me: /"me":(\d+)/.exec(text)?.[1] ?? '',
  }
}

test.skipIf(!runs)(
  'JavaScript that calculates for long leaves the process that answers the others',
  async () => {
    const { me: first } = await asked('/api/quick')
    const all = [
      ['/api/long?a=1', {}],
      ['/api/long', POSTED],
      ['/api/parts', {}],
      ['/api/piece', {}],
    ] satisfies [string, RequestInit][]
    for (const [path, init] of all) {
      const { me, ...answer } = await asked(path, init)
      expect(answer.status).toBe(200)
      expect(me).toMatch(/^\d+$/)
      let stays = 0
      let after = { ...answer, me: '' }
      for (let i = 0, moved = 0; i < 100 && moved < 5; i++) {
        const round = await Promise.all([1, 2, 3, 4].map(() => asked(path, init)))
        stays = round.filter(({ me }) => me === first).length
        moved = stays === 0 ? moved + 1 : 0
        after = round[0] ?? after
      }
      expect({ path, stays }).toEqual({ path, stays: 0 })
      expect({ ...after, me: '' }).toEqual({ ...answer, me: '' })
    }
    // Quick ones do not wait for them. One may be measured first.
    await asked('/api/quick')
    const long = Array.from({ length: 12 }, () => asked('/api/long'))
    const since = performance.now()
    let elsewhere = 0
    for (let i = 0; i < 20; i++) if ((await asked('/api/quick')).me !== first) elsewhere++
    const took = performance.now() - since
    await Promise.all(long)
    expect(elsewhere).toBeLessThan(2)
    expect(took).toBeLessThan(500)
  },
  120_000,
)
