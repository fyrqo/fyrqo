/**
 * Samples of the guide that decide something, run as they are printed: a job, a webhook, a limit, a policy, a purge,
 * an upload. Who may open which route is in `guide-access.test.ts`.
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import type { RouteDef } from '#router'
import { createHandler } from '#server'
import { sign } from '../../src/cli/server.ts'
import { clock } from '../../src/cli/testing/clock.ts'
import { memoryFiles } from '../../src/cli/testing/context.ts'
import { type MockedFetch, type MockRoutes, mockFetch } from '../../src/cli/testing/fetch.ts'
import { runJobs } from '../../src/cli/testing/jobs.ts'
import { buildApp } from './fixtures/app.ts'
import { intro, samples, section } from './fixtures/guide.ts'
import { CONFIG, guideApps, withTables } from './fixtures/guide-apps.ts'

const { write, load, close } = guideApps()
afterAll(close)

const undo: (() => void)[] = []
afterEach(() => {
  for (const back of undo.splice(0)) back()
})

/** What the app wrote to the console as an error. */
function errors(): string[] {
  const seen: string[] = []
  const error = spyOn(console, 'error').mockImplementation((...words: unknown[]) => {
    seen.push(words.map((word) => (word instanceof Error ? word.message : String(word))).join(' '))
  })
  undo.push(() => error.mockRestore())
  return seen
}

/** The other services the samples call. */
function services(routes: MockRoutes<unknown>): MockedFetch {
  const mock = mockFetch<unknown>(routes)
  undo.push(() => mock.restore())
  return mock
}

function pass(time: string): void {
  clock.advance(time)
  undo.push(() => clock.restore())
}

