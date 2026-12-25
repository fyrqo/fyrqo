/**
 * Real server processes for tests: an app's source served by Bun, or bundled and served by Node or Deno, as their
 * adapters ship it. Each server has a process group of its own, so a test can signal all of it, as a service manager
 * does. A test file that starts any says `afterAll(endProcesses)`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type Runtime = 'bun' | 'node' | 'deno'

/** The runtimes of this machine. */
export const RUNTIMES: readonly Runtime[] = (['bun', 'node', 'deno'] as const).filter(
  (r) => r === 'bun' || Bun.which(r),
)

/** Each runtime's host, and its command. Deno shares a port between threads only with `--unstable-net`. */
const HOSTS: Record<Runtime, { serve: string; command: string[] }> = {
  bun: { serve: 'serveBun', command: [process.execPath] },
  node: { serve: 'serveNode', command: ['node'] },
  deno: { serve: 'serveDeno', command: ['deno', 'run', '-A', '--unstable-net'] },
}

const hosts = join(import.meta.dir, '..', '..', 'src', 'serve', 'hosts')
const groups = new Set<number>()
const folders = new Set<string>()

/** Ends every process that a file's tests started, and removes their scripts. */
export function endProcesses(): void {
  for (const pid of groups) killAll(pid, 'SIGKILL')
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
  groups.clear()
  folders.clear()
}

/** A port the OS gives: one picked at random can be held by an outgoing connection. */
export function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  probe.stop(true)
  return probe.port
}

/**
 * The first of `count` free ports in a row, for a command that counts up from it. They are below the ports that the
 * system gives out by itself (from 32768 on Linux, 49152 elsewhere): one of those can go to somebody else between this
 * look and the command's start.
 */
export function freePorts(count: number): number {
  for (;;) {
    const first = 12_000 + Math.floor(Math.random() * 20_000)
    const probes: { stop(force?: boolean): void }[] = []
    try {
      for (let i = 0; i < count; i++)
        probes.push(Bun.listen({ hostname: '127.0.0.1', port: first + i, socket: { data() {} } }))
      return first
    } catch {
      // One of them is taken: another row.
    } finally {
      for (const probe of probes) probe.stop(true)
    }
  }
}

/** Signals every process of a group; one that has ended is no error. */
function killAll(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {}
}

/** Calls `check` until it is true; whether it was, within `ms`. */
export async function until(
  check: () => boolean | Promise<boolean>,
  ms = 30_000,
): Promise<boolean> {
  const end = performance.now() + ms
  while (performance.now() < end) {
    if (await check()) return true
    await Bun.sleep(25)
  }
  return false
}

export interface CommandProcess {
  pid: number
  /** What its processes have printed so far. */
  log(): string
  /** Sends `signal` to all its processes at once. */
  signalAll(signal: NodeJS.Signals): void
  /** Ctrl+C, typed at its terminal (`terminal: true`). */
  ctrlC(): void
  /** Its exit code. */
  exited: Promise<number>
}

export interface CommandOptions {
  /** At a terminal of its own. */
  terminal?: boolean
  /** The command that runs a server's script, in place of its runtime's. */
  run?: string[]
  env?: Record<string, string>
  cwd?: string
}

/** Runs a command as the leader of a process group of its own. */
export function runCommand(
  command: string[],
  { terminal = false, env: extra, cwd }: CommandOptions = {},
): CommandProcess {
  let printed = ''
  const text = new TextDecoder()
  // The machine's own deploy-time variables would win over a server's options.
  const { PORT: _port, HOST: _host, FYRQO_WORKERS: _workers, ...inherited } = process.env
  const options = { env: { ...inherited, ...extra }, ...(cwd ? { cwd } : {}) }
  const proc = terminal
    ? Bun.spawn(command, {
        ...options,
        // The process leads the session of its terminal: Ctrl+C reaches its whole group.
        terminal: {
          data(_terminal, data) {
            printed += text.decode(data)
          },
        },
      })
    : Bun.spawn(command, { ...options, stdout: 'pipe', stderr: 'pipe', detached: true })
  groups.add(proc.pid)
  const read = async (out: ReadableStream<Uint8Array>): Promise<void> => {
    for await (const chunk of out) printed += text.decode(chunk)
  }
  if (proc.stdout instanceof ReadableStream) void read(proc.stdout)
  if (proc.stderr instanceof ReadableStream) void read(proc.stderr)
  return {
    pid: proc.pid,
    log: () => printed,
    signalAll: (signal) => killAll(proc.pid, signal),
    ctrlC: () => void proc.terminal?.write('\x03'),
    exited: proc.exited,
  }
}

export interface ServerProcess extends CommandProcess {
  port: number
  url: string
  /** The processes that answer, once there are `count`; on Deno `<pid>-<id>` of each thread. */
  pids(count: number): Promise<Set<string>>
}

/**
 * Serves `app`, the source of an app expression, with `options`, in a folder of its own. In its reach: `sleep(ms)`,
 * and the server as `globalThis.running`. `/pid` answers with the process, `me`.
 */
export async function serveProcess(
  runtime: Runtime,
  app: string,
  options: Record<string, unknown> = {},
  command: CommandOptions = {},
): Promise<ServerProcess> {
  const port = freePort()
  const work = mkdtempSync(join(tmpdir(), `fyrqo-${runtime}-`))
  folders.add(work)
  const script = join(work, 'server.ts')
  const { serve: start, command: runs } = HOSTS[runtime]
  writeFileSync(
    script,
    `import { ${start} } from ${JSON.stringify(join(hosts, `${runtime}.ts`))}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const me = process.pid + ${runtime === 'deno' ? "'-' + crypto.randomUUID()" : "''"}
const app = ${app}
const served = (request, platform) =>
  request.url.endsWith('/pid') ? new Response(me) : app(request, platform)
globalThis.running = await ${start}(Object.assign(served, app), ${JSON.stringify({ port, host: '127.0.0.1', ...options })})
`,
  )
  // Node and Deno run it bundled, as their adapters ship it.
  let entry = script
  if (runtime !== 'bun') {
    const built = await Bun.build({
      entrypoints: [script],
      outdir: work,
      target: 'node',
      naming: 'server.mjs',
      define: { 'import.meta.env.DEV': 'false' },
    })
    if (!built.success) throw new Error(`the bundle failed: ${built.logs.join('\n')}`)
    entry = join(work, 'server.mjs')
  }
  const proc = runCommand([...(command.run ?? runs), entry], {
    cwd: work,
    ...command,
    env: { DENO_NO_UPDATE_CHECK: '1', ...command.env },
  })
  const url = `http://127.0.0.1:${port}`
  return {
    ...proc,
    port,
    url,
    async pids(count) {
      const pids = new Set<string>()
      await until(async () => {
        try {
          const r = await fetch(`${url}/pid`, { headers: { connection: 'close' } })
          if (r.ok) pids.add(await r.text())
        } catch {}
        return pids.size >= count
      })
      return pids
    },
  }
}
