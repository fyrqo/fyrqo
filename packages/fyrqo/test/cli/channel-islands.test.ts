/** Islands that use a channel, in a built app: the server renders their pages and connects to nothing. */
import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The files the realtime guide begins with: the channel, and the island that connects to it. */
function guide(): Record<string, string> {
  const text = readFileSync(join(import.meta.dir, '../../../../docs/guide/realtime.md'), 'utf8')
  const start = text.split('\nChannel names are typed')[0] ?? ''
  return Object.fromEntries(
    [...start.matchAll(/```tsx? title="(src\/[^"]+)"\n([\s\S]*?)```/g)].map(([, file, code]) => [
      String(file),
      String(code),
    ]),
  )
}

const page = (island: string) => `import { ${island} } from '../../components/${island}.tsx'
export default function Page() {
  return <main><${island} /></main>
}
`

test('a page is served whether its island connects as the guide shows, as it renders, or in its file', async () => {
  const files = guide()
  expect(Object.keys(files)).toEqual(['src/channels/chat.ts', 'src/components/Chat.tsx'])
  const root = create({
    ...files,
    'src/routes/guide/+page.tsx': page('Chat'),
    'src/components/Body.tsx': `import { signal } from 'fyrqo'
import { connect } from 'fyrqo/realtime'
export function Body(props: { baseUrl?: string }) {
  const chat = connect('chat', props.baseUrl ? { baseUrl: props.baseUrl } : { transport: 'sse' })
  const last = signal(chat.state)
  chat.on('message', (m) => { last.value = 'open' })
  chat.emit('send', { room: 'lobby', text: 'hi' })
  return <button onClick={() => chat.close()}>{last.value}</button>
}
`,
    'src/routes/body/+page.tsx': page('Body'),
    'src/routes/other/+page.tsx': page('Body').replace(
      '<Body />',
      '<Body baseUrl="http://127.0.0.1:9" />',
    ),
    'src/components/Shared.tsx': `import { connect } from 'fyrqo/realtime'
const chat = connect('chat')
export function Shared() {
  return <button onClick={() => chat.emit('send', { room: 'lobby', text: 'hi' })}>{chat.state}</button>
}
`,
    'src/routes/shared/+page.tsx': page('Shared'),
  })
  // A server has no page. Another test of this process may have left one.
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Reflect.deleteProperty(globalThis, 'location')
  const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket }
  const opened: string[] = []
  globalThis.fetch = Object.assign(
    async (url: string | URL | Request) => {
      opened.push(String(url))
      return new Response(null, { status: 503 })
    },
    { preconnect: real.fetch.preconnect },
  )
  globalThis.WebSocket = class extends real.WebSocket {
    constructor(url: string | URL) {
      opened.push(String(url))
      super(url)
    }
  }
  try {
    const { serverEntry } = await buildApp(root)
    const app: { handler: (request: Request) => Promise<Response> } = await import(serverEntry)
    const pages: Record<string, string> = {}
    for (const path of ['guide', 'body', 'other', 'shared']) {
      const res = await app.handler(
        new Request(`http://localhost/${path}`, { headers: { accept: 'text/html' } }),
      )
      const main = /<main>(.*)<\/main>/s.exec(await res.text())?.[1]
      pages[path] = `${res.status} ${main?.split(/<[^>]*>/).join('')}`
    }
    expect(pages).toEqual({
      guide: '200 Nothing yet',
      body: '200 connecting',
      other: '200 connecting',
      shared: '200 connecting',
    })
    await Bun.sleep(20)
    expect(opened).toEqual([])
  } finally {
    Object.assign(globalThis, real)
    if (location) Object.defineProperty(globalThis, 'location', location)
  }
})
