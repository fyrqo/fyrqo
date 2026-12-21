import { expect, test } from 'bun:test'
import { defineDeploymentState } from '../../src/server/deployment.ts'

const frame = { generation: 4, base: 5, sequence: 6, version: 'v1', bytes: 2 }
const expected = { generation: 4, sequence: 5 }
async function* chunks(...list: number[]) {
  for (const n of list) yield Uint8Array.of(n)
}

test('a private transaction receives chunks in order, acknowledges complete data and aborts invalid streams', async () => {
  const events: string[] = []
  const state = defineDeploymentState({
    version: 'v1',
    maxBytes: 8,
    async begin() {
      return {
        async write(data) {
          events.push(String(data[0]))
        },
        async abort() {
          events.push('abort')
        },
        async seal() {
          events.push('sealed')
        },
      }
    },
  })
  expect(await state.restore(frame, chunks(1, 2), expected)).toEqual({ generation: 4, sequence: 6 })
  expect(events).toEqual(['1', '2', 'sealed'])
  await expect(state.restore(frame, chunks(3), expected)).rejects.toThrow('Truncated')
  await expect(state.restore(frame, chunks(4, 5, 6), expected)).rejects.toThrow('exceeds')
  expect(events.slice(3)).toEqual(['3', 'abort', '4', '5', 'abort'])
  for (const change of [
    { generation: 3 },
    { base: 4 },
    { sequence: 3 },
    { version: 'v2' },
    { bytes: 9 },
    { bytes: -1 },
  ]) {
    await expect(state.restore({ ...frame, ...change }, chunks(1, 2), expected)).rejects.toThrow(
      'Incompatible',
    )
  }
  expect(events).toHaveLength(8)
  const signal = AbortSignal.abort(new Error('cancelled'))
  await expect(state.restore(frame, chunks(1, 2), expected, signal)).rejects.toThrow('cancelled')
})

test('private app hooks reject unauthenticated, stale and misdirected events before handling them', async () => {
  const { defineDeploymentPeer } = await import('../../src/server/deployment.ts')
  const event = {
    service: 'api',
    slot: 'blue',
    role: 'source',
    peer: 'green',
    generation: 3,
    id: 'change',
    version: 1,
    state: 'shared',
    phase: 'freeze',
    revision: 'a'.repeat(40),
    previous: 'b'.repeat(40),
  }
  const calls: string[] = []
  const listener = defineDeploymentPeer({
    service: 'api',
    slot: 'blue',
    authorize: (req) => req.headers.has('x-verified'),
    async handle(e) {
      if (e.generation < 3) throw new Error('stale')
      calls.push(e.id)
      return { ready: true, private: 'never echo this' }
    },
  })
  const send = (overrides: Record<string, unknown>, verified = true) => {
    const body = JSON.stringify({ ...event, ...overrides })
    return listener(
      new Request('http://localhost/deployment', {
        method: 'POST',
        body,
        headers: {
          'content-length': String(body.length),
          ...(verified ? { 'x-verified': 'true' } : {}),
        },
      }),
    )
  }
  expect((await send({}, false)).status).toBe(403)
  for (const invalid of [
    { service: 'other' },
    { generation: 2 },
    { peer: 'blue' },
    { phase: 'activate' },
    { phase: 'sync' },
    { role: 'candidate' },
    { version: 2 },
  ]) {
    expect((await send(invalid)).status).toBe(409)
  }
  expect(calls).toEqual([])
  const success = await send({})
  expect(success.status).toBe(200)
  expect(await success.text()).not.toContain('never echo')
  expect(calls).toEqual(['change'])
})
