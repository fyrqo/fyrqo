/** What a page does with the channel `room` over WebTransport: `e2e/webtransport.test.ts` calls these by name. */
import { s } from '../../../packages/fyrqo/src/openapi/index.ts'
import { channel, connect, webTransport } from '../../../packages/fyrqo/src/realtime/index.ts'

const room = channel({
  client: { say: s.string(), hang: s.null() },
  rpc: { say: { input: s.string(), output: s.string() } },
})

/** Where the listener is, and the hash of its certificate. */
export interface Host {
  port: number
  hash: number[]
}

/** An open connection, the number of sessions it has needed, and the end of the first. */
async function visit({ port, hash }: Host, maxQueuedBytes?: number) {
  const first = Promise.withResolvers<unknown>()
  let sessions = 0
  const chat = connect<typeof room>('room', {
    baseUrl: `https://127.0.0.1:${port}`,
    transport: webTransport({
      ...(maxQueuedBytes && { maxQueuedBytes }),
      create(url) {
        const value = new Uint8Array(hash)
        const session = new WebTransport(url, {
          serverCertificateHashes: [{ algorithm: 'sha-256', value }],
        })
        sessions++
        void session.closed.then(first.resolve, first.resolve)
        return session
      },
    }),
  })
  await new Promise<void>((resolve) => chat.onState((state) => state === 'open' && resolve()))
  return { chat, over: first.promise, sessions: () => sessions }
}

const LARGE = 'x'.repeat(40_000)

const actions = {
  /** An event, and the end in the same step. */
  async emit(host: Host) {
    const { chat, over } = await visit(host)
    chat.emit('say', 'the last words')
    chat.close()
    await over
    return chat.state
  },
  /** A call nobody waits for. */
  async call(host: Host) {
    const { chat, over } = await visit(host)
    const outcome = chat.rpc.say('the last call').catch((error: Error) => error.message)
    chat.close()
    await over
    return outcome
  },
  /** More calls than the stream's queue takes at once. */
  async burst(host: Host) {
    const { chat, over, sessions } = await visit(host)
    const texts = Array.from({ length: 40 }, (_, i) => `${i} ${LARGE}`)
    const answers = await Promise.all(texts.map((text) => chat.rpc.say(text)))
    await over
    chat.close()
    return `${answers.filter((answer, i) => answer === texts[i]).length} answers, ${sessions()} sessions`
  },
  /** The server takes no more: writes are pending when the client closes, and when it gives up. */
  async hang(host: Host) {
    const { chat, over } = await visit(host, 8_000_000)
    chat.emit('hang', null)
    for (let i = 0; i < 100; i++) chat.emit('say', `${i} ${LARGE}`)
    const closed = performance.now()
    chat.close()
    await over
    return Math.round((performance.now() - closed) / 1000)
  },
  /** Stays until the tab is closed. */
  async stay(host: Host) {
    const { chat } = await visit(host)
    return chat.rpc.say('here')
  },
}

export type Action = keyof typeof actions
Object.assign(globalThis, { actions })
