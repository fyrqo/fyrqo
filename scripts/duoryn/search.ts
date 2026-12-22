/** Internal end-to-end trial for RFC 0030. The public runtime list stays unchanged. */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { hooksModule } from '../../packages/fyrqo/src/cli/app-types.ts'
import { build } from '../../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../../packages/fyrqo/src/cli/config.ts'
import { PortableError } from '../../packages/fyrqo/src/compiler/rust/errors.ts'
import { scanRoutes } from '../../packages/fyrqo/src/router/scan.ts'
import { startLocal } from '../local-server.ts'
import { emitEndpoint, type Hooks, Module, quote } from './lower.ts'
import { pageTrial } from './ssr.ts'

const root = resolve(import.meta.dir, '../../examples/services')
const compiler = resolve(
  process.env.DUORYN ?? join(import.meta.dir, '../../../../Duoryn/duoryn/duoryn'),
)
const packages = resolve(process.env.DUORYN_PACKAGES ?? join(compiler, '../../duoryn-packages'))
const read = (file: string) => new Module(file, readFileSync(file, 'utf8'))
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

function compile(args: string[]) {
  const result = Bun.spawnSync([compiler, ...args], { stderr: 'inherit' })
  if (result.exitCode !== 0) throw new Error(`Duoryn failed ${args[0]}`)
}

function stamp(headers: Hooks['headers'], options: unknown) {
  if (
    typeof options !== 'object' ||
    !options ||
    !('service' in options) ||
    typeof options.service !== 'string'
  )
    throw new Error('Expected the stamp plugin service option')
  headers.push(['x-service', options.service])
}

function byteQueries() {
  const encoded = (n: number) => `%${n.toString(16).padStart(2, '0')}`
  const values = Array.from({ length: 256 }, (_, i) => encoded(i))
  let seed = 71212
  for (let i = 0; i < 128; i++) {
    let value = ''
    for (let j = 0; j < (i % 19) + 1; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      value += encoded(seed >>> 24)
    }
    values.push(value)
  }
  return values.map((value) => `/search?q=${value}`)
}

async function compareSearch(origin: string, handler: (req: Request) => Promise<Response>) {
  const samples = [
    '/search?q=abc',
    '/search',
    '/search?q=A%F0%9F%98%80B',
    '/search?%71=a+b%26c&q=ignored',
    '/search?q=%FF',
    '/search?q=%22%5C',
    '/search?q=%0A',
    '/internal/stats',
    '/nope',
    '/openapi.json',
  ]
  const generated = byteQueries()
  async function compare(path: string, method: string) {
    const reference = await handler(new Request(`http://localhost${path}`, { method }))
    const native = await fetch(origin + path, { method })
    const label = `${method} ${path}`
    assert.equal(native.status, reference.status, label)
    for (const header of ['content-type', 'x-service', 'x-search-hooks', 'allow']) {
      const value = reference.headers.get(header)
      // The native Response requires a media type, even when Fyrqo omits it.
      if (header === 'content-type' && reference.status === 405) {
        assert.equal(value, null)
        assert.equal(native.headers.get(header), 'text/plain; charset=utf-8')
      } else assert.equal(native.headers.get(header), value, `${label} ${header}`)
    }
    assert.equal(await native.text(), await reference.text(), label)
  }
  for (const path of [...samples, ...generated]) await compare(path, 'GET')
  console.log('PASS GET', samples.length, 'encoded query bytes', generated.length)
  const methods = ['HEAD', 'OPTIONS', 'PUT', 'POST', 'DELETE', 'PATCH']
  const urls = ['/search?q=abc', '/openapi.json', '/nope']
  for (const method of methods) {
    for (const path of urls) await compare(path, method)
  }
  console.log(
    'PASS method checks',
    methods.length * urls.length,
    '(explicit native 405 content type)',
  )
}

