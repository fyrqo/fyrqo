import { expect, test } from 'bun:test'
import { peer } from '../../src/realtime/rtc.ts'

function harness() {
  const log: string[] = []
  type Signal = Parameters<Parameters<Parameters<typeof peer>[0]['on']>[1]>[0]
  const listeners = new Set<(message: Signal) => void>()
  const conn = {
    emit() {
      log.push('send')
    },
    on(_event: string, fn: (message: Signal) => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  const connection = {
    signalingState: 'stable' as const,
    onicecandidate: null,
    onnegotiationneeded: null,
    async addIceCandidate() {
      log.push('ice')
    },
    async createAnswer() {
      log.push('answer')
      return { type: 'answer' as const, sdp: 'answer' }
    },
    async createOffer() {
      return { type: 'offer' as const, sdp: 'offer' }
    },
    async setLocalDescription() {
      log.push('local')
    },
    async setRemoteDescription() {
      log.push('remote')
    },
    close() {
      log.push('closed')
    },
  }
  const notify = (data: Signal['data'], from = 'other') => {
    for (const fn of listeners) fn({ from, data })
  }
  return { conn, connection, log, listeners, notify }
}

test('a host peer serializes SDP and ICE, answers a remote offer and unsubscribes on abort', async () => {
  const { conn, connection, log, notify, listeners } = harness()
  const abort = new AbortController()
  expect(peer(conn, { to: 'other', initiator: false, signal: abort.signal, connection })).toBe(
    connection,
  )
  notify({ sdp: { type: 'offer' } }, 'elsewhere')
  notify({ candidate: { candidate: 'early' } })
  notify({ sdp: { type: 'offer' } })
  notify({ candidate: { candidate: 'later' } })
  await Bun.sleep(0)
  expect(log).toEqual(['remote', 'ice', 'answer', 'local', 'send', 'ice'])
  abort.abort()
  expect(log.at(-1)).toBe('closed')
  expect(listeners.size).toBe(0)
})

test('an offer that does not count takes only its own candidates with it', async () => {
  const { conn, connection, log, notify } = harness()
  const errors: unknown[] = []
  const state: { signalingState: RTCSignalingState } = { signalingState: 'have-local-offer' }
  const engine = Object.assign(state, {
    ...connection,
    signalingState: state.signalingState,
    async addIceCandidate({ candidate = '' }: RTCIceCandidateInit) {
      if (candidate.startsWith('unknown')) throw new Error('Unknown ufrag')
      log.push(candidate)
    },
  })
  const onError = (error: unknown) => errors.push(error)
  peer(conn, { to: 'other', initiator: true, connection: engine, onError })
  // Both offer at the start, and this side's counts.
  notify({ sdp: { type: 'offer' } })
  notify({ candidate: { candidate: 'unknown, of the first offer' } })
  notify({ sdp: { type: 'answer' } })
  notify({ candidate: { candidate: 'home address' } })
  // Both offer again. The other side still finds addresses for the connection they have.
  notify({ sdp: { type: 'offer' } })
  notify({ candidate: { candidate: 'relay address' } })
  notify({ candidate: { candidate: 'unknown, of the second offer' } })
  await Bun.sleep(0)
  expect(log).toEqual(['remote', 'home address', 'relay address'])
  expect(errors).toEqual([])
})

test('early ICE is bounded and an overflow closes only its peer', async () => {
  const { conn, connection, log, notify, listeners } = harness()
  let failure: unknown
  peer(conn, {
    to: 'other',
    initiator: false,
    connection,
    maxQueuedBytes: 50,
    onError: (error) => {
      failure = error
    },
  })
  notify({ candidate: { candidate: 'early' } })
  await Bun.sleep(0)
  notify({ candidate: { candidate: 'later' } })
  expect(log).toEqual(['closed'])
  expect(listeners.size).toBe(0)
  expect(failure).toBeInstanceOf(RangeError)
})
