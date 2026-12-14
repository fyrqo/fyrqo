/**
 * TS vs Rust runtime on the same build of an example: throughput, latency, peak memory and
 * start-up time, for a few dynamic routes. One build gives both servers (`--runtime rust` keeps
 * the TS entry), so they serve identical pages.
 *
 *   bun scripts/bench.ts [exampleDir] [--seconds 5] [--connections 16] [--encoding br,identity] [--no-build]
 *                        [--root <checkout>] [--json] [--outbound [ms]]
 *
 * `--root` builds and serves with another checkout's framework (its example, CLI and server), which
 * `scripts/bench-compare.ts --suite server` compares with this one. `--json` prints each measure, lower is better:
 * milliseconds per request, p99, start-up and peak memory.
 *
 * Both servers run with the app's own `serve.json` (compression included), as in production, and each path is
 * measured per `Accept-Encoding` in `--encoding`. The client keeps responses compressed, so decompressing them
 * takes no CPU from the servers.
 *
 * `--outbound` measures `fetch` in server code instead (RFC 0025, examples/basic's `/api/upstream`): a loader that
 * makes one call and one that makes eight at once, against a local upstream that answers after `ms` (default 20),
 * and how many connections each server opened to it (the pool reuses them: a handful, not one per call).
 *
 * Numbers depend on the machine; compare the two columns, not across machines. The load
 * generator runs in this process, so it takes the same share of CPU from both servers, and on
 * fast routes it is the limit: use a dedicated tool (oha, wrk) on a second machine for absolutes.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const flag = (name: string, def: number): number => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? Number(args[i + 1]) : def
}
const outboundAt = args.indexOf('--outbound')
const outboundDelay =
  outboundAt >= 0 && /^\d+$/.test(args[outboundAt + 1] ?? '') ? Number(args[outboundAt + 1]) : 20
const valued = new Set([
  '--seconds',
  '--connections',
  '--encoding',
  '--root',
  ...(outboundAt >= 0 && outboundDelay !== 20 ? ['--outbound'] : []),
])
const rootAt = args.indexOf('--root')
const repo = resolve(rootAt >= 0 ? (args[rootAt + 1] ?? '') : join(import.meta.dir, '..'))
const dir = resolve(
  args.find((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? '')) ??
    join(repo, 'examples', 'basic'),
)
const json = args.includes('--json')
const seconds = flag('seconds', 5)
const connections = flag('connections', 16)
const encodingAt = args.indexOf('--encoding')
const encodings = (
  encodingAt >= 0 ? (args[encodingAt + 1] ?? '') : outboundAt >= 0 ? 'identity' : 'br,identity'
)
  .split(',')
  .filter(Boolean)
const cli = join(repo, 'packages', 'fyrqo', 'bin', 'fyrqo.ts')
const dist = join(dir, 'dist')

if (!args.includes('--no-build')) {
  const b = Bun.spawnSync(['bun', cli, 'build', '--runtime', 'rust'], {
    cwd: dir,
    stdout: 'ignore',
    stderr: 'inherit',
  })
  if (b.exitCode !== 0) process.exit(b.exitCode ?? 1)
}

// The TS server reaches `rust:` crates through the Node-API addon, like in dev.
const env: Record<string, string> = { ...(process.env as Record<string, string>), FYRQO_DIST: dist }
// examples/basic has sessions: the keys a deployed app has (`scripts/rust-parity.ts` sets the same).
env.SESSION_SECRET ??= 'bench-session-key-0123456789abcdef'
const { loadConfig }: typeof import('../packages/fyrqo/src/cli/config.ts') = await import(
  join(repo, 'packages/fyrqo/src/cli/config.ts')
)
const { findCrates }: typeof import('../packages/fyrqo/src/cli/crates.ts') = await import(
  join(repo, 'packages/fyrqo/src/cli/crates.ts')
)
const config = await loadConfig(dir, 'production', { runtime: 'rust' })
const crates = findCrates(dir, config.backend.crate)
if (crates.some((c) => c.exports.length > 0)) {
  const addon = join(dir, '.fyrqo', 'bench', 'fyrqo-addon.node')
  if (!existsSync(addon)) {
    const { buildAddon }: typeof import('../packages/fyrqo/src/cli/rust.ts') = await import(
      join(repo, 'packages/fyrqo/src/cli/rust.ts')
    )
    await buildAddon(config, crates, addon, { release: true })
  }
  env.FYRQO_ADDON = addon
}

/** `--outbound`: the upstream, in its own process, counting the connections it is opened. */
const UPSTREAM = `
const delay = Number(process.argv.at(-1))
const ports = new Set()
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req, s) {
  if (new URL(req.url).pathname === '/connections') return Response.json(ports.size)
  ports.add(s.requestIP(req)?.port)
  await Bun.sleep(delay)
  return Response.json({ items: [1, 2, 3] })
} })
console.log(server.port)
`
let upstream: Bun.Subprocess<'ignore', 'pipe', 'inherit'> | undefined
if (outboundAt >= 0) {
  upstream = Bun.spawn(['bun', '-e', UPSTREAM, String(outboundDelay)], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  // Its first line is its port; the process goes on serving.
  const first = await upstream.stdout.getReader().read()
  env.UPSTREAM_URL = `http://127.0.0.1:${new TextDecoder().decode(first.value).trim()}`
}
/** Connections the upstream has been opened so far. */
const upstreamConnections = async (): Promise<number> =>
  Number(await (await fetch(`${env.UPSTREAM_URL}/connections`)).text())

const TS_SERVER = `
const [dist, port] = process.argv.slice(-2)
const { handler } = await import(dist + '/server/entry.js')
const { serve } = await import(${JSON.stringify(join(repo, 'packages/fyrqo/src/serve/index.ts'))})
// The options fyrqo-server reads too: the same compression, headers and static files.
const options = JSON.parse(await Bun.file(dist + '/server/serve.json').text())
// The process's variables as \`env\`, as the adapters give them (\`UPSTREAM_URL\` for --outbound).
await serve(handler, { ...options, env: { ...process.env, ...options.env }, workers: 1, port: Number(port), host: '127.0.0.1', static: { ...options.static, dir: dist + '/client' } })
`

interface Server {
  name: string
  start: (port: number) => Bun.Subprocess
}
const servers: Server[] = [
  {
    name: 'ts (bun)',
    start: (port) =>
      Bun.spawn(['bun', '-e', TS_SERVER, dist, String(port)], {
        env,
        stdout: 'ignore',
        stderr: 'inherit',
      }),
  },
  {
    name: 'rust',
    start: (port) =>
      Bun.spawn([join(dist, 'server', 'app'), '--port', String(port), '--host', '127.0.0.1'], {
        env,
        stdout: 'ignore',
        stderr: 'inherit',
      }),
  },
]

const basic = dir.endsWith(join('examples', 'basic'))
const paths =
  outboundAt >= 0
    ? ['/api/upstream?path=/json', '/api/upstream?path=/eight']
    : basic
      ? ['/', '/news', '/api/users/1b4e28ba-2fa1-11d2-883f-0016d3cca427']
      : ['/', '/greet/Ada', '/api/hello?name=Ada']

/** Peak resident memory (Linux), in MB. */
function peakRss(pid: number): number | undefined {
  try {
    const m = /VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))
    return m ? Math.round(Number(m[1]) / 1024) : undefined
  } catch {
    return undefined
  }
}

