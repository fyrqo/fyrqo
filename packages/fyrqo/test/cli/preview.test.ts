import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from '#serve'
import { loadConfig } from '../../src/cli/config.ts'
import { thisSystem } from '../../src/cli/languages/systems.ts'
import { hostCompression } from '../../src/cli/preview.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-preview-'))
writeFileSync(join(dir, 'styles.css'), `.a{color:red}${'.b{color:blue}'.repeat(200)}`)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const preview = (root: string, busy: string, ...args: string[]) =>
  Bun.spawn([process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts'), 'preview', ...args], {
    cwd: root,
    env: { ...process.env, PORT: busy },
    stdout: 'pipe',
    stderr: 'pipe',
  })

test('multi-service preview retries actual binds even with a deployment PORT and honors strict mode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-preview-ports-'))
  const blocker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('busy') })
  const busy = String(blocker.port)
  const run = (...args: string[]) => preview(root, busy, ...args)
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

test('preview selects the custom static output, serves Brotli and rejects an unrelated server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-preview-static-'))
  const source = join(import.meta.dir, '../../src/adapters/static/index.ts')
  const blocker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('busy') })
  const custom = 'site/export'
  const busy = String(blocker.port)
  const run = () => preview(root, busy, '--port', busy)
  try {
    writeFileSync(
      join(root, 'fyrqo.config.ts'),
      `import { staticAdapter } from ${JSON.stringify(source)}
export default { app: { trailingSlash: 'always' }, adapter: staticAdapter({ dir: '${custom}' }) }`,
    )
    for (const name of [custom, 'static', 'server'])
      mkdirSync(join(root, 'dist', name), { recursive: true })
    mkdirSync(join(root, 'dist', custom, 'about'))
    writeFileSync(join(root, 'dist', custom, 'about', 'index.html'), 'About')
    const style = '.custom{color:blue}'.repeat(500)
    writeFileSync(join(root, 'dist', custom, 'styles.css'), style)
    writeFileSync(join(root, 'dist/static/styles.css'), 'stale')
    writeFileSync(join(root, 'dist/server/entry.js'), "throw new Error('server imported')")
    const proc = run()
    const timer = setTimeout(() => proc.kill(), 6000)
    try {
      let log = ''
      for await (const chunk of proc.stdout) {
        log += new TextDecoder().decode(chunk)
        if (log.includes('http://')) break
      }
      const origin = log.match(/http:\/\/[^ ]+?\//)?.[0]
      if (!origin) throw new Error(`Preview failed: ${log}`)
      expect(new URL(origin).port).not.toBe(String(blocker.port))
      const response = await fetch(new URL('styles.css', origin), {
        headers: { 'accept-encoding': 'br' },
      })
      expect(response.headers.get('content-encoding')).toBe('br')
      expect(await response.text()).toBe(style)
      // With `trailingSlash: 'always'` a page is the index of its folder.
      expect(await (await fetch(new URL('about/', origin))).text()).toBe('About')
      const bare = await fetch(new URL('about', origin), { redirect: 'manual' })
      expect([bare.status, bare.headers.get('location')]).toEqual([308, '/about/'])
      // A build beside it: the next answer has the headers of that build, whose policy names the new scripts.
      for (const name of ['first', 'second']) {
        const rules = [{ path: '/*', set: { 'x-build': name } }]
        writeFileSync(
          join(root, 'dist/server/serve.json'),
          JSON.stringify({ static: { headers: rules } }),
        )
        await Bun.sleep(20)
        expect((await fetch(new URL('about/', origin))).headers.get('x-build')).toBe(name)
      }
    } finally {
      clearTimeout(timer)
      proc.kill()
      await proc.exited
    }
    rmSync(join(root, 'dist', custom), { recursive: true })
    const missing = run()
    const end = setTimeout(() => missing.kill(), 5000)
    try {
      expect(await missing.exited).toBe(1)
      expect(await new Response(missing.stderr).text()).toContain('No static build')
    } finally {
      clearTimeout(end)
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

test('a build for another system is not started, and the error says so', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-preview-system-'))
  try {
    const system = thisSystem() === 'windows-arm64' ? 'linux-x64' : 'windows-arm64'
    writeFileSync(
      join(root, 'fyrqo.config.ts'),
      `export default { backend: { system: '${system}' } }`,
    )
    const proc = preview(root, '0')
    expect(await proc.exited).toBe(1)
    expect(await new Response(proc.stderr).text()).toContain(`This build is for ${system}, and`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
