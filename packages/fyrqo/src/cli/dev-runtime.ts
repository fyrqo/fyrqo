/**
 * `fyrqo dev` on the runtime that the app is built for (RFC 0049). After a save the app's JavaScript answers at once. The
 * compiled server is made beside it and answers from when it runs until the next save, so no page is older than the code.
 */
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { SESSION_SECRET_ENV } from '#config/defaults'
import { DEV_SOCKET_LOOK } from '#config/defaults-services'
import type { Platform } from '#serve'
import type { BesideThis as CompiledServer } from '#serve/duoryn'
import type { ServeOptions } from '#spec'
import { colour } from './colour.ts'
import type { DevBundle } from './duo-build.ts'

/** The runtimes that have a compiled server. */
export type CompiledRuntime = 'duoryn' | 'rust'

const NAMES: Readonly<Record<CompiledRuntime, string>> = { duoryn: 'Duoryn', rust: 'Rust' }

/** What the line with the answer of `dev-program.ts` begins with, which this process does not load. */
export const PROGRAM_MARK = 'fyrqo-dev-program:'

/** The compiled server and what of the app stays JavaScript, or why there is none. */
export type Programmed =
  { readonly file: string; readonly stays: readonly string[] } | { readonly why: string }

/** A build of the app that a server is to be made of. */
export interface DevRun {
  readonly runtime: CompiledRuntime
  readonly bundle: DevBundle
  /** Answers what the compiled server leaves to JavaScript. */
  readonly app: (request: Request, platform: Platform) => Promise<Response>
  readonly limits: ServeOptions['limits']
  /** What the server sees of the environment. */
  readonly env: Readonly<Record<string, string>>
}

/** Headers that belong to one connection, and no answer that is passed on. */
const OF_CONNECTION = ['connection', 'keep-alive', 'transfer-encoding']

/** The header that says who has answered, for whoever looks at a request in the browser. */
const ANSWERED_BY = 'x-fyrqo-runtime'

/** A copy of `answer` that says who gave it, unless somebody has. */
function answeredBy(answer: Response, runtime: string): Response {
  const headers = new Headers(answer.headers)
  for (const name of OF_CONNECTION) headers.delete(name)
  if (!headers.has(ANSWERED_BY)) headers.set(ANSWERED_BY, runtime)
  return new Response(answer.body, { status: answer.status, headers })
}

/** Starts a server in Duoryn, whose JavaScript is in this process. */
async function startDuoryn(file: string, { app, limits, env }: DevRun): Promise<CompiledServer> {
  const { serveBesideThis } = await import('#serve/duoryn')
  const beside = async (request: Request, platform: Platform) =>
    answeredBy(await app(request, platform), 'bun')
  return serveBesideThis(beside, limits ? { limits } : {}, file, env)
}

/** Starts a Rust server that listens on `socket`, and waits for it. */
async function startRust(
  file: string,
  dir: string,
  env: Readonly<Record<string, string>>,
): Promise<CompiledServer> {
  const socket = join(dir, 'socket')
  const child = Bun.spawn([file], {
    env: { ...env, FYRQO_DIST: dir },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'inherit',
  })
  const stop = async (): Promise<void> => {
    child.kill()
    await child.exited
    rmSync(dir, { recursive: true, force: true })
  }
  while (!existsSync(socket)) {
    if (child.exitCode !== null) {
      await stop()
      throw new Error(`the server in Rust stopped (${child.exitCode}) before it listened`)
    }
    await Bun.sleep(DEV_SOCKET_LOOK)
  }
  return { socket, stop }
}

let sessionKey: string | undefined

/**
 * `variables` with a key for `sessions()` where the app has none in development. The JavaScript and the compiled server
 * would each make one of their own, and a visitor would be signed out with every change between them.
 */
export function withSessionKey(
  variables: Record<string, string>,
  sessions: { readonly secretEnv?: string } | undefined,
  say: (line: string) => void,
): Record<string, string> {
  const name = sessions?.secretEnv ?? SESSION_SECRET_ENV
  if (!sessions || variables[name]) return variables
  if (!sessionKey) {
    sessionKey = `${crypto.randomUUID()}${crypto.randomUUID()}`
    say(`${name} is not set: sessions use a key for this dev server, and end when it restarts`)
  }
  return { ...variables, [name]: sessionKey }
}

export class DevRuntime {
  private server: (CompiledServer & { runtime: CompiledRuntime }) | undefined
  private child: Bun.Subprocess<Buffer, 'pipe', 'ignore'> | undefined
  /** Counts the builds: what an older one still makes is thrown away. */
  private turn = 0
  private last = ''

  constructor(
    private readonly root: string,
    private readonly service: string | undefined,
    /** A folder that ends with the dev server. */
    private readonly folder: string,
    private readonly say: (line: string) => void,
    /** Hears what stays JavaScript. */
    private readonly notes: (runtime: CompiledRuntime, stays: readonly string[]) => void,
  ) {}