async function load(
  url: string,
  encoding: string,
): Promise<{ rps: number; p50: number; p99: number; errors: number }> {
  const times: number[] = []
  let errors = 0
  const end = performance.now() + seconds * 1000
  await Promise.all(
    Array.from({ length: connections }, async () => {
      while (performance.now() < end) {
        const t = performance.now()
        try {
          const r = await fetch(url, {
            headers: { accept: 'text/html', 'accept-encoding': encoding },
            decompress: false,
          })
          await r.arrayBuffer()
          if (r.status >= 500) errors++
        } catch {
          errors++
        }
        times.push(performance.now() - t)
      }
    }),
  )
  times.sort((a, b) => a - b)
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0
  return { rps: Math.round(times.length / seconds), p50: at(0.5), p99: at(0.99), errors }
}

type Row = Record<string, string>
const rows: Row[] = []
/** `--json`: each measure by name, lower is better. */
const measures: Record<string, number> = {}
for (const server of servers) {
  const port = 40_000 + Math.floor(Math.random() * 10_000)
  const origin = `http://127.0.0.1:${port}`
  const t0 = performance.now()
  const proc = server.start(port)
  let startMs = 0
  for (let i = 0; ; i++) {
    try {
      await fetch(`${origin}/`)
      startMs = performance.now() - t0
      break
    } catch {
      if (i > 400) throw new Error(`${server.name} did not start`)
      await Bun.sleep(10)
    }
  }
  try {
    for (const [path, encoding] of paths.flatMap((p) => encodings.map((e) => [p, e] as const))) {
      await load(`${origin}${path}`, encoding) // warm-up (JIT, caches), not counted
      const opened = upstream ? await upstreamConnections() : 0
      const r = await load(`${origin}${path}`, encoding)
      const reused = upstream
        ? `, ${(await upstreamConnections()) - opened} new upstream connections`
        : ''
      // A comparison of servers that fail is no comparison: errors end it.
      if (json && r.errors > 0) throw new Error(`${server.name} ${path}: ${r.errors} errors`)
      measures[`${server.name} ${path} ${encoding}: ms per request`] = 1000 / Math.max(1, r.rps)
      measures[`${server.name} ${path} ${encoding}: p99 ms`] = r.p99
      rows.push({
        server: server.name,
        path,
        encoding,
        'req/s': String(r.rps),
        'p50 ms': r.p50.toFixed(2),
        'p99 ms': r.p99.toFixed(2),
        errors: `${r.errors}${reused}`,
      })
    }
    measures[`${server.name}: start ms`] = startMs
    const peak = peakRss(proc.pid)
    if (peak !== undefined) measures[`${server.name}: peak MB`] = peak
    rows.push({
      server: server.name,
      path: '(start, peak memory)',
      encoding: '',
      'req/s': '',
      'p50 ms': `${startMs.toFixed(0)} ms`,
      'p99 ms': `${peakRss(proc.pid) ?? '?'} MB`,
      errors: '',
    })
  } finally {
    proc.kill()
    await proc.exited
  }
}

upstream?.kill()
if (json) {
  console.log(JSON.stringify(measures))
  process.exit(0)
}
console.log(
  `\n${dir.replace(`${process.cwd()}/`, '')}: ${seconds}s per route, ${connections} connections, ${Bun.version} vs native\n`,
)
console.table(rows)
