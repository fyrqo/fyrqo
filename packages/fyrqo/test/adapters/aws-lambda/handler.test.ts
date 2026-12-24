import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { gunzipSync, gzipSync } from 'node:zlib'
import { LAMBDA_ANSWER_MARGIN } from '#config/defaults-hosts'
import { job, jobsHost } from '#jobs'
import type { EndpointModule } from '#router'
import { createHandler } from '#server'
import { HANDLER } from '../../../src/adapters/aws-lambda/handler.ts'

type Result = { statusCode: number; body: string; isBase64Encoded: boolean }
interface Platform {
  clientAddress?: string
  waitUntil?(task: Promise<unknown>): void
}
type App = (request: Request, platform: Platform) => Response | Promise<Response>

/** The generated function: `handler`, and `stream` where the runtime has `awslambda`. */
interface Lambda {
  handler(event: unknown, context: unknown): Promise<Result>
  stream?(event: unknown, out: Writable, context: unknown): Promise<void>
}

type Endpoint = NonNullable<EndpointModule['GET']>

const EVENT = { rawPath: '/data', headers: { host: 'x.dev' }, requestContext: { http: {} } }

/** The status and headers that `stream` sent before the first byte. */
let head: unknown
const dirs: string[] = []
beforeAll(() => {
  // AWS's own global, as its Node runtime has it.
  Object.assign(globalThis, {
    awslambda: {
      streamifyResponse: (fn: unknown) => fn,
      HttpResponseStream: {
        from: (out: Writable, given: unknown) => {
          head = given
          return out
        },
      },
    },
  })
})
afterAll(() => {
  Reflect.deleteProperty(globalThis, 'awslambda')
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** The generated function around `app`, built with `server` in the config. */
async function load(app: App, server: Record<string, unknown> = {}): Promise<Lambda> {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-lambda-'))
  dirs.push(dir)
  const file = join(dir, 'app.mjs')
  writeFileSync(
    file,
    `export const handler = globalThis.__answer; export const serveOptions = ${JSON.stringify(server)}`,
  )
  ;(globalThis as { __answer?: App }).__answer = app
  writeFileSync(join(dir, 'index.mjs'), HANDLER.replace('__SERVER_ENTRY__', JSON.stringify(file)))
  return import(join(dir, 'index.mjs'))
}

/** The generated handler's answer, around an app answering every request with `response()`. */
const lambda = async (response: App, event: unknown = EVENT): Promise<Result> =>
  (await load(response)).handler(event, {})

test('an encoded body keeps its bytes (base64), a plain one goes as text', async () => {
  const json = JSON.stringify({ hello: 'wörld' })
  const gz = gzipSync(json)
  const encoded = await lambda(
    () =>
      new Response(gz, {
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      }),
  )
  expect(encoded.isBase64Encoded).toBe(true)
  expect(gunzipSync(Buffer.from(encoded.body, 'base64')).toString()).toBe(json)
  const plain = await lambda(() => Response.json({ hello: 'wörld' }))
  expect(plain).toMatchObject({ isBase64Encoded: false, body: json })
  const png = await lambda(
    () =>
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }),
  )
  expect(png).toMatchObject({ isBase64Encoded: true, body: 'iVBORw==' })
})

test('a named stage is removed as a whole segment and visitor addresses follow the gateway', async () => {
  for (const [sourceIp, path, target] of [
    ['192.0.2.1', '/test/data', '/data'],
    ['192.0.2.2', '/testing/data', '/testing/data'],
  ]) {
    const reply = await lambda(
      (request, platform) => Response.json([platform.clientAddress, new URL(request.url).pathname]),
      { rawPath: path, requestContext: { stage: 'test', http: { sourceIp } } },
    )
    expect(JSON.parse(reply.body)).toEqual([sourceIp, target])
  }
})

/** What the app sees of a request; two cookies go back. */
const seen: App = async (request, { clientAddress }) => {
  const url = new URL(request.url)
  const seen = {
    asked: `${request.method} ${url.origin}${url.pathname}`,
    to: url.searchParams.getAll('to'),
    cookie: request.headers.get('cookie'),
    language: request.headers.get('accept-language'),
    body: await request.text(),
    clientAddress,
  }
  const answer = new Response(JSON.stringify(seen), {
    headers: { 'content-type': 'application/json' },
  })
  answer.headers.append('set-cookie', 'a=1; Path=/')
  answer.headers.append('set-cookie', 'b=2; Path=/')
  return answer
}

