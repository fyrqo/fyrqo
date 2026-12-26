import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownBun } from '#adapters/utils/own-bun'
import { TEST_KEY_ENV, TEST_START_TIMEOUT } from '#config/defaults'
import { base64url } from '#config/text'
import { serveStatic } from '#serve'
import { bunFiles } from '#serve/bun'
import { sessionConfig } from '#server/session'
import { build } from '../build.ts'
import { loadConfig, type ResolvedConfig } from '../config.ts'
import { dataIn } from '../native-data.ts'
import { buildRust } from '../rust.ts'
import { isJobsHost, registerJobs, type SentJobs, testRuntime } from './jobs.ts'
import { rustHooks } from './rust-hooks.ts'

/** How a test signs a visitor in (`testClient(app).as(values)`): the app's session cookie and its key. */
export interface TestSession {
  /** The session cookie's name, as the app reads it. */
  cookie: string
  /** The key the cookie is sealed with: the first of the app's keys. */
  secret: string
  /** Where the app keeps the data: `as()` writes it into the cookie, so it needs `cookie`. Default `cookie`. */
  store?: 'cookie' | 'kv'
}

/** The app `loadApp` built: its handler, the runtime that answers, and how to stop it. */
export interface LoadedApp {
  (request: Request): Promise<Response>
  /** Which server answers: the TS handler in this process, or the built Rust binary. */
  readonly runtime: 'ts' | 'rust'
  /** The app's session settings, when it has `app.session`. */
  readonly session?: TestSession
  /**
   * The app's jobs (`src/jobs`): `sent()` lists what it sent. Nothing runs by itself: `runJobs(app)` (or `runJobs()`)
   * runs what is due.
   */
  readonly jobs: SentJobs
  /** Stops the Rust server and removes the build. */
  close(): Promise<void>
  /** `await using app = await loadApp()` closes it at the end of the scope. */
  [Symbol.asyncDispose](): Promise<void>
}

export interface LoadAppOptions {
  /** Name of one service in a multi-service project. */
  service?: string
  /**
   * `ts` (the default): the app's handler, called in this process. `rust`: the app built for the Rust runtime
   * (`fyrqo build --runtime rust`, cargo included), its binary started on a free local port; the same tests run
   * against it.
   */
  runtime?: 'ts' | 'rust'
  /**
   * A development build (`fyrqo dev`'s error pages and cookie names) or a production one. Default: development
   * on `ts`; `rust` is always a production build.
   */
  dev?: boolean
  /** `rust`: milliseconds the built server may take to listen. Default 30 000. */
  startTimeout?: number
}

