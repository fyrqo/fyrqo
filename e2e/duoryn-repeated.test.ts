/**
 * End-to-end: routes with `idempotent` in a server in Duoryn. The program answers requests without an `Idempotency-Key`, and
 * the JavaScript keeps the answers to the others. Each request is asked of the same app on Bun alone too. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/routes/pay/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const idempotent = { ttl: 60 }
export async function POST(ctx: RequestContext) {
  const text = await ctx.request.text()
  if (text === 'none') return json({ no: true }, { status: 422 })
  return json({ id: crypto.randomUUID(), text })
}
export const GET = () => json('open')
`,
  'src/routes/form/+page.tsx': `export const idempotent = {}
export const action = async (ctx: { request: Request }) => ({ id: crypto.randomUUID(), name: String((await ctx.request.formData()).get('name')) })
export default ({ form }: { form?: { id: string; name: string } }) => <p>sent {form?.id} {form?.name}</p>
`,
}

describe.skipIf(!hasDuoryn)('requests with an Idempotency-Key, to a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Awaited<ReturnType<typeof app.serve>>
  beforeAll(async () => {
    app = bothServers('duoryn-repeated', FILES)
    both = await app.serve('repeated', '')
  }, 600_000)
  afterAll(() => app?.end())

  const ID = /[0-9a-f]{8}-[0-9a-f-]{27}/
  /** Plain text could come from a form of another site, which only the JavaScript may look at. */
  const typed = { 'content-type': 'application/json' }
  /** The answers of both servers to the same request, sent `times` one after the other, and how many ids are in them. */
  const asked = async (path: string, init: RequestInit, times = 2) => {
    const seen = []
    for (const url of [both.alone, both.duo]) {
      const ids = new Set<string>()
      const answers = []
      for (let i = 0; i < times; i++) {
        const headers = { ...(init.headers as Record<string, string>), origin: url }
        const { body, ...rest } = await got(url, path, { ...init, headers })
        const id = ID.exec(String(body))?.[0]
        if (id) ids.add(id)
        answers.push({ ...rest, body: String(body).replace(ID, 'ID') })
      }
      seen.push({ answers, ids: ids.size })
    }
    expect(seen[1]).toEqual(seen[0] as never)
    return seen[0]
  }

  test('the program answers both routes', () => {
    expect(both.log).toContain('Duoryn answers')
    expect(both.log).not.toContain('JavaScript answers')
  })
  test('without a key each request runs', async () => {
    expect((await asked('/pay', { method: 'POST', body: 'a', headers: typed }))?.ids).toBe(2)
    expect(
      (await asked('/form', { method: 'POST', body: new URLSearchParams({ name: 'ada' }) }))?.ids,
    ).toBe(2)
    await asked('/pay', {})
    await both.withoutJavaScript(async () => {
      expect(
        (await fetch(`${both.duo}/pay`, { method: 'POST', body: 'a', headers: typed })).status,
      ).toBe(200)
    })
  })
  test('a repeat with the key gets the first answer', async () => {
    const key = { 'idempotency-key': '"one"' }
    const headers = { ...typed, ...key }
    expect((await asked('/pay', { method: 'POST', body: 'a', headers }, 3))?.ids).toBe(1)
    const body = new URLSearchParams({ name: 'ada' })
    expect((await asked('/form', { method: 'POST', body, headers: key }, 3))?.ids).toBe(1)
    // The same key for something else, and an answer that takes no key.
    expect((await asked('/pay', { method: 'POST', body: 'b', headers }))?.answers[0]?.status).toBe(
      422,
    )
    await asked('/pay', {
      method: 'POST',
      body: 'none',
      headers: { ...typed, 'idempotency-key': 'two' },
    })
  })
  test('a key that is none', async () => {
    for (const key of ['', ' ', 'a b', 'ü'.repeat(3), 'x'.repeat(256)]) {
      const headers = { ...typed, 'idempotency-key': key }
      await asked('/pay', { method: 'POST', body: 'a', headers }, 1)
      await asked('/pay', { headers }, 1)
    }
  })
})
