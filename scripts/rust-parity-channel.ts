/**
 * What `scripts/rust-parity.ts` asks the channel of examples/basic (`src/channels/chat.ts`), on both runtimes.
 */

type Send = (path: string, init?: RequestInit) => Promise<Response>

/** Two visitors over SSE + POST: every frame each of them gets, and every status. */
export async function channelScript(send: Send): Promise<unknown[]> {
  const sse = { headers: { accept: 'text/event-stream' } }
  const open = async (query = '') => {
    const res = await send(`/_fyrqo/ch/chat${query}`, sse)
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    const dec = new TextDecoder()
    let buf = ''
    const frames: Record<string, unknown>[] = []
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
        if (done) return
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
    return { id, token, frames, until, close: () => reader.cancel() }
  }
  const a = await open()
  await a.until(2)
  const b = await open('?room=a%20b&room=c')
  await b.until(2)
  await a.until(3)
  const post = (who: { id: string; token: string }, frame: unknown) =>
    send(`/_fyrqo/ch/chat?sid=${who.id}`, {
      method: 'POST',
      headers: { 'x-fyrqo-channel-token': who.token },
      body: typeof frame === 'string' ? frame : JSON.stringify(frame),
    })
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
    const refused = await send(`/_fyrqo/ch/chat?${query}`, sse)
    refusals.push([refused.status, await refused.text()])
  }
  // The page of another site, which the app does not trust.
  const origin = 'https://other.example'
  const other = await send('/_fyrqo/ch/chat', { headers: { ...sse.headers, origin } })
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
