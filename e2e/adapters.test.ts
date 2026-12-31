/**
 * Builds examples/basic with every server adapter and checks the output contract.
 * Node output is executed (Bun implements node:http); hosted targets are checked structurally.
 */
import { afterAll, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { awsLambdaAdapter } from 'fyrqo/adapters/aws-lambda'
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { denoAdapter } from 'fyrqo/adapters/deno'
import { netlifyAdapter } from 'fyrqo/adapters/netlify'
import { nodeAdapter } from 'fyrqo/adapters/node'
import { vercelAdapter } from 'fyrqo/adapters/vercel'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { prerenderPages } from '../packages/fyrqo/src/cli/prerender.ts'
import { CLOUDFLARE_COMPATIBILITY_DATE } from '../packages/fyrqo/src/config/defaults/hosts.ts'
import { freePort } from '../scripts/local-server.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const outDir = join(root, '.fyrqo', 'adapter-test')
afterAll(() => {
  rmSync(outDir, { recursive: true, force: true })
  rmSync(join(root, '.vercel'), { recursive: true, force: true })
  rmSync(join(root, '.netlify'), { recursive: true, force: true })
  rmSync(join(root, '.wrangler'), { recursive: true, force: true })
})

async function run(
  adapter: {
    serverTarget?: 'node' | 'bun' | 'browser'
    build: (ctx: never) => Promise<void>
  },
  extra: Partial<Awaited<ReturnType<typeof loadConfig>>> = {},
) {
  const config = { ...(await loadConfig(root)), ...extra, adapter: adapter as never, outDir }
  const result = await build(config)
  const prerendered = await prerenderPages(result.serverEntry, result.clientDir, () => {})
  await adapter.build({
    root,
    outDir,
    clientDir: result.clientDir,
    serverEntry: result.serverEntry,
    prerendered,
    headers: result.headers,
    log: () => {},
  } as never)
}

test('node adapter serves pages and assets', async () => {
  await run(nodeAdapter())
  const port = freePort()
  const proc = Bun.spawn(['bun', join(outDir, 'node', 'index.js')], {
    env: { ...process.env, PORT: String(port), FYRQO_WORKERS: '1' },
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

test('cloudflare adapter: a Worker with static assets and the wrangler.json to deploy it', async () => {
  await run(cloudflareAdapter())
  const dir = join(outDir, 'cloudflare')
  for (const f of ['worker/index.js', 'assets/_headers', 'assets/favicon.svg', 'assets/about.html'])
    expect(existsSync(join(dir, f))).toBe(true)
  const config = JSON.parse(readFileSync(join(dir, 'wrangler.json'), 'utf8'))
  expect(config).toEqual({
    name: 'example-basic',
    main: 'worker/index.js',
    compatibility_date: CLOUDFLARE_COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    assets: {
      directory: 'assets',
      binding: 'ASSETS',
      run_worker_first: false,
      html_handling: 'drop-trailing-slash',
      not_found_handling: 'none',
    },
    // examples/basic has a channel: one Durable Object per room.
    durable_objects: { bindings: [{ name: 'FYRQO_CHANNELS', class_name: 'FyrqoChannels' }] },
    exports: { FyrqoChannels: { type: 'durable-object', storage: 'sqlite' } },
  })
  // `wrangler deploy` from the project root finds the build through the redirect file.
  const redirect = JSON.parse(
    readFileSync(join(root, '.wrangler', 'deploy', 'config.json'), 'utf8'),
  )
  expect(join(root, '.wrangler', 'deploy', redirect.configPath)).toBe(join(dir, 'wrangler.json'))
  const worker = (await import(join(dir, 'worker', 'index.js'))) as {
    default: { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> }
  }
  const res = await worker.default.fetch(
    new Request('https://x.dev/', { headers: { accept: 'text/html' } }),
    {},
    {},
  )
  expect(await res.text()).toContain('Hello from Fyrqo')
})

test("cloudflare adapter, target 'pages': _worker.js and _routes.json in one directory", async () => {
  await run(cloudflareAdapter({ target: 'pages' }))
  const dir = join(outDir, 'cloudflare')
  for (const f of ['_worker.js', '_headers', '_routes.json', '.assetsignore', 'favicon.svg'])
    expect(existsSync(join(dir, f))).toBe(true)
  const routes = JSON.parse(readFileSync(join(dir, '_routes.json'), 'utf8'))
  expect(routes.exclude).toContain('/_fyrqo/*')
  expect(routes.exclude).toContain('/favicon.svg')
  expect(routes.exclude).toContain('/about')
  expect(JSON.parse(readFileSync(join(dir, 'wrangler.json'), 'utf8')).pages_build_output_dir).toBe(
    '.',
  )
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

test('cloudflare adapter: security and headers from the config, in _headers and on what the worker renders', async () => {
  await run(cloudflareAdapter(), {
    security: { csp: true, frameOptions: 'DENY', contentTypeOptions: 'nosniff' },
    headers: { '/*': { 'X-Robots-Tag': 'noindex' }, '/_fyrqo/*': { 'X-Robots-Tag': null } },
  })
  const dir = join(outDir, 'cloudflare')
  const file = readFileSync(join(dir, 'assets', '_headers'), 'utf8')
  // Cloudflare Pages reads only the last block of a path, so each is there once, and one for more addresses comes first.
  const blocks = file.trimEnd().split(/\n(?=\/)/)
  const paths = blocks.map((block) => block.split('\n')[0])
  expect(new Set(paths).size).toBe(paths.length)
  expect(paths.slice(0, 2)).toEqual(['/*', '/_fyrqo/*'])
  expect(blocks[1]).toBe(
    '/_fyrqo/*\n  Cache-Control: public, max-age=31536000, immutable\n  ! X-Robots-Tag',
  )
  expect(file).toMatch(/Content-Security-Policy: default-src 'self'; script-src 'self' 'sha256-/)
  expect(file).toContain('  X-Frame-Options: DENY\n')
  const worker = (await import(`${join(dir, 'worker', 'index.js')}?headers`)) as {
    default: { fetch: (r: Request, env: unknown, ctx: unknown) => Promise<Response> }
  }
  const res = await worker.default.fetch(
    new Request('https://x.dev/', { headers: { accept: 'text/html' } }),
    {},
    {},
  )
  const html = await res.text()
  expect(res.headers.get('x-robots-tag')).toBe('noindex')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  // Every inline script of the page is allowed by its hash.
  const csp = res.headers.get('content-security-policy') ?? ''
  for (const [, body] of html.matchAll(
    /<script(?![^>]*\bsrc=)(?![^>]*type="application\/(?:ld\+)?json")[^>]*>([\s\S]*?)<\/script>/g,
  )) {
    const hash = new Bun.CryptoHasher('sha256').update(body ?? '').digest('base64')
    expect(csp).toContain(`'sha256-${hash}'`)
  }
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