/** A request to the app, as a browser or a program sends it. */
const request = (what: string, headers: Record<string, string> = {}, body?: string): Request => {
  const [method = '', path = ''] = what.split(' ')
  return new Request(`http://localhost${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  })
}
const FORM = { 'content-type': 'application/x-www-form-urlencoded' }

/** The sample of a page's section that starts with `start`, for one that shows part of a file. */
function excerpt(page: string, heading: string, start: string): string {
  const found = Object.values(samples(section(page, heading))).find((s) => s.startsWith(start))
  if (!found) throw new Error(`docs/guide/${page}, "${heading}" has no sample "${start}…"`)
  return found
}

describe('jobs.md', () => {
  const files = {
    'fyrqo.config.ts': CONFIG,
    ...samples(intro('jobs.md')),
    ...samples(section('jobs.md', '## Retries and dead letters')),
    'src/routes/api/receipts/[id]/+server.ts':
      "export const GET = async (ctx) => json(await ctx.kv.get('receipt:' + ctx.params.id))",
  }
  const shop = async () => {
    const root = write(files)
    const db = withTables(root, 'CREATE TABLE orders (id INTEGER PRIMARY KEY, total)')
    const app = await load(root)
    const order = await app(request('POST /api/orders'))
    expect(await order.json()).toEqual({ orderId: '1' })
    return { app, db, receipt: async () => (await app(request('GET /api/receipts/1'))).json() }
  }

  test('an order sends its jobs, now and with a delay, and they write the receipt', async () => {
    const { app, receipt } = await shop()
    expect(await receipt()).toBeNull()
    expect(await runJobs(app)).toMatchObject([{ name: 'send-receipt', outcome: 'done' }])
    expect(await receipt()).toEqual({ id: 1, total: 29 })
    pass('5m')
    expect(await runJobs(app)).toMatchObject([{ name: 'send-receipt', outcome: 'done' }])
    expect(await runJobs(app)).toEqual([])
  })

  test('a job whose order is cancelled ends, and one that fails is reported after its last attempt', async () => {
    const { app, db, receipt } = await shop()
    const reported = errors()
    db.exec('DELETE FROM orders')
    expect(await runJobs(app)).toMatchObject([{ outcome: 'done' }])
    expect(await receipt()).toBeNull()
    db.exec('DROP TABLE orders')
    const outcomes: string[] = []
    for (let i = 0; i < 9; i++) {
      pass('1h')
      for (const { outcome } of await runJobs(app)) outcomes.push(outcome)
    }
    expect(outcomes).toEqual(['retry', 'retry', 'retry', 'retry', 'failed'])
    expect(reported.filter((line) => line.startsWith('send-receipt failed for good'))).toHaveLength(
      1,
    )
  })
})

describe('openapi.md, webhooks', () => {
  const secret = `whsec_${btoa('0123456789abcdef0123456789abcdef')}`
  const event = (order: string): string =>
    JSON.stringify({ type: 'order.paid', timestamp: new Date().toISOString(), data: { order } })

  /** The receiver of the page, with two orders nobody paid yet. */
  const receiver = async () => {
    const root = write({
      'fyrqo.config.ts': CONFIG,
      ...samples(section('openapi.md', '### Receiving')),
    })
    const db = withTables(
      root,
      "CREATE TABLE orders (id, paid); INSERT INTO orders VALUES ('1', 0)",
    )
    const { serverEntry } = await buildApp(root)
    const app: { handler: (request: Request, platform: unknown) => Promise<Response> } =
      await import(serverEntry)
    // A built server is started in the app's folder: its database is there.
    const from = process.cwd()
    process.chdir(root)
    undo.push(() => process.chdir(from))
    return {
      take: (delivery: Request) => app.handler(delivery, { env: { WEBHOOK_SECRET: secret } }),
      paid: () => db.query('SELECT paid FROM orders').values(),
    }
  }
  const delivery = (headers: Record<string, string>, body: string): Request =>
    request('POST /api/hooks', { 'content-type': 'application/json', ...headers }, body)

  test('the receiver takes a signed delivery once and refuses the others', async () => {
    const { take, paid } = await receiver()
    const body = event('1')
    const signed = { ...(await sign(body, secret)) }
    const other = { ...(await sign(body, `whsec_${btoa('another key of thirty-two bytes!')}`)) }
    const status = async (headers: Record<string, string>, sent = body): Promise<number> =>
      (await take(delivery(headers, sent))).status
    expect(await status({})).toBe(400)
    expect(await status(other)).toBe(401)
    expect(await status(signed, event('2'))).toBe(401)
    expect(paid()).toEqual([[0]])
    expect(await status(signed)).toBe(200)
    expect(paid()).toEqual([[1]])
    expect(await status(signed)).toBe(409)
  })

  test('the sender signs what the receiver takes, and tries again with the same id', async () => {
    const root = write({
      ...samples(section('openapi.md', '### Sending')),
      'fyrqo.config.ts': CONFIG,
      'src/routes/api/pay/+server.ts':
        "export const POST = async (ctx) => json(await ctx.jobs.send('notify', { receiver: 7, order: '1' }))",
    })
    withTables(
      root,
      `CREATE TABLE receivers (id, url, secret);
       INSERT INTO receivers VALUES (7, 'https://shop.example/api/hooks', '${secret}')`,
    )
    const { take, paid } = await receiver()
    const ids: (string | null)[] = []
    services({
      'POST https://shop.example/api/hooks': (sent: Request) => {
        ids.push(sent.headers.get('webhook-id'))
        return ids.length === 1 ? new Response('busy', { status: 503 }) : take(sent)
      },
    })
    const app = await load(root)
    await app(request('POST /api/pay'))
    expect(await runJobs(app)).toMatchObject([
      { outcome: 'retry', error: expect.stringContaining('receiver 7 answered 503') },
    ])
    pass('1m')
    expect(await runJobs(app)).toMatchObject([{ outcome: 'done' }])
    expect(paid()).toEqual([[1]])
    expect(ids).toEqual([ids[0] ?? null, ids[0] ?? null])
    expect(ids[0]).toBeString()
  })
})

describe('sessions.md, limits', () => {
  test('the config takes 100 requests a minute, and answers the next with when to come back', async () => {
    const app = await load(
      write({
        ...samples(section('sessions.md', '## Rate limits')),
        'src/routes/login/+page.tsx': 'export default () => null',
        'src/routes/api/me/+server.ts': 'export const GET = () => json({})',
      }),
    )
    const answers = await Promise.all(
      Array.from({ length: 101 }, () => app(request('GET /api/me'))),
    )
    const refused = answers.filter(({ status }) => status === 429)
    expect([answers.filter(({ ok }) => ok).length, refused.length]).toEqual([100, 1])
    expect(Number(refused[0]?.headers.get('retry-after'))).toBeWithin(1, 61)
    pass('61s')
    expect((await app(request('GET /api/me'))).status).toBe(200)
  })

  test('the sign-in page takes 5 requests a minute', async () => {
    const { 'src/routes/login/+page.tsx': printed = '' } = samples(
      section('sessions.md', '## Rate limits'),
    )
    const app = await load(
      write({
        'fyrqo.config.ts': CONFIG,
        'src/routes/login/+page.tsx': `${printed}
          export const action = async () => ({ error: 'Wrong name or password' })
          export default () => null`,
      }),
    )
    const seen = [(await app(request('GET /login'))).status]
    for (let i = 0; i < 5; i++)
      seen.push(
        (await app(request('POST /login', { ...FORM, origin: 'http://localhost' }, 'user=ann')))
          .status,
      )
    expect(seen).toEqual([200, 200, 200, 200, 200, 429])
  })

  test('a retry with the same key makes one order', async () => {
    const { 'src/routes/api/orders/+server.ts': printed = '' } = samples(
      section('sessions.md', '## Idempotency keys'),
    )
    const root = write({
      'fyrqo.config.ts': CONFIG,
      'src/routes/api/orders/+server.ts': `${printed}
        export const POST = async (ctx) => {
          const { lastInsertRowid } = await ctx.db.run('INSERT INTO orders (total) VALUES (?)', [29])
          return json({ id: String(lastInsertRowid) })
        }`,
    })
    withTables(root, 'CREATE TABLE orders (id INTEGER PRIMARY KEY, total)')
    const app = await load(root)
    const order = async (key: string): Promise<unknown> =>
      (await app(request('POST /api/orders', { 'idempotency-key': key }))).json()
    expect(await order('first')).toEqual({ id: '1' })
    expect(await order('first')).toEqual({ id: '1' })
    expect(await order('second')).toEqual({ id: '2' })
  })
})

test('security.md: the named site may post forms here, and no other', async () => {
  const app = await load(
    write({
      'fyrqo.config.ts': excerpt(
        'security.md',
        '## Cross-site form posts',
        'export default defineConfig(',
      ),
      'src/routes/pay/+page.tsx': `export const action = async () => ({ paid: true })
        export default () => null`,
    }),
  )
  const from = async (origin: string): Promise<number> =>
    (await app(request('POST /pay', { ...FORM, origin }, 'sum=1'))).status
  expect(await from('https://checkout.example.com')).toBe(200)
  expect(await from('http://localhost')).toBe(200)
  expect(await from('https://other.example.com')).toBe(403)
})

describe('security.md, the strict preset of a shop with a payment provider', () => {
  const start = async () => {
    const heading = '## Script inventory and change reports'
    const root = write({
      'fyrqo.config.ts': `import { securityHeaders } from 'fyrqo/plugins'
        export default defineConfig({ plugins: [
          ${excerpt('security.md', heading, 'securityHeaders({\n  preset:')}
        ] })`,
      'src/hooks.ts': samples(section('security.md', heading))['src/hooks.ts'] ?? '',
      'src/routes/checkout/+page.tsx':
        'export default () => <script src="https://js.pay.example/v3"></script>',
      'src/routes/odd/+page.tsx':
        'export default () => <script src="https://cdn.other.example/x.js"></script>',
    })
    return load(root, { dev: false })
  }

  test('lets the script it lists run, with its frames and calls, and no other', async () => {
    services({ 'POST https://monitoring.example/alerts': {} })
    const answer = await (await start())(request('GET /checkout'))
    const policy = new Map(
      (answer.headers.get('content-security-policy') ?? '').split(';').map((directive) => {
        const [name = '', ...sources] = directive.trim().split(' ')
        return [name, sources]
      }),
    )
    const allows = (directive: string, url: string): boolean =>
      (policy.get(directive) ?? policy.get('default-src') ?? []).includes(new URL(url).origin)
    expect(await answer.text()).toContain('src="https://js.pay.example/v3"')
    expect(allows('script-src', 'https://js.pay.example/v3')).toBe(true)
    expect(allows('frame-src', 'https://js.pay.example/card')).toBe(true)
    expect(allows('connect-src', 'https://api.pay.example/charge')).toBe(true)
    expect(allows('script-src', 'https://cdn.other.example/x.js')).toBe(false)
    expect(policy.get('script-src')).not.toContain("'unsafe-inline'")
  })

  test('reports a script that is not listed, and logs a report that was not taken', async () => {
    const logged = errors()
    let status = 200
    const { calls } = services({
      'POST https://monitoring.example/alerts': () => new Response(null, { status }),
    })
    const app = await start()
    await (await app(request('GET /checkout'))).text()
    await (await app(request('GET /odd'))).text()
    await Bun.sleep(20)
    expect(await Promise.all(calls.map((call) => call.json()))).toMatchObject([
      { route: '/odd', scripts: [{ src: 'https://cdn.other.example/x.js' }] },
    ])
    expect(logged).toEqual([])
    status = 500
    const again = await start()
    await (await again(request('GET /odd'))).text()
    await Bun.sleep(20)
    expect(logged.join('\n')).toContain('https://cdn.other.example/x.js')
  })
})

describe('caching.md, a purge', () => {
  const printed = samples(section('caching.md', '### Purging the CDN by tag'))
  const { 'src/routes/admin/publish/+server.ts': publish = '' } = samples(
    section('rendering.md', '### Refresh on demand'),
  )
  /** Publishes the stories of an app, and gives what the visitor and the log got. */
  const purge = async (files: Record<string, string>): Promise<{ status: number; log: string }> => {
    const logged = errors()
    const root = write({
      'fyrqo.config.ts': CONFIG,
      ...files,
      'src/routes/admin/publish/+server.ts': publish,
      'src/routes/news/+page.tsx': `export const revalidate = { after: 3600, tags: ['news'] }
        export default () => null`,
    })
    withTables(root, 'CREATE TABLE stories (public)')
    const app = await load(root, { dev: false })
    const { status } = await app(request('POST /admin/publish'))
    await Bun.sleep(20)
    return { status, log: logged.join('\n') }
  }
  const hooks = { 'src/hooks.ts': printed['src/hooks.ts'] ?? '' }

  test('the one of the hooks sends the tags, and logs a refusal', async () => {
    let status = 200
    const { calls } = services({
      'POST https://cdn.example/purge': () => new Response(null, { status }),
    })
    expect(await purge(hooks)).toEqual({ status: 200, log: '' })
    expect(await calls[0]?.json()).toEqual({ tags: ['news'] })
    status = 403
    const refused = await purge(hooks)
    expect(refused.status).toBe(200)
    expect(refused.log).toContain('the CDN answered 403')
  })

  test('the built-in one logs the variables it lacks, and a refusal', async () => {
    // The config of the page, with the database of the app that publishes.
    const config = (printed['fyrqo.config.ts'] ?? '').replace(
      '  adapter:',
      "  data: { db: { driver: 'sqlite', path: 'app.db' } },\n  adapter:",
    )
    expect(config).toContain("host: 'cloudflare'")
    const missing = await purge({ 'fyrqo.config.ts': config })
    expect(missing.status).toBe(200)
    expect(missing.log).toContain('set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID')
  })
})

/** An app with the storage page's avatar endpoint. `x-user` stands in for a sign-in: `handle` puts it in `locals`. */
async function avatars() {
  const files = memoryFiles()
  const pattern = '/api/avatar/[user]'
  const path = `src/routes${pattern}/+server.ts`
  const root = write({ [path]: samples(section('storage.md', '## Files'))[path] ?? '' })
  const endpoint: NonNullable<RouteDef['endpoint']> = await import(join(root, path))
  const app = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [{ id: pattern, pattern, layouts: [], endpoint }],
    hooks: {
      drivers: { files },
      handle: ({ ctx, resolve }) => {
        const id = ctx.request.headers.get('x-user')
        if (id) ctx.locals.user = { id }
        return resolve(ctx)
      },
    },
  })
  const send = async (method: string, headers: Record<string, string> = {}, body?: string) =>
    app(request(`${method} /api/avatar/ann`, headers, body))
  return { files, send }
}

const PAGE = '<!doctype html><script>document.title = "ran"</script>'
const ann = { 'x-user': 'ann' }

test('storage.md: the avatar endpoint takes a picture from the person it belongs to only', async () => {
  const { files, send } = await avatars()
  const png = { 'content-type': 'image/png' }
  expect((await send('PUT', png, 'png')).status).toBe(403)
  expect((await send('PUT', { ...png, 'x-user': 'ben' }, 'png')).status).toBe(403)
  expect(await files.list()).toEqual([])
  expect((await send('PUT', { ...png, ...ann }, 'png')).status).toBe(204)
  const picture = await send('GET')
  expect(await picture.text()).toBe('png')
  expect(picture.headers.get('content-type')).toBe('image/png')
})

test('storage.md: the avatar endpoint never answers a page: not by its type, nor by what the bytes look like', async () => {
  const { files, send } = await avatars()
  for (const type of [
    'text/html',
    'image/svg+xml',
    'text/javascript',
    'image/png, text/html',
    '',
  ]) {
    expect((await send('PUT', { ...ann, 'content-type': type }, PAGE)).status).toBe(415)
    expect((await send('GET')).status).toBe(404)
  }
  // Markup sent as a picture stays a picture for the browser.
  expect((await send('PUT', { ...ann, 'content-type': 'image/png' }, PAGE)).status).toBe(204)
  const answer = await send('GET')
  expect(answer.headers.get('content-type')).toBe('image/png')
  expect(answer.headers.get('x-content-type-options')).toBe('nosniff')
  // A page that other code left under the same key is not sent either.
  await files.put('avatars/ann', PAGE, { type: 'text/html' })
  expect((await send('GET')).status).toBe(404)
})
