/** Whole builds with the adapters of the hosts, as an app has them, and calls of the functions they write. */
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { SourceMap } from 'node:module'
import { dirname, join } from 'node:path'
import { build as bundle } from '../../src/cli/build.ts'
import { buildApp, buildServices } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { DevPackages } from '../../src/cli/dev-packages.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** An app whose config imports `fyrqo` as the guide shows. */
function app(files: Record<string, string>): string {
  const root = create({ 'package.json': '{ "name": "shop", "type": "module" }', ...files })
  mkdirSync(join(root, 'node_modules'), { recursive: true })
  symlinkSync(join(import.meta.dir, '..', '..'), join(root, 'node_modules', 'fyrqo'), 'dir')
  return root
}

/** `fyrqo build` in `root`, of the services `names` when the app has some (all without names); what it printed. */
async function build(root: string, ...names: string[]): Promise<string> {
  // Where an app is built: the bundler names its modules from there.
  const from = process.cwd()
  process.chdir(root)
  const lines: string[] = []
  const print = (line: unknown) => void lines.push(String(line))
  const spies = [
    spyOn(console, 'log').mockImplementation(print),
    spyOn(console, 'warn').mockImplementation(print),
  ]
  const options = { sbom: false, version: 'test' }
  try {
    const config = await loadConfig(root, 'production')
    if (Object.keys(config.services).length > 0) await buildServices(root, {}, names, options)
    else await buildApp(config, options)
  } finally {
    process.chdir(from)
    for (const spy of spies) spy.mockRestore()
  }
  return lines.join('\n')
}

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

/** A page of the guide. */
const guide = (page: string) =>
  readFileSync(join(import.meta.dir, '../../../../docs/guide', `${page}.md`), 'utf8')

/** Asks a `(req, res)` function, as Vercel's Node launcher calls it. */
async function ask(fn: Parameters<typeof createServer>[1], path: string): Promise<Response> {
  const server = createServer(fn)
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`)
    return new Response(await response.text(), response)
  } finally {
    server.close()
  }
}

test("Vercel ISR, the guide's example: normal pages are stored, also with work after the answer; private ones are not", async () => {
  const example = guide('deployment')
    .split('```ts title="fyrqo.config.ts"\n')
    .map((text) => text.split('```', 1)[0] ?? '')
    .find((code) => code.includes('isr:'))
  expect(example).toContain("pages: { '/': 300, '/news': 60 }")
  const root = app({
    'fyrqo.config.ts': example?.replace("'/news': 60", "'/news': 60, '/account': 60") ?? '',
    'src/routes/+page.tsx': 'export default function Home() { return <h1>Home</h1> }\n',
    'src/routes/news/+page.tsx': `export async function loader(ctx) {
  ctx.defer(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    globalThis.newsCounted = true
  })
  return { stories: ['a', 'b'] }
}
export default function News(props) { return <h1>News {props.data.stories.length}</h1> }
`,
    'src/routes/account/+page.tsx': `export const cache = 'private, max-age=0'
export default function Account() { return <h1>Account</h1> }
`,
  })
  await build(root)
  const functions = join(root, '.vercel', 'output', 'functions')
  const { default: fn } = await import(join(functions, 'index.func', 'index.mjs'))
  const home = await ask(fn, '/')
  expect([home.status, await home.text()]).toEqual([200, expect.stringContaining('<h1>Home</h1>')])
  expect(home.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
  const news = await ask(fn, '/news')
  expect(news.status).toBe(200)
  // The function may be stopped once it answered: what the page deferred ran before.
  expect(Reflect.get(globalThis, 'newsCounted')).toBe(true)
  expect(dirname(join(functions, 'news.func'))).toBe(functions)
  const errors = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const account = await ask(fn, '/account')
    expect([account.status, account.headers.get('cache-control')]).toEqual([503, 'no-store'])
    expect(errors.mock.calls.join()).toMatch(/\/account.*Cache-Control is private, max-age=0/)
  } finally {
    errors.mockRestore()
  }
})

test('Vercel ISR: each language of a page has a stored copy of its own', async () => {
  const site = (i18n: string) =>
    app({
      'fyrqo.config.ts': `import { vercelAdapter } from 'fyrqo/adapters/vercel'
export default {
  adapter: vercelAdapter({ isr: { origin: 'https://a.test', pages: { '/': 60, '/news': 60, '/news/people': 60 } } }),
  i18n: { source: 'en', locales: ['en', 'es'], ${i18n} },
}
`,
      'src/routes/+page.tsx': 'export default function Home() { return <h1>Home</h1> }\n',
      'src/routes/news/+page.tsx':
        'export default function News(props) { return <h1>News {props.url.pathname}</h1> }\n',
      'src/routes/news/people/+page.tsx':
        'export default function People() { return <h1>People</h1> }\n',
      'src/locales/es.po':
        'msgctxt "route"\nmsgid "news"\nmsgstr "noticias"\n\nmsgctxt "route"\nmsgid "people"\nmsgstr "compañía"\n',
    })
  const root = site('translatePaths: true')
  const printed = await build(root)
  const functions = join(root, '.vercel', 'output', 'functions')
  for (const name of ['index', 'es', 'news', 'es/noticias', 'news/people'])
    expect(json(join(functions, `${name}.prerender-config.json`)).expiration).toBe(60)
  const { default: fn } = await import(join(functions, 'es', 'noticias.func', 'index.mjs'))
  for (const [path, lang] of [
    ['/', 'en'],
    ['/news', 'en'],
    ['/es', 'es'],
    ['/es/noticias', 'es'],
  ]) {
    const page = await ask(fn, path ?? '')
    expect([path, page.status, /<html lang="(\w+)"/.exec(await page.text())?.[1]]).toEqual([
      path,
      200,
      lang,
    ])
  }
  // A function's name has no such letters: the regular one renders this page.
  expect(printed).toContain(
    '/es/noticias/compa%C3%B1%C3%ADa (/news/people) is rendered for each request',
  )
  // With a prefix for every language, `/news` only leads to one of them.
  const all = site("routing: 'prefix'")
  await build(all)
  const names = readdirSync(join(all, '.vercel', 'output', 'functions')).sort()
  expect(names.filter((name) => name.endsWith('.func'))).toEqual([
    'en.func',
    'es.func',
    'render.func',
  ])
  for (const routing of [
    "'none'",
    "'query'",
    "'domain', domains: { 'a.test': 'en', 'b.test': 'es' }",
  ])
    await expect(build(site(`routing: ${routing}`))).rejects.toThrow(
      'one address has several languages',
    )
})

