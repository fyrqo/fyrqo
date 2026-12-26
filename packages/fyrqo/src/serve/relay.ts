/**
 * What the workers of one machine tell each other (RFC 0026): a page was revalidated, an `app` store has changed, what
 * each has counted. A worker tells the main process, which passes it to all the others and answers once each has taken
 * it in. The same messages go between the processes of `node:cluster` and between Deno's threads: a host gives each
 * end its `send`.
 */
import { WORKER_TELL_TIMEOUT } from '#config/defaults-hosts'
import { isRecord } from '#config/guards'
import type { ShareSum } from './capacity.ts'
import { type Counts, readCounts, Tally } from './counts.ts'
import type { WorkerLine } from './types.ts'

type Message =
  /** A worker listens to the others from now on. */
  | { fyrqo: 'join' }
  /** To every other worker, or to the one that joined first (`one`). `n` numbers the calls of who sends it. */
  | { fyrqo: 'call'; n: number; topic: string; text: string; one: boolean }
  | { fyrqo: 'reply'; n: number; text: string }
  /** What a worker has counted, before it ends. */
  | { fyrqo: 'counted'; text: string }
  /** The share of its cores a worker has used lately; back comes the sum of what all have said (`server.reserve`). */
  | { fyrqo: 'share'; share: number }

/** The topic of the servers themselves, beside those of their app: the main process answers it with the sum. */
const COUNTS = 'counts'

function isMessage(m: unknown): m is Message {
  if (!isRecord(m)) return false
  if (m.fyrqo === 'join') return true
  if (m.fyrqo === 'share') return typeof m.share === 'number'
  if (typeof m.text !== 'string') return false
  if (m.fyrqo === 'counted') return true
  if (typeof m.n !== 'number') return false
  return m.fyrqo === 'reply' || (m.fyrqo === 'call' && typeof m.topic === 'string')
}

/** A call that waits for the workers in `left`. */
interface Open<P> {
  left: Set<P>
  /** Takes in what one of them answered. */
  took(peer: P, text: string): void
  end(): void
}

/** The main process's end: passes calls on between workers `P`, and their answers back. */
export function workerRelay<P>(send: (to: P, message: Message) => void): {
  /** What `from` sent. Anything else than a call or an answer is left alone. */
  receive(from: P, message: unknown): void
  /** A worker has ended: nobody waits for it. */
  gone(peer: P): void
} {
  // In the order they joined.
  const peers = new Set<P>()
  const open = new Map<number, Open<P>>()
  const tally = new Tally<P>()
  const shares = new Map<P, number>()
  let count = 0
  // What one that has ended still says was added up already.
  const counted = (peer: P, text: string): void => {
    if (peers.has(peer)) tally.took(peer, text)
  }
  const answered = (call: Open<P>, peer: P): void => {
    if (call.left.delete(peer) && call.left.size === 0) call.end()
  }
  return {
    receive(from, message) {
      if (!isMessage(message)) return
      if (message.fyrqo === 'join') return void peers.add(from)
      if (message.fyrqo === 'share') {
        shares.set(from, message.share)
        let share = 0
        for (const one of shares.values()) share += one
        return send(from, { fyrqo: 'share', share })
      }
      if (message.fyrqo === 'reply') {
        const call = open.get(message.n)
        if (!call) return
        call.took(from, message.text)
        return answered(call, from)
      }
      const counts = message.fyrqo === 'counted' || message.topic === COUNTS
      if (counts) counted(from, message.text)
      if (message.fyrqo === 'counted') return
      const others = [...peers].filter((p) => p !== from)
      const to = message.one ? others.slice(0, 1) : others
      const n = ++count
      let last = ''
      const call: Open<P> = {
        left: new Set(to),
        took(peer, text) {
          if (counts) counted(peer, text)
          else if (text) last = text
        },
        end() {
          clearTimeout(late)
          open.delete(n)
          send(from, { fyrqo: 'reply', n: message.n, text: counts ? tally.sum() : last })
        },
      }
      // One that hangs keeps no call open for good.
      const late = setTimeout(() => call.end(), WORKER_TELL_TIMEOUT)
      open.set(n, call)
      if (to.length === 0) return call.end()
      for (const p of to) send(p, { ...message, n, text: counts ? '' : message.text })
    },
    gone(peer) {
      peers.delete(peer)
      shares.delete(peer)
      tally.gone(peer)
      for (const call of [...open.values()]) answered(call, peer)
    },
  }
}

/** What a server asks the other workers itself, beside its app's `WorkerLine`. */
export interface ServerLine {
  /** Joins the others: `counts` gives what this worker has counted, whenever one of them asks for all. */
  counting(counts: () => Counts | Promise<Counts>): void
  /** What all of them have counted, `own` by this one; `undefined` when the main process does not answer. */
  counted(own: Counts): Promise<Counts | undefined>
  /** The last counts of this one, which ends now. */
  ended(own: Counts): void
  /** Says what share of its cores this one uses; gives the sum of all, `undefined` without an answer until the next. */
  used: ShareSum
}

/** A worker's end: the app's line to the other workers, and where what comes for it goes in (`receive`). */
export function workerLine(
  send: (message: Message) => void,
): WorkerLine & ServerLine & { receive(message: unknown): void } {
  const waiting = new Map<number, (text: string) => void>()
  let handler: ((topic: string, text: string) => unknown) | undefined
  let counts: (() => Counts | Promise<Counts>) | undefined
  let summed: ((all?: number) => void) | undefined
  let count = 0
  const call = (
    topic: string,
    text: string,
    one: boolean,
    wait = WORKER_TELL_TIMEOUT,
  ): Promise<string> =>
    new Promise((resolve) => {
      const n = ++count
      const end = (answer: string): void => {
        clearTimeout(late)
        waiting.delete(n)
        resolve(answer)
      }
      // A main process that is busy, or gone, holds nobody up.
      const late = setTimeout(end, wait, '')
      waiting.set(n, end)
      send({ fyrqo: 'call', n, topic, text, one })
    })
  const taken = async (topic: string, text: string): Promise<string> => {
    try {
      if (topic === COUNTS) return JSON.stringify((await counts?.()) ?? {})
      const answer = await handler?.(topic, text)
      return typeof answer === 'string' ? answer : ''
    } catch (e) {
      console.error('[fyrqo] what another worker told failed here:', e)
      return ''
    }
  }
  return {
    tell: async (topic, text) => void (await call(topic, text, false)),
    ask: (topic) => call(topic, '', true),
    hear(hears) {
      handler = hears
      send({ fyrqo: 'join' })
    },
    counting(own) {
      counts = own
      send({ fyrqo: 'join' })
    },
    async counted(own) {
      // Longer than the main process waits for one that hangs, whose last counts it takes then.
      const all = await call(COUNTS, JSON.stringify(own), false, WORKER_TELL_TIMEOUT * 2)
      return all ? readCounts(all) : undefined
    },
    used(share) {
      summed?.()
      return new Promise((resolve) => {
        summed = resolve
        send({ fyrqo: 'share', share })
      })
    },
    ended: (own) => send({ fyrqo: 'counted', text: JSON.stringify(own) }),
    receive(message) {
      if (!isMessage(message)) return
      if (message.fyrqo === 'share') return summed?.(message.share)
      if (message.fyrqo === 'join' || message.fyrqo === 'counted') return
      const { n } = message
      if (message.fyrqo === 'reply') {
        const end = waiting.get(n)
        if (typeof end === 'function') end(message.text)
        return
      }
      void taken(message.topic, message.text).then((text) => send({ fyrqo: 'reply', n, text }))
    },
  }
}
