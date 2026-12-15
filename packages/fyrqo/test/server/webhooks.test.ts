import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WEBHOOK_REPLAY_MAX_ENTRIES } from '../../src/config/defaults.ts'
import { memoryKv } from '../../src/data/index.ts'
import { HttpError } from '../../src/server/handler.ts'
import { sign, verifyWebhook } from '../../src/server/index.ts'
import { checkWebhook, rememberWebhook } from '../../src/server/webhooks.ts'

interface SignCase {
  name: string
  id: string
  timestamp: number
  secret: string
  payload: string
  signature: string
}

interface VerifyCase {
  name: string
  secrets: string[]
  headers: { id: string | null; timestamp: string | null; signature: string | null }
  body: string
  now: number
  tolerance?: number
  expect: { ok: true; id: string; timestamp: number } | { status: number; message: string }
}

// The vectors the Rust runtime tests too (crates/fyrqo/tests/webhooks.rs). The first sign case is the Standard
// Webhooks reference libraries' own (libraries/go/webhook_test.go, TestWebhookSign).
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/webhooks.json'),
    'utf8',
  ),
) as { sign: SignCase[]; verify: VerifyCase[]; badSecrets: string[] }

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'

/** What a check throws, as the status and message of its `HttpError`. */
async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run()
    return { ok: true, ...(typeof value === 'object' && value !== null ? value : {}) }
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, message: e.message }
    throw e
  }
}

describe('sign', () => {
  for (const c of vectors.sign)
    test(c.name, async () => {
      const headers = await sign(c.payload, c.secret, { id: c.id, timestamp: c.timestamp })
      expect(headers).toEqual({
        'webhook-id': c.id,
        'webhook-timestamp': String(c.timestamp),
        'webhook-signature': c.signature,
      })
      // Bytes sign as their text does.
      const bytes = await sign(new TextEncoder().encode(c.payload), c.secret, c)
      expect(bytes['webhook-signature']).toBe(c.signature)
    })

  test('a new id and the current time by default', async () => {
    const before = Math.floor(Date.now() / 1000)
    const a = await sign('{}', SECRET)
    const b = await sign('{}', SECRET)
    expect(a['webhook-id']).toMatch(/^msg_[0-9a-f]{32}$/)
    expect(a['webhook-id']).not.toBe(b['webhook-id'])
    expect(Number(a['webhook-timestamp'])).toBeGreaterThanOrEqual(before)
  })

  test('a secret that is not whsec_ and base64 is refused', async () => {
    for (const secret of vectors.badSecrets)
      await expect(sign('{}', secret)).rejects.toThrow('webhook secret')
  })
})

describe('checkWebhook', () => {
  for (const c of vectors.verify)
    test(c.name, async () => {
      const body = new TextEncoder().encode(c.body)
      const got = await outcome(() =>
        checkWebhook(c.headers, body, c.secrets, c.tolerance ?? 300, c.now),
      )
      expect(got).toEqual(c.expect)
    })

  test('no secret, or a malformed one, is an error of the app, not a 4xx', async () => {
    const headers = vectors.verify[0]?.headers ?? { id: null, timestamp: null, signature: null }
    const body = new Uint8Array()
    await expect(checkWebhook(headers, body, [], 300, 0)).rejects.toThrow('no secret')
    for (const secret of vectors.badSecrets)
      await expect(checkWebhook(headers, body, [SECRET, secret], 300, 0)).rejects.toThrow(
        'webhook secret',
      )
  })
})

