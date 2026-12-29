/** `withBindings` (RFC 0051): the objects of `bindings` in the `env` of requests, hooks and jobs, on any host. */
import { expect, test } from 'bun:test'
import { answersAtOnce } from '#config/at-once'
import { jobsHost } from '#jobs'
import { json, withBindings } from '#server'
import { job } from '../../src/jobs/job.ts'
import { createHandler } from '../../src/server/handler.ts'
import { platformEnv } from '../../src/server/platform.ts'

const DB = { name: 'the object' }
const manifest = { islands: {}, loader: '' }
const seen: Record<string, unknown> = {}

/** The names that an `env` has, and whether `DB` is the object itself. */
const told = (env: Record<string, unknown>) => ({
  names: Object.keys(env).sort(),
  is: env.DB === DB,
})

const handler = withBindings(
  createHandler({
    manifest,
    hooks: {
      init: ({ env }) => {
        seen.init = told(env)
      },
    },
    routes: [
      {
        id: '/api',
        pattern: '/api',
        layouts: [],
        endpoint: { GET: (ctx) => json(told(platformEnv(ctx.platform) ?? {})) },
      },
    ],
  }),
  { DB },
)
const ask = async (platform?: unknown): Promise<unknown> =>
  (await handler(new Request('http://x/api'), platform)).json()

test('a request has them beside what the host gives, also without a host', async () => {
  expect(await ask({ env: { KEY: 'a' } })).toEqual({ names: ['DB', 'KEY'], is: true })
  expect(await ask({})).toEqual({ names: ['DB'], is: true })
  expect(await ask()).toMatchObject({ is: true })
})

test('they win over a variable of the host with the same name, whose own env stays as it is', async () => {
  const env = { DB: 'a text' }
  expect(await ask({ env })).toEqual({ names: ['DB'], is: true })
  expect(env).toEqual({ DB: 'a text' })
})

test('hooks get them', async () => {
  await ask({ env: {} })
  expect(seen.init).toMatchObject({ is: true })
})

test('an answer that is there at once stays so', () => {
  const now = answersAtOnce.get(handler)
  expect(now?.(new Request('http://x/api'), { env: {} })).toBeInstanceOf(Response)
})

test('jobs get them', async () => {
  const ran: unknown[] = []
  const tasks: Promise<unknown>[] = []
  const app = withBindings(
    createHandler({
      manifest,
      jobs: {
        host: jobsHost,
        modules: {
          mail: job({ run: (ctx) => void ran.push(told(platformEnv(ctx.platform) ?? {})) }),
        },
      },
      routes: [
        {
          id: '/api',
          pattern: '/api',
          layouts: [],
          endpoint: {
            async POST(ctx) {
              await ctx.jobs?.send('mail', undefined)
              return json(null)
            },
          },
        },
      ],
    }),
    { DB },
  )
  const waitUntil = (task: Promise<unknown>) => void tasks.push(task)
  await app(new Request('http://x/api', { method: 'POST' }), { env: { KEY: 'a' }, waitUntil })
  for (let n = 0; n !== tasks.length; ) {
    n = tasks.length
    await Promise.all(tasks)
  }
  expect(ran).toEqual([{ names: ['DB', 'KEY'], is: true }])
})
