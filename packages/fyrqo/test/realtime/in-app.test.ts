/** Channels as a part of the app: which origins may use them, and who hears of their errors. */
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { type AppOptions, createHandler, error, type HandleError } from '#server'
import { type ChannelModule, type Conn, resetChannels } from '../../src/realtime/index.ts'
import { CHANNEL_TOKEN_HEADER } from '../../src/realtime/protocol.ts'

afterEach(resetChannels)

const CHAT = 'https://api.example/_fyrqo/ch/chat'

function serve(mod: ChannelModule, options: AppOptions = {}, handleError?: HandleError) {
  const handler = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    options,
    channels: { chat: mod },
    ...(handleError ? { hooks: { handleError } } : {}),
  })
  return (init: RequestInit = {}, query = '') =>
    Promise.resolve(handler(new Request(CHAT + query, init)))
}

/** The first event of a stream, and how to leave. */
async function hello(
  response: Response,
): Promise<{ id: string; token: string; leave: () => Promise<void> }> {
  if (!response.body) throw new Error('no stream')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const { value } = await reader.read()
  return { ...JSON.parse(String(value).slice(6)), leave: () => reader.cancel() }
}

describe('a page on another origin', () => {
  const origin = 'https://shop.example'
  const access = (response: Response) =>
    ['allow-origin', 'allow-credentials', 'allow-methods', 'allow-headers'].map((name) =>
      response.headers.get(`access-control-${name}`),
    )
  const mod: ChannelModule = {
    join(conn: Conn) {
      if (conn.url.searchParams.has('deny'))
        throw Object.assign(new Error('no'), { status: 401, message: 'no' })
    },
  }

  test.each<[string, AppOptions]>([
    ['`trustedOrigins`', { trustedOrigins: [origin] }],
    [
      '`trustedOrigins`, whatever the CORS of the app',
      { trustedOrigins: [origin], cors: { origins: ['*'] } },
    ],
    ['the origins of `cors`', { cors: { origins: [origin] } }],
  ])('uses a channel over SSE when it is one of %s', async (_name, options) => {
    const ask = serve(mod, options)
    const stream = await ask({ headers: { origin } })
    expect(stream.status).toBe(200)
    expect(access(stream)).toEqual([origin, 'true', null, null])
    expect(stream.headers.get('vary')).toBe('origin')
    const { id, token } = await hello(stream)

    const asked = {
      'access-control-request-method': 'POST',
      'access-control-request-headers': CHANNEL_TOKEN_HEADER,
    }
    const preflight = await ask({ method: 'OPTIONS', headers: { origin, ...asked } }, `?sid=${id}`)
    expect(preflight.status).toBe(204)
    expect(access(preflight).slice(0, 2)).toEqual([origin, 'true'])
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST')
    expect(preflight.headers.get('access-control-allow-headers')).toBe(CHANNEL_TOKEN_HEADER)

    const headers = { origin, [CHANNEL_TOKEN_HEADER]: token }
    const posted = await ask({ method: 'POST', headers, body: '{"t":"ping"}' }, `?sid=${id}`)
    expect(posted.status).toBe(204)
    expect(access(posted)).toEqual([origin, 'true', null, null])

    // Why it was refused is for the page to know, too.
    const refused = await ask({ headers: { origin } }, '?deny')
    expect([refused.status, ...access(refused)]).toEqual([401, origin, 'true', null, null])
  })

  test.each<[string, AppOptions]>([
    ['no origin', {}],
    ['others', { trustedOrigins: ['https://other.example'] }],
    ['any origin for its API', { cors: { origins: ['*'] } }],
  ])('does not when the app trusts %s', async (_name, options) => {
    const ask = serve(mod, options)
    const refused = await ask({ headers: { origin } })
    expect([refused.status, ...access(refused)]).toEqual([403, null, null, null, null])
    const asked = { 'access-control-request-method': 'POST' }
    const preflight = await ask({ method: 'OPTIONS', headers: { origin, ...asked } })
    expect([preflight.status, ...access(preflight)]).toEqual([403, null, null, null, null])
  })
})

describe('`handleError`', () => {
  const failing: ChannelModule = {
    join(conn: Conn) {
      if (conn.url.searchParams.has('fail')) throw new Error('in join')
    },
    async say() {
      await Bun.sleep(1)
      throw new Error('in say')
    },
    refuse() {
      throw Object.assign(new Error('not you'), { status: 403, message: 'not you' })
    },
    leave() {
      throw new Error('in leave')
    },
  }

  test('hears of a `join` that refuses with a status that no answer can have', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const status of [99, 101, 600, -5]) {
        const why = `RangeError: The status of a response is 200 to 599, not ${status}`
        const ways: ChannelModule[] = [
          { join: () => error(status, 'words') },
          { join: (conn: Conn) => conn.close(error(status, 'words')) },
        ]
        for (const mod of ways) {
          const heard: unknown[][] = []
          const answer = await serve(mod, {}, ({ error, where, status }) => {
            heard.push([String(error), where, status])
          })()
          expect(answer.status).toBe(500)
          expect(await answer.json()).toEqual({
            type: 'about:blank',
            title: 'Internal Server Error',
            status: 500,
          })
          expect(heard).toEqual([[why, 'channel', 500]])
        }
      }
    } finally {
      logged.mockRestore()
    }
  })

  test('hears of what fails in a channel, and not of what the channel refuses', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const heard: unknown[][] = []
      const ask = serve(failing, {}, ({ error, ctx, status, where }) => {
        heard.push([String(error), where, status, 'url' in ctx && ctx.url.search])
      })
      expect((await ask({}, '?fail')).status).toBe(500)
      expect(heard).toEqual([['Error: in join', 'channel', 500, '?fail']])

      const stream = await ask({}, '?room=red')
      const { id, token, leave } = await hello(stream)
      const lines = ['say', 'refuse'].map((e) => JSON.stringify({ t: 'emit', e }))
      const headers = { [CHANNEL_TOKEN_HEADER]: token }
      await ask({ method: 'POST', headers, body: lines.join('\n') }, `?sid=${id}`)
      await Bun.sleep(10)
      await leave()
      await Bun.sleep(5)
      expect(heard.slice(1)).toEqual([
        ['Error: in say', 'channel', 500, '?room=red'],
        ['Error: in leave', 'channel', 500, '?room=red'],
      ])
      // The log says which function of which channel it was.
      expect(logged.mock.calls.map(([line]) => String(line).split(' (')[0])).toEqual([
        '[fyrqo] channel chat join',
        '[fyrqo] channel chat say',
        '[fyrqo] channel chat leave',
      ])
    } finally {
      logged.mockRestore()
    }
  })
})