test('Netlify: a scheduled function ends when its jobs are done, with the ones they send', async () => {
  const root = app({
    'fyrqo.config.ts': `import { defineConfig } from 'fyrqo/config'
import { netlifyAdapter } from 'fyrqo/adapters/netlify'
export default defineConfig({ adapter: netlifyAdapter() })
`,
    'src/routes/+page.tsx': 'export default function Home() { return <h1>Home</h1> }\n',
    'src/jobs/tick.ts': `import { job } from 'fyrqo/jobs'
export default job({ schedule: '* * * * *', run: (ctx) => ctx.jobs.send('mail') })
`,
    'src/jobs/mail.ts': `import { job } from 'fyrqo/jobs'
export default job({
  async run() {
    await new Promise((resolve) => setTimeout(resolve, 20))
    globalThis.mailSent = true
  },
})
`,
  })
  await build(root)
  const file = join(root, '.netlify', 'functions-internal', 'fyrqo-jobs-0.mjs')
  const { default: tick } = await import(file)
  await tick()
  expect(Reflect.get(globalThis, 'mailSent')).toBe(true)
})

test.each([
  ['vercel', '.vercel/output/functions/render.func/index.js'],
  ['netlify', '.netlify/functions-internal/fyrqo-server.mjs'],
])(
  '%s: a limit by address counts each visitor, by the address that the host names',
  async (host, file) => {
    const root = app({
      'fyrqo.config.ts': `import { ${host}Adapter } from 'fyrqo/adapters/${host}'
export default { adapter: ${host}Adapter(), rules: { '/me': { rateLimit: { limit: 1, window: 60 } } } }
`,
      'src/routes/+page.tsx': 'export default function Home() { return <h1>Home</h1> }\n',
      'src/routes/me/+server.ts':
        'export const GET = ({ platform }) => Response.json([platform.clientAddress, platform.region])\n',
    })
    await build(root)
    const { default: call } = await import(join(root, file))
    const visit = async (address: string): Promise<unknown> => {
      // What a visitor writes into a header of their own is not asked.
      const headers = new Headers({ 'x-forwarded-for': '198.51.100.1' })
      if (host === 'vercel') headers.set('x-vercel-forwarded-for', `198.51.100.1, ${address}`)
      const context = { region: 'fra', ...(host === 'netlify' ? { ip: address } : {}) }
      const response: Response = await call(new Request('https://a.test/me', { headers }), context)
      return response.ok ? response.json() : response.status
    }
    expect(await visit('203.0.113.7')).toEqual(['203.0.113.7', 'fra'])
    expect(await visit('203.0.113.8')).toEqual(['203.0.113.8', 'fra'])
    expect(await visit('203.0.113.7')).toBe(429)
  },
)

describe('`revalidate.query` reaches the cache of the host', () => {
  const site = (config: string) =>
    app({
      'fyrqo.config.ts': config,
      'src/routes/+page.tsx': `export const revalidate = { after: 60, query: ['page'] }
export default function Home({ url }) { return <p>{url.search}</p> }
`,
    })

  test('Netlify: each answer names the parameters', async () => {
    const root = site(`import { netlifyAdapter } from 'fyrqo/adapters/netlify'
export default { adapter: netlifyAdapter() }
`)
    await build(root)
    const file = join(root, '.netlify/functions-internal/fyrqo-server.mjs')
    const { default: call } = await import(file)
    const answer: Response = await call(new Request('https://a.test/?x=1&page=2'), {})
    expect(answer.headers.get('netlify-vary')).toBe('query=page')
    expect(await answer.text()).toContain('?page=2')
  })

  test('Vercel: the pages of `isr.pages` do', async () => {
    const root = site(`import { vercelAdapter } from 'fyrqo/adapters/vercel'
export default { adapter: vercelAdapter({ isr: { origin: 'https://a.test', pages: { '/': 60 } } }) }
`)
    await build(root)
    const file = join(root, '.vercel/output/functions/index.prerender-config.json')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      allowQuery: ['page'],
      passQuery: true,
    })
  })
})

