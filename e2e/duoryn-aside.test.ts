/** Long calculations that stay JavaScript behind a server in Duoryn (RFC 0052): they hold up nobody, and answer the same. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Both, bothServers, hasDuoryn } from './fixtures/duoryn-both.ts'

const LONG = `const until = performance.now() + 60
  while (performance.now() < until) {}`

const FILES = {
  'src/routes/api/quick/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = () => json({ me: process.pid })
`,
  'src/routes/api/long/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => {
  ${LONG}
  return json({ me: process.pid, url: ctx.url.href, ip: ctx.ip, host: ctx.request.headers.get('host') })
}
export const POST: EndpointHandler = async (ctx) => {
  ${LONG}
  return json({ me: process.pid, text: await ctx.request.text() })
}
`,
  'src/routes/api/counted/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const rateLimit = { limit: 10000, window: 100000000 }
export const GET: EndpointHandler = () => {
  ${LONG}
  return json({ me: process.pid })
}
`,
  // Its action runs in the program, and the page behind it is drawn here.
  'src/routes/form/+page.tsx': `import type { JSX } from 'fyrqo'
import type { PageActionContext, PageProps } from 'fyrqo/router'
export const action = async ({ request }: PageActionContext) => {
  const form = await request.formData()
  return { name: String(form.get('name')).toUpperCase() }
}
const me = (): number => {
  ${LONG}
  return process.pid
}
export default function Form(props: PageProps<'/form'>): JSX.Element {
  return <p title={String(me())}>{props.form?.name ?? 'nobody'}</p>
}
`,
}

const app = bothServers('aside', FILES)
let both: Both
beforeAll(async () => {
  if (hasDuoryn) both = await app.serve('aside', '', { FYRQO_WORKERS: '2' })
}, 120_000)
afterAll(app.end)

const POSTED = {
  method: 'POST',
  body: 'some text',
  headers: { 'content-type': 'application/json' },
}
const FORM = {
  method: 'POST',
  body: new URLSearchParams({ name: 'ann' }),
  headers: { 'sec-fetch-site': 'same-origin' },
}
/** What an answer says, but for who made it, and who that was. */
async function asked(url: string, path: string, init: RequestInit = {}) {
  const answer = await fetch(url + path, init)
  const text = await answer.text()
  const me = /"me":(\d+)|title="(\d+)"/.exec(text)
  return {
    status: answer.status,
    type: answer.headers.get('content-type'),
    limit: answer.headers.get('ratelimit')?.replace(/\b([rt])=\d+/g, '$1=…') ?? null,
    text: text.replace(/\d{3,}/g, '…'),
    me: me?.[1] ?? me?.[2] ?? '',
  }
}

test.skipIf(!hasDuoryn)(
  'routes that calculate for long leave the processes that answer the others',
  async () => {
    expect(both.log).toMatch(/action \/form|\/form/)
    const workers = new Set<string>()
    for (let i = 0; i < 200 && workers.size < 2; i++)
      workers.add((await asked(both.duo, '/api/quick')).me)
    expect(workers.size).toBe(2)
    for (const [path, init] of [
      ['/api/long?a=1', {}],
      ['/api/long', POSTED],
      ['/api/counted', {}],
      ['/form', FORM],
      ['/form', {}],
    ] satisfies [string, RequestInit][]) {
      const { me: _, ...before } = await asked(both.duo, path, init)
      expect(before.limit === null).toBe(path !== '/api/counted')
      expect(before.text.includes('ANN')).toBe(init === FORM)
      // Each worker finds the route by itself, and one of them may see little of it.
      let stays = 0
      let after = { ...before, me: '' }
      for (let i = 0, moved = 0; i < 100 && moved < 5; i++) {
        const round = await Promise.all([1, 2, 3, 4].map(() => asked(both.duo, path, init)))
        stays = round.filter(({ me }) => workers.has(me)).length
        moved = stays === 0 ? moved + 1 : 0
        after = round[0] ?? after
      }
      expect({ path, stays }).toEqual({ path, stays: 0 })
      expect({ ...after, me: '' }).toEqual({ ...before, me: '' })
    }
    // Quick ones have their processes for themselves.
    const long = Array.from({ length: 12 }, () => asked(both.duo, '/api/long'))
    const since = performance.now()
    for (let i = 0; i < 20; i++) expect(workers).toContain((await asked(both.duo, '/api/quick')).me)
    const took = performance.now() - since
    await Promise.all(long)
    expect(took).toBeLessThan(500)
  },
  60_000,
)
