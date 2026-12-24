/**
 * What `scripts/rust-parity.ts` asks the channel of examples/basic (`src/channels/chat.ts`), on both runtimes.
 */

type Send = (path: string, init?: RequestInit) => Promise<Response>

const SSE = { headers: { accept: 'text/event-stream' } }

/** A visitor over SSE: every frame they get, and whether the stream has ended. */
async function visit(send: Send, path: string) {
  // One past the limit gets in when another has ended, which its host may notice later.
  let res = await send(path, SSE)
  for (let t = 0; t < 100 && res.status === 429; t++) {
    await Bun.sleep(50)
    res = await send(path, SSE)
  }
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const dec = new TextDecoder()
  let buf = ''
  const frames: Record<string, unknown>[] = []
  const end = { ended: false }
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
      if (done) {
        end.ended = true
        return
      }
      buf += dec.decode(value)
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const chunk = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (chunk.startsWith('data: ')) frames.push(JSON.parse(chunk.slice(6)))
      }
    }
  })()
  const until = async (n: number) => {
    for (let t = 0; t < 200 && frames.length < n; t++) await Bun.sleep(10)
  }
  await until(1)
  const { id, token } = frames[0] as { id: string; token: string }
  return { id, token, frames, end, until, close: () => reader.cancel() }
}

const message = (send: Send, name: string, who: { id: string; token: string }, frame: unknown) =>
  send(`/_fyrqo/ch/${name}?sid=${who.id}`, {
    method: 'POST',
    headers: { 'x-fyrqo-channel-token': who.token },
    body: typeof frame === 'string' ? frame : JSON.stringify(frame),
  })

/** The channel `quota`, whose limits one visitor goes past: with a call, an event and a connection. */
export async function quotaScript(send: Send): Promise<unknown[]> {
  const open = () => visit(send, '/_fyrqo/ch/quota')
  const [a, b] = [await open(), await open()]
  const full = await send('/_fyrqo/ch/quota', SSE)
  const refused = [full.status, full.headers.get('retry-after'), await full.text()]
  const asks = [1, 2, 3, 4].map((id) => ({ t: 'rpc', id, m: 'ask', d: `question ${id}` }))
  const lines = [{ t: 'ping' }, ...asks, { t: 'emit', e: 'say', d: 'too late' }]
  const text = lines.map((line) => JSON.stringify(line)).join('\n')
  const status = (await message(send, 'quota', a, text)).status
  await a.until(7)
  await message(send, 'quota', b, asks[0])
  await b.until(2)
  await a.close()
  // The one that has ended makes room.
  const c = await open()
  await message(send, 'quota', c, asks[1])
  await c.until(2)
  await b.close()
  await c.close()
  // Refusals may come before the answers. The seconds that are left depend on the clock.
  const frames = [a, b, c].map((who) =>
    who.frames
      .slice(1)
      .map((frame) => JSON.stringify(frame).replace(/"retryAfter":[1-9]\d*}/, '"retryAfter":0}'))
      .sort(),
  )
  return [status, refused, frames]
}

/** Three visitors of the channel `desk`, which an endpoint sends to and closes (`ctx.channels`). */
async function deskScript(send: Send): Promise<unknown[]> {
  const open = () => visit(send, '/_fyrqo/ch/desk')
  const [a, b] = [await open(), await open()]
  const desk = async (query: string) => {
    const res = await send(`/api/desk?${query}`, { method: 'POST' })
    return [res.status, await res.text()]
  }
  const answers: unknown[] = [await desk('text=one'), await desk('do=all&text=two')]
  await a.until(3)
  await b.until(3)
  const out = `${JSON.stringify({ t: 'emit', e: 'signOut' })}\n${JSON.stringify({ t: 'rpc', id: 1, m: 'ask', d: 'late' })}`
  answers.push((await message(send, 'desk', a, out)).status)
  await a.until(4)
  // The others hear that `a` has left, once.
  await b.until(4)
  answers.push((await message(send, 'desk', a, { t: 'ping' })).status)
  const c = await open()
  answers.push(await desk('do=close&text=Closed'))
  await b.until(5)
  await c.until(2)
  await Bun.sleep(50)
  return [answers, ...[a, b, c].map((who) => [who.frames.slice(1), who.end])]
}