describe('two services on one host', () => {
  /** A shop: its site and its API, both on `host`. */
  const shop = (
    host: 'cloudflare' | 'netlify' | 'vercel',
    files: Record<string, string> = {},
    options = '',
  ) =>
    app({
      'fyrqo.config.ts': `import { ${host}Adapter } from 'fyrqo/adapters/${host}'
export default {
  adapter: ${host}Adapter(),
  services: { web: { routes: { exclude: ['/api'] } }, api: { routes: { include: ['/api'] } } },
  ${options}
}
`,
      'src/routes/+page.tsx': 'export default function Home() { return <h1>Home</h1> }\n',
      'src/routes/api/who/+server.ts': "export const GET = () => new Response('the API')\n",
      ...files,
    })

  const mail = {
    'src/jobs/mail.ts': `import { job } from 'fyrqo/jobs'
export default job({ run() {} })
`,
  }

  /** What a function answers to the site's page and to the API's endpoint. */
  const statuses = async (fetch: (request: Request) => Promise<Response>): Promise<number[]> => {
    const status = async (path: string) =>
      (await fetch(new Request(`https://a.test${path}`))).status
    return [await status('/'), await status('/api/who')]
  }

  /** Runs `run` as on the build machines of a host, which set `name`. */
  async function on<T>(name: string, run: () => Promise<T>): Promise<T> {
    const before = process.env[name]
    process.env[name] = '1'
    try {
      return await run()
    } finally {
      if (before === undefined) delete process.env[name]
      else process.env[name] = before
    }
  }

  test('Cloudflare: a Worker, a queue and a deploy command each', async () => {
    const root = shop(
      'cloudflare',
      { 'wrangler.jsonc': '{ "name": "shop-site", "vars": { "A": "1" } }', ...mail },
      "jobs: { driver: 'cloudflare-queues' },",
    )
    // What a build of the app before it had services left: `wrangler deploy` would send it.
    mkdirSync(join(root, '.wrangler', 'deploy'), { recursive: true })
    writeFileSync(join(root, '.wrangler', 'deploy', 'config.json'), '{ "configPath": "old" }')
    const printed = await build(root)
    const worker = async (name: string) => {
      const dir = join(root, 'dist', name, 'cloudflare')
      const { default: built } = await import(join(dir, 'worker', 'index.js'))
      return {
        config: json(join(dir, 'wrangler.json')),
        statuses: await statuses((request) => built.fetch(request, {}, { waitUntil() {} })),
      }
    }
    const web = await worker('web')
    const api = await worker('api')
    expect([web.config.name, api.config.name]).toEqual(['shop-site-web', 'shop-site-api'])
    expect([web.config.vars, api.config.vars]).toEqual([{ A: '1' }, { A: '1' }])
    expect([web.config.queues.consumers[0].queue, api.config.queues.consumers[0].queue]).toEqual([
      'shop-site-web-jobs',
      'shop-site-api-jobs',
    ])
    expect([web.statuses, api.statuses]).toEqual([
      [200, 404],
      [404, 200],
    ])
    expect(printed).toContain('deploy: wrangler deploy -c dist/web/cloudflare/wrangler.json')
    expect(printed).toContain('deploy: wrangler deploy -c dist/api/cloudflare/wrangler.json')
    expect(existsSync(join(root, '.wrangler', 'deploy', 'config.json'))).toBe(false)
  })

  test("Cloudflare, the guide's example: a service with its own environment or config is called as that says", async () => {
    const page = guide('cloudflare').split('## Several services')[1] ?? ''
    const block = (title: string) =>
      new RegExp(`\`\`\`\\w+ title="${title}"\\n([\\s\\S]*?)\`\`\``).exec(page)?.[1] ?? ''
    const root = shop('cloudflare', {
      'fyrqo.config.ts': `import { defineConfig } from 'fyrqo/config'
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
${block('fyrqo.config.ts').replace('services: {', "services: {\n other: { adapter: cloudflareAdapter({ config: 'www/wrangler.jsonc' }) },\n plain: {},")}`,
      'wrangler.jsonc': block('wrangler.jsonc'),
      'www/wrangler.jsonc': '{ "name": "www" }',
    })
    const printed = await build(root)
    const config = (service: string) =>
      json(join(root, 'dist', service, 'cloudflare', 'wrangler.json'))
    expect(['web', 'api', 'other', 'plain'].map((s) => config(s).name)).toEqual([
      'shop-web',
      'shop-api',
      'www',
      'shop-plain',
    ])
    expect(config('web').routes).toEqual([{ pattern: 'shop.example', custom_domain: true }])
    expect(config('api').vars).toEqual({ MODE: 'live' })
    // In a folder of its own, a config needs no option: Wrangler run there finds the build.
    expect(printed).toContain(
      'wrangler deploy (from www; it reads dist/other/cloudflare/wrangler.json)',
    )
    expect(json(join(root, 'www/.wrangler/deploy/config.json'))).toEqual({
      configPath: '../../../dist/other/cloudflare/wrangler.json',
    })
  })

  test('Cloudflare: the same Worker, route or queue twice stops the build', async () => {
    const same = app({
      'fyrqo.config.ts': `import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
const adapter = (config: string) => cloudflareAdapter({ config })
export default { services: { web: { adapter: adapter('a.jsonc') }, api: { adapter: adapter('b.jsonc') } } }
`,
      'src/routes/+page.tsx': 'export default function Home() { return <h1>Home</h1> }\n',
      'a.jsonc': '{ "name": "shop" }',
      'b.jsonc': '{ "name": "shop" }',
    })
    await expect(build(same)).rejects.toThrow(
      'services.web and services.api both take the Worker shop',
    )
    const routed = shop('cloudflare', {
      'wrangler.jsonc': '{ "routes": [{ "pattern": "shop.example", "custom_domain": true }] }',
    })
    await expect(build(routed)).rejects.toThrow(
      'services.web and services.api both take the route shop.example',
    )
    const queued = shop('cloudflare', mail, "jobs: { driver: 'cloudflare-queues', queue: 'mail' },")
    await expect(build(queued)).rejects.toThrow(
      'services.web and services.api both take the queue mail',
    )
  })

  test('Vercel: an output folder and a deploy command each; on its own machines one service, in the root', async () => {
    const root = shop('vercel')
    // What a build of the app before it had services left: `vercel deploy --prebuilt` would send it.
    mkdirSync(join(root, '.vercel', 'output'), { recursive: true })
    const printed = await build(root)
    const render = (base: string) => join(base, '.vercel/output/functions/render.func/index.js')
    const web = await import(render(join(root, 'dist', 'web')))
    const api = await import(render(join(root, 'dist', 'api')))
    expect(await statuses(web.default)).toEqual([200, 404])
    expect(await statuses(api.default)).toEqual([404, 200])
    expect(printed).toContain('vercel deploy --prebuilt --cwd dist/web --project shop-web')
    expect(printed).toContain('vercel deploy --prebuilt --cwd dist/api --project shop-api')
    expect(existsSync(join(root, '.vercel', 'output'))).toBe(false)

    await on('VERCEL', () => build(root, 'web'))
    expect(await statuses((await import(render(root))).default)).toEqual([200, 404])
    await expect(on('VERCEL', () => build(root))).rejects.toThrow(
      'services.web and services.api both take .vercel/output',
    )
  })

  test('Netlify: a functions folder and a deploy command each; on its own machines one service, in the root', async () => {
    const root = shop('netlify')
    const internal = join(root, '.netlify', 'functions-internal')
    mkdirSync(internal, { recursive: true })
    writeFileSync(join(internal, 'fyrqo-jobs-0.mjs'), '// from an earlier build')
    writeFileSync(join(internal, 'mine.mjs'), '// not of Fyrqo')
    const printed = await build(root)
    const folder = (service: string) => join(root, 'dist', service, 'netlify', 'functions')
    const web = await import(join(folder('web'), 'fyrqo-server.mjs'))
    const api = await import(join(folder('api'), 'fyrqo-server.mjs'))
    expect(await statuses(web.default)).toEqual([200, 404])
    expect(await statuses(api.default)).toEqual([404, 200])
    for (const service of ['web', 'api'])
      expect(printed).toContain(
        `netlify deploy --no-build --dir dist/${service}/client --functions dist/${service}/netlify/functions --site shop-${service}`,
      )
    // Netlify deploys every function in its own folder: nothing of an earlier build may be left there.
    expect(existsSync(join(internal, 'fyrqo-jobs-0.mjs'))).toBe(false)
    expect(existsSync(join(internal, 'mine.mjs'))).toBe(true)

    await on('NETLIFY', () => build(root, 'web'))
    const there = await import(join(internal, 'fyrqo-server.mjs'))
    expect(await statuses(there.default)).toEqual([200, 404])
    await expect(on('NETLIFY', () => build(root))).rejects.toThrow(
      'services.web and services.api both take .netlify/functions-internal',
    )
  })
})

