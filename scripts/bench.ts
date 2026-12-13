/**
 * TS vs Rust runtime on the same build of an example: throughput, latency, peak memory and
 * start-up time, for a few dynamic routes. One build gives both servers (`--runtime rust` keeps
 * the TS entry), so they serve identical pages.
 *
 *   bun scripts/bench.ts [exampleDir] [--seconds 5] [--connections 16] [--encoding br,identity] [--no-build]
 *
 * Both servers run with the app's own `serve.json` (compression included), as in production, and each path is
 * measured per `Accept-Encoding` in `--encoding`. The client keeps responses compressed, so decompressing them
 * takes no CPU from the servers.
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
const dir = resolve(
  args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? 'examples/basic',
)
const seconds = flag('seconds', 5)
const connections = flag('connections', 16)
const encodingAt = args.indexOf('--encoding')
const encodings = (encodingAt >= 0 ? (args[encodingAt + 1] ?? '') : 'br,identity')
  .split(',')
  .filter(Boolean)
const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')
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
const { loadConfig } = await import('../packages/fyrqo/src/cli/config.ts')
const { findCrates } = await import('../packages/fyrqo/src/cli/crates.ts')
const config = await loadConfig(dir, 'production', { runtime: 'rust' })
const crates = findCrates(dir, config.backend.crate)
if (crates.some((c) => c.exports.length > 0)) {
  const addon = join(dir, '.fyrqo', 'bench', 'fyrqo-addon.node')
  if (!existsSync(addon)) {
    const { buildAddon } = await import('../packages/fyrqo/src/cli/rust.ts')
    await buildAddon(config, crates, addon, { release: true })
  }
  env.FYRQO_ADDON = addon
}

const TS_SERVER = `
const [dist, port] = process.argv.slice(-2)
const { handler } = await import(dist + '/server/entry.js')
const { serve } = await import(${JSON.stringify(resolve(import.meta.dir, '../packages/fyrqo/src/serve/index.ts'))})
// The options fyrqo-server reads too: the same compression, headers and static files.
const options = JSON.parse(await Bun.file(dist + '/server/serve.json').text())
await serve(handler, { ...options, port: Number(port), host: '127.0.0.1', static: { ...options.static, dir: dist + '/client' } })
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
const paths = basic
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
      const r = await load(`${origin}${path}`, encoding)
      rows.push({
        server: server.name,
        path,
        encoding,
        'req/s': String(r.rps),
        'p50 ms': r.p50.toFixed(2),
        'p99 ms': r.p99.toFixed(2),
        errors: String(r.errors),
      })
    }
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

console.log(
  `\n${dir.replace(`${process.cwd()}/`, '')}: ${seconds}s per route, ${connections} connections, ${Bun.version} vs native\n`,
)
console.table(rows)
