/**
 * Builds examples/basic with every server adapter and checks the output contract.
 * Node output is executed (Bun implements node:http); hosted targets are checked structurally.
 */
import { afterAll, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { awsLambdaAdapter } from '@fyrqo/adapter-aws-lambda'
import { cloudflareAdapter } from '@fyrqo/adapter-cloudflare'
import { denoAdapter } from '@fyrqo/adapter-deno'
import { netlifyAdapter } from '@fyrqo/adapter-netlify'
import { nodeAdapter } from '@fyrqo/adapter-node'
import { vercelAdapter } from '@fyrqo/adapter-vercel'
import { build } from '../packages/cli/src/build.ts'
import { loadConfig } from '../packages/cli/src/config.ts'
import { prerenderPages } from '../packages/cli/src/prerender.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const outDir = join(root, '.fyrqo', 'adapter-test')
afterAll(() => {
  rmSync(outDir, { recursive: true, force: true })
  rmSync(join(root, '.vercel'), { recursive: true, force: true })
  rmSync(join(root, '.netlify'), { recursive: true, force: true })
})

async function run(adapter: {
  serverTarget?: 'node' | 'bun' | 'browser'
  build: (ctx: never) => Promise<void>
}) {
  const config = { ...(await loadConfig(root)), adapter: adapter as never, outDir }
  const result = await build(config)
  const prerendered = await prerenderPages(result.serverEntry, result.clientDir, () => {})
  await adapter.build({
    root,
    outDir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    prerendered,
    log: () => {},
  } as never)
}

test('node adapter serves pages and assets', async () => {
  await run(nodeAdapter())
  const port = 4900 + Math.floor(Math.random() * 90)
  const proc = Bun.spawn(['bun', join(outDir, 'node', 'index.js')], {
    env: { ...process.env, PORT: String(port) },
    stdout: 'ignore',
  })
  try {
    let html = ''
    for (let i = 0; i < 40 && !html; i++) {
      html = await fetch(`http://localhost:${port}/counter`)
        .then((r) => r.text())
        .catch(() => '')
      if (!html) await Bun.sleep(100)
    }
    expect(html).toContain('<fyrqo-island')
    const src = /data-c="([^"]+)"/.exec(html)?.[1] as string
    const asset = await fetch(`http://localhost:${port}${src}`)
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect((await fetch(`http://localhost:${port}/missing`)).status).toBe(404)
    // Streamed pages arrive in pieces through node:http + brotli: the shell long before the end.
    for (const encoding of ['br', 'gzip', 'identity']) {
      const started = performance.now()
      const res = await fetch(`http://localhost:${port}/stream?slow=600`, {
        headers: { accept: 'text/html', 'accept-encoding': encoding },
        decompress: true,
      } as RequestInit)
      const reader = (res.body as ReadableStream<Uint8Array>).getReader()
      let text = ''
      let shellAt = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        text += new TextDecoder().decode(value)
        if (!shellAt && text.includes('<fyrqo-suspense')) shellAt = performance.now() - started
      }
      const total = performance.now() - started
      expect(shellAt).toBeGreaterThan(0)
      expect(total - shellAt).toBeGreaterThan(300)
      expect(text).toContain('</html>')
    }
    // The prerendered page is served from its file, byte for byte.
    const about = await fetch(`http://localhost:${port}/about`)
    expect(await about.text()).toBe(
      readFileSync(join(outDir, 'node', 'client', 'about.html'), 'utf8'),
    )
  } finally {
    proc.kill()
  }
})

test('cloudflare adapter emits a worker usable by Workers and Pages', async () => {
  await run(cloudflareAdapter())
  const dir = join(outDir, 'cloudflare')
  for (const f of ['_worker.js', '_headers', '_routes.json', '.assetsignore', 'favicon.svg'])
    expect(existsSync(join(dir, f))).toBe(true)
  const routes = JSON.parse(readFileSync(join(dir, '_routes.json'), 'utf8'))
  expect(routes.exclude).toContain('/_fyrqo/*')
  expect(routes.exclude).toContain('/favicon.svg')
  expect(routes.exclude).toContain('/about')
  const worker = (await import(join(dir, '_worker.js'))) as {
    default: { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> }
  }
  const res = await worker.default.fetch(
    new Request('https://x.dev/', { headers: { accept: 'text/html' } }),
    {},
    {},
  )
  expect(await res.text()).toContain('Hello from Fyrqo')
})

test('cloudflare adapter with noTransform: files and rendered pages say no-transform', async () => {
  await run(cloudflareAdapter({ noTransform: true }))
  const dir = join(outDir, 'cloudflare')
  const headers = readFileSync(join(dir, '_headers'), 'utf8')
  expect(headers).toContain('/*\n  Cache-Control: public, max-age=0, must-revalidate, no-transform')
  expect(headers).toContain(
    '/_fyrqo/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable, no-transform',
  )
  const worker = (await import(`${join(dir, '_worker.js')}?nt`)) as {
    default: { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> }
  }
  const res = await worker.default.fetch(
    new Request('https://x.dev/', { headers: { accept: 'text/html' } }),
    {},
    {},
  )
  expect(res.headers.get('cache-control')).toContain('no-transform')
  expect(await res.text()).toContain('Hello from Fyrqo')
})

test('vercel adapter writes Build Output API v3', async () => {
  await run(vercelAdapter())
  const out = join(root, '.vercel', 'output')
  const config = JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'))
  expect(config.version).toBe(3)
  expect(config.overrides['about.html']).toEqual({
    path: 'about',
    contentType: 'text/html; charset=utf-8',
  })
  expect(
    JSON.parse(readFileSync(join(out, 'functions', 'render.func', '.vc-config.json'), 'utf8'))
      .runtime,
  ).toBe('edge')
  expect(existsSync(join(out, 'static', 'favicon.svg'))).toBe(true)
  const fn = (await import(join(out, 'functions', 'render.func', 'index.js'))) as {
    default: (r: Request) => Promise<Response>
  }
  expect(
    (await fn.default(new Request('https://x.dev/counter', { headers: { accept: 'text/html' } })))
      .status,
  ).toBe(200)
})

test('netlify and deno adapters bundle their entries', async () => {
  await run(netlifyAdapter())
  const fnFile = join(root, '.netlify', 'functions-internal', 'fyrqo-server.mjs')
  const fn = (await import(fnFile)) as {
    default: (r: Request, c: unknown) => Promise<Response>
    config: { path: string }
  }
  expect(fn.config.path).toBe('/*')
  expect(
    (await fn.default(new Request('https://x.dev/', { headers: { accept: 'text/html' } }), {}))
      .status,
  ).toBe(200)
  await run(denoAdapter())
  expect(readFileSync(join(outDir, 'deno', 'server.js'), 'utf8')).toMatch(
    /\.Deno\b[\s\S]*\.serve\(/,
  )
})

test('aws lambda adapter converts payload v2 events', async () => {
  await run(awsLambdaAdapter())
  const mod = (await import(join(outDir, 'lambda', 'index.mjs'))) as {
    handler: (
      event: unknown,
      context: unknown,
    ) => Promise<{ statusCode: number; body: string; headers: Record<string, string> }>
  }
  const res = await mod.handler(
    {
      rawPath: '/counter',
      rawQueryString: '',
      headers: { host: 'x.dev', accept: 'text/html' },
      requestContext: { http: { method: 'GET' } },
    },
    {},
  )
  expect(res.statusCode).toBe(200)
  expect(res.headers['content-type']).toContain('text/html')
  expect(res.body).toContain('<fyrqo-island')
})