describe('the modules of server code', () => {
  /** An app for `host` with an endpoint for each of `endpoints`. */
  const api = (
    host: 'aws-lambda' | 'cloudflare' | 'deno' | 'netlify' | 'node' | 'vercel',
    endpoints: Record<string, string>,
    files: Record<string, string> = {},
  ) =>
    app({
      'fyrqo.config.ts': `import * as host from 'fyrqo/adapters/${host}'
export default { adapter: host.${host === 'aws-lambda' ? 'awsLambda' : host}Adapter() }
`,
      ...Object.fromEntries(
        Object.entries(endpoints).map(([name, code]) => [`src/routes/${name}/+server.ts`, code]),
      ),
      ...files,
    })

  /** A package in `node_modules`: its `package.json` without the name, and its files. */
  const installed = (name: string, manifest: object, files: Record<string, string>) => ({
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, ...manifest }),
    ...Object.fromEntries(
      Object.entries(files).map(([file, code]) => [`node_modules/${name}/${file}`, code]),
    ),
  })

  const WORKER = 'dist/cloudflare/worker/index.js'
  const EDGE = '.vercel/output/functions/render.func/index.js'

  /** The built function in `file`: its text answers, and the modules it leaves to the host. */
  async function built(root: string, file: string) {
    const path = join(root, file)
    const { default: fn } = await import(path)
    const call = typeof fn === 'function' ? fn : fn.fetch
    return {
      fn,
      get: async (url: string): Promise<string> => {
        const response: Response = await call(
          new Request(`https://a.test${url}`),
          {},
          { waitUntil() {} },
        )
        return `${response.status} ${await response.text()}`
      },
      imports: new Bun.Transpiler({ loader: 'js' })
        .scanImports(readFileSync(path, 'utf8'))
        .map((i) => i.path)
        .sort(),
    }
  }

  const hash = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex')

  test('Cloudflare: Node modules stay imports of the Worker, in the app, its packages and src/worker.ts', async () => {
    const root = api(
      'cloudflare',
      {
        hash: `import { createHash } from 'node:crypto'
import { gzipSync } from 'zlib'
export const GET = () => new Response(createHash('sha256').update('a').digest('hex') + typeof gzipSync)
`,
        signed: `import { sign } from 'signer'
export const GET = () => new Response(sign('b'))
`,
      },
      {
        ...installed(
          'signer',
          { main: 'index.js' },
          {
            'index.js': `const { createHash } = require('crypto')
exports.sign = (text) => createHash('sha256').update(text).digest('hex')
`,
          },
        ),
        'src/worker.ts': `import { createHash } from 'node:crypto'
export const tail = () => createHash('sha256').update('c').digest('hex')
`,
      },
    )
    await build(root)
    const worker = await built(root, WORKER)
    expect(await worker.get('/hash')).toBe(`200 ${hash('a')}function`)
    expect(await worker.get('/signed')).toBe(`200 ${hash('b')}`)
    expect(await worker.fn.tail([], {}, {})).toBe(hash('c'))
    expect([...new Set(worker.imports)]).toEqual(['node:crypto', 'node:zlib'])
  })

  test('Cloudflare: the dev server runs such code too, and its own modules are empty there', async () => {
    const root = api('cloudflare', {
      open: `import { createHash } from 'crypto'
import { connect } from 'cloudflare:sockets'
export const GET = () => new Response(createHash('sha256').update('a').digest('hex') + typeof connect)
`,
    })
    const { serverEntry } = await bundle(await loadConfig(root, 'dev'), { dev: true })
    const { handler } = await import(serverEntry)
    const response: Response = await handler(new Request('http://localhost/open'))
    expect(await response.text()).toBe(`${hash('a')}undefined`)
  })

  describe("with `sourcemap: 'hidden'`, the map of the file that runs leads to the source", () => {
    const failing = {
      boom: `import { order } from '../../lib/orders'
export const GET = (ctx) => new Response(order(ctx.url.search))
`,
    }
    const files = {
      'src/lib/orders.ts': `/** One order. */
export function order(id: string): string {
  if (id.length < 9) {
    throw new Error('orders: query failed')
  }
  return id
}
`,
    }
    const config = (host: string, name: string) => ({
      'fyrqo.config.ts': `import * as host from 'fyrqo/adapters/${host}'
export default { adapter: host.${name}Adapter(), sourcemap: 'hidden' }
`,
    })

    test.each([
      ['bun', 'bun', 'dist/index.js', 'dist/index.js.map'],
      ['node', 'node', 'dist/node/index.js', 'dist/node/index.js.map'],
      ['deno', 'deno', 'dist/deno/server.js', 'dist/deno/server.js.map'],
      ['cloudflare', 'cloudflare', WORKER, `${WORKER}.map`],
      ['aws-lambda', 'awsLambda', 'dist/lambda/index.mjs', 'dist/sourcemaps/server/index.mjs.map'],
      ['vercel', 'vercel', EDGE, 'dist/sourcemaps/server/index.js.map'],
      [
        'netlify',
        'netlify',
        '.netlify/functions-internal/fyrqo-server.mjs',
        'dist/sourcemaps/server/fyrqo-server.mjs.map',
      ],
    ])('%s', async (host, name, file, map) => {
      const root = api('node', failing, { ...files, ...config(host, name) })
      await build(root)
      const code = readFileSync(join(root, file), 'utf8').split('\n')
      const line = code.findIndex((text) => text.includes('orders: query failed'))
      const column = code[line]?.lastIndexOf('throw', code[line].indexOf('orders: query failed'))
      const read = json(join(root, map))
      const found = new SourceMap(read).findEntry(line, column ?? 0)
      if (!('originalSource' in found)) throw new Error('not in the map')
      expect(join(root, dirname(map), found.originalSource)).toBe(join(root, 'src/lib/orders.ts'))
      expect(found.originalLine + 1).toBe(4)
      // Error reporters show the text, and match a file by the id that is in both.
      const text = read.sourcesContent[read.sources.indexOf(found.originalSource)]
      expect(text).toBe(files['src/lib/orders.ts'])
      expect(code.join('\n')).toContain(`//# debugId=${read.debugId}`)
      // A folder that is sent to a host has no map in it.
      const beside = `${file}.map` === map
      expect(existsSync(join(root, `${file}.map`))).toBe(beside)
      expect(code.join('\n').includes('sourceMappingURL')).toBe(beside)
    })

    test("a server on Bun logs the source's own file and line", async () => {
      const root = api('node', failing, { ...files, ...config('bun', 'bun') })
      await build(root)
      const server = Bun.spawn([process.execPath, join(root, 'dist/index.js'), '--port', '0'], {
        cwd: root,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      try {
        let printed = ''
        for await (const chunk of server.stdout) {
          printed += new TextDecoder().decode(chunk)
          if (/http:\S+/.test(printed)) break
        }
        const response = await fetch(new URL('/boom', /http:\S+/.exec(printed)?.[0]))
        expect(response.status).toBe(500)
      } finally {
        server.kill()
      }
      expect(await new Response(server.stderr).text()).toContain(
        `${join(root, 'src/lib/orders.ts')}:4:`,
      )
    })
  })

  describe('code that only Bun runs, which `fyrqo dev` and the build do', () => {
    const hosts = [
      ['node', 'Node', 'dist/node/index.js'],
      ['deno', 'Deno', 'dist/deno/server.js'],
      ['aws-lambda', 'AWS Lambda', 'dist/lambda/index.mjs'],
      ['netlify', 'Netlify', '.netlify/functions-internal/fyrqo-server.mjs'],
      ['vercel', "Vercel's Edge runtime", EDGE],
      ['cloudflare', 'Cloudflare', WORKER],
    ] as const
    const db = `import { Database } from 'bun:sqlite'
export const count = () => new Database(':memory:').query('select 1 as n').values().join()
`

    test.each(hosts)(
      '%s: an import of its modules stops the build, which names the files',
      async (host, name) => {
        const root = api(
          host,
          {
            report: `import { count } from '../../lib/db'\nexport const GET = () => new Response(count())\n`,
          },
          { 'src/lib/db.ts': db },
        )
        await expect(build(root)).rejects.toThrow(
          `✖ ${name} does not have bun:sqlite, but the server code imports it:
    src/routes/report/+server.ts → src/lib/db.ts → bun:sqlite
`,
        )
        // The bundler moves an import to the top of the file, also from a module that is loaded later.
        const late = api(
          host,
          {
            report: `import { spawnSync } from 'bun'
export const GET = async () => new Response((await import('../../lib/db')).count() + spawnSync.name)
`,
          },
          { 'src/lib/db.ts': db },
        )
        await expect(build(late)).rejects.toThrow(
          /→ src\/lib\/db\.ts → bun:sqlite\n(?:.*\n)*?.*\+server\.ts → bun\n|\+server\.ts → bun\n(?:.*\n)*?.*→ src\/lib\/db\.ts → bun:sqlite\n/,
        )
      },
    )

    test.each(hosts)(
      '%s: what may never run is a warning, and the rest of the app works',
      async (host, name, file) => {
        const root = api(
          host,
          {
            fine: `import { size } from 'looks'
// Not Bun.file.
export const GET = async () => new Response(typeof Bun === 'undefined' ? 'other' : typeof (await size()))
`,
            size: `import { size } from '../../lib/size'\nexport const GET = () => new Response(String(size()))\n`,
            open: `export const GET = async () => new Response(typeof (await import('bun:ffi')).dlopen + typeof (await import('bun')).serve)\n`,
            // A module without a file: the build makes it.
            logo: `import logo from '../../lib/logo.svg'\nexport const GET = () => new Response(logo.src)\n`,
          },
          {
            'src/lib/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
            'src/lib/size.ts': 'export const size = () => Bun.file("package.json").size\n',
            // Rendered by the build, which is Bun.
            'src/routes/+page.tsx': `export const prerender = true
export async function loader() {
  const { Database } = await import('bun:sqlite')
  return { n: String(new Database(':memory:').query('select 7 as n').values()), name: await Bun.file('package.json').exists() }
}
export default function Home(props) { return <h1>{props.data.n}</h1> }
`,
            ...installed(
              'looks',
              { type: 'module', exports: './index.js' },
              {
                'index.js': `export const size = async () => (typeof Bun === 'undefined' ? undefined : (await import('bun:jsc')).heapSize)\n`,
              },
            ),
          },
        )
        const printed = await build(root)
        expect(printed).toContain(
          `[fyrqo] \`fyrqo dev\` and the build run on Bun, ${name} does not. This code fails there when it runs:
    src/routes/size/+server.ts → src/lib/size.ts → Bun
    src/routes/open/+server.ts → bun:ffi
    src/routes/open/+server.ts → bun
`.trimEnd(),
        )
        expect(printed).not.toContain('looks')
        expect(existsSync(join(root, file))).toBe(true)
      },
    )

    test('the warning names what the host runs, and no code that asks first whether Bun is there', async () => {
      const page = (exported: string) => `${exported}
export async function loader() { return { there: await Bun.file('package.json').exists() } }
export default function Page(props) { return <p>{String(props.data.there)}</p> }
`
      const answer = (asks: string) =>
        `export const GET = async () => new Response(${asks} ? Bun.version + typeof (await import('bun')).serve : 'other')\n`
      const root = api(
        'node',
        {
          typed: `export const GET = async () => new Response(typeof Bun === 'undefined' ? 'other' : typeof (await import('bun:jsc')).heapSize)\n`,
          versions: answer('process.versions.bun'),
          global: answer('globalThis.Bun'),
          member: answer("'Bun' in globalThis"),
          // Types are gone when the code runs.
          types: `import type { Database } from 'bun:sqlite'
import { type Server } from 'bun'
const names: (keyof Database | keyof Server<unknown>)[] = ['query', 'port']
export const GET = () => new Response(names.join())
`,
        },
        {
          // The build renders all of it.
          'src/routes/about/+page.tsx': page('export const prerender = true'),
          // The server renders these too: at each request, for an address that has no file, and for a new copy.
          'src/routes/never/+page.tsx': page('export const prerender = false'),
          'src/routes/posts/[slug]/+page.tsx': page(
            "export const prerender = { entries: () => [{ slug: 'a' }] }",
          ),
          'src/routes/news/+page.tsx': page(
            'export const prerender = true\nexport const revalidate = 60',
          ),
        },
      )
      const printed = await build(root)
      const named = printed.split('This code fails there when it runs:\n')[1]?.split('\n') ?? []
      expect(
        named.filter((line) => line.endsWith('→ Bun') || line.includes('bun:')).sort(),
      ).toEqual(
        ['never', 'news', 'posts/[slug]'].map((route) => `    src/routes/${route}/+page.tsx → Bun`),
      )
      expect(printed).not.toMatch(/routes\/(?:typed|versions|global|member|types|about)\/.*→/)
    })

    test('a static export and a server on Bun have all of it', async () => {
      const page = `import { count } from '../lib/db'
export const loader = async () => ({ n: count(), there: await Bun.file('package.json').exists() })
export default function Home(props) { return <h1>{props.data.n}</h1> }
`
      for (const [host, call] of [
        ['static', 'staticAdapter()'],
        ['bun', 'bunAdapter()'],
      ]) {
        const root = app({
          'fyrqo.config.ts': `import { ${call?.slice(0, -2)} } from 'fyrqo/adapters/${host}'
export default { adapter: ${call} }
`,
          'src/lib/db.ts': db,
          'src/routes/+page.tsx': page,
        })
        expect(await build(root)).not.toContain('This code fails')
      }
    })
  })

  test('Vercel: a function imports the Node modules its runtime has, with what Node gives as their default', async () => {
    const root = api(
      'vercel',
      {
        node: `import assert, { strictEqual } from 'node:assert'
import { AsyncLocalStorage } from 'async_hooks'
import { Buffer } from 'buffer'
import EventEmitter, { once } from 'node:events'
import { join } from 'node:path'
import process from 'node:process'
import util, { inspect, promisify } from 'util'
import { emitter } from 'emits'
const store = new AsyncLocalStorage()
export async function GET() {
  class Bus extends EventEmitter {}
  const bus = new Bus()
  setTimeout(() => bus.emit('ready', 1))
  assert(true)
  strictEqual(typeof util.format, 'function')
  return Response.json([
    await once(bus, 'ready'),
    store.run('in', () => store.getStore()),
    Buffer.from('a').toString('hex'),
    inspect({ a: 1 }),
    await promisify((done) => done(null, 2))(),
    join('a', '..', 'b'),
    typeof process.env,
    emitter(),
  ])
}
`,
      },
      installed(
        'emits',
        { main: 'index.js' },
        {
          'index.js': `const EventEmitter = require('events')
const assert = require('assert')
const os = require('os')
class Own extends EventEmitter {}
exports.emitter = () => {
  assert(new Own() instanceof EventEmitter.EventEmitter)
  return typeof os.EOL
}
`,
        },
      ),
    )
    await build(root)
    const edge = await built(root, EDGE)
    expect(await edge.get('/node')).toBe(
      `200 ${JSON.stringify([[1], 'in', '61', '{ a: 1 }', 2, 'b', 'object', 'string'])}`,
    )
    expect(edge.imports).toEqual([
      'node:assert',
      'node:async_hooks',
      'node:buffer',
      'node:events',
      'node:util',
    ])
  })

  test('Vercel: a Node module its runtime lacks stops the build, with the imports that lead to it', async () => {
    const root = api(
      'vercel',
      {
        hash: `import { sign } from '../../lib/sign'
export const GET = () => new Response(sign('a'))
`,
      },
      {
        'src/lib/sign.ts': `import { createHash } from 'crypto'
export const sign = (text: string) => createHash('sha256').update(text).digest('hex')
`,
      },
    )
    await expect(build(root)).rejects.toThrow(
      `✖ Vercel's Edge runtime does not have node:crypto, but the server code imports it:
    src/routes/hash/+server.ts → src/lib/sign.ts → node:crypto
`,
    )
  })

  test('Vercel: what may never run is a warning, works in the build and fails only where it is used', async () => {
    const root = api(
      'vercel',
      {
        front: `import { parse, read } from 'matter'
export const GET = (ctx) => new Response(ctx.url.search ? read('a.md') : parse('a'))
`,
        live: `export async function GET() {
  const { readFile } = await import('node:fs/promises')
  return new Response(await readFile('package.json'))
}
`,
        mapped: `import { has } from 'mapped'
export const GET = () => new Response(String(has))
`,
        size: `export const GET = async () => new Response((await import('../../lib/size')).size('a.md'))
`,
      },
      {
        ...installed(
          'matter',
          { main: 'index.js' },
          {
            'index.js': `const { readFileSync } = require('fs')
const { Agent } = require('http')
const { tracingChannel } = require('diagnostics_channel')
class Lines extends require('stream').Transform {}
const agent = new Agent()
const trace = typeof tracingChannel === 'function' ? tracingChannel('matter') : undefined
exports.parse = (text) => ['parsed', text, typeof Lines, typeof agent, trace].join(' ')
exports.read = (file) => readFileSync(file, 'utf8')
`,
          },
        ),
        // What the package itself says to take where there is no Node.
        ...installed(
          'mapped',
          { type: 'module', exports: './index.js', browser: { fs: false } },
          {
            'index.js': "import * as fs from 'fs'\nexport const has = 'readFileSync' in fs\n",
          },
        ),
        'src/lib/size.ts': `import { statSync } from 'node:fs'
export const size = (file: string) => String(statSync(file).size)
`,
        'src/routes/+page.tsx': `export const prerender = true
export async function loader() {
  const { readFile } = await import('node:fs/promises')
  return { name: JSON.parse(await readFile('package.json', 'utf8')).name }
}
export default function Home(props) { return <h1>{props.data.name}</h1> }
`,
      },
    )
    const printed = await build(root)
    expect(printed).toMatch(/does not have node:fs\/promises, .*Code that uses it fails there:\n/)
    expect(printed).toContain('    src/routes/+page.tsx → node:fs/promises\n')
    expect(printed).toContain('    src/routes/front/+server.ts → matter/index.js → node:http\n')
    expect(readFileSync(join(root, '.vercel/output/static/index.html'), 'utf8')).toContain('<h1>')
    const edge = await built(root, EDGE)
    expect(edge.imports).toEqual([])
    expect(await edge.get('/front')).toBe('200 parsed a function object ')
    expect(await edge.get('/mapped')).toBe('200 false')
    const errors = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await edge.get('/front?file')).toStartWith('500 ')
      expect(await edge.get('/size')).toStartWith('500 ')
      expect(await edge.get('/live')).toStartWith('500 ')
      expect(errors.mock.calls.join()).toContain(
        "Vercel's Edge runtime does not have node:fs/promises",
      )
    } finally {
      errors.mockRestore()
    }
  })

  test('packages give the entry they have for the host', async () => {
    const entry = (text: string) => `export const entry = '${text}'\n`
    const conditions = (...names: string[]) => ({
      type: 'module',
      exports: Object.fromEntries(names.map((name) => [name, `./${name}.js`])),
    })
    const files = (...names: string[]) =>
      Object.fromEntries(names.map((name) => [`${name}.js`, entry(name)]))
    const hosts = ['workerd', 'edge-light', 'browser', 'node', 'default']
    const packages = {
      ...installed('for-hosts', conditions(...hosts), {
        ...files(...hosts),
        // As a database driver has it.
        'workerd.js': `import { connect } from 'cloudflare:sockets'\n${entry('workerd')}export const open = () => connect()\n`,
      }),
      ...installed('for-servers', conditions('browser', 'node'), files('browser', 'node')),
      ...installed('for-node', conditions('browser', 'node'), {
        'browser.js': entry('browser'),
        'node.js': `import './load.js'\n${entry('node')}`,
        'load.js': "import 'node:fs'\n",
      }),
    }
    const endpoint = `import { entry as hosts } from 'for-hosts'
import { entry as servers } from 'for-servers'
import { entry as node } from 'for-node'
export const GET = () => new Response([hosts, servers, node].join())
`
    const answer = async (host: 'cloudflare' | 'netlify' | 'vercel', file: string) => {
      const root = api(host, { which: endpoint }, packages)
      await build(root)
      return await built(root, file)
    }
    const worker = await answer('cloudflare', WORKER)
    expect(await worker.get('/which')).toBe('200 workerd,node,browser')
    expect(worker.imports).toEqual(['cloudflare:sockets'])
    const edge = await answer('vercel', EDGE)
    expect(await edge.get('/which')).toBe('200 edge-light,node,browser')
    const lambda = await answer('netlify', '.netlify/functions-internal/fyrqo-server.mjs')
    expect(await lambda.get('/which')).toBe('200 node,node,node')
  })
})

