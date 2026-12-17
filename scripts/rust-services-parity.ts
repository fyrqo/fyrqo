/**
 * TS ↔ Rust parity of services (RFC 0031 §3): builds the services of an example whose `runtime` is `rust` (each into
 * `dist/<name>/`), then sends the same requests to each one's TS handler (from the same build) and its native binary,
 * and compares status, content type, body and the headers its hooks and plugins set. A service's hooks, plugins and
 * route lists must behave alike on both. Run: bun scripts/rust-services-parity.ts [exampleDir]
 */
import { join, resolve } from 'node:path'
import { startLocal } from './local-server.ts'

const dir = resolve(process.argv[2] ?? 'examples/services')
const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')
const { loadConfig } = await import('../packages/fyrqo/src/cli/config.ts')
const app = await loadConfig(dir, 'production')
const rust = Object.entries(app.services)
  .filter(([, s]) => s.runtime === 'rust')
  .map(([name]) => name)
if (rust.length === 0) {
  console.error(`${dir}: no service with runtime 'rust'`)
  process.exit(1)
}

const b = Bun.spawnSync(['bun', cli, 'build', ...rust], {
  cwd: dir,
  stdout: 'inherit',
  stderr: 'inherit',
})
if (b.exitCode !== 0) process.exit(b.exitCode ?? 1)

/** The requests each service answers alike, and the headers its hooks and plugins set. */
const CASES: Record<string, { paths: string[]; headers: string[] }> = {
  search: {
    paths: ['/search?q=abc', '/search', '/internal/stats', '/nope', '/openapi.json'],
    headers: ['x-service', 'x-search-hooks'],
  },
}

interface Seen {
  status: number
  type: string
  body: string
  headers: Record<string, string | null>
}

const seen = async (r: Response, headers: string[]): Promise<Seen> => ({
  status: r.status,
  type: r.headers.get('content-type') ?? '',
  body: await r.text(),
  headers: Object.fromEntries(headers.map((h) => [h, r.headers.get(h)])),
})

type Handler = (r: Request) => Promise<Response>

/** A built server entry: it exports the request handler. */
const isHandlerModule = (m: unknown): m is { handler: Handler } =>
  typeof m === 'object' && m !== null && 'handler' in m && typeof m.handler === 'function'

let failures = 0
for (const name of rust) {
  const dist = join(dir, 'dist', name)
  const cases = CASES[name] ?? { paths: ['/', '/nope'], headers: [] }
  const built: unknown = await import(join(dist, 'server', 'entry.js'))
  const handler = isHandlerModule(built) ? built.handler : undefined
  if (!handler) throw new Error(`${dist}/server/entry.js exports no handler`)
  const { proc, origin } = await startLocal(
    `the Rust server of ${name}`,
    (p) =>
      Bun.spawn([join(dist, 'server', 'app'), '--port', String(p), '--host', '127.0.0.1'], {
        env: { ...process.env, FYRQO_DIST: dist },
        stdout: 'pipe',
        stderr: 'inherit',
      }),
    '/_fyrqo/health',
  )
  try {
    for (const path of cases.paths) {
      const ts = await seen(await handler(new Request(`http://localhost${path}`)), cases.headers)
      const rs = await seen(await fetch(`${origin}${path}`), cases.headers)
      const same = JSON.stringify(ts) === JSON.stringify(rs)
      console.log(`${same ? '✓' : '✗'} ${name} GET ${path} ${ts.status}`)
      if (!same) {
        failures++
        console.log(`    ts:   ${JSON.stringify(ts)}\n    rust: ${JSON.stringify(rs)}`)
      }
    }
  } finally {
    proc.kill()
  }
}
if (failures > 0) {
  console.error(`\n${failures} difference${failures === 1 ? '' : 's'} between the runtimes`)
  process.exit(1)
}
console.log(`\nservices parity: ${rust.join(', ')} answer alike on both runtimes`)
