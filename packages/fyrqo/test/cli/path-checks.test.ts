import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Stage } from '#config'
import { loadConfig } from '../../src/cli/config.ts'
import { pathCheckWarning, versionCheckWarning } from '../../src/cli/path-checks.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const HOOKS = `import { isPrivate } from './lib/access.ts'
export const handle = async ({ ctx, resolve }) => {
  console.log(ctx.url.pathname)
  if (isPrivate(ctx.url.pathname)) return new Response(null, { status: 403 })
  return resolve(ctx)
}
`
const ACCESS = `/** Whether a path is in a section for members. */
export const isPrivate = (path: string) => path.startsWith('/admin')
`
const app = (i18n: string, files: Record<string, string> = {}, config = ''): string =>
  create({
    'fyrqo.config.ts': `export default { i18n: { source: 'en', ${i18n} }, ${config} }`,
    'src/routes/+page.tsx': 'export default function Page() { return <p>Home</p> }',
    'src/hooks.ts': HOOKS,
    'src/lib/access.ts': ACCESS,
    ...files,
  })

/** What a build of the app at `root`, or of one of its services, warns about. */
async function warning(
  root: string,
  stage: Stage = 'production',
  service?: string,
): Promise<string | undefined> {
  const config = await loadConfig(root, stage, {}, service)
  if (!config.i18n) throw new Error('the app has no i18n')
  return pathCheckWarning(config, config.i18n)
}

test('names the places, the reason and the guard', async () => {
  expect(await warning(app("locales: ['en', 'es']"))).toBe(
    'src/lib/access.ts:2 compares `url.pathname`. Here one page has several addresses, and those with a locale prefix or a translated path pass such a check. Protect a section with a `guard` in its +layout, or compare `ctx.route.id` in a `before` hook. See https://www.fyrqo.com/docs/middleware#protect-a-section',
  )
  const both = HOOKS.replace('console.log(ctx.url.pathname)', "if (ctx.url.pathname === '/x') {}")
  expect(await warning(app("locales: ['en', 'es']", { 'src/hooks.ts': both }))).toStartWith(
    'src/hooks.ts:3, src/lib/access.ts:2 compare `url.pathname`.',
  )
})

test('only where one page has several paths', async () => {
  const domains = "routing: 'domain', domains: { 'acme.dev': 'en', 'acme.es': 'es' }"
  for (const i18n of [
    "locales: ['en', 'es'], routing: 'prefix'",
    "locales: ['en'], routing: 'prefix'",
    `locales: ['en', 'es'], ${domains}, translatePaths: true`,
  ])
    expect(await warning(app(i18n))).toStartWith('src/lib/access.ts:2 ')
  for (const i18n of [
    "locales: ['en']",
    `locales: ['en', 'es'], ${domains}`,
    "locales: ['en', 'es'], routing: 'query'",
    "locales: ['en', 'es'], routing: 'none'",
  ])
    expect(await warning(app(i18n))).toBeUndefined()
})

test('not for a path that is only read', async () => {
  const log = HOOKS.replace(/^.*isPrivate.*\n/gm, '')
  expect(await warning(app("locales: ['en', 'es']", { 'src/hooks.ts': log }))).toBeUndefined()
})

describe('the document and the reference page, where no guard runs', () => {
  const hooks = (check: string): Record<string, string> => ({
    'src/hooks.ts': `export const handle = ({ ctx, resolve }) => {
  const { pathname } = ctx.url
  if (${check}) return new Response(null, { status: 403 })
  return resolve(ctx)
}
`,
  })
  const reference = `pathname === '/openapi.json' || pathname === '/docs/api' || pathname.startsWith('/docs/api/')`

  test('a comparison with their address is the right check, in each stage', async () => {
    const root = app(
      "locales: ['en', 'es']",
      hooks(reference),
      'api: { openapi: { enabled: true }, docs: { enabled: { dev: true, production: false } } }',
    )
    for (const stage of ['dev', 'preview', 'production'] as const)
      expect([stage, await warning(root, stage)]).toEqual([stage, undefined])
    // An app without them can have pages there.
    expect(await warning(app("locales: ['en', 'es']", hooks(reference)))).toStartWith(
      'src/hooks.ts:3 compares',
    )
  })

  test('at the address the config gives, and one below it for each client and service', async () => {
    const config = `
      api: {
        openapi: { enabled: true, path: '/api.json' },
        docs: { enabled: true, path: '/docs/', clients: ['billing'] },
      },
      services: { web: {}, shop: {} },`
    const at = async (path: string): Promise<[string, string | undefined]> => {
      const root = app("locales: ['en', 'es']", hooks(`pathname === '${path}'`), config)
      return [path, (await warning(root, 'production', 'web'))?.split(' ')[0]]
    }
    for (const path of ['/api.json', '/docs', '/docs/billing', '/docs/shop'])
      expect(await at(path)).toEqual([path, undefined])
    // A page beside them is the app's.
    for (const path of ['/docs/intro', '/openapi.json'])
      expect(await at(path)).toEqual([path, 'src/hooks.ts:3'])
  })

  test('links to them are the same in every language', async () => {
    const api = `api: { openapi: { enabled: true }, docs: { enabled: true, clients: ['billing'] } }`
    const page = `export default () => <nav>
  <a href="/docs/api">API</a><a href="/docs/api/billing">Billing</a><a href="/docs/start">Start</a>