describe('custom elements in islands', () => {
  // A server has no DOM, and other test files may have left one in this process.
  const DOM = ['customElements', 'document', 'HTMLElement', 'window']
  const found = new Map<string, PropertyDescriptor>()
  beforeAll(() => {
    for (const name of DOM) {
      const property = Object.getOwnPropertyDescriptor(globalThis, name)
      if (property) found.set(name, property)
    }
  })
  beforeEach(() => {
    for (const name of DOM) Reflect.deleteProperty(globalThis, name)
  })
  afterAll(() => {
    for (const name of DOM) Reflect.deleteProperty(globalThis, name)
    for (const [name, property] of found) Object.defineProperty(globalThis, name, property)
  })

  const ADAPTERS = {
    'aws-lambda': 'awsLambdaAdapter',
    bun: 'bunAdapter',
    cloudflare: 'cloudflareAdapter',
    deno: 'denoAdapter',
    netlify: 'netlifyAdapter',
    node: 'nodeAdapter',
    static: 'staticAdapter',
    vercel: 'vercelAdapter',
  }

  /** An app for `host` whose home page has the island `Counter`. */
  const counted = (host: keyof typeof ADAPTERS, files: Record<string, string>) =>
    app({
      'fyrqo.config.ts': `import { ${ADAPTERS[host]} } from 'fyrqo/adapters/${host}'
export default { adapter: ${ADAPTERS[host]}() }
`,
      'src/routes/+page.tsx': `import { Counter } from '../components/Counter'
export default function Home() { return <main><Counter client:load /></main> }
`,
      ...files,
    })

  /** The home page of that app, from the function its build writes; `printed`: what the build said. */
  async function home(host: keyof typeof ADAPTERS, files: Record<string, string>) {
    const root = counted(host, files)
    const printed = await build(root)
    const { handler } = await import(join(root, 'dist/server/entry.js'))
    const built = {
      cloudflare: 'dist/cloudflare/worker/index.js',
      netlify: '.netlify/functions-internal/fyrqo-server.mjs',
      vercel: '.vercel/output/functions/render.func/index.js',
    }
    const file = Object.entries(built).find(([name]) => name === host)?.[1]
    const { default: fn } = file ? await import(join(root, file)) : { default: handler }
    const response: Response = await (fn.fetch ?? fn)(
      new Request('https://a.test/'),
      {},
      { waitUntil() {} },
    )
    return { html: await response.text(), printed }
  }

  /** A package as Lit is made: a class for browsers, and a file for servers that brings what is missing there. */
  const lit = {
    'node_modules/lit-like/package.json': JSON.stringify({
      name: 'lit-like',
      type: 'module',
      exports: { browser: './browser.js', node: './node.js', default: './browser.js' },
    }),
    'node_modules/lit-like/browser.js': 'export class Element extends HTMLElement {}\n',
    'node_modules/lit-like/node.js': `import { HTMLElement, customElements } from './dom.js'
globalThis.customElements ??= customElements
export class Element extends (globalThis.HTMLElement ?? HTMLElement) {}
`,
    'node_modules/lit-like/dom.js': `const ElementShim = class HTMLElement {}
const registry = { define(tag) { globalThis.elementDefined = tag } }
export { ElementShim as HTMLElement, registry as customElements }
`,
  }

  for (const host of Object.keys(ADAPTERS) as (keyof typeof ADAPTERS)[])
    test(`${host}: the guide's example`, async () => {
      const counter = /```tsx\n('use island'\n[\s\S]*?)```/.exec(guide('styling'))?.[1] ?? ''
      expect(counter).toContain("import '@prismora/elements/button'")
      Reflect.deleteProperty(globalThis, 'elementDefined')
      const { html } = await home(host, {
        'src/components/Counter.tsx': counter,
        'node_modules/@prismora/elements/package.json':
          '{ "name": "@prismora/elements", "type": "module", "exports": { "./button": "./button.js" } }',
        'node_modules/@prismora/elements/button.js': `import { Element } from 'lit-like'
customElements.define('pm-button', class extends Element {})
`,
        ...lit,
      })
      expect(html).toContain('<pm-button>Count ')
      // It loads on a server, so it is there as before: code that renders elements may ask for its class.
      expect(Reflect.get(globalThis, 'elementDefined')).toBe('pm-button')
    })

  /** An element as a page of MDN writes it: it loads in a browser only. */
  const plain = {
    'src/components/Counter.tsx': `'use island'
import { signal } from 'fyrqo'
import '../elements/price'
import 'star-rating'
export function Counter() {
  const count = signal(1)
  return <shop-price onClick={() => count.value++}>{count.value}</shop-price>
}
`,
    'src/elements/price.ts': `import './price.css'
import { format } from '../format'
const template = document.createElement('template')
class ShopPrice extends HTMLElement {
  connectedCallback() { this.append(template.content.cloneNode(true), format(1)) }
}
customElements.define('shop-price', ShopPrice)
`,
    'src/elements/price.css': 'shop-price { color: rebeccapurple }\n',
    'src/format.ts': 'export const format = (n: number) => String(n)\n',
    'node_modules/star-rating/package.json': JSON.stringify({
      name: 'star-rating',
      type: 'module',
      exports: { browser: './browser.js', default: './index.js' },
    }),
    'node_modules/star-rating/browser.js': "import './element.js'\n",
    'node_modules/star-rating/index.js': "import './element.js'\n",
    'node_modules/star-rating/element.js':
      'customElements.get("star-rating")||customElements.define("star-rating",class extends HTMLElement{})\n',
  }

  for (const host of ['bun', 'cloudflare', 'vercel'] as const)
    test(`${host}: elements that need a browser are left out of the server code, with their styles kept`, async () => {
      const { html, printed } = await home(host, plain)
      expect(html).toContain('<shop-price><!--[-->1<!--]--></shop-price>')
      expect(html).toMatch(/<style>[^<]*shop-price\s*\{\s*color:\s*(rebeccapurple|#639)/)
      expect(printed).not.toContain('[fyrqo]')
    })

  test('a page that imports an element gets a warning: no browser would load it', async () => {
    const { html, printed } = await home('bun', {
      ...plain,
      'src/routes/+page.tsx': `import '../elements/price'
export default function Home() { return <shop-price>1</shop-price> }
`,
    })
    expect(html).toContain('<shop-price>1</shop-price>')
    expect(printed).toContain(
      'The browser never gets src/elements/price.ts, which defines a custom element: only server code imports it (src/routes/+page.tsx).',
    )
  })

  /** An island that uses a name of an element's module, which so runs on the server too. */
  const named = {
    ...plain,
    'src/components/Counter.tsx': plain['src/components/Counter.tsx'].replace(
      "import 'star-rating'",
      "import { Stars } from 'star-rating'\nexport const stars = Stars",
    ),
    'node_modules/star-rating/package.json':
      '{ "name": "star-rating", "type": "module", "exports": "./index.js" }',
    'node_modules/star-rating/index.js':
      "// Stars.\nexport class Stars extends HTMLElement {}\ncustomElements.define('star-rating', Stars)\n",
  }
  const NAMED =
    /^HTMLElement is not defined\n {4}src\/routes\/\+page\.tsx → src\/components\/Counter\.tsx → star-rating\/index\.js:2:\d+\n {2}This module needs a browser/

  for (const host of ['bun', 'cloudflare'] as const)
    test(`${host}: an error that is left names the file, the way to it and what to do`, async () => {
      await expect(home(host, named)).rejects.toThrow(NAMED)
    })

  test('the dev server, which does not bundle packages, names the file too', async () => {
    const config = await loadConfig(counted('bun', named), 'dev')
    const failed = bundle(config, { dev: true, packages: new DevPackages() })
    await expect(failed).rejects.toThrow(NAMED)
  })
})
