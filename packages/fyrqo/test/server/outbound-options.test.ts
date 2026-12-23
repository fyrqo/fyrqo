import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, type Row } from './outbound-options.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-fetch-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** A throwaway certificate for 127.0.0.1, made by `openssl`; without it the `tls` cases are left out. */
function certificate(): { cert?: string; key?: string } {
  const [cert, key] = [join(dir, 'cert.pem'), join(dir, 'key.pem')]
  const made = Bun.spawnSync(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
    ]
      .concat(['-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'])
      .concat(['-addext', 'subjectAltName=IP:127.0.0.1']),
    { stderr: 'ignore' },
  )
  return made.exitCode === 0
    ? { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') }
    : {}
}

/** Every case gives through the wrapper what it gives with the platform's `fetch`. */
const same = (rows: Row[]): void =>
  expect(Object.fromEntries(rows.map(([name, , wrapper]) => [name, wrapper]))).toEqual(
    Object.fromEntries(rows.map(([name, platform]) => [name, platform])),
  )

test('each option does what it does with the fetch of Bun', async () => {
  const rows = await compare({ ...certificate(), socket: join(dir, 'fetch.sock') })
  expect(rows.length).toBeGreaterThan(100)
  // Bun 1.4 leaves the socket after a redirect to another origin, later ones and the wrapper stay on it.
  const stays = Bun.semver.satisfies(Bun.version, '>=1.5.0')
  same(rows.filter(([name]) => stays || !name.startsWith('unix, after a redirect')))
})

test('each option does what it does with the fetch of Node', async () => {
  const built = await Bun.build({
    target: 'node',
    entrypoints: [join(import.meta.dir, 'outbound-node.ts')],
  })
  const [bundle] = built.outputs
  if (!bundle || !built.success) throw new Error(built.logs.join('\n'))
  const node = Bun.spawn([Bun.which('node') ?? 'node', '--input-type=module'], {
    stdin: Buffer.from(await bundle.arrayBuffer()),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err] = await Promise.all([
    new Response(node.stdout).text(),
    new Response(node.stderr).text(),
  ])
  expect(await node.exited, err).toBe(0)
  const rows = JSON.parse(out) as Row[]
  expect(rows.length).toBeGreaterThan(100)
  same(rows)
})
