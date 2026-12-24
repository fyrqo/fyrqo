import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isRecord } from '#config/guards'
import type { DeploymentEvent } from '#server'
import {
  type Change,
  type Control,
  type Journal,
  type RecordStep,
  remainingDrain,
  type Slot,
} from './engine.ts'

type Phase = DeploymentEvent['phase']

async function notify(dir: string, c: Change, slot: Slot, phase: Phase, timeout = c.timeout) {
  const unix = join(dir, slot + '.sock')
  if (
    (lstatSync(dir).mode & 0o077) !== 0 ||
    !lstatSync(unix).isSocket() ||
    Buffer.byteLength(unix) > 100
  )
    throw new Error('Peer notifications require private local sockets')
  const source = slot === c.from
  const event: DeploymentEvent = {
    version: 1,
    service: c.service,
    slot,
    peer: source ? c.to : c.from,
    role: source ? 'source' : 'candidate',
    id: c.id,
    generation: c.generation,
    revision: c.revision,
    previous: c.previous,
    state: c.state,
    phase,
  }
  const response = await fetch('http://localhost/deployment', {
    unix,
    method: 'POST',
    body: JSON.stringify(event),
    headers: { 'content-type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
    keepalive: false,
    decompress: false,
  })
  const size = Number(response.headers.get('content-length'))
  if (
    !response.ok ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 4096 ||
    response.headers.has('transfer-encoding')
  ) {
    await response.body?.cancel()
    throw new Error(`${slot} refused ${phase} or returned an invalid acknowledgement`)
  }
  const data: unknown = await response.json()
  if (
    !isRecord(data) ||
    data.ok !== true ||
    data.version !== 1 ||
    data.id !== c.id ||
    data.generation !== c.generation ||
    data.phase !== phase ||
    data.service !== c.service ||
    data.slot !== slot
  )
    throw new Error(`Unconfirmed ${slot} ${phase}`)
  return data
}

export function pendingCounts(pending: unknown) {
  if (!isRecord(pending)) throw new Error('Missing application drain report')
  const count = (n: unknown) => {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)
      throw new Error('Invalid application drain counts')
    return n
  }
  return {
    requests: count(pending.requests),
    jobs: count(pending.jobs),
    transfers: count(pending.transfers),
  }
}

async function drained(dir: string, c: Change, journal: Journal) {
  const deadline = performance.now() + c.drainTimeout
  let remaining = c.drainTimeout
  // Asked once also where there is no time to wait: it may have nothing left to do.
  do {
    const { pending } = await notify(dir, c, c.from, 'drain', remaining || c.timeout)
    journal.pending = pendingCounts(pending)
    if (Object.values(journal.pending).every((n) => n === 0)) return
    await delay(Math.min(100, remaining))
    remaining = Math.ceil(deadline - performance.now())
  } while (remaining > 0)
  throw new Error('Previous application still has pending work. Resume with deploy recover.')
}

/** Notify app-owned peers without relaying their contents or changing the operator's fencing authority. */
export function withPeers(
  dir: string,
  control: Control,
  journal: Journal,
  save: RecordStep,
): Control {
  if (!journal.change.peers) return control
  // An operator may already have stopped a fully drained source before its reply was lost.
  const retired = () => journal.pending && Object.values(journal.pending).every((n) => n === 0)
  return async (action, c) => {
    const send = (slot: Slot, phase: Phase) => notify(dir, c, slot, phase)
    switch (action) {
      case 'prepare':
      case 'sync':
        await send(c.from, action)
        return send(c.to, action)
      case 'freeze': {
        const report = await send(c.from, 'freeze')
        const fence = await control(action, c)
        if (
          c.state === 'transfer' &&
          fence.sequence !== undefined &&
          fence.sequence !== report.sequence
        )
          throw new Error('Operator and source disagree on the final checkpoint')
        return { ...fence, sequence: report.sequence }
      }
      case 'seal':
        return send(c.to, 'seal')
      case 'armed': {
        const report = await send(c.to, 'armed')
        if (report.ready !== true) throw new Error('Candidate did not confirm it can serve traffic')
        return report
      }
      case 'activate': {
        const active = await control(action, c)
        if (active.owner === c.to && active.generation === c.generation)
          await send(c.to, 'activate')
        return active
      }
      case 'retire':
        return retired() ? {} : send(c.from, 'retire')
      case 'drain': {
        const started = performance.now()
        if (!retired()) {
          await drained(dir, c, journal)
          save(journal)
        }
        return control(action, remainingDrain(c, started))
      }
      case 'abort': {
        const result = await control(action, c)
        if (journal.steps.some((s) => s.phase === 'prepare')) await send(c.from, 'abort')
        return result
      }
    }
    return control(action, c)
  }
}