  /** The code has changed: the JavaScript answers from now on. */
  leave(): void {
    this.turn++
    this.child?.kill()
    this.child = undefined
    const { server } = this
    this.server = undefined
    // It answers what it has begun.
    server
      ?.stop()
      .catch((error: unknown) =>
        console.error(`[fyrqo] the server in ${NAMES[server.runtime]}:`, error),
      )
  }

  /** Makes the server of a build and lets it answer. */
  async follow(run: DevRun): Promise<void> {
    this.leave()
    const { turn } = this
    const { runtime } = run
    const dir = join(this.folder, `${runtime}-${turn}`)
    const started = performance.now()
    const made = await this.compile(run, dir)
    if (turn !== this.turn || !made) return
    if ('why' in made) return this.without(made.why)
    try {
      const server = await (runtime === 'rust'
        ? startRust(made.file, dir, run.env)
        : startDuoryn(made.file, run))
      if (turn !== this.turn) return await server.stop()
      this.server = { ...server, runtime }
    } catch (error) {
      if (turn === this.turn) this.without(error instanceof Error ? error.message : String(error))
      return
    }
    this.last = ''
    this.say(
      `${colour('green', '✓')} the server in ${NAMES[runtime]} answers, after ${Math.round(performance.now() - started)} ms`,
    )
    this.notes(runtime, made.stays)
  }

  /** Says once why the JavaScript goes on. */
  private without(why: string): void {
    if (why === this.last) return
    this.last = why
    this.say(`${colour('yellow', 'JavaScript answers')}: ${why}`)
  }

  private async compile({ bundle, runtime }: DevRun, dir: string): Promise<Programmed | undefined> {
    const file = join(import.meta.dir, 'dev-program.ts')
    const child = Bun.spawn([process.execPath, file, this.root, this.service ?? '', runtime, dir], {
      cwd: this.root,
      env: process.env,
      stdin: Buffer.from(JSON.stringify(bundle)),
      stdout: 'pipe',
      stderr: 'ignore',
    })
    this.child = child
    const text = await new Response(child.stdout).text()
    if (this.child !== child) return undefined
    this.child = undefined
    const line = text.split('\n').find((one) => one.startsWith(PROGRAM_MARK))
    return line
      ? JSON.parse(line.slice(PROGRAM_MARK.length))
      : { why: 'the compiler ended without a word' }
  }

  /**
   * The answer of the compiled server, or that of `javascript` while it is not there. A WebSocket is the JavaScript's, and
   * so is an error that a page or a read gives: development says more of it.
   */
  async answer(
    request: Request,
    javascript: (request: Request) => Promise<Response>,
  ): Promise<Response> {
    const { server } = this
    if (!server || request.headers.has('upgrade')) return javascript(request)
    let answer: Response
    try {
      answer = await this.compiled(server, request)
    } catch (error) {
      if (request.signal.aborted) throw error
      // It has ended. What it was sent of a body is gone, so such a request fails, and the next one does not.
      if (this.server === server) {
        this.server = undefined
        void server.stop().catch(() => {})
        this.without(`the server in ${NAMES[server.runtime]} does not answer any more`)
      }
      if (request.body) throw error
      return javascript(request)
    }
    if (answer.status < 500 || !/^(GET|HEAD)$/.test(request.method)) return answer
    const own = await javascript(request)
    if (own.status >= 500) return own
    await own.body?.cancel()
    this.say(
      `${colour('yellow', `${request.method} ${new URL(request.url).pathname}`)}: ${answer.status} from the server in ${NAMES[server.runtime]}, ${own.status} from the JavaScript`,
    )
    return answer
  }

  private async compiled(
    server: NonNullable<DevRuntime['server']>,
    request: Request,
  ): Promise<Response> {
    const { method, url, headers, body, signal } = request
    const asked = performance.now()
    const answer = await fetch(url, {
      unix: server.socket,
      method,
      headers,
      signal,
      redirect: 'manual',
      decompress: false,
      ...(body ? { body } : {}),
    })
    // Bun leaves out how long a body is that it is still reading.
    const isWhole = method !== 'HEAD' && answer.headers.has('content-length')
    const whole = isWhole ? new Response(await answer.arrayBuffer(), answer) : answer
    const given = answeredBy(whole, server.runtime)
    // The JavaScript says in development how long each part took. Of the program only the whole is known.
    if (!given.headers.has('server-timing'))
      given.headers.set('server-timing', `total;dur=${(performance.now() - asked).toFixed(1)}`)
    return given
  }

  stop(): Promise<void> {
    const { server } = this
    this.server = undefined
    this.leave()
    return server?.stop() ?? Promise.resolve()
  }
}
