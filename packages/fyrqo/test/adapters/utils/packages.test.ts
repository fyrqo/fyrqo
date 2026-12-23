import { afterAll, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bunAdapter } from '../../../src/adapters/bun/index.ts'
import { denoAdapter } from '../../../src/adapters/deno/index.ts'
import { netlifyAdapter } from '../../../src/adapters/netlify/index.ts'
import { nodeAdapter } from '../../../src/adapters/node/index.ts'
import { bundle } from '../../../src/adapters/utils/index.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** A built server, with or without a package the build copied next to it. */
function built(packages: boolean, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-host-'))
  roots.push(root)
  const copy = {
    'dist/node_modules/@scope/pkg/package.json': '{"name":"@scope/pkg","type":"module"}',
    'dist/node_modules/@scope/pkg/index.js': 'export const at = import.meta.url',
  }
  for (const [file, text] of Object.entries({
    'dist/client/a.txt': 'a',
    'dist/server/entry.js': `${packages ? "import { at } from '@scope/pkg'" : "const at = ''"}
export const handler = () => new Response(at)
export const serveOptions = {}
export const jobs = {}`,
    ...(packages ? copy : {}),
    ...files,
  })) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return {
    root,
    outDir: join(root, 'dist'),
    clientDir: join(root, 'dist/client'),
    serverEntry: join(root, 'dist/server/entry.js'),
    prerendered: [],
    headers: [],
    log: () => {},
  }
}
const CODE = 'import { handler } from __SERVER_ENTRY__\nexport const at = await handler().text()\n'

test('packages next to the server stay imports, and come along to where an adapter puts it', async () => {
  const ctx = built(true)
  const out = join(ctx.root, 'out')
  await bundle(ctx, CODE, out, 'index.js', 'node')
  await bundle(ctx, CODE, out, 'other.js', 'node')
  rmSync(ctx.outDir, { recursive: true })
  for (const file of ['index.js', 'other.js']) {
    const { at } = await import(join(out, file))
    expect(at).toEndWith('/out/node_modules/@scope/pkg/index.js')
  }
})

test('an adapter that writes where packages are installed changes none of them', async () => {
  const ctx = built(true, { 'node_modules/@scope/pkg/index.js': 'installed' })
  await bundle(ctx, CODE, ctx.root, 'server.js', 'node')
  const file = join(ctx.root, 'node_modules/@scope/pkg/index.js')
  expect(readFileSync(file, 'utf8')).toBe('installed')
})

test('native files beside the built server come along too, for a Worker only those of Rust', async () => {
  const files = { 'dist/server/own-abc.node': 'n', 'dist/server/fyrqo-addon.wasm': 'w' }
  for (const [target, expected] of [
    ['node', ['fyrqo-addon.wasm', 'own-abc.node']],
    ['browser', ['fyrqo-addon.wasm']],
  ] as const) {
    const ctx = built(false, files)
    const out = join(ctx.root, 'out')
    await bundle(ctx, CODE, out, 'index.js', target)
    expect(readdirSync(out).sort()).toEqual([...expected, 'index.js'].sort())
  }
})

test('Netlify packs the copies with the function, and none of an earlier build', async () => {
  const functions = '.netlify/functions-internal'
  const old = { [`${functions}/node_modules/old/index.js`]: '' }
  for (const packages of [true, false]) {
    const ctx = built(packages, old)
    await netlifyAdapter().build(ctx)
    const { config } = await import(join(ctx.root, functions, 'fyrqo-server.mjs'))
    expect(config).toEqual({
      path: '/*',
      preferStatic: true,
      ...(packages ? { includedFiles: [`${functions}/node_modules/**`] } : {}),
    })
    expect(existsSync(join(ctx.root, functions, 'node_modules/@scope/pkg/index.js'))).toBe(packages)
    expect(existsSync(join(ctx.root, functions, 'node_modules/old'))).toBe(false)
  }
})

test('a start file sends a prerendered endpoint as its answer was', async () => {
  const feed = { 'content-type': 'application/rss+xml', 'x-own': '$& 1' }
  const ctx = built(false, {
    'dist/client/feed': '<rss/>',
    'dist/server/serve.json': JSON.stringify({ static: { endpoints: { '/feed': feed } } }),
  })
  for (const adapter of [bunAdapter(), nodeAdapter(), denoAdapter()]) await adapter.build(ctx)
  expect(readFileSync(join(ctx.outDir, 'deno/server.js'), 'utf8')).toContain('$& 1')
  // Bun runs Node's too.
  for (const file of ['index.js', 'node/index.js']) {
    const args = [process.execPath, join(ctx.outDir, file), '--port', '0', '--host', '127.0.0.1']
    const server = Bun.spawn(args, { stdout: 'pipe' })
    const { value } = await server.stdout.getReader().read()
    const url = /http:\S+/.exec(new TextDecoder().decode(value))?.[0]
    const { headers } = await fetch(new URL('/feed', url))
    server.kill('SIGKILL')
    expect([headers.get('content-type'), headers.get('x-own')]).toEqual(Object.values(feed))
    await server.exited
  }
})

test('Deno finds the copies: it wants a package.json beside them', async () => {
  for (const packages of [true, false]) {
    const ctx = built(packages)
    await denoAdapter().build(ctx)
    expect(existsSync(join(ctx.outDir, 'deno/package.json'))).toBe(packages)
    expect(existsSync(join(ctx.outDir, 'deno/node_modules/@scope/pkg'))).toBe(packages)
  }
})