/** Two visitors over SSE + POST: every frame each of them gets, and every status. */
async function channelScript(send: Send): Promise<unknown[]> {
  const open = (query = '') => visit(send, `/_fyrqo/ch/chat${query}`)
  const a = await open()
  await a.until(2)
  const b = await open('?room=a%20b&room=c')
  await b.until(2)
  await a.until(3)
  const post = (who: { id: string; token: string }, frame: unknown) =>
    message(send, 'chat', who, frame)
  const statuses = [
    (await post(a, { t: 'emit', e: 'send', d: { room: 'lobby', text: 'hi' } })).status,
    (await post(a, { t: 'rpc', id: 1, m: 'history', d: { room: 'lobby' } })).status,
    (await post(a, { t: 'emit', e: 'send', d: { room: 'lobby', text: '' } })).status,
    (await post(a, { t: 'rpc', id: 2, m: 'history', d: {} })).status,
    (await post(a, { t: 'emit', e: 'nope' })).status,
    (await post(a, 'garbage')).status,
    (await post(a, { t: 'ping' })).status,
    (await post(a, { t: 'emit', e: 'signal', d: { to: b.id, data: { sdp: 'x' } } })).status,
    (await post({ id: 'missing', token: a.token }, { t: 'ping' })).status,
    // The public id alone, or b's token for a's session, is no way in.
    (await post({ id: a.id, token: '' }, { t: 'ping' })).status,
    (await post({ id: a.id, token: b.token }, { t: 'ping' })).status,
    // Several in one request, one per line: handled in their order. The call has no input, which may be.
    (
      await post(
        a,
        `${JSON.stringify({ t: 'emit', e: 'send', d: { room: 'hall', text: 'last' } })}\n${JSON.stringify({ t: 'rpc', id: 3, m: 'history' })}`,
      )
    ).status,
  ]
  await a.until(13)
  await b.until(6)
  // Refused by `join`, which throws or returns its answer, and by the channel's `before` hook, before `join`.
  const refusals: unknown[] = []
  for (const query of ['blocked=1', 'blocked=returned', 'gate=closed']) {
    const refused = await send(`/_fyrqo/ch/chat?${query}`, SSE)
    refusals.push([refused.status, await refused.text()])
  }
  // The page of another site, which the app does not trust.
  const origin = 'https://other.example'
  const other = await send('/_fyrqo/ch/chat', { headers: { ...SSE.headers, origin } })
  const allowed = other.headers.get('access-control-allow-origin')
  // The binary compresses, which `Vary` says too.
  const byOrigin = /\borigin\b/i.test(other.headers.get('vary') ?? '')
  refusals.push([other.status, await other.text(), allowed, byOrigin])
  await b.close()
  await Bun.sleep(50)
  await a.until(14)
  await a.close()
  const ok = /^[\da-f]{64}$/.test(a.token) && /^[\da-f]{64}$/.test(b.token) && a.token !== b.token
  const ids = (v: unknown): unknown =>
    JSON.parse(
      JSON.stringify(v)
        .replaceAll(a.id, '<A>')
        .replaceAll(b.id, '<B>')
        .replaceAll(a.token, '<TA>')
        .replaceAll(b.token, '<TB>'),
    )
  return [ok, statuses, ids(a.frames), ids(b.frames), refusals]
}

/** What is asked of each channel. */
export const channelScripts = { chat: channelScript, desk: deskScript, quota: quotaScript }

/** The frames of one call over a WebSocket. */
export async function socketFrames(origin: string): Promise<Record<string, unknown>[]> {
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/_fyrqo/ch/chat`)
  const frames: Record<string, unknown>[] = []
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)))
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error('WebSocket failed'))
  })
  ws.send(JSON.stringify({ t: 'rpc', id: 9, m: 'history', d: { room: 'lobby' } }))
  for (let t = 0; t < 200 && !frames.some((f) => f.t === 'rpc'); t++) await Bun.sleep(10)
  ws.close()
  return frames
}

/** How the server ends the WebSocket of a connection that the app closes: its last frame, the code and the reason. */
export async function socketEnd(origin: string): Promise<unknown[]> {
  const ws = new WebSocket(`${origin.replace('http', 'ws')}/_fyrqo/ch/desk`)
  let last = ''
  ws.onmessage = (e) => {
    if (String(e.data).includes('"hello"')) ws.send(JSON.stringify({ t: 'emit', e: 'signOut' }))
    last = String(e.data)
  }
  return new Promise((resolve) => {
    ws.onclose = (e) => resolve([last, e.code, e.reason])
  })
}
