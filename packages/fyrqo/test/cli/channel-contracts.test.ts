/** A channel and its contract, as `fyrqo build` compares them, and as the built server does. */
import { afterAll, expect, spyOn, test } from 'bun:test'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const NEWS = `import { s } from 'fyrqo/openapi'
import { channel } from 'fyrqo/realtime'
export const contract = channel({
  client: { read: s.object({ id: s.integer() }) },
  rpc: { list: { input: s.object({}).optional(), output: s.array(s.integer()) } },
})
export const list = () => ['one']
`

test.each([
  ['as the config says', { api: { validateResponses: true } }, 500],
  ['and in production it is off', {}, undefined],
])('a reply that is not what the contract says: %s', async (_, config, status) => {
  const root = create({
    'src/channels/news.ts': NEWS,
    'src/channels/free.ts': 'export const read = () => {}\n',
    'src/routes/+page.tsx': 'export default () => <main />\n',
    'fyrqo.config.ts': `export default ${JSON.stringify(config)}\n`,
  })
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const error = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { serverEntry } = await buildApp(root)
    expect(warn.mock.calls.map(([text]) => text)).toEqual([
      '[fyrqo] Channels whose contract names what their module has no function for (whoever sends it gets a 404):\n  news: read',
    ])
    const app: { handler: (request: Request) => Promise<Response>; checksChannels: boolean } =
      await import(serverEntry)
    expect(app.checksChannels).toBe(status !== undefined)
    const address = 'http://localhost/_fyrqo/ch/news'
    const opened = await app.handler(
      new Request(address, { headers: { accept: 'text/event-stream' } }),
    )
    const events = opened.body?.pipeThrough(new TextDecoderStream()).getReader()
    const frame = async () => JSON.parse(String((await events?.read())?.value).slice(6))
    const { id, token } = await frame()
    await app.handler(
      new Request(`${address}?sid=${id}`, {
        method: 'POST',
        headers: { 'x-fyrqo-channel-token': token },
        body: JSON.stringify({ t: 'rpc', id: 1, m: 'list' }),
      }),
    )
    const answer = await frame()
    expect(answer.problem?.status).toBe(status)
    expect(answer.d).toEqual(status ? undefined : ['one'])
    await events?.cancel()
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }
})