</nav>`
    const root = app("locales: ['en', 'es']", { 'src/routes/+page.tsx': page }, api)
    const { serverEntry } = await buildApp(root)
    const { handler }: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
    const html = await (await handler(new Request('https://a.dev/es'))).text()
    expect([...html.matchAll(/<a href="([^"]*)"/g)].map((link) => link[1])).toEqual([
      '/docs/api',
      '/docs/api/billing',
      '/es/docs/start',
    ])
  })

  test("not at one that no stage serves: there the app's own endpoint can be", async () => {
    const root = app(
      "locales: ['en', 'es']",
      hooks(`pathname === '/openapi.json'`),
      "api: { openapi: { enabled: true, serve: false, output: 'openapi.json' } }",
    )
    expect(await warning(root)).toStartWith('src/hooks.ts:3 compares')
  })

  test('a warning about another page says how to check them', async () => {
    const api = 'api: { docs: { enabled: true } }'
    expect(await warning(app("locales: ['en', 'es']", {}, api))).toContain(
      'or compare `ctx.route.id` in a `before` hook. No guard and no `before` hook runs for the OpenAPI document and the reference page: compare their address in `handle`. See https://',
    )
  })
})

test('the services of a project each say it once', async () => {
  const services = `services: {
    web: { api: { docs: { enabled: true } } },
    shop: {},
    blog: {},
    admin: { entry: 'services/admin/server.ts' },
  }`
  const root = app(
    "locales: ['en', 'es']",
    {
      'services/admin/server.ts': 'export default {}',
      'services/admin/hooks.ts': `export const handle = ({ ctx, resolve }) =>
  ctx.url.pathname === '/users' ? new Response(null, { status: 403 }) : resolve(ctx)
