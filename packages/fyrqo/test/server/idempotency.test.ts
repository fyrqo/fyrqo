import { describe, expect, test } from 'bun:test'
import { createHandler } from '../../src/server/handler.ts'
import { idempotencyKey } from '../../src/server/idempotency.ts'

describe('idempotency keys', () => {
  test('keys: a structured-field string or bare, printable, at most 255', () => {
    expect(idempotencyKey('"8e03978e-40d5"')).toBe('8e03978e-40d5')
    expect(idempotencyKey('abc')).toBe('abc')
    expect(idempotencyKey('""')).toBeNull()
    expect(idempotencyKey('a b')).toBeNull()
    expect(idempotencyKey('x'.repeat(256))).toBeNull()
  })

  test('a repeat gets the first answer; another body a 422; no key or GET runs every time', async () => {
    let runs = 0
    let release: () => void = () => {}
    let slow = false
    const handle = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '/api/pay',
          pattern: '/api/pay',
          layouts: [],
          endpoint: {
            idempotent: { ttl: 60 },
            POST: async (ctx) => {
              runs++
              if (slow) await new Promise<void>((r) => (release = r))
              const body = await ctx.request.json()
              if (body.fail) return new Response('down', { status: 503 })
              const res = Response.json({ paid: body.amount, run: runs }, { status: 201 })
              res.headers.append('set-cookie', 'a=1')
              return res
            },
            GET: () => Response.json({ runs }),
          },
        },
      ],
    })
    const pay = (body: unknown, key?: string) =>
      handle(
        new Request('http://localhost/api/pay', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(key ? { 'idempotency-key': key } : {}),
          },
          body: JSON.stringify(body),
        }),
      )
    const first = await pay({ amount: 5 }, '"k1"')
    expect(first.status).toBe(201)
    expect(await first.json()).toEqual({ paid: 5, run: 1 })
    expect(first.headers.get('set-cookie')).toBe('a=1')
    const again = await pay({ amount: 5 }, '"k1"')
    expect(again.status).toBe(201)
    expect(await again.json()).toEqual({ paid: 5, run: 1 })
    expect(again.headers.get('content-type')).toContain('application/json')
    expect(again.headers.get('set-cookie')).toBeNull()
    expect((await pay({ amount: 6 }, '"k1"')).status).toBe(422)
    expect((await pay({ amount: 5 }, 'bad key')).status).toBe(400)
    await pay({ amount: 5 })
    expect(runs).toBe(2)
    // A server error is not kept: the same key may try again.
    expect((await pay({ fail: true }, '"k2"')).status).toBe(503)
    expect((await pay({ fail: true }, '"k2"')).status).toBe(503)
    expect(runs).toBe(4)
    // While the first still runs: 409.
    slow = true
    const pending = pay({ amount: 1 }, '"k3"')
    await Bun.sleep(5)
    expect((await pay({ amount: 1 }, '"k3"')).status).toBe(409)
    release()
    expect((await pending).status).toBe(201)
  })
})