/** The session settings of `config`, with a key: the one set in the environment, or one made for this run. */
function testSession(config: ResolvedConfig, dev: boolean): TestSession | undefined {
  const options = config.app.session
  if (!options) return undefined
  const resolved = sessionConfig(options, dev)
  const keys = (process.env[resolved.secretEnv] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  let secret = keys[0]
  if (!secret) {
    // The app reads the same variable: in this process for `ts`, from its environment for `rust`.
    secret = base64url(crypto.getRandomValues(new Uint8Array(32)))
    process.env[resolved.secretEnv] = secret
  }
  // The app's own store (a handler made in code) keeps the data out of the cookie, as `kv` does.
  return {
    cookie: resolved.cookie,
    secret,
    store: typeof resolved.store === 'string' ? resolved.store : 'kv',
  }
}

/**
 * Builds the app at `root` (default: the working directory) into a temporary folder and returns its handler, for
 * `testClient(await loadApp())`. `{ runtime: 'rust' }` builds and starts the Rust server instead, so the same
 * tests check both runtimes.
 */
export async function loadApp(
  root = process.cwd(),
  options: LoadAppOptions = {},
): Promise<LoadedApp> {
  const runtime = options.runtime ?? 'ts'
  const dev = options.dev ?? runtime === 'ts'
  if (runtime === 'rust' && dev)
    throw new Error('[fyrqo/test] the Rust runtime runs production builds only: drop `dev: true`')
  const loaded = await loadConfig(
    root,
    dev ? 'dev' : 'production',
    runtime === 'rust' ? { runtime } : {},
    options.service,
  )
  const outDir = mkdtempSync(join(tmpdir(), 'fyrqo-test-'))
  const { data } = loaded.app
  // The app runs here, whatever system it is deployed on.
  const { system: _, ...backend } = loaded.backend
  const config: ResolvedConfig = {
    ...loaded,
    backend,
    outDir,
    // In the app's folder, wherever the tests are started.
    ...(data ? { app: { ...loaded.app, data: dataIn(loaded.root, data) } } : {}),
  }
  const session = testSession(config, dev)
  const meta = session ? { session } : {}
  try {
    const result = await build(config, { dev, outDir, inProcess: runtime === 'ts' })
    if (runtime === 'rust')
      return await startRust(config, outDir, meta, options.startTimeout ?? TEST_START_TIMEOUT)
    const mod: unknown = await import(result.serverEntry)
    const handler: unknown =
      mod && typeof mod === 'object' ? Reflect.get(mod, 'handler') : undefined
    if (typeof handler !== 'function') throw new Error('[fyrqo/test] the built app has no handler')
    const files = { dir: result.clientDir, headers: result.headers }
    // Public files first, as every host serves them, then the app.
    const app = async (request: Request): Promise<Response> =>
      (await serveStatic(request, files, bunFiles)) ?? handler(request)
    // What the app sends waits for `runJobs`, in place of running in the background of the request.
    const host: unknown = Reflect.get(handler, 'jobs')
    const jobs = isJobsHost(host) ? testRuntime(host.runtime, undefined) : noJobs()
    let unregister = (): void => {}
    const close = async (): Promise<void> => {
      unregister()
      rmSync(outDir, { recursive: true, force: true })
    }
    const loaded = Object.assign(app, {
      runtime,
      ...meta,
      jobs: jobs.jobs,
      close,
      [Symbol.asyncDispose]: close,
    })
    unregister = registerJobs(loaded, jobs.run, true)
    return loaded
  } catch (error) {
    rmSync(outDir, { recursive: true, force: true })
    throw error
  }
}

/** The jobs of an app that has none: nothing is sent, nothing runs. */
const noJobs = (): { jobs: SentJobs; run: () => Promise<[]> } => ({
  jobs: { sent: async () => [], clear: async () => {} },
  run: async () => [],
})

/**
 * Builds the Rust server (with its test hooks: the `test` cargo feature), starts it on a free port, and forwards
 * requests to it.
 */
async function startRust(
  config: ResolvedConfig,
  outDir: string,
  meta: { session?: TestSession },
  timeout: number,
): Promise<LoadedApp> {
  const { binary } = await buildRust(config, () => {}, ['test'])
  // The hooks answer this key only: made for this run, known to this process.
  const key = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const proc = Bun.spawn([binary, '--port', '0', '--host', '127.0.0.1'], {
    env: { ...process.env, ...ownBun(), FYRQO_DIST: outDir, [TEST_KEY_ENV]: key },
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const stop = (): void => {
    proc.kill()
  }
  // A test run that ends without `close()` doesn't leave the server behind.
  process.once('exit', stop)
  let unregister = (): void => {}
  const close = async (): Promise<void> => {
    unregister()
    process.off('exit', stop)
    proc.kill()
    await proc.exited
    rmSync(outDir, { recursive: true, force: true })
  }
  let origin: string
  try {
    origin = await listening(proc.stdout, proc.exited, timeout)
  } catch (error) {
    await close()
    throw error
  }
  // The real `fetch`, taken now: a `mockFetch` in a test must not catch the requests to the app.
  const send = globalThis.fetch
  const hooks = rustHooks(origin, key, send)
  const app = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const forwarded = new Request(new URL(url.pathname + url.search, origin), request)
    // The app sees the host the test asked for, as the in-process handler does (origin checks, absolute URLs).
    forwarded.headers.set('host', url.host)
    // The server's time is the test's: `clock` moves both.
    await hooks.sync()
    return send(forwarded, { redirect: 'manual' })
  }
  const loaded = Object.assign(app, {
    runtime: 'rust' as const,
    ...meta,
    jobs: hooks.jobs,
    close,
    [Symbol.asyncDispose]: close,
  })
  unregister = registerJobs(loaded, hooks.run, true)
  return loaded
}

/**
 * The origin the server prints (`fyrqo listening on http://127.0.0.1:41234/`). What it prints after that goes to
 * this process's stdout, as an in-process app's logs do.
 */
async function listening(
  out: ReadableStream<Uint8Array>,
  exited: Promise<number>,
  timeout: number,
): Promise<string> {
  const reader = out.getReader()
  const decoder = new TextDecoder()
  // Settled with what happened, never rejected: the race below leaves them pending, and a rejection nobody
  // awaits would fail the test run long after the server started.
  const stopped = exited.then((code) => ({ stopped: code }))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ late: true }>((resolve) => {
    timer = setTimeout(() => resolve({ late: true }), timeout)
  })
  let text = ''
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), stopped, late])
      if ('stopped' in next)
        throw new Error(
          `[fyrqo/test] the Rust server stopped (exit ${next.stopped}) before it listened`,
        )
      if ('late' in next)
        throw new Error(`[fyrqo/test] the Rust server did not listen within ${timeout} ms`)
      if (next.done)
        throw new Error('[fyrqo/test] the Rust server closed its output before it listened')
      text += decoder.decode(next.value, { stream: true })
      const found = /fyrqo listening on (\S+)/.exec(text)
      if (found?.[1]) {
        drain(reader).catch(() => {}) // the pipe closes when the server stops
        return new URL(found[1]).origin
      }
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Passes the server's later output through, so its pipe never fills. */
async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    process.stdout.write(value)
  }
}