describe('verifyWebhook', () => {
  afterEach(() => setSystemTime())

  const post = async (body: string, options: { id?: string; timestamp?: number } = {}) =>
    new Request('https://example.com/hooks', {
      method: 'POST',
      body,
      headers: await sign(body, SECRET, options),
    })

  test('gives the delivery, its body and its payload, and leaves the request readable', async () => {
    const body = '{"type":"order.paid","data":{"id":7}}'
    const request = await post(body, { id: 'msg_a' })
    const event = await verifyWebhook<{ type: string }>(request, SECRET, { store: false })
    expect(event.id).toBe('msg_a')
    expect(event.body).toBe(body)
    expect(event.payload.type).toBe('order.paid')
    expect(await request.json()).toEqual({ type: 'order.paid', data: { id: 7 } })
  })

  test('a replayed delivery is a 409, in memory by default', async () => {
    const request = await post('{"n":1}', { id: `msg_${crypto.randomUUID()}` })
    await verifyWebhook(request.clone(), SECRET)
    expect(await outcome(() => verifyWebhook(request.clone(), SECRET))).toEqual({
      status: 409,
      message: 'Webhook already received',
    })
  })

  test("a sender's retry, signed again with a later timestamp, passes", async () => {
    const id = `msg_${crypto.randomUUID()}`
    const now = Math.floor(Date.now() / 1000)
    await verifyWebhook(await post('{}', { id, timestamp: now - 5 }), SECRET)
    const again = await verifyWebhook(await post('{}', { id, timestamp: now }), SECRET)
    expect(again.id).toBe(id)
  })

  test('replays are checked in the store given (ctx.kv), for as long as the window lasts', async () => {
    const kv = memoryKv()
    const request = await post('{}', { id: 'msg_kv' })
    await verifyWebhook(request.clone(), SECRET, { store: kv })
    expect(await outcome(() => verifyWebhook(request.clone(), SECRET, { store: kv }))).toEqual({
      status: 409,
      message: 'Webhook already received',
    })
    // Another store has not seen it; `store: false` checks no replays.
    await verifyWebhook(request.clone(), SECRET, { store: memoryKv() })
    await verifyWebhook(request.clone(), SECRET, { store: false })
  })

  test('the replay key lives until the timestamp leaves the window', async () => {
    const set: [string, unknown, unknown][] = []
    const kv = memoryKv()
    const store = {
      ...kv,
      set: (k: string, v: unknown, o?: { ttl?: number }) => {
        set.push([k, v, o])
        return kv.set(k, v, o)
      },
    }
    await rememberWebhook({ id: 'msg_t', timestamp: 1000 }, store, 300, 1100)
    expect(set).toEqual([['fyrqo:webhook:msg_t:1000', 1, { ttl: 201 }]])
  })

  test('the memory store is bounded: past its limit the oldest delivery is forgotten', async () => {
    const now = 2_000_000
    const first = { id: 'msg_bound_first', timestamp: now }
    await rememberWebhook(first, undefined, 300, now)
    for (let i = 0; i < WEBHOOK_REPLAY_MAX_ENTRIES; i++)
      await rememberWebhook({ id: `msg_bound_${i}`, timestamp: now }, undefined, 300, now)
    // Forgotten, so seen as new; the newest is still remembered.
    await rememberWebhook(first, undefined, 300, now)
    const last = { id: `msg_bound_${WEBHOOK_REPLAY_MAX_ENTRIES - 1}`, timestamp: now }
    expect(await outcome(() => rememberWebhook(last, undefined, 300, now))).toEqual({
      status: 409,
      message: 'Webhook already received',
    })
  })

  test('rotated secrets: any of them verifies', async () => {
    const event = await verifyWebhook(
      await post('{}'),
      ['whsec_YW4gb2xkIGtleSBvZiB0aGlydHktdHdvIGJ5dGVzISE=', SECRET],
      { store: false },
    )
    expect(event.payload).toEqual({})
  })

  test('the tolerance is measured from the clock', async () => {
    const request = await post('{}', { timestamp: 1_000_000 })
    setSystemTime(new Date((1_000_000 + 301) * 1000))
    expect(await outcome(() => verifyWebhook(request.clone(), SECRET))).toEqual({
      status: 401,
      message: 'Webhook timestamp outside the tolerance',
    })
    expect(
      (await verifyWebhook(request.clone(), SECRET, { tolerance: 400, store: false })).timestamp,
    ).toBe(1_000_000)
  })

  test('a signed body that is not JSON is a 400, and is not remembered', async () => {
    const kv = memoryKv()
    const request = await post('not json', { id: 'msg_text' })
    for (let i = 0; i < 2; i++)
      expect(await outcome(() => verifyWebhook(request.clone(), SECRET, { store: kv }))).toEqual({
        status: 400,
        message: 'Webhook payload is not JSON',
      })
  })

  test('a missing header is a 400', async () => {
    const request = new Request('https://example.com/hooks', { method: 'POST', body: '{}' })
    expect(await outcome(() => verifyWebhook(request, SECRET))).toEqual({
      status: 400,
      message: 'Missing webhook headers',
    })
  })

  test('a tampered body is a 401', async () => {
    const signed = await post('{"amount":1}')
    const request = new Request(signed.url, {
      method: 'POST',
      body: '{"amount":1000}',
      headers: signed.headers,
    })
    expect(await outcome(() => verifyWebhook(request, SECRET))).toEqual({
      status: 401,
      message: 'No matching webhook signature',
    })
  })
})