const LISTS = {
  Host: ['x.dev'],
  Cookie: ['a=1', 'b=2'],
  'Accept-Language': ['de'],
  'X-Forwarded-For': ['192.0.2.1'],
  'X-Forwarded-Proto': ['https'],
}
const LAST = {
  host: 'x.dev',
  cookie: 'a=1; b=2',
  'accept-language': 'de',
  'x-forwarded-for': '192.0.2.1',
  'x-forwarded-proto': 'https',
}
const COOKIES = ['a=1; Path=/', 'b=2; Path=/']
const LOGIN = { path: '/login', httpMethod: 'POST', body: 'bmFtZT1B', isBase64Encoded: true }
const [DECODED, RAW] = [{ to: ['/me', 'b&c'] }, { to: ['%2Fme', 'b%26c'] }]
const identity = { sourceIp: '192.0.2.1' }

/** One request, as each service of AWS sends it, and where it takes the answer's cookies from. */
const CALLERS = {
  'a REST API': [
    {
      ...LOGIN,
      headers: { Host: 'x.dev', Cookie: 'b=2' },
      multiValueHeaders: LISTS,
      queryStringParameters: { to: 'b&c' },
      multiValueQueryStringParameters: DECODED,
      // Its stage is not in the path, even when a page has the same name.
      requestContext: { stage: 'login', identity },
    },
    { multiValueHeaders: { 'content-type': ['application/json'], 'set-cookie': COOKIES } },
  ],
  'an HTTP API with payload 1.0': [
    {
      ...LOGIN,
      version: '1.0',
      path: '/test/login',
      multiValueHeaders: LISTS,
      multiValueQueryStringParameters: DECODED,
      requestContext: { stage: 'test', identity },
    },
    { multiValueHeaders: { 'content-type': ['application/json'], 'set-cookie': COOKIES } },
  ],
  'a load balancer that sends lists': [
    {
      ...LOGIN,
      multiValueHeaders: LISTS,
      multiValueQueryStringParameters: RAW,
      requestContext: { elb: { targetGroupArn: 'arn' } },
    },
    { multiValueHeaders: { 'content-type': ['application/json'], 'set-cookie': COOKIES } },
  ],
  'a load balancer': [
    {
      ...LOGIN,
      headers: LAST,
      queryStringParameters: { to: 'b%26c' },
      requestContext: { elb: { targetGroupArn: 'arn' } },
    },
    {
      headers: {
        'content-type': 'application/json',
        'set-cookie': 'a=1; Path=/',
        'Set-cookie': 'b=2; Path=/',
      },
    },
  ],
  'a function URL': [
    {
      version: '2.0',
      rawPath: '/login',
      rawQueryString: 'to=%2Fme&to=b%26c',
      headers: { ...LAST, cookie: undefined },
      cookies: ['a=1', 'b=2'],
      requestContext: { stage: '$default', http: { method: 'POST', sourceIp: '192.0.2.1' } },
      body: LOGIN.body,
      isBase64Encoded: true,
    },
    { headers: { 'content-type': 'application/json' }, cookies: COOKIES },
  ],
}

test.each(Object.entries(CALLERS))(
  '%s: the request arrives and is answered in its form',
  async (caller, [event, head]) => {
    const { body, ...answer } = await lambda(seen, event)
    expect(JSON.parse(body)).toEqual({
      asked: 'POST https://x.dev/login',
      to: caller === 'a load balancer' ? ['b&c'] : ['/me', 'b&c'],
      cookie: 'a=1; b=2',
      language: 'de',
      body: 'name=A',
      clientAddress: '192.0.2.1',
    })
    expect(answer).toEqual({ statusCode: 200, isBase64Encoded: false, ...head })
  },
)

/** A load balancer's event: it passes on the path and the headers as the visitor wrote them. */
const balanced = (path: string, headers: Record<string, string> = {}) => ({
  path,
  httpMethod: 'GET',
  headers: { host: 'x.dev', 'x-forwarded-for': '192.0.2.1', ...headers },
  requestContext: { elb: {} },
})

