/**
 * The test kit's side of the Rust server's test hooks: `loadApp(root, { runtime: 'rust' })` builds the server with the
 * `test` cargo feature (never `fyrqo build`), which answers `TEST_HOOKS_PATH` with the key the kit made for the run.
 * Through it the kit reads and runs the app's jobs, and moves the server's clock with `clock`.
 */
import { TEST_HOOKS_PATH } from '#config/defaults'
import type { RunOutcome } from '#jobs'
import { clockOffset } from './clock.ts'
import type { JobRun, SentJob, SentJobs } from './jobs.ts'

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null
const isOutcome = (v: unknown): v is RunOutcome => v === 'done' || v === 'retry' || v === 'failed'

/** `body[name]` when it is a list; else the hook answered something this kit doesn't know. */
function list(body: unknown, name: string): unknown[] {
  const value: unknown = isObject(body) ? Reflect.get(body, name) : undefined
  if (!Array.isArray(value))
    throw new Error(`[fyrqo/test] the Rust server's test hook answered without "${name}"`)
  return value
}

/** A string field, or `undefined`. */
function text(o: object, name: string): string | undefined {
  const v: unknown = Reflect.get(o, name)
  return typeof v === 'string' ? v : undefined
}

/** A number field, or 0. */
function number(o: object, name: string): number {
  const v: unknown = Reflect.get(o, name)
  return typeof v === 'number' ? v : 0
}

/** The jobs the server recorded (its `JobRecord`s), as a test reads them. */
export function parseSent(body: unknown): SentJob[] {
  return list(body, 'sent')
    .filter(isObject)
    .map((j) => {
      const out: SentJob = {
        id: text(j, 'id') ?? '',
        name: text(j, 'name') ?? '',
        payload: Reflect.get(j, 'payload'),
        runAt: number(j, 'runAt'),
      }
      const key = text(j, 'key')
      const requestId = text(j, 'requestId')
      if (key !== undefined) out.key = key
      if (requestId !== undefined) out.requestId = requestId
      return out
    })
}

/** The runs the server made. */
export function parseRuns(body: unknown): JobRun[] {
  return list(body, 'runs')
    .filter(isObject)
    .map((r) => {
      const outcome: unknown = Reflect.get(r, 'outcome')
      const run: JobRun = {
        id: text(r, 'id') ?? '',
        name: text(r, 'name') ?? '',
        attempt: number(r, 'attempt'),
        outcome: isOutcome(outcome) ? outcome : 'failed',
      }
      const error = text(r, 'error')
      if (error !== undefined) run.error = error
      return run
    })
}

/** The hooks of the server at `origin`, called with `key` through `send` (the real `fetch`). */
export function rustHooks(
  origin: string,
  key: string,
  send: typeof fetch,
): {
  /** Tells the server how far `clock` has moved the time, when that changed since it was last told. */
  sync(): Promise<void>
  jobs: SentJobs
  run(): Promise<JobRun[]>
} {
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const headers = new Headers({ authorization: `Bearer ${key}` })
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await send(new URL(`${TEST_HOOKS_PATH}${path}`, origin), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!res.ok)
      throw new Error(
        `[fyrqo/test] the Rust server's test hook ${method} ${path} answered ${res.status}: ${await res.text()}`,
      )
    return res.status === 204 ? undefined : res.json()
  }
  let synced = 0
  const sync = async (): Promise<void> => {
    const offset = clockOffset()
    if (offset === synced) return
    await call('POST', '/clock', { offset })
    synced = offset
  }
  let since = Date.now()
  return {
    sync,
    jobs: {
      sent: async () => parseSent(await call('GET', '/jobs')),
      clear: async () => {
        await call('DELETE', '/jobs')
      },
    },
    async run() {
      await sync()
      const now = Date.now()
      const runs = parseRuns(await call('POST', '/jobs', { since, now }))
      since = now
      return runs
    },
  }
}
