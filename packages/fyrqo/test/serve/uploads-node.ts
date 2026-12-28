// Runs in real Node: how much one HTTP/2 connection may send before the app has read it (`limits.unreadBytes`).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:http2'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serveNode } from '../../src/serve/hosts/node.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-uploads-'))
const cert = join(dir, 'cert.pem')
const key = join(dir, 'key.pem')
const made = spawnSync('openssl', [
  ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
  ...['-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'],
])
assert.equal(made.status, 0, String(made.stderr))

/** What a client may send on one request, and on all of its connection. */
async function windows(limits: { unreadBytes?: number }): Promise<(number | undefined)[]> {
  const running = await serveNode(async () => new Response('ok'), {
    port: 0,
    host: '127.0.0.1',
    shutdown: { signals: false },
    tls: { cert, key, http3: false, reload: 0 },
    limits,
  })
  const session = connect(`https://127.0.0.1:${running.port}`, { rejectUnauthorized: false })
  const stream = session.request({ ':path': '/' })
  await new Promise((done, fail) => stream.once('close', done).once('error', fail).resume())
  const all = [session.remoteSettings.initialWindowSize, session.state.remoteWindowSize]
  session.destroy()
  await running.stop()
  return all
}

try {
  assert.deepEqual(await windows({}), [8_388_608, 8_388_608])
  assert.deepEqual(await windows({ unreadBytes: 1_000_000 }), [1_000_000, 1_000_000])
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log('ok')
