import { afterEach, expect, test } from 'bun:test'
import { libreTranslate, mozilla } from '#i18n'

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})
/** Answers the next requests, and keeps them. */
function answer(response: () => Response) {
  const sent: { url: string; init: RequestInit; body: unknown }[] = []
  globalThis.fetch = Object.assign(
    async (url: string | URL | Request, init: RequestInit = {}) => {
      sent.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
      return response()
    },
    { preconnect: real.preconnect },
  )
  return sent
}
const batch = { from: 'en', locale: 'de', messages: [{ id: 'Hi', notes: [], references: [] }] }
const ctx = (env?: Record<string, string>) => ({
  signal: AbortSignal.timeout(1000),
  platform: { env },
})

test('the address and the key come from the Worker, and the key goes only there', async () => {
  const sent = answer(() => Response.json({ texts: ['Hallo'] }))
  const env = { MOZILLA_URL: 'https://translate.test/models', MOZILLA_KEY: 'k' }
  expect(await mozilla()(batch, ctx(env))).toEqual({ translations: ['Hallo'] })
  expect(sent[0]?.url).toBe('https://translate.test/models/translate')
  expect(sent[0]?.body).toEqual({ from: 'en', to: 'de', texts: ['Hi'] })
  expect(new Headers(sent[0]?.init.headers).get('authorization')).toBe('Bearer k')
  // A Worker knows no `error`, and following would take the key along.
  expect(sent[0]?.init.redirect).toBe('manual')
})

test('texts and key never go unprotected through the internet', async () => {
  const sent = answer(() => Response.json({ texts: ['Hallo'] }))
  for (const url of ['http://translate.test', 'http://8.8.8.8:8790', 'http://[2001:db8::1]:8790'])
    await expect(mozilla({ url })(batch, ctx())).rejects.toThrow('needs https')
  expect(sent).toEqual([])
  for (const url of [
    'http://127.0.0.1:8790',
    'http://localhost:8790',
    'http://translator:8790',
    'http://10.0.0.4:1',
    'http://[::1]:8790',
    'http://[fd00::5]:8790',
  ])
    expect(await mozilla({ url })(batch, ctx())).toEqual({ translations: ['Hallo'] })
  await expect(mozilla()(batch, ctx())).rejects.toThrow('Set MOZILLA_URL')
})

test('a wrong answer is an error that names no secret', async () => {
  for (const bad of [
    () => new Response('no', { status: 401 }),
    () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }),
    () => Response.json({ texts: 'Hallo' }),
  ]) {
    answer(bad)
    const failed = await mozilla({ url: 'https://translate.test', key: 'secret' })(
      batch,
      ctx(),
    ).then(() => '', String)
    expect(failed).toContain('translation service')
    expect(failed).not.toContain('secret')
  }
})

test('LibreTranslate gets plain text in its own form', async () => {
  const sent = answer(() => Response.json({ translatedText: ['Hallo'] }))
  const libre = libreTranslate({ url: 'https://libre.test', key: 'k' })
  expect(await libre(batch, ctx())).toEqual({ translations: ['Hallo'] })
  expect(sent[0]?.body).toEqual({
    q: ['Hi'],
    source: 'en',
    target: 'de',
    format: 'text',
    api_key: 'k',
  })
  expect(libre.tags).toBeUndefined()
})

test('a message with plural forms is left for a person or an agent, and the others are translated', async () => {
  const sent = answer(() => Response.json({ texts: ['Hallo'] }))
  const messages = [
    { id: '{n} file', plural: '{n} files', notes: [], references: [] },
    ...batch.messages,
  ]
  const url = 'https://translate.test'
  expect(await mozilla({ url })({ ...batch, messages }, ctx())).toEqual({
    translations: [null, 'Hallo'],
  })
  expect(sent[0]?.body).toMatchObject({ texts: ['Hi'] })
})
