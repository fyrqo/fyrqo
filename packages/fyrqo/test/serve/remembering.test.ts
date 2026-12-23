/** What a server remembers between requests, with several workers and the shared `data.kv` that the guide names. */
import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { sign } from '../../src/server/index.ts'
import { endProcesses, RUNTIMES, serveProcess } from './processes.ts'
import { WEBHOOK_SECRET } from './remembering-app.ts'

afterAll(endProcesses)

const app = (kv: object): string =>
  `(await import(${JSON.stringify(join(import.meta.dir, 'remembering-app.ts'))})).app(${JSON.stringify({ kv })})`

describe.each([...RUNTIMES])('three workers on %s with `data.kv` in a file', (runtime) => {
  test('a retry, a limit, a session and a copied webhook count once for all', async () => {
    const env = { SESSION_SECRET: 'a-secret-of-this-test-with-32-characters' }
    const kv = { driver: 'sqlite', path: 'state.db' }
    const server = await serveProcess(runtime, app(kv), { workers: 3 }, { env })
    expect((await server.pids(3)).size).toBe(3)
    /** The answers to one request sent `count` times, each on a connection of its own. */
    const send = async (count: number, path: string, init: RequestInit = {}) => {
      const answers: string[] = []
      for (let i = 0; i < count; i++) {
        const r = await fetch(server.url + path, {
          ...init,
          headers: { ...init.headers, connection: 'close' },
        })
        answers.push(`${r.status} ${r.ok ? await r.text() : ''}`.trim())
      }
      return answers
    }
    const orders = await send(12, '/orders', {
      method: 'POST',
      headers: { 'idempotency-key': '"order-7"' },
      body: 'a book',
    })
    const signIn = await fetch(`${server.url}/me`, { method: 'POST' })
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    const body = '{"type":"order.paid"}'
    const signed = await sign(body, WEBHOOK_SECRET)
    const got = {
      orders: new Set(orders).size,
      limited: (await send(12, '/limited')).filter((a) => a === '200 ok').length,
      sessions: [...new Set(await send(12, '/me', { headers: { cookie } }))],
      hooks: (await send(12, '/hooks', { method: 'POST', headers: signed, body })).filter(
        (a) => a === '200 ok',
      ).length,
    }
    expect(got).toEqual({ orders: 1, limited: 5, sessions: ['200 ann'], hooks: 1 })
  }, 30_000)
})
