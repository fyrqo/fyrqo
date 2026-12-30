/**
 * End-to-end: `ctx.audit()` in a server in Duoryn. Each request is asked of the same app on Bun alone too, and both write
 * the same events. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/hooks.ts': `import type { HookRequestContext } from 'fyrqo/server'
export const before = [(ctx: HookRequestContext) => {
  const name = ctx.request.headers.get('x-user')
  if (ctx.path === '/refused') ctx.audit('refused.early')
  return name ? { locals: { user: { id: name === 'ada' ? 'ada' : name, name } } } : undefined
}]
`,
  'src/routes/orders/[id]/+server.ts': `import { error, json, type RequestContext } from 'fyrqo/server'
const told = (ctx: RequestContext, event: string) => ctx.audit(event, { by: 'function' })
export function POST(ctx: RequestContext<'/orders/[id]'>) {
  const { id } = ctx.params
  ctx.audit('order.refunded', { order: id, n: Number(id), at: new Date(0), none: undefined, nil: null, list: [1, 'ü"\\n'] })
  if (id === '0') throw error(404, 'none')
  told(ctx, 'order.' + id)
  return json({ ok: true })
}
export function GET(ctx: RequestContext<'/orders/[id]'>) {
  ctx.audit('order.seen')
  // Only the JavaScript goes on where a letter is cut in two.
  return json(ctx.params.id.slice(0, 1))
}
`,
  'src/routes/refused/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const loader = (ctx: RequestContext) => { ctx.audit('page.shown', { path: ctx.path }) ; return {} }
export default () => <p>shown</p>
`,
}

const ASKED: readonly (readonly [string, string, string?])[] = [
  ['POST', '/orders/12', 'ada'],
  ['POST', '/orders/12'],
  ['POST', '/orders/0', '7'],
  ['POST', '/orders/x', 'ü'],
  ['GET', '/orders/a'],
  ['GET', '/orders/%F0%9F%98%80', 'ada'],
  ['GET', '/refused', 'ada'],
]

/** The events in `log`, without what is another one each time. */
const eventsIn = (log: string): unknown[] =>
  log.split('\n').flatMap((line) => {
    if (!line.startsWith('{"audit"')) return []
    const { audit } = JSON.parse(line)
    expect(audit.at).toMatch(/^20\d\d-\d\d-\d\dT[\d:.]+Z$/)
    expect(audit.requestId).toMatch(/^[\w-]{8,}$/)
    expect(Object.keys(audit)).toEqual(['event', 'at', 'requestId', 'ip', 'user', 'details'])
    return [JSON.stringify({ ...audit, at: 0, requestId: 0 })]
  })

describe.skipIf(!hasDuoryn)('ctx.audit(), in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Awaited<ReturnType<typeof app.serve>>
  beforeAll(async () => {
    app = bothServers('duoryn-audit', FILES)
    both = await app.serve('audit', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes', () => {
    expect(both.log).not.toContain('JavaScript answers')
  })
  for (const [method, path, user] of ASKED)
    test(`${method} ${path} ${user ?? ''}`, async () => {
      const seen = []
      for (const of of ['alone', 'duo'] as const) {
        const from = both.written()[of].out.length
        const headers = user ? { 'x-user': encodeURIComponent(user) } : {}
        const { status } = await fetch(both[of] + path, { method, headers }).then(
          async (answer) => {
            await answer.text()
            return answer
          },
        )
        await Bun.sleep(150)
        seen.push([status, ...eventsIn(both.written()[of].out.slice(from))])
      }
      expect(seen[1]).toEqual(seen[0])
      expect(seen[0]?.length).toBeGreaterThan(1)
    })
})
