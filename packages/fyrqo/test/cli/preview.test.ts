import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '#serve'
import { loadConfig } from '../../src/cli/config.ts'
import { hostCompression } from '../../src/cli/preview.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-preview-'))
writeFileSync(join(dir, 'styles.css'), `.a{color:red}${'.b{color:blue}'.repeat(200)}`)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('multi-service preview retries actual binds even with a deployment PORT and honors strict mode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-preview-ports-'))
  const blocker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('busy') })
  const busy = String(blocker.port)
  const run = (...args: string[]) =>
    Bun.spawn([process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts'), 'preview', ...args], {
      cwd: root,
      env: { ...process.env, PORT: busy },
      stdout: 'pipe',
      stderr: 'pipe',
    })
  try {
    writeFileSync(
      join(root, 'fyrqo.config.ts'),
      `export default {port: ${Number(busy) - 1}, services: {
      first: { entry:'first/server.ts' }, second: {entry:'second/server.ts', port:${busy}}
    }}`,
    )
    for (const name of ['first', 'second']) {
      mkdirSync(join(root, name))
      writeFileSync(join(root, name, 'server.ts'), 'export default {}')
      const out = join(root, 'dist', name, 'server')
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'entry.js'), `export const handler=()=>new Response('${name}')`)
    }
    const strict = run('first', '--strict-port')
    const end = setTimeout(() => strict.kill(), 5000)
    try {
      const code = await strict.exited
      if (code !== 1)
        throw new Error(
          `Expected a busy port error, got ${code} with ${await new Response(strict.stdout).text()}`,
        )
      expect(await new Response(strict.stderr).text()).toContain('is in use')
    } finally {
      clearTimeout(end)
    }
    const proc = run()
    const timer = setTimeout(() => proc.kill(), 6000)
    try {
      let log = ''
      for await (const chunk of proc.stdout) {
        log += new TextDecoder().decode(chunk)
        if (log.match(/http:\/\//g)?.length === 2) break
      }
      for (const name of ['first', 'second']) {
        const url = log.match(new RegExp(`preview ${name} at (http://[^ ]+?/)\\s`))?.[1]
        if (!url) throw new Error(`Preview did not start: ${log}`)
        expect(new URL(url).port).not.toBe(busy)
        expect(await (await fetch(url)).text()).toBe(name)
      }
    } finally {
      clearTimeout(timer)
      proc.kill()
      await proc.exited
    }
  } finally {
    blocker.stop(true)
    rmSync(root, { recursive: true, force: true })
  }
}, 15000)

describe('the static preview serves files as a static host does', () => {
  /** The `content-encoding` of a stylesheet the static preview serves when `server.compression` is `set`. */
  const encoding = async (root: string): Promise<string | null> => {
    const config = await loadConfig(root, 'preview')
    const s = createServer(() => new Response('', { status: 404 }), {
      compression: hostCompression(config.server.compression),
      static: { dir },
    })
    const res = await s.fetch(
      new Request('http://x/styles.css', { headers: { 'accept-encoding': 'gzip, br' } }),
    )
    return res.headers.get('content-encoding')
  }
  /** A project whose config sets `server` to `server`. */
  const project = (server: string): string => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-preview-app-'))
    roots.push(root)
    writeFileSync(join(root, 'fyrqo.config.ts'), `export default { server: ${server} }\n`)
    return root
  }
  const roots: string[] = []
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true })
  })
  test('compressed when `server.compression` (the setting of `fyrqo serve`) is not set', async () => {
    expect(await encoding(project('{}'))).toBe('br')
  })
  test('not compressed when the app sets `server.compression: false`', async () => {
    expect(await encoding(project('{ compression: false }'))).toBeNull()
  })
  test("the app's own settings are kept", () => {
    expect(hostCompression(undefined)).toBe(true)
    expect(hostCompression(false)).toBe(false)
    expect(hostCompression({ enabled: false })).toEqual({ enabled: false })
    expect(hostCompression({ minBytes: 2048 })).toEqual({ minBytes: 2048 })
  })
})
