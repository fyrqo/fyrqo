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

/** The generated function around `app`. */
async function load(app: App): Promise<Lambda> {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-lambda-'))
  dirs.push(dir)
  const file = join(dir, 'app.mjs')
  writeFileSync(file, 'export const handler = globalThis.__answer')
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
