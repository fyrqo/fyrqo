/**
 * One app built twice, for Bun alone and for a server in Duoryn, and both servers of it running: a request to each has to
 * get the same answer. For the tests in `e2e/duoryn-*.test.ts`.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import {
  closeSync,
  cpSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { thisSystem } from '../../packages/fyrqo/src/cli/languages/systems.ts'
import { CRATE_VERSION, cargoBin } from '../../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects, TSCONFIG } from '../../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../../scripts/local-server.ts'

/** Whether this machine has the compiler (`FYRQO_DUORYN`) and runs what it makes. */
export const hasDuoryn =
  Boolean(process.env.FYRQO_DUORYN) && thisSystem()?.startsWith('linux-x64') === true

const cli = resolve(import.meta.dir, '../../packages/fyrqo/bin/fyrqo.ts')

/** The standard streams of a server. */
interface Written {
  readonly out: string
  readonly err: string
}

/** The two servers of one build. */
export interface Both {
  readonly alone: string
  readonly duo: string
  /** The folder of the build for Duoryn. */
  readonly build: string
  /** What the build for Duoryn has said. */
  readonly log: string
  /** What the servers have written so far. */
  written(): { alone: Written; duo: Written }
  /** How many processes have the JavaScript when the build for Duoryn starts once more, with `env` as well. */
  processes(env: Record<string, string>): Promise<number>
  /** Runs `ask` while nothing but the program can answer. */
  withoutJavaScript(ask: () => Promise<void>): Promise<void>
}

/** Rust of the app's own: its server is in Rust then, alone and beside the one in Duoryn. */
const RUST = {
  'server/Cargo.toml': `[package]
name = "shop-server"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }

[workspace]
`,
  'server/src/lib.rs':
    '#[fyrqo::api(GET, "/api/rust")]\npub fn from_rust() -> String { "Rust".into() }\n',
}

/** Whether an app can have Rust here. */
export const hasRust = Bun.which(cargoBin()) !== null

const configured = (options: string): string =>
  `import { defineConfig } from 'fyrqo/config'\nimport { compression, cors, etag, logs, metrics, profile, rateLimit, requestId, securityHeaders, sessions, telemetry } from 'fyrqo/plugins'\nexport default defineConfig({ ${options} })\n`

/** Whether a server listens there. It may not answer yet: `init` of the app comes first. */
const isUp = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => resolve(true)).once('error', () => resolve(false))
    socket.once('connect', () => socket.destroy())
  })

