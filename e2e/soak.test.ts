/**
 * The server soak on Bun and Node (RFC 0017): examples/basic built with each adapter, then `scripts/soak.ts`'s
 * requests, streams and aborted streams; the server's memory must settle, not climb. The Rust binary's soak runs with
 * its parity check (`scripts/rust-parity.ts`).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { bunAdapter } from 'fyrqo/adapters/bun'
import { nodeAdapter } from 'fyrqo/adapters/node'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { prerenderPages } from '../packages/fyrqo/src/cli/prerender.ts'
import { freePort } from '../scripts/local-server.ts'
import { SOAK, settles, describe as soakReadings, type Verdict } from '../scripts/soak.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const outDir = join(root, '.fyrqo', 'soak-test')

async function built(
  adapter: { build: (ctx: never) => Promise<void> },
  dir: string,
): Promise<void> {
  const config = { ...(await loadConfig(root)), adapter: adapter as never, outDir: dir }
  const result = await build(config)
  const prerendered = await prerenderPages(result.serverEntry, result.clientDir, () => {})
  await adapter.build({
    root,
    outDir: dir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    prerendered,
    headers: result.headers,
    log: () => {},
  } as never)
}

/** Starts `command` on a free port, waits until it answers, and runs the soak against it. */
async function soaked(command: string[]): Promise<Verdict> {
  const port = freePort()
  const proc = Bun.spawn(command, {
    env: {
      ...process.env,
      PORT: String(port),
      // One process: the readings are of the process that served the load.
      FYRQO_WORKERS: '1',
      SESSION_SECRET: 'soak-session-key-0123456789abcdef',
    },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  const origin = `http://127.0.0.1:${port}`
  try {
    for (let i = 0; ; i++) {
      try {
        await fetch(`${origin}/_fyrqo/health`)
        break
      } catch {
        if (i > 200) throw new Error(`${command.join(' ')} did not start`)
        await Bun.sleep(50)
      }
    }
    const verdict = await settles(origin, proc.pid)
    // Shown when the check fails: the readings, in MB, tell a climb from noise.
    if (!verdict.settled) console.error(command[0], soakReadings(verdict))
    return verdict
  } finally {
    proc.kill()
    await proc.exited
  }
}

beforeAll(async () => {
  await built(bunAdapter(), join(outDir, 'bun'))
  await built(nodeAdapter(), join(outDir, 'node-app'))
}, 300_000)
afterAll(() => rmSync(outDir, { recursive: true, force: true }))

describe('server soak (RFC 0017)', () => {
  test(`Bun: ${SOAK.requests} requests, one in ${SOAK.abortEvery} aborted mid-stream, and memory settles`, async () => {
    const verdict = await soaked(['bun', join(outDir, 'bun', 'index.js')])
    expect(verdict.rounds[0]?.length ?? 0).toBeGreaterThan(10)
    expect(verdict.settled).toBe(true)
  }, 600_000)

  // CI has Node; a machine without it runs the Bun half.
  const node = Bun.which('node')
  test.skipIf(node === null && !process.env.CI)(
    `Node: ${SOAK.requests} requests, one in ${SOAK.abortEvery} aborted mid-stream, and memory settles`,
    async () => {
      const verdict = await soaked([node ?? 'node', join(outDir, 'node-app', 'node', 'index.js')])
      expect(verdict.rounds[0]?.length ?? 0).toBeGreaterThan(10)
      expect(verdict.settled).toBe(true)
    },
    600_000,
  )
})