`,
    },
    services,
  )
  const round = async (): Promise<unknown[]> => {
    const places: unknown[] = []
    for (const name of ['web', 'shop', 'blog', 'admin'])
      places.push((await warning(root, 'dev', name))?.split(' ')[0])
    return places
  }
  // `web`, `shop` and `blog` share src/hooks.ts, and `web` has a sentence more to say.
  expect(await round()).toEqual([
    'src/lib/access.ts:2',
    'src/lib/access.ts:2',
    undefined,
    'services/admin/hooks.ts:2',
  ])
  expect(await round()).toEqual([undefined, undefined, undefined, undefined])
})

test('a dev server says it once, and again when it changes', async () => {
  const root = app("locales: ['en', 'es']")
  const access = join(root, 'src/lib/access.ts')
  expect(await warning(root)).toStartWith('src/lib/access.ts:2 ')
  expect(await warning(root)).toBeUndefined()
  writeFileSync(access, `\n${ACCESS}`)
  expect(await warning(root)).toStartWith('src/lib/access.ts:3 ')
  writeFileSync(access, 'export const isPrivate = (path: string) => path.length > 2048')
  expect(await warning(root)).toBeUndefined()
  writeFileSync(access, ACCESS)
  expect(await warning(root)).toStartWith('src/lib/access.ts:2 ')
})

test('the build prints it once and goes on', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await buildApp(app("locales: ['en', 'es']"))
    const printed = warn.mock.calls.map(String).filter((line) => line.includes('url.pathname'))
    expect(printed).toHaveLength(1)
    expect(printed[0]).toStartWith('  [fyrqo] i18n: src/lib/access.ts:2 compares `url.pathname`.')
  } finally {
    warn.mockRestore()
  }
})

describe('an endpoint that a version header reaches at a second address', () => {
  const endpoints = ['/v1/admin/users', '/v1/admin/users/[id]', '/health']
  /** What the build says of a hook with `check`. */
  const said = async (
    check: string,
    version = "{ header: 'Api-Version' }",
    patterns = endpoints,
  ) => {
    const root = create({
      'fyrqo.config.ts': `export default { api: { version: ${version} } }`,
      'src/routes/+page.tsx': 'export default function Page() { return <p>Home</p> }',
      'src/hooks.ts': `export const handle = async ({ ctx, resolve }) => {
  const { pathname } = ctx.url
  if (${check}) return new Response(null, { status: 403 })
  return resolve(ctx)
}
`,
    })
    return versionCheckWarning(await loadConfig(root, 'production', {}), patterns)
  }

  test('names the place, both addresses and the header', async () => {
    const start =
      'src/hooks.ts:3 compares `url.pathname`. Here an endpoint has two addresses: `/v1/admin/users` also answers at `/admin/users` to a request with the header `Api-Version: 1`'
    const end =
      ', and such a check sees the one that was asked for. Protect a section with a `guard` in its +layout, or compare `ctx.route.id` in a `before` hook. See https://www.fyrqo.com/docs/middleware#protect-a-section'
    const check = "pathname.startsWith('/v1/admin')"
    expect(await said(check)).toBe(start + end)
    expect(await said(check, "{ header: 'Api-Version', default: '1' }")).toBe(
      `${start}, or with none${end}`,
    )
  })

  test('a comparison that only one of them passes', async () => {
    for (const check of [
      "pathname === '/v1/admin/users'",
      "pathname === '/admin/users'",
      "pathname === '/v1/admin/users/7'",
      "pathname.startsWith('/admin')",
      "pathname.startsWith('/v1/')",
      "pathname.includes('/v1/admin')",
      "pathname.split('/')[1] === 'admin'",
      "pathname.slice(1).startsWith('v1/admin')",
      '/^\\/v1\\/admin/.test(pathname)',
      '/^\\/ADMIN/i.test(pathname)',
      '/^\\/v1\\/[\\p{L}--[b-z]]dmin/v.test(pathname)',
      '/^\\/admin\\-?/.test(pathname)',
      "['/health', '/v1/admin/users'].includes(pathname)",
      'PRIVATE.some((p) => pathname.startsWith(p))',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source code
      "`${ctx.request.method} ${pathname}` === 'GET /v1/admin/users'",
    ])
      expect(await said(check), check).toStartWith('src/hooks.ts:3 ')
  })

  test('not one that both pass, or none', async () => {
    for (const check of [
      "pathname === '/health'",
      "pathname.startsWith('/account')",
      "pathname.includes('/admin/')",
      "pathname.endsWith('/users')",
      '/\\/admin\\//.test(pathname)',
      "pathname.split('/')[1] === 'account'",
    ])
      expect(await said(check), check).toBeUndefined()
  })

  test('not one beside another that the other address passes', async () => {
    for (const check of [
      "pathname.startsWith('/admin') || pathname.startsWith('/v1/admin')",
      "pathname === '/admin' || pathname.startsWith('/admin/') || pathname.startsWith('/v1/admin/')",
      "!(!pathname.startsWith('/admin') && !pathname.startsWith('/v1/admin'))",
      "ctx.locals.user && (pathname.startsWith('/v1/admin') || pathname.startsWith('/admin'))",
      "['/admin', '/v1/admin'].some((p) => pathname.startsWith(p))",
      "['/admin', '/v1/admin'].some((p) => pathname === p || pathname.startsWith(p + '/'))",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source code
      "['/admin', '/v1/admin'].some((p) => pathname === p || pathname.startsWith(`${p}/`))",
      "['/admin/users', '/v1/admin/users'].includes(pathname)",
      "['/admin', '/v1/admin'].includes(pathname) || /^\\/(v1\\/)?admin/.test(pathname)",
      '/^\\/(v1\\/)?admin/.test(pathname)',
    ])
      expect(await said(check), check).toBeUndefined()
    // Both have to pass for the same endpoint, and be enough by themselves.
    for (const check of [
      "pathname === '/admin' || pathname.startsWith('/v1/admin')",
      "pathname.startsWith('/admin') || pathname.startsWith('/v1/users')",
      "pathname.startsWith('/admin') && pathname.startsWith('/v1/admin')",
      "pathname.startsWith('/admin') || !pathname.startsWith('/v1/admin')",
      "['/admin/users', '/v1/users'].includes(pathname)",
      "['/admin', '/v1/users'].some((p) => pathname.startsWith(p))",
    ])
      expect(await said(check), check).toStartWith('src/hooks.ts:3 ')
    const two = [...endpoints, '/v2/admin/users']
    const one = "pathname.startsWith('/admin') || pathname.startsWith('/v1/admin')"
    expect(await said(one, undefined, two)).toContain('`/v2/admin/users` also answers at')
  })

  test('also where a folder takes every version', async () => {
    const of = (check: string, version?: string, path = '/[version]/admin/users') =>
      said(check, version, [path, '/health'])
    expect(await of("pathname.startsWith('/admin')")).toContain(
      '`/v1/admin/users` also answers at `/admin/users` to a request with the header `Api-Version: 1`,',
    )
    for (const check of [
      "pathname.startsWith('/v2/admin')",
      '/^\\/v\\d\\/admin/.test(pathname)',
      'PRIVATE.some((p) => pathname.startsWith(p))',
    ])
      expect(await of(check), check).toStartWith('src/hooks.ts:3 ')
    const dates = "{ header: 'Api-Version', path: '/api/{version}' }"
    const dated = "pathname.startsWith('/api/2026-12-01/admin')"
    expect(await of(dated, dates, '/api/[version]/admin')).toContain(
      '`/api/2026-12-01/admin` also answers at `/api/admin`',
    )
    for (const check of [
      "pathname.startsWith('/admin') || pathname.startsWith('/v2/admin')",
      "pathname.startsWith('/health')",
      "pathname.startsWith('/oauth2/login')",
      "pathname.includes('/admin/')",
      '/^\\/(v\\d+\\/)?admin/.test(pathname)',
    ])
      expect(await of(check), check).toBeUndefined()
    // A page's folder, and one that is not where the versions are.
    expect(await of("pathname.startsWith('/admin')", undefined, '/admin/[id]')).toBeUndefined()
  })

  test('only where there is such an endpoint', async () => {
    const check = "pathname.startsWith('/v1/admin')"
    expect(await said(check, undefined, ['/health', '/v1-notes', '/api/v1/users'])).toBeUndefined()
    const below = "{ header: 'Api-Version', path: '/api/{version}' }"
    expect(await said("pathname.startsWith('/api/2')", below, ['/api/2/users'])).toContain(
      '`/api/2/users` also answers at `/api/users`',
    )
    expect(await said(check, 'undefined')).toBeUndefined()
  })

  test('a build says it once, also where languages say more', async () => {
    const files = {
      'src/hooks.ts': HOOKS,
      'src/lib/access.ts': ACCESS.replace('/admin', '/v1/admin'),
      'src/routes/v1/admin/users/+server.ts': 'export const GET = () => new Response("ok")',
    }
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const told = async (root: string): Promise<string[]> => {
        warn.mockClear()
        await buildApp(root)
        return warn.mock.calls.map(String).filter((line) => line.includes('url.pathname'))
      }
      const version = "api: { version: { header: 'Api-Version' } }"
      const plain = create({
        'fyrqo.config.ts': `export default { ${version} }`,
        'src/routes/+page.tsx': 'export default function Page() { return <p>Home</p> }',
        ...files,
      })
      const one = await told(plain)
      expect(one).toHaveLength(1)
      expect(one[0]).toStartWith('  [fyrqo] src/lib/access.ts:2 compares')
      expect(await told(plain)).toEqual([])
      const both = await told(app("locales: ['en', 'es']", files, version))
      expect(both).toHaveLength(1)
      expect(both[0]).toContain('one page has several addresses')
    } finally {
      warn.mockRestore()
    }
  })
})