test.each([
  ['/ä b', '/%C3%A4%20b'],
  ['/a%2Fb', '/a%2Fb'],
  ['/what?', '/what%3F'],
  ['/c#', '/c%23'],
  ['/50%', '/50%25'],
  ['/a\\b', '/a%5Cb'],
  ['/a\nb ', '/a%0Ab%20'],
])('a path that AWS decoded (%j) stays the one that was asked for', async (rawPath, path) => {
  const { body } = await lambda((r) => Response.json(new URL(r.url).pathname), {
    ...EVENT,
    rawPath,
  })
  expect(JSON.parse(body)).toBe(path)
})

test('a `Host` that is no host is answered with a 400, like on the other servers', async () => {
  let asked = 0
  const { handler } = await load((request) => {
    asked++
    return Response.json(request.url)
  })
  for (const host of ['x.dev/other', 'x.dev?', 'x.dev#', 'name@x.dev', 'x dev', '']) {
    const answer = await handler(balanced('/data', { host }), {})
    expect(answer).toMatchObject({ statusCode: 400, body: 'Bad Request: invalid Host header' })
  }
  expect(asked).toBe(0)
  for (const host of ['x.dev:8080', '192.0.2.8', '[2001:db8::1]:8080'])
    expect(JSON.parse((await handler(balanced('/data', { host }), {})).body)).toBe(
      `https://${host}/data`,
    )
})

test('a header is one, in whatever capitals and letters it comes', async () => {
  const { body } = await lambda((request) => Response.json(Object.fromEntries(request.headers)), {
    ...balanced('/data'),
    multiValueHeaders: {
      Host: ['x.dev'],
      Cookie: ['a=1'],
      cookie: ['b=2', 'c=3'],
      Accept: ['text/html'],
      accept: ['image/png'],
      'X-Empty': [''],
      'X-Name': ['é→'],
    },
  })
  expect(JSON.parse(body)).toEqual({
    host: 'x.dev',
    cookie: 'a=1; b=2; c=3',
    accept: 'text/html, image/png',
    'x-empty': '',
    // The bytes of the letters, as Node reads them.
    'x-name': Buffer.from('é→').toString('latin1'),
  })
})

test('an event without a path is no request: no page answers it, and the log says why', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const { handler } = await load(() => Response.json('home'))
    expect(await handler({ warmer: true }, {})).toBeUndefined()
    expect(warn.mock.calls).toEqual([[expect.stringContaining('no HTTP request')]])
  } finally {
    warn.mockRestore()
  }
})

test('server.trustProxy: visitors behind one CDN have their own addresses, and nobody writes theirs', async () => {
  const address: App = (_, { clientAddress }) => Response.json(clientAddress ?? null)
  // What each visitor sent, what the CDN added, and what the function URL added: the CDN's own address.
  const from = (visitor: string, sent = '') => ({
    ...EVENT,
    headers: { host: 'x.dev', 'x-forwarded-for': `${sent}${visitor}, 203.0.113.9` },
    requestContext: { http: { sourceIp: '203.0.113.9' } },
  })
  const asked = async (server: Record<string, unknown>, event: unknown): Promise<unknown> =>
    JSON.parse((await (await load(address, server)).handler(event, {})).body)
  const behind = { trustProxy: 1 }
  expect(await asked(behind, from('192.0.2.1'))).toBe('192.0.2.1')
  expect(await asked(behind, from('192.0.2.2'))).toBe('192.0.2.2')
  expect(await asked(behind, from('192.0.2.2', '198.51.100.7, '))).toBe('192.0.2.2')
  // Without the setting the header is only what somebody wrote.
  expect(await asked({}, from('192.0.2.1'))).toBe('203.0.113.9')
  // A load balancer names nobody itself: the last entry is its own.
  const balancer = (forwarded: string) => balanced('/data', { 'x-forwarded-for': forwarded })
  expect(await asked({}, balancer('198.51.100.7, 192.0.2.3'))).toBe('192.0.2.3')
  expect(await asked(behind, balancer('192.0.2.4, 203.0.113.9'))).toBe('192.0.2.4')
})

