/**
 * What the workers of one machine tell each other (RFC 0026): a page was revalidated, an `app` store has changed. A
 * worker tells the main process, which passes it to all the others and answers once each has taken it in. The same
 * messages go between the processes of `node:cluster` and between Deno's threads: a host gives each end its `send`.
 */
import { WORKER_TELL_TIMEOUT } from '#config/defaults-hosts'
import { isRecord } from '#config/guards'
import type { WorkerLine } from './types.ts'

type Message =
  /** A worker listens to the others from now on. */
  | { fyrqo: 'join' }
  /** To every other worker, or to the one that joined first (`one`). `n` numbers the calls of who sends it. */
  | { fyrqo: 'call'; n: number; topic: string; text: string; one: boolean }
  | { fyrqo: 'reply'; n: number; text: string }

function isMessage(m: unknown): m is Message {
  if (!isRecord(m)) return false
  if (m.fyrqo === 'join') return true
  if (typeof m.n !== 'number' || typeof m.text !== 'string') return false
  return m.fyrqo === 'reply' || (m.fyrqo === 'call' && typeof m.topic === 'string')
}

/** A call that waits for the workers in `left`. */
interface Open<P> {
  left: Set<P>
  text: string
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
  let count = 0
  const answered = (call: Open<P>, peer: P): void => {
    if (call.left.delete(peer) && call.left.size === 0) call.end()
  }
  return {
    receive(from, message) {
      if (!isMessage(message)) return
      if (message.fyrqo === 'join') return void peers.add(from)
      if (message.fyrqo === 'reply') {
        const call = open.get(message.n)
        if (!call) return
        if (message.text) call.text = message.text
        return answered(call, from)
      }
      const others = [...peers].filter((p) => p !== from)
      const to = message.one ? others.slice(0, 1) : others
      const n = ++count
      const call: Open<P> = {
        left: new Set(to),
        text: '',
        end() {
          clearTimeout(late)
          open.delete(n)
          send(from, { fyrqo: 'reply', n: message.n, text: call.text })
        },
      }
      // One that hangs keeps no call open for good.
      const late = setTimeout(() => call.end(), WORKER_TELL_TIMEOUT)
      open.set(n, call)
      if (to.length === 0) return call.end()
      for (const p of to) send(p, { ...message, n })
    },
    gone(peer) {
      peers.delete(peer)
      for (const call of [...open.values()]) answered(call, peer)
    },
  }
}

/** A worker's end: the app's line to the other workers, and where what comes for it goes in (`receive`). */
export function workerLine(
  send: (message: Message) => void,
): WorkerLine & { receive(message: unknown): void } {
  const waiting = new Map<number, (text: string) => void>()
  let handler: ((topic: string, text: string) => unknown) | undefined
  let count = 0
  const call = (topic: string, text: string, one: boolean): Promise<string> =>
    new Promise((resolve) => {
      const n = ++count
      const end = (answer: string): void => {
        clearTimeout(late)
        waiting.delete(n)
        resolve(answer)
      }
      // A main process that is busy, or gone, holds nobody up.
      const late = setTimeout(end, WORKER_TELL_TIMEOUT, '')
      waiting.set(n, end)
      send({ fyrqo: 'call', n, topic, text, one })
    })
  const taken = async (topic: string, text: string): Promise<string> => {
    try {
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
    receive(message) {
      if (!isMessage(message) || message.fyrqo === 'join') return
      const { n } = message
      if (message.fyrqo === 'reply') return waiting.get(n)?.(message.text)
      void taken(message.topic, message.text).then((text) => send({ fyrqo: 'reply', n, text }))
    },
  }
}