/** The processes that `pid` has started, and theirs. */
const below = (pid: number): number[] =>
  readdirSync(`/proc/${pid}/task`)
    .flatMap((task) => readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').trim().split(' '))
    .filter(Boolean)
    .flatMap((child) => [Number(child), ...below(Number(child))])

const isJavaScript = (pid: number): boolean =>
  !readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('/server/app')

/** The page that every app here has, unless it gives it as an empty file. */
const START = 'src/routes/+page.tsx'

/** An app with these files. `name`: of the folder that its builds run in. `beside`: what runs what Duoryn does not. */
export function bothServers(
  name: string,
  files: Readonly<Record<string, string | Uint8Array>>,
  beside: 'ts' | 'rust' = 'ts',
) {
  const rust = beside === 'rust'
  const { create, remove } = projects()
  const work = mkdtempSync(join(tmpdir(), `${name}-`))
  const children: ChildProcess[] = []
  const all = {
    'package.json': '{"name":"shop","private":true,"type":"module"}',
    'tsconfig.json': JSON.stringify({ ...JSON.parse(TSCONFIG), include: ['src', '.fyrqo/types'] }),
    [START]: 'export default () => <h1>Shop</h1>\n',
    ...(rust ? RUST : {}),
    ...files,
  }
  if (files[START] === '') Reflect.deleteProperty(all, START)
  const root = create(all)
  linkFyrqo(root, { typescript: true })

  const start = async (build: string, env: Record<string, string>) => {
    const port = freePort()
    const files = ['out', 'err'].map((name) => `${build}.${name}`)
    const [out = 0, err = 0] = files.map((file) => openSync(file, 'a'))
    const [program = '', ...args] = rust
      ? [join(build, 'server', 'app')]
      : [process.execPath, join(build, 'index.js')]
    const child = spawn(program, args, {
      cwd: work,
      stdio: ['ignore', out, err],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        HOST: '127.0.0.1',
        FYRQO_WORKERS: '1',
        ...env,
      },
    })
    children.push(child)
    for (const file of [out, err]) closeSync(file)
    const url = `http://127.0.0.1:${port}`
    const written = (): Written => {
      const [out = '', err = ''] = files.map((file) => readFileSync(file, 'utf8'))
      return { out, err }
    }
    // Another test may have taken the port a moment before, and would answer in its place.
    for (let i = 0; !(await isUp(port)) || child.exitCode !== null; i++) {
      if (i > 200 || child.exitCode !== null)
        throw new Error(`${build} does not answer: ${written().err}`)
      await Bun.sleep(50)
    }
    return { url, pid: child.pid ?? 0, written }
  }

  return {
    /** Builds the app with these options of the config for both, and starts them. `as`: the name of the builds. A function is asked for each. */
    async serve(
      as: string,
      options: string | (() => string),
      env: Record<string, string> = {},
    ): Promise<Both> {
      let log = ''
      // The files of both builds are of one date, which visitors are told.
      const made = new Date()
      const run = async (runtime: string) => {
        const config = typeof options === 'string' ? options : options()
        writeFileSync(
          join(root, 'fyrqo.config.ts'),
          configured(rust ? `rust: { release: false }, ${config}` : config),
        )
        const built = Bun.spawnSync([process.execPath, cli, 'build', '--runtime', runtime], {
          cwd: root,
        })
        if (!built.success) throw new Error(`${built.stdout}${built.stderr}`)
        log = String(built.stdout)
        const build = join(work, as, runtime)
        cpSync(join(root, 'dist'), build, { recursive: true })
        const files = join(build, 'client')
        for (const name of readdirSync(files, { recursive: true, encoding: 'utf8' }))
          utimesSync(join(files, name), made, made)
        return start(build, env)
      }
      const alone = await run(beside)
      const duo = await run('duoryn')
      return {
        alone: alone.url,
        duo: duo.url,
        build: join(work, as, 'duoryn'),
        log,
        written: () => ({ alone: alone.written(), duo: duo.written() }),
        async processes(more) {
          const { pid } = await start(join(work, as, 'duoryn'), { ...env, ...more })
          return below(pid).filter(isJavaScript).length
        },
        async withoutJavaScript(ask) {
          const javascript = [duo.pid, ...below(duo.pid)].filter(isJavaScript)
          for (const pid of javascript) process.kill(pid, 'SIGSTOP')
          try {
            await ask()
          } finally {
            for (const pid of javascript) process.kill(pid, 'SIGCONT')
          }
        },
      }
    },

    /** Stops the servers and takes away all files. */
    async end(): Promise<void> {
      const running = children.filter(
        ({ exitCode, signalCode }) => exitCode === null && !signalCode,
      )
      const ends = running.map((child) => new Promise((done) => child.once('exit', done)))
      for (const child of running) child.kill('SIGTERM')
      await Promise.all(ends)
      remove()
      rmSync(work, { recursive: true, force: true })
    },
  }
}

/** What a visitor gets, without what differs from one moment or address to another. */
export async function got(url: string, path: string, init: RequestInit = {}) {
  const answer = await fetch(url + path, { redirect: 'manual', ...init })
  // Servers say differently how long the body is that they leave out for HEAD.
  const own = ['date', 'connection', 'keep-alive']
  if (init.method === 'HEAD') own.push('content-length', 'transfer-encoding')
  const headers = [...answer.headers]
    .filter(([name]) => !own.includes(name))
    // The seconds until a limit begins again: one can pass between two answers.
    .map(([name, value]): [string, string] => [
      name,
      name === 'ratelimit' ? value.replace(/;t=\d+/, ';t=…') : value,
    ])
  const body = (await answer.text()).replaceAll(url, '')
  return { status: answer.status, headers, body }
}
