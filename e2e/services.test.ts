/**
 * examples/services end to end (RFC 0031 §3): `fyrqo dev` serves every service on one port, by prefix and by host,
 * and a service that fails to build leaves the others serving; `fyrqo build` and `fyrqo start` run each built
 * service on its own port, and the web service calls billing over HTTP. On a copy of the example, so its sources are
 * never touched.
 */
import { afterAll, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const cli = join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts')
const app = mkdtempSync(join(tmpdir(), 'fyrqo-services-'))
cpSync(join(root, 'examples', 'services'), app, {
  recursive: true,
  filter: (src) => !/[/\\](node_modules|dist|\.fyrqo)$/.test(src),
})
symlinkSync(join(root, 'examples', 'services', 'node_modules'), join(app, 'node_modules'), 'dir')
// The example's tsconfig extends the repository's (`../../tsconfig.json`): from the copy, by its absolute path.
const tsconfig = join(app, 'tsconfig.json')
writeFileSync(
  tsconfig,
  readFileSync(tsconfig, 'utf8').replace(
    '"../../tsconfig.json"',
    JSON.stringify(join(root, 'tsconfig.json')),
  ),
)
// The built services listen on their configured ports: moved, so a run never meets another's.
const config = join(app, 'fyrqo.config.ts')
writeFileSync(
  config,
  readFileSync(config, 'utf8')
    .replace('port: 3100', 'port: 4981')
    .replace('port: 3101', 'port: 4982')
    .replace('port: 3102', 'port: 4983'),
)
const procs: { kill(): void }[] = []
afterAll(() => {
  for (const p of procs) p.kill()
  rmSync(app, { recursive: true, force: true })
})

async function until(check: () => Promise<boolean>, tries = 200): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await check().catch(() => false)) return
    await Bun.sleep(100)
  }
  throw new Error('timed out')
}

test('fyrqo dev: one port, a prefix or host per service; a broken one leaves the others serving', async () => {
  const port = 4980
  const origin = `http://127.0.0.1:${port}`
  // Hold the second service at startup. The first must already answer and own only its routes.
  const gate = Promise.withResolvers<void>()
  const waiting = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch() {
      await gate.promise
      return new Response('ok')
    },
  })
  const hooks = join(app, 'services', 'billing', 'hooks.ts')
  const original = readFileSync(hooks, 'utf8')
  writeFileSync(
    hooks,
    original.replace("console.log('billing: ready')", `await fetch('${waiting.url}')`),
  )
  const dev = Bun.spawn(['bun', cli, 'dev', '--port', String(port), '--strict-port'], {
    cwd: app,
    stdout: 'ignore',
    // What a failing build or start says, in the test's output.
    stderr: 'inherit',
  })
  procs.push(dev)
  try {
    await until(async () => (await fetch(origin, { headers: { accept: 'text/html' } })).ok)
    expect((await fetch(`${origin}/billing/health`)).status).toBe(503)
    expect((await fetch(origin, { headers: { host: 'billing.localhost' } })).status).toBe(503)
    gate.resolve()
    const search = () => fetch(`${origin}/search/search?q=abc`)
    await until(async () => (await search()).status === 200)
    expect(await (await search()).json()).toEqual({
      service: 'search',
      q: 'abc',
      hits: 3,
      index: 'main',
    })
    const byHost = await fetch(`${origin}/invoices/3`, {
      headers: { host: `billing.localhost:${port}` },
    })
    expect(byHost.headers.get('x-service')).toBe('billing')
    expect((await fetch(`${origin}/search/internal/stats`)).status).toBe(404)
    expect((await fetch(`${origin}/`, { headers: { accept: 'text/html' } })).status).toBe(200)

    const file = join(app, 'services', 'billing', 'routes', 'health', '+server.ts')
    const good = readFileSync(file, 'utf8')
    writeFileSync(file, `${good}\nexport const broken = (`)
    const health = () => fetch(`${origin}/billing/health`)
    await until(async () => (await health()).status === 500)
    expect((await search()).status).toBe(200)
    writeFileSync(file, good)
    await until(async () => (await health()).status === 200)
  } finally {
    gate.resolve()
    waiting.stop(true)
    dev.kill()
    await dev.exited
    writeFileSync(hooks, original)
  }
})

test('fyrqo build and fyrqo start: each service from dist/<name>, on its own port', async () => {
  const build = Bun.spawnSync(['bun', cli, 'build', 'web', 'billing'], {
    cwd: app,
    stdout: 'ignore',
    // What a failing build or start says, in the test's output.
    stderr: 'inherit',
  })
  expect(build.exitCode).toBe(0)
  const start = Bun.spawn(['bun', cli, 'start', 'web', 'billing', '--workers', '1'], {
    cwd: app,
    env: { ...process.env, BILLING_URL: 'http://127.0.0.1:4982' },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  procs.push(start)
  try {
    const call = () => fetch('http://127.0.0.1:4981/api/invoice/9')
    await until(async () => (await call()).status === 200)
    expect(await (await call()).json()).toEqual({
      invoice: { id: '9', cents: 1250, currency: 'EUR' },
      via: 'web',
    })
    expect((await fetch('http://127.0.0.1:4982/docs/api')).status).toBe(200)
  } finally {
    start.kill()
    await start.exited
  }
})