async function trial(dir: string) {
  const config = await loadConfig(root, 'production', {}, 'search')
  if (!config.portable || config.backend.cors || config.app.rules)
    throw new Error('The trial needs portable endpoints without CORS or route rules')
  const scan = await scanRoutes(config.routesDir, {
    apiBase: config.api.base,
    routes: config.backend.routes,
  })
  const hooks = hooksModule(config.hooksFile)
  if (!hooks) throw new Error('Missing service hooks')
  const context = read(hooks).hooks()
  for (const plugin of config.plugins) {
    if (plugin.name !== 'stamp' || plugin.rust?.plugin !== 'search_server::stamp')
      throw new Error(`Missing Duoryn plugin implementation for ${plugin.name}`)
    stamp(context.headers, plugin.rust.options)
  }
  const lines = ['use http', 'use webtext', 'fn route(req: Request) -> Response uses net {']
  for (const r of scan.routes) {
    if (!r.endpoint || r.page || r.layouts.length || !/^\/[\w/-]+$/.test(r.pattern))
      throw new Error(`Expected a static endpoint path, found ${r.id}`)
    const endpoint = read(r.endpoint).endpoint(context)
    lines.push(`if req.path == ${quote(r.pattern)} {`, emitEndpoint(endpoint, context.headers), '}')
  }
  // The production build supplies the same generated OpenAPI document and
  // an independent TS handler. Only the native executable is launched below.
  const reference = await build(
    { ...config, workDir: join(dir, 'work') },
    { outDir: join(dir, 'reference'), inProcess: true },
  )
  if (reference.headers.some((h) => h.remove.length || Object.keys(h.set).length))
    throw new Error('Header rules need a native implementation')
  for (const item of reference.builtins) {
    lines.push(
      'if (req.method == "GET" || req.method == "HEAD") && req.path == ' +
        quote(item.path) +
        ' { return Response { status: 200, contentType: ' +
        quote(item.type) +
        ', body: ' +
        quote(item.body) +
        ' } }',
    )
  }
  lines.push(
    `return apiJson(404, ${quote(JSON.stringify({ status: 404, message: 'Not found' }))})`,
    '}',
  )
  const { handler } = await import(reference.serverEntry)
  if (typeof handler !== 'function') throw new Error('Missing server handler')
  await nativeTrial(join(dir, 'native'), lines, '/search', async (origin) => {
    await compareSearch(origin, handler)
  })
  const page = await pageTrial(dir)
  await nativeTrial(join(dir, 'page'), page.lines, '/', async (origin) => {
    assert.equal((await fetch(`${origin}/nope`)).status, 404)
    const post = await fetch(origin, { method: 'POST' })
    assert.equal(post.status, 405)
    assert.equal(post.headers.get('allow'), 'GET')
    const head = await fetch(origin, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(await head.text(), '')
    for (const q of ['', '<script>alert("q")</script>', '"&<>\'', 'A😀B', 'x\ny']) {
      const response = await fetch(`${origin}/?q=${encodeURIComponent(q)}`)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
      assert.equal(await response.text(), page.render(q))
      console.log('PASS SSR', JSON.stringify(q))
    }
  })
}

async function nativeTrial(
  server: string,
  lines: string[],
  path: string,
  test: (origin: string) => Promise<void>,
) {
  mkdirSync(server)
  const app = join(server, 'app')
  const entry = join(server, 'main.duo')
  copyFileSync(join(packages, 'webtext/src/lib.duo'), join(server, 'webtext.duo'))
  writeFileSync(
    entry,
    `${lines.join('\n')}\n${readFileSync(join(import.meta.dir, 'server.duo'), 'utf8')}`,
  )
  compile(['lock', entry])
  compile(['build', entry, '-o', app])
  const { proc, origin } = await startLocal(
    'Duoryn',
    (port) =>
      Bun.spawn([app, String(port)], {
        stdout: 'pipe',
        stderr: 'inherit',
        env: { PATH: '/no/tools' },
      }),
    path,
  )
  try {
    await test(origin)
  } finally {
    proc.kill('SIGTERM')
    assert.equal(await proc.exited, 0)
  }
  console.log('compiler', digest(compiler), 'server', digest(app))
}

// Export only files checked by both parity trials. The TypeScript reference,
// its dependencies and unrelated service configuration stay in the temporary build.
function exportTrial(dir: string, out: string, compilerHash: string) {
  assert.equal(digest(compiler), compilerHash, 'The compiler changed during the trial')
  mkdirSync(out, { mode: 0o700 })
  const files: Record<string, string> = {}
  try {
    const targets: [string, string][] = [
      ['search', 'native'],
      ['page', 'page'],
    ]
    for (const [name, from] of targets) {
      mkdirSync(join(out, name))
      for (const file of ['app', 'main.duo', 'duoryn.lock', 'webtext.duo']) {
        const dst = join(out, name, file)
        const src = join(dir, from, file)
        const hash = digest(src)
        copyFileSync(src, dst)
        assert.equal(digest(dst), hash)
        files[`${name}/${file}`] = hash
      }
    }
    const manifest = {
      format: 1,
      target: 'linux-x86_64',
      compilerSha256: compilerHash,
      trials: { search: '/search?q=abc', page: '/?q=abc' },
      files,
    }
    writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  } catch (error) {
    rmSync(out, { recursive: true, force: true })
    throw error
  }
  console.log('Saved Duoryn trials in', out)
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: { 'out-dir': { type: 'string' } },
})
const output = values['out-dir']
const compilerHash = digest(compiler)

for (const invalid of [
  '\nimport fs from "node:fs"',
  'import {json} from "fyrqo/server"\nexport function GET(json) { return json({}) }',
  'import {json} from "fyrqo/server"\nexport function GET(ctx) { const json=ctx.url.searchParams.get("q") ?? ""; return json({}) }',
  'import {json} from "fyrqo/server"\nexport function GET(ctx) { return json({ q: ctx.secret }) }',
]) {
  assert.throws(
    () => new Module('invalid.ts', invalid).endpoint({ locals: new Map(), headers: [] }),
    (error: unknown) =>
      error instanceof PortableError && error.file === 'invalid.ts' && error.line === 2,
  )
}
const dir = mkdtempSync(join(root, '.duoryn-trial-'))
try {
  await trial(dir)
  if (output !== undefined) exportTrial(dir, resolve(output), compilerHash)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