test('a realtime channel is refused at once: a function keeps no connection open', async () => {
  const { handler } = await load(() => new Response(new ReadableStream()))
  // Escaped too: the app reads both as one address.
  for (const path of ['/_fyrqo/ch/chat', '/%5Ffyrqo/c%68/chat']) {
    const answer = await Promise.race([handler(balanced(path), {}), Bun.sleep(1000)])
    expect(answer).toMatchObject({ statusCode: 501, isBase64Encoded: false })
    expect(JSON.parse(answer?.body ?? '')).toMatchObject({ status: 501, title: 'Not Implemented' })
  }
})

/** An app that defers work, sends jobs (one from a schedule), and writes down what ran. */
function working(ran: string[]): App {
  const slowly = async (name: string): Promise<void> => {
    await Bun.sleep(20)
    ran.push(name)
  }
  const GET: Endpoint = (ctx) => {
    ctx.defer(async () => {
      await slowly('deferred')
      ctx.defer(() => slowly('deferred by deferred work'))
    })
    ctx.defer(() => ctx.jobs.send('mail'))
    ran.push('answered')
    return Response.json('ok')
  }
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [{ id: '/data', pattern: '/data', layouts: [], endpoint: { GET } }],
    jobs: {
      host: jobsHost,
      modules: {
        mail: job({ run: () => slowly('mail') }),
        nightly: job({ schedule: '* * * * *', run: (ctx) => ctx.jobs.send('mail') }),
      },
    },
  })
}

test('the function ends when all work after the answer is done: deferred work, jobs, and what they add', async () => {
  const ran: string[] = []
  const answer = await lambda(working(ran))
  expect(answer).toMatchObject({ statusCode: 200, body: '"ok"' })
  expect(ran[0]).toBe('answered')
  expect(ran.slice(1).sort()).toEqual(['deferred', 'deferred by deferred work', 'mail'])
})

test("work that outlives the function's time costs nobody the answer, and says so", async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { handler } = await load((_, platform) => {
      platform.waitUntil?.(new Promise(() => {}))
      return Response.json('ok')
    })
    const left = { getRemainingTimeInMillis: () => LAMBDA_ANSWER_MARGIN + 20 }
    expect(await handler(EVENT, left)).toMatchObject({ statusCode: 200, body: '"ok"' })
    expect(errors.mock.calls).toEqual([[expect.stringContaining('give the function a longer')]])
  } finally {
    errors.mockRestore()
  }
})

test("a scheduled event's jobs are done when the function ends, with the ones they send", async () => {
  const ran: string[] = []
  const event = { source: 'aws.events', 'detail-type': 'Scheduled Event' }
  const { handler } = await load(working(ran))
  expect(await handler(event, {})).toBeUndefined()
  expect(ran).toEqual(['mail'])
})

test('stream: the answer is out before the work after it, and the function ends when that is done', async () => {
  const ran: string[] = []
  const { stream } = await load(working(ran))
  const sent: Buffer[] = []
  const out = new Writable({
    write(chunk: Buffer, _, next) {
      sent.push(chunk)
      next()
    },
    final(next) {
      ran.push('sent')
      next()
    },
  })
  await stream?.(EVENT, out, {})
  expect(head).toMatchObject({ statusCode: 200, cookies: [] })
  expect(Buffer.concat(sent).toString()).toBe('"ok"')
  expect(ran.slice(0, 2)).toEqual(['answered', 'sent'])
  expect(ran.slice(2).sort()).toEqual(['deferred', 'deferred by deferred work', 'mail'])
})

test('work after the answer is done too when the answer breaks off', async () => {
  let done = 0
  const { handler, stream } = await load((_, platform) => {
    platform.waitUntil?.(Bun.sleep(20).then(() => void done++))
    const body = new ReadableStream({ pull: (to) => to.error(new Error('broken off')) })
    return new Response(body)
  })
  await expect(handler(EVENT, {})).rejects.toThrow('broken off')
  expect(done).toBe(1)
  const out = new Writable({ write: (_chunk, _encoding, next) => next() })
  await expect(stream?.(EVENT, out, {})).rejects.toThrow('broken off')
  expect(done).toBe(2)
  // AWS's runtime reports the error through its stream, and ends the process when that is destroyed.
  expect(out.destroyed).toBe(false)
})
