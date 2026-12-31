import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { buildServices } from '../../src/cli/build-command.ts'
import { appArguments, positionals, run } from '../../src/cli/cli.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { devApp } from '../../src/cli/dev.ts'
import type { DevApp } from '../../src/cli/dev-serve.ts'
import { pickService } from '../../src/cli/dev-services.ts'
import { readPlugins } from '../../src/cli/plugin-source.ts'
import { pluginTypes, writePluginsModule } from '../../src/cli/plugins.ts'
import { start } from '../../src/cli/serve.ts'
import {
  loadServices,
  ownership,
  servicesDts,
  writeServicesTypes,
} from '../../src/cli/service-run.ts'
import { chooseApps, ownerOf, runApps } from '../../src/cli/services.ts'
import { scanRoutes } from '../../src/router/scan.ts'
import { island, linkFyrqo, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()

/** A loopback port free now. */
function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  return port
}
afterAll(remove)

const ENDPOINT = (body: string): string =>
  `export async function GET() { return new Response(JSON.stringify(${body}), { headers: { 'content-type': 'application/json' } }) }\n`

/** An app with two services: web (`src/server.ts`) and billing (`services/billing/server.ts`). */
const twoServices = (config: string, files: Record<string, string> = {}): string =>
  create({
    'fyrqo.config.ts': config,
    'src/server.ts': 'export default {}\n',
    'src/routes/api/hello/+server.ts': ENDPOINT("{ service: 'web' }"),
    'src/lib/money.ts': 'export const cents = (n: number) => n * 100\n',
    'services/billing/server.ts': `export default {
  hooks: './hooks.ts',
  plugins: [{ name: 'billing-plugin' }],
  app: { head: '<meta name="billing">' },
  backend: { crate: './crate' },
}
`,
    'services/billing/hooks.ts': 'export async function onStart() {}\n',
    'services/billing/routes/invoices/[id]/+server.ts': ENDPOINT("{ service: 'billing' }"),
    'services/billing/routes/internal/+server.ts': ENDPOINT('{ internal: true }'),
    'services/billing/invoice.ts':
      'export const invoice = { id: 1 }\nexport type Invoice = typeof invoice\n',
    ...files,
  })

const CONFIG = `export default {
  app: { lang: 'en', head: '<meta name="app">' },
  plugins: [{ name: 'app-plugin' }],
  server: { compression: true },
  services: {
    web: { entry: 'src/server.ts' },
    billing: {
      entry: 'services/billing/server.ts',
      port: 3101,
      host: '127.0.0.1',
      tls: true,
      runtime: 'rust',
      routes: { exclude: ['/internal'] },
      env: { server: { BILLING_KEY: { required: true } } },
      hosts: ['billing.localhost'],
    },
  },
}
`

describe('without `services`, nothing changes', () => {
  test('the config is the app, built into `dist` from `.fyrqo`, with no service', async () => {
    const root = create({ 'fyrqo.config.ts': "export default { app: { lang: 'en' } }" })
    const config = await loadConfig(root, 'production')
    expect(config.services).toEqual({})
    expect(config.service).toBeUndefined()
    expect(config.isolation).toBe('warn')
    expect(config.dev).toEqual({ servicePorts: false, hosts: [], targets: ['duoryn', 'rust'] })
    expect(config.outDir).toBe(join(root, 'dist'))
    expect(config.workDir).toBe(join(root, '.fyrqo'))
  })

  test("the plugins module and types are the config's alone, as they were", () => {
    const root = create({
      'fyrqo.config.ts': "export default { plugins: [{ name: 'a' }] }\n",
    })
    const gen = join(root, '.fyrqo', 'generated')
    expect(writePluginsModule(root, gen)).toBe('./plugins.ts')
    expect(readFileSync(join(gen, 'plugins.ts'), 'utf8')).toBe(
      readPlugins(join(root, 'fyrqo.config.ts'), gen)?.code ?? '',
    )
    expect(existsSync(join(gen, 'plugins-0.ts'))).toBe(false)
    expect(pluginTypes('/x/.fyrqo/types', '/x/fyrqo.config.ts', true)).toContain(
      `plugins: NonNullable<(typeof import("../../fyrqo.config.ts"))['default']['plugins']>`,
    )
  })

  test('a build writes no service file, and its server entry names no service', async () => {
    const root = create({
      'fyrqo.config.ts': 'export default {}',
      'src/routes/api/hello/+server.ts': ENDPOINT('{ ok: true }'),
    })
    const result = await build(await loadConfig(root, 'production'))
    expect(existsSync(join(root, 'dist', 'service.json'))).toBe(false)
    const entry = readFileSync(join(root, '.fyrqo', 'generated', 'server-entry.js'), 'utf8')
    expect(entry).not.toContain('service')
    expect(result.serverEntry).toBe(join(root, 'dist', 'server', 'entry.js'))
  })
})

describe("a service's config: the app's, its start file's over it, the config entry's over both", () => {
  test('folders from its start file, output and work folder of its own', async () => {
    const root = twoServices(CONFIG)
    const billing = await loadConfig(root, 'production', {}, 'billing')
    expect(billing.service?.name).toBe('billing')
    expect(billing.srcDir).toBe(join(root, 'services', 'billing'))
    expect(billing.routesDir).toBe(join(root, 'services', 'billing', 'routes'))
    expect(billing.hooksFile).toBe(join(root, 'services', 'billing', 'hooks'))
    expect(billing.channelsDir).toBe(join(root, 'services', 'billing', 'channels'))
    expect(billing.jobsDir).toBe(join(root, 'services', 'billing', 'jobs'))
    expect(billing.backend.crate).toBe('services/billing/crate')
    expect(billing.outDir).toBe(join(root, 'dist', 'billing'))
    expect(billing.workDir).toBe(join(root, '.fyrqo', 'services', 'billing'))
    expect(billing.rust.genDir).toBe(join(root, '.fyrqo', 'services', 'billing', 'rust'))
    const web = await loadConfig(root, 'production', {}, 'web')
    expect(web.routesDir).toBe(join(root, 'src', 'routes'))
    expect(web.outDir).toBe(join(root, 'dist', 'web'))
  })

  test('port, host, TLS, runtime, route lists and env from the entry; the rest merged one level deep', async () => {
    const billing = await loadConfig(twoServices(CONFIG), 'production', {}, 'billing')
    expect(billing.server).toEqual({ compression: true, port: 3101, host: '127.0.0.1', tls: true })
    expect(billing.backend.runtime).toBe('rust')
    expect(billing.backend.routes).toEqual({ exclude: [{ path: '/internal', exact: false }] })
    expect(Object.keys(billing.env.server)).toEqual(['BILLING_KEY'])
    expect(billing.app.lang).toBe('en')
    expect(billing.app.head).toBe('<meta name="billing">')
    // The app's plugins first, then the service's.
    expect(billing.plugins.map((p) => p.name)).toEqual(['app-plugin', 'billing-plugin'])
    expect(billing.service?.hosts).toEqual(['billing.localhost'])
    expect(billing.service?.isolation).toBe('warn')
  })

  test('deploy-time `--runtime` wins over the entry', async () => {
    const billing = await loadConfig(
      twoServices(CONFIG),
      'production',
      { runtime: 'ts' },
      'billing',
    )
    expect(billing.backend.runtime).toBe('ts')
  })

  test('isolation: the entry over the config', async () => {
    const root = twoServices(
      CONFIG.replace("hosts: ['billing.localhost'],", "isolation: 'off',").replace(
        'services: {',
        "isolation: 'error',\n  services: {",
      ),
    )
    expect((await loadConfig(root, 'production', {}, 'billing')).service?.isolation).toBe('off')
    expect((await loadConfig(root, 'production', {}, 'web')).service?.isolation).toBe('error')
  })

  test('names, start files and options are checked', async () => {
    await expect(
      loadConfig(twoServices("export default { services: { 'a b': { entry: 'src/server.ts' } } }")),
    ).rejects.toThrow('letters, digits')
    await expect(
      loadConfig(twoServices("export default { services: { a: { entry: 'nope.ts' } } }")),
    ).rejects.toThrow('services.a.entry: nope.ts does not exist')
    await expect(loadConfig(twoServices(CONFIG), 'production', {}, 'search')).rejects.toThrow(
      'No service "search": the config has web, billing',
    )
    await expect(
      loadConfig(twoServices(CONFIG, { 'src/server.ts': 'export default 5\n' }), 'dev', {}, 'web'),
    ).rejects.toThrow('default-exports defineService')
    await expect(
      loadConfig(
        twoServices(CONFIG, { 'src/server.ts': 'export default { nope: 1 }\n' }),
        'dev',
        {},
        'web',
      ),
    ).rejects.toThrow('nope')
    await expect(
      loadConfig(
        twoServices("export default { services: { a: { entry: 'src/server.ts', port: 'x' } } }"),
      ),
    ).rejects.toThrow('services.a.port')
  })
})

describe("a service's plugins module", () => {
  test("the config's plugins, then its start file's, each from its own module", () => {
    const root = create({
      'fyrqo.config.ts': "import { a } from './a.ts'\nexport default { plugins: [a] }\n",
      'svc/server.ts':
        "import { a } from './a.ts'\nexport default { plugins: [a, { name: 'b' }] }\n",
    })
    const gen = join(root, 'gen')
    expect(writePluginsModule(root, gen, { entry: join(root, 'svc', 'server.ts') })).toBe(
      './plugins.ts',
    )
    expect(readFileSync(join(gen, 'plugins-0.ts'), 'utf8')).toContain('import { a } from "../a.ts"')
    expect(readFileSync(join(gen, 'plugins-1.ts'), 'utf8')).toContain(
      'import { a } from "../svc/a.ts"',
    )
    expect(readFileSync(join(gen, 'plugins.ts'), 'utf8')).toContain(
      'export const plugins = [...plugins0, ...plugins1]',
    )
  })

  test('a start file alone, when the config lists none', () => {
    const root = create({
      'fyrqo.config.ts': 'export default {}\n',
      'svc/server.ts': "export default { plugins: [{ name: 'b' }] }\n",
    })
    const gen = join(root, 'gen')
    writePluginsModule(root, gen, { entry: join(root, 'svc', 'server.ts') })
    expect(readFileSync(join(gen, 'plugins.ts'), 'utf8')).toContain(
      "export const plugins = [{ name: 'b' }]",
    )
  })
})

describe('the types of an app with services', () => {
  test('sync collects Rust and public env types without adding an API crate to the web build', async () => {
    const root = twoServices(
      `export default { services: {
      web: { entry: 'src/server.ts' },
      billing: { entry: 'services/billing/server.ts', env: { public: { FYRQO_PUBLIC_CURRENCY: {} } } },
    } }`,
      {
        'services/billing/crate/Cargo.toml': '[package]\nname = "invoice"\nversion = "0.1.0"\n',
        'services/billing/crate/src/lib.rs': '#[fyrqo::export]\npub fn total() -> u32 { 42 }\n',
      },
    )
    await run(['sync', '--root', root])
    const types = join(root, '.fyrqo', 'types')
    expect(readFileSync(join(types, 'rust.d.ts'), 'utf8')).toContain('rust:invoice')
    expect(readFileSync(join(types, 'env.d.ts'), 'utf8')).toContain('FYRQO_PUBLIC_CURRENCY')
    const web = await loadConfig(root, 'production', {}, 'web')
    expect(web.backend.crate).not.toContain('billing')
  })

  test('`Services` has one entry per service, of the endpoints it serves', async () => {
    const root = twoServices(CONFIG)
    const all = await loadServices(root, 'dev')
    await writeServicesTypes(all.app, all.services)
    const types = join(root, '.fyrqo', 'types')
    const services = readFileSync(join(types, 'services.d.ts'), 'utf8')
    expect(services).toContain("import type { ServiceApi } from 'fyrqo/client'")
    expect(services).toContain('"web": ServiceApi<{')
    expect(services).toContain(
      '"/api/hello": { params: {}; endpoint: typeof import("../../src/routes/api/hello/+server.ts") }',
    )
    expect(services).toContain(
      '"/invoices/[id]": { params: { id: string }; endpoint: typeof import("../../services/billing/routes/invoices/[id]/+server.ts") }',
    )
    // Left out by the service's route lists: not served, so not typed.
    expect(services).not.toContain('/internal')
    const routes = readFileSync(join(types, 'routes.d.ts'), 'utf8')
    expect(routes).toContain("the services' routes")
    expect(routes).toContain('"/api/hello"')
    expect(routes).toContain('"/invoices/[id]"')
    expect(routes).toContain('services/billing/hooks.ts')
    expect(readFileSync(join(types, 'plugins.d.ts'), 'utf8')).toContain(
      `[...NonNullable<(typeof import("../../fyrqo.config.ts"))['default']['plugins']>, ...NonNullable<(typeof import("../../services/billing/server.ts"))['default']['plugins']>]`,
    )
  })

  test('each service types only the routes its wildcard lists select', async () => {
    const root = twoServices(
      `export default {
      services: {
        web: { entry: 'src/server.ts', routes: { include: ['/api/*'], exclude: ['/api/omit'] } },
        billing: { entry: 'services/billing/server.ts', routes: { include: ['/invoices/*'] } },
      }
    }`,
      {
        'src/routes/api/omit/+server.ts': ENDPOINT('{ unused: true }'),
        'services/billing/routes/invoices/list/+server.ts': ENDPOINT('{ id: 1 }'),
      },
    )
    const all = await loadServices(root, 'dev')
    await writeServicesTypes(all.app, all.services)
    for (const file of ['services.d.ts', 'routes.d.ts']) {
      const source = readFileSync(join(root, '.fyrqo', 'types', file), 'utf8')
      expect(source).toContain('"/api/hello"')
      expect(source).toContain('"/invoices/list"')
      expect(source).toContain('"/invoices/[id]"')
      expect(source).not.toContain('/api/omit')
      expect(source).not.toContain('/internal')
    }
  })

  test('the project of a service has its Worker module, with the types of its own app', async () => {
    const root = twoServices(CONFIG, { 'tsconfig.json': '{}' })
    const all = await loadServices(root, 'dev')
    await writeServicesTypes(all.app, all.services)
    const included = all.services.map(({ workDir, service }) => {
      const { include } = JSON.parse(readFileSync(join(workDir, 'tsconfig.json'), 'utf8'))
      const own = include.find((path: string) => path.endsWith('worker.ts'))
      return [service?.name, relative(root, join(workDir, own))]
    })
    expect(Object.fromEntries(included)).toEqual({
      web: 'src/worker.ts',
      billing: 'services/billing/worker.ts',
    })
  })

  test('a shared route id has service-local types and no arbitrary workspace winner', async () => {
    const root = twoServices(CONFIG, {
      'services/billing/routes/api/hello/+server.ts': ENDPOINT("{ service: 'billing' }"),
    })
    const all = await loadServices(root, 'dev')
    await writeServicesTypes(all.app, all.services)
    const routes = readFileSync(join(root, '.fyrqo', 'types', 'routes.d.ts'), 'utf8')
    expect(routes).not.toContain('"/api/hello"')
    for (const service of all.services) {
      const types = readFileSync(join(service.workDir, 'types', 'routes.d.ts'), 'utf8')
      expect(types).toContain('"/api/hello"')
      expect(types.includes('services/billing/routes/api/hello/+server.ts')).toBe(
        service.service?.name === 'billing',
      )
    }
    // Each service's own entry still names its own module.
    const services = readFileSync(join(root, '.fyrqo', 'types', 'services.d.ts'), 'utf8')
    expect(services).toContain('services/billing/routes/api/hello/+server.ts')
  })

  test('servicesDts: a service without endpoints is an empty API', async () => {
    const scan = await scanRoutes(create({}))
    expect(servicesDts('/x', [{ name: 'empty', scan }])).toContain('"empty": ServiceApi<{}>')
  })
})

describe("isolation: a service imports shared code and types, never another service's runtime code", () => {
  test('what each service owns: its conventions, start file and own folder, not the shared srcDir', async () => {
    const root = twoServices(CONFIG)
    const all = await loadServices(root, 'dev')
    const owners = ownership(all.app, all.services)
    expect(ownerOf(owners, join(root, 'services', 'billing', 'invoice.ts'))).toBe('billing')
    expect(ownerOf(owners, join(root, 'src', 'routes', 'api', 'hello', '+server.ts'))).toBe('web')
    expect(ownerOf(owners, join(root, 'src', 'server.ts'))).toBe('web')
    // `src` is the app's srcDir: its other folders are shared.
    expect(ownerOf(owners, join(root, 'src', 'lib', 'money.ts'))).toBeUndefined()
  })

  const leaking = (isolation: string, imports: string): string =>
    twoServices(CONFIG.replace('services: {', `isolation: '${isolation}',\n  services: {`), {
      'src/routes/api/leak/+server.ts': `${imports}
export async function GET() { return new Response(String(used)) }
`,
      'src/lib/shared.ts':
        "import { invoice } from '../../services/billing/invoice.ts'\nexport const used = invoice.id\n",
    })

  test("`error`: the build fails, naming the chain to the other service's module", async () => {
    const root = leaking('error', "import { used } from '../../../lib/shared.ts'")
    const web = await loadConfig(root, 'production', {}, 'web')
    const error = await build(web).then(
      () => '',
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    )
    expect(error).toContain(
      "services.web imports services/billing/invoice.ts, service billing's code",
    )
    expect(error).toContain(
      'src/routes/api/leak/+server.ts (web)\n    → src/lib/shared.ts\n    → services/billing/invoice.ts',
    )
  })

  test('`warn` (the default): the build goes on and says it; `off` says nothing', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const root = leaking('warn', "import { used } from '../../../lib/shared.ts'")
      await build(await loadConfig(root, 'production', {}, 'web'))
      expect(warn.mock.calls.flat().join('\n')).toContain(
        'services.web imports services/billing/invoice.ts',
      )
      warn.mockClear()
      const off = leaking('off', "import { used } from '../../../lib/shared.ts'")
      await build(await loadConfig(off, 'production', {}, 'web'))
      expect(warn.mock.calls.flat().join('\n')).not.toContain('isolation')
    } finally {
      warn.mockRestore()
    }
  })

  test('a type-only import is never in the bundle, so it is never reported', async () => {
    const root = leaking(
      'error',
      "import type { Invoice } from '../../../../../services/billing/invoice.ts'\nconst used: Invoice['id'] = 1",
    )
    await build(await loadConfig(root, 'production', {}, 'web'))
    expect(existsSync(join(root, 'dist', 'web', 'server', 'entry.js'))).toBe(true)
  })
})

describe('the dev server on one port', () => {
  const app = (name: string, hosts: string[] = [], own: Partial<DevApp> = {}): DevApp => ({
    name,
    hosts,
    names: hosts,
    prefixed: false,
    built: () => false,
    port: 0,
    portAttempts: 1,
    topic: `reload:${name}`,
    publish: () => {},
    fetch: async () => new Response(name),
    stop: async () => {},
    ...own,
  })
  const apps = [app('web'), app('billing', ['billing.localhost', 'Bücher.test'])]

  test('picks a service by its prefix, which the request loses, and says it in X-Forwarded-Prefix', () => {
    const to = pickService(apps, new Request('http://localhost:3977/billing/invoices/1?x=1'))
    expect(to?.app.name).toBe('billing')
    expect(to?.request.url).toBe('http://localhost:3977/invoices/1?x=1')
    expect(to?.request.headers.get('x-forwarded-prefix')).toBe('/billing')
    expect(pickService(apps, new Request('http://localhost/billing'))?.request.url).toBe(
      'http://localhost/',
    )
  })

  test('removing the service prefix preserves the authority, query, method and payload', async () => {
    const req = new Request('http://localhost:3977/billing//items/1?x=1&x=%2F', {
      method: 'POST',
      body: 'one',
    })
    const to = pickService(apps, req)
    expect(to?.app.name).toBe('billing')
    expect(to?.request.url).toBe('http://localhost:3977//items/1?x=1&x=%2F')
    expect(to?.request.method).toBe('POST')
    expect(await to?.request.text()).toBe('one')
    expect(to?.request.headers.get('x-forwarded-prefix')).toBe('/billing')
  })

  test('by its `hosts`, whatever the path; the first service answers what no prefix claims', () => {
    const byHost = pickService(
      apps,
      new Request('http://localhost:3977/invoices/1', {
        headers: { host: 'billing.localhost:3977' },
      }),
    )
    expect(byHost?.app.name).toBe('billing')
    expect(byHost?.request.url).toBe('http://localhost:3977/invoices/1')
    // As a browser asks for it.
    expect(pickService(apps, new Request('http://bücher.test/'))?.app.name).toBe('billing')
    expect(pickService(apps, new Request('http://localhost/billingx'))?.app.name).toBe('web')
    expect(pickService(apps, new Request('http://localhost/'))?.app.name).toBe('web')
    expect(pickService([], new Request('http://localhost/'))).toBeUndefined()
  })

  test('apps that share the sources: the printed addresses are those of production, islands and updates work', async () => {
    const root = create({
      'fyrqo.config.ts': `export default { services: {
  web: { routes: { exclude: ['/admin', '/api', '/_fyrqo/ch/ops'] } },
  admin: { routes: { include: ['/admin', '/_fyrqo/ch'], exclude: ['/admin/internal'] } },
  api: { routes: { include: ['/api/users', '/api/teams'] } },
} }`,
      'src/channels/chat.ts': 'export const join = () => {}',
      'src/channels/ops.ts': 'export const join = () => {}',
      'src/routes/+page.tsx': PAGE,
      'src/routes/admin/+page.tsx': `import { Badge } from '../../components/Größe.tsx'
export default () => <Badge />`,
      'src/routes/api/users/+server.ts': `export const GET = () => new Response('Ada')`,
      'src/components/Cart.tsx': island(),
      'src/components/Größe.tsx': `export function Badge() {
  return <button onClick={() => {}}>New</button>
}`,
    })
    const running = await Promise.all(
      ['web', 'admin', 'api'].map((service) => devApp({ root, overrides: {}, service })),
    )
    const get = async (path: string): Promise<[string | undefined, Response | undefined]> => {
      const to = pickService(running, new Request(`http://localhost:3977${path}`))
      const srv = { upgrade: () => false, timeout: () => {} }
      return [to?.app.name, to && (await to.app.fetch(to.request, srv))]
    }
    try {
      const [name, page] = await get('/admin')
      expect([name, page?.status]).toEqual(['admin', 200])
      const html = (await page?.text()) ?? ''
      const script = /data-c="([^"]+)"/.exec(html)?.[1] ?? ''
      expect(script).toStartWith('/_fyrqo/')
      expect([(await get(script))[0], (await get(script))[1]?.status]).toEqual(['admin', 200])
      // The page asks for the updates of its own app.
      expect(html).toContain('"/__fyrqo/reload?service=admin"')
      expect((await get('/__fyrqo/reload?service=admin'))[0]).toBe('admin')
      const [api, users] = await get('/api/users')
      expect([api, await users?.text()]).toEqual(['api', 'Ada'])
      expect((await get('/admin/internal'))[1]?.status).toBe(404)
      // A page's channel is on the page's own address: the first app that serves it answers.
      for (const [channel, name] of Object.entries({ chat: 'web', ops: 'admin' })) {
        const [app, stream] = await get(`/_fyrqo/ch/${channel}`)
        expect([app, stream?.status]).toEqual([name, 200])
        await stream?.body?.cancel()
      }
      expect((await get('/web'))[1]?.status).toBe(200)
    } finally {
      for (const app of running) await app.stop()
    }
  }, 30_000)

  test('services that keep their translations in one folder do not build each other again without end', async () => {
    const service = (name: string) => ({
      [`services/${name}/server.ts`]: `import { defineService } from 'fyrqo/server'
export default defineService({ routes: './routes' })`,
      [`services/${name}/routes/+page.tsx`]: `export default () => <h1>Welcome to ${name}</h1>`,
    })
    const root = linkFyrqo(
      create({
        'fyrqo.config.ts': `export default { i18n: { source: 'en', locales: ['en', 'fr'] }, services: {
  sales: { entry: 'services/sales/server.ts' }, stock: { entry: 'services/stock/server.ts' },
} }`,
        ...service('sales'),
        ...service('stock'),
      }),
    )
    const apps: DevApp[] = []
    for (const service of ['sales', 'stock'])
      apps.push(await devApp({ root, overrides: {}, service }))
    // The first builds write the folder.
    await Bun.sleep(700)
    let updates = 0
    try {
      for (const app of apps)
        app.publish = () => {
          updates++
        }
      writeFileSync(
        join(root, 'services/sales/routes/+page.tsx'),
        `export default () => <h1>Good morning</h1>`,
      )
      await Bun.sleep(1500)
    } finally {
      for (const app of apps) await app.stop()
    }
    // The edit, and the new text that it brought into the folder both read.
    expect(updates).toBeGreaterThan(0)
    expect(updates).toBeLessThanOrEqual(4)
    const file = [...new Bun.Glob('**/fr.po').scanSync(root)][0] ?? ''
    const texts = readFileSync(join(root, file), 'utf8')
    for (const text of ['Good morning', 'Welcome to stock']) expect(texts).toContain(text)
    expect(texts).not.toContain('#~')
  }, 30_000)
})

test('positionals: the service names of `fyrqo build billing --runtime rust search`', () => {
  expect(
    positionals(['billing', '--runtime', 'rust', 'search', '--port', '3000', '--sbom']),
  ).toEqual(['billing', 'search'])
})

describe('`fyrqo build` and `fyrqo start` with services', () => {
  function startLocal(root: string, name: string) {
    return start(name, {
      dist: join(root, 'dist'),
      argv: ['--port', String(freePort()), '--host', '127.0.0.1', '--workers', '1'],
    })
  }

  test('a static page and a server use separate adapters and route lists', async () => {
    const adapter = join(import.meta.dir, '..', '..', 'src', 'adapters', 'static', 'index.ts')
    const root = create({
      'fyrqo.config.ts': `export default { services: {
        site: { entry: 'site/server.ts', routes: { exclude: ['/internal'] } },
        api: { entry: 'api/server.ts', routes: { include: ['/items'] } },
      } }`,
      'site/server.ts': `import { staticAdapter } from ${JSON.stringify(adapter)}
export default { adapter: staticAdapter() }`,
      'site/routes/+page.tsx': 'export default function Home() { return <main>Welcome</main> }',
      'site/routes/internal/+page.tsx':
        'export default function Internal() { return <main>Internal</main> }',
      'api/server.ts': 'export default {}',
      'api/routes/items/+server.ts': ENDPOINT('{ ok: true }'),
      'api/routes/internal/+server.ts': ENDPOINT('{ internal: true }'),
    })
    await buildServices(root, {}, [], { sbom: false, version: '0.0.0' })
    const site = join(root, 'dist', 'site', 'static')
    expect(readFileSync(join(site, 'index.html'), 'utf8')).toContain('Welcome')
    expect(existsSync(join(site, 'internal', 'index.html'))).toBe(false)
    expect(existsSync(join(site, 'internal.html'))).toBe(false)
    const running = await startLocal(root, 'api')
    try {
      expect(await (await fetch(new URL('/items', running.url))).json()).toEqual({ ok: true })
      expect((await fetch(new URL('/internal', running.url))).status).toBe(404)
    } finally {
      await running.stop()
    }
  })

  test('each service into dist/<name>, deployable alone; start() serves one; its page switches to the others', async () => {
    const root = twoServices(
      CONFIG.replace("runtime: 'rust',", '')
        .replace('tls: true,', '')
        .replace('env: { server: { BILLING_KEY: { required: true } } },', ''),
      {
        'src/server.ts':
          "export default { api: { openapi: { enabled: true, info: { title: 'Web', version: '1' } } } }\n",
        'services/billing/server.ts':
          "export default { api: { openapi: { enabled: true, info: { title: 'Billing', version: '1' } }, docs: { enabled: true } } }\n",
      },
    )
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await buildServices(root, {}, [], { sbom: false, version: '0.0.0' })
    } finally {
      log.mockRestore()
    }
    for (const name of ['web', 'billing']) {
      expect(JSON.parse(readFileSync(join(root, 'dist', name, 'service.json'), 'utf8'))).toEqual({
        name,
        runtime: 'ts',
        binary: 'app',
      })
      expect(existsSync(join(root, 'dist', name, 'index.js'))).toBe(true)
      expect(existsSync(join(root, '.fyrqo', 'services', name, 'openapi.json'))).toBe(true)
    }
    // The service's own options: its port and host, as the config entry says.
    const serve = JSON.parse(
      readFileSync(join(root, 'dist', 'billing', 'server', 'serve.json'), 'utf8'),
    )
    expect([serve.port, serve.host]).toEqual([3101, '127.0.0.1'])
    // Billing's reference page has web's document too, at <path>/web, with the switcher.
    const options = readFileSync(join(root, 'dist', 'billing', 'server', 'options.json'), 'utf8')
    expect(options).toContain('"path":"/docs/api/web"')
    const running = await startLocal(root, 'billing')
    try {
      const res = await fetch(new URL('/invoices/7', running.url))
      expect(await res.json()).toEqual({ service: 'billing' })
      expect((await fetch(new URL('/internal', running.url))).status).toBe(404)
    } finally {
      await running.stop()
    }
  })

  test('`fyrqo start` runs each in a process of its own, and none outlives the command, even killed with SIGKILL', async () => {
    const [web, billing] = [freePort(), freePort()]
    const root = twoServices(
      `export default { services: {
  web: { entry: 'src/server.ts', port: ${web}, host: '127.0.0.1' },
  billing: { entry: 'services/billing/server.ts', port: ${billing}, host: '127.0.0.1' },
} }
`,
      { 'services/billing/server.ts': 'export default {}\n' },
    )
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await buildServices(root, {}, [], { sbom: false, version: '0.0.0' })
    } finally {
      log.mockRestore()
    }
    const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
    const command = Bun.spawn([process.execPath, cli, 'start', '--workers', '1', '--root', root], {
      stdout: 'ignore',
      stderr: 'inherit',
    })
    const answers = (port: number, path: string): Promise<boolean> =>
      fetch(`http://127.0.0.1:${port}${path}`).then(
        (r) => r.ok,
        () => false,
      )
    const until = async (check: () => Promise<boolean>): Promise<boolean> => {
      for (let i = 0; i < 100; i++) {
        if (await check()) return true
        await Bun.sleep(100)
      }
      return false
    }
    try {
      expect(await until(() => answers(web, '/api/hello'))).toBe(true)
      expect(await until(() => answers(billing, '/invoices/1'))).toBe(true)
      command.kill('SIGKILL')
      await command.exited
      const down = async () =>
        !(await answers(web, '/api/hello')) && !(await answers(billing, '/invoices/1'))
      expect(await until(down)).toBe(true)
    } finally {
      command.kill('SIGKILL')
    }
  })

  test('start() names a service that was not built', async () => {
    await expect(start('nope', { dist: join(create({}), 'dist') })).rejects.toThrow(
      'No built service "nope"',
    )
  })
})

test('a targeted build skips unrelated start files and keeps the workspace registry intact', async () => {
  const root = twoServices(CONFIG, {
    'services/billing/server.ts': "throw Error('unrelated entry executed')",
  })
  await run(['build', 'web', '--runtime', 'ts', '--root', root])
  expect(existsSync(join(root, 'dist/web/server/entry.js'))).toBe(true)
  expect(existsSync(join(root, '.fyrqo/types/services.d.ts'))).toBe(false)
  await expect(loadServices(root, 'dev')).rejects.toThrow('unrelated entry executed')
}, 30000)

test('a named desktop app resolves its own paths and port and refuses reinitialization', async () => {
  const root = create({
    'fyrqo.config.ts':
      "export default {portable:false,outDir:'out',services:{viewer:{entry:'viewer/start.ts',port:3857}},dev:{servicePorts:true}}",
    'viewer/start.ts': `import {tauri} from '${join(import.meta.dir, '../../src/targets/tauri/index.ts')}';export default {adapter: tauri({dir:'window'})}`,
  })
  const args = ['tauri', 'init', '--root', root]
  await run(args)
  const path = join(root, 'viewer/src-tauri/tauri.conf.json')
  const before = readFileSync(path, 'utf8')
  const { build } = JSON.parse(before)
  expect(build.frontendDist).toBe('../../out/viewer/window')
  expect(build.devUrl).toBe('http://localhost:3857')
  expect(build.beforeBuildCommand.script).toContain('build viewer')
  await expect(run(args)).rejects.toThrow('already exists')
  expect(readFileSync(path, 'utf8')).toBe(before)
})

describe('inline named apps', () => {
  const rootConfig = `export default {
    portable:false,plugins:[{name:'global'}], isolation:'error',
    backend:{routes:{exclude:['/internal']},cors:{origins:['https://public.example']}},
    css:{minify:false,split:true}, i18n:{source:'en',locales:['en','fr'],ship:'approved'},
    services:{
      web:{routes:{exclude:['/api','/internal']},plugins:[{name:'web-only'}],backend:{cors:false},css:{split:'layout'},i18n:{routing:'prefix'}},
      api:{routes:{include:['/api']},plugins:[{name:'api-only'}],i18n:false}
    }
  }`
  test('globals apply before each local override, with shared source and separate manifests', async () => {
    const root = twoServices(rootConfig, {
      'src/routes/+page.tsx': 'export default function Home(){return <main>Hello</main>}',
    })
    const { app, services } = await loadServices(root, 'dev')
    const [web, api] = services
    if (!web || !api) throw new Error('missing targets')
    expect(web.backend.cors).toBe(false)
    expect(api.backend.cors).toEqual({ origins: ['https://public.example'] })
    expect(api.backend.routes).toEqual({
      include: [{ path: '/api', exact: false }],
      exclude: [{ path: '/internal', exact: false }],
    })
    expect(web.i18n).toMatchObject({ locales: ['en', 'fr'], ship: 'approved', routing: 'prefix' })
    expect(api.i18n).toBeUndefined()
    expect(web.css).toMatchObject({ minify: false, split: 'layout' })
    expect(api.css.split).toBe(true)
    expect(web.plugins.map((p) => p.name)).toEqual(['global', 'web-only'])
    expect(api.plugins.map((p) => p.name)).toEqual(['global', 'api-only'])
    expect(ownerOf(ownership(app, services), join(root, 'src/routes/+page.tsx'))).toBeUndefined()
    await writeServicesTypes(app, services)
    for (const target of services) {
      const name = target.service?.name
      if (!name) throw new Error('unnamed')
      const sibling = name === 'web' ? 'api' : 'web'
      const types = readFileSync(join(target.workDir, 'types/plugins.d.ts'), 'utf8')
      expect(types).toContain(`["${name}"]['plugins']`)
      expect(types).not.toContain(`["${sibling}"]`)
      const gen = join(target.workDir, 'gen')
      writePluginsModule(root, gen, { own: [['services', name, 'plugins']] })
      const module = readFileSync(join(gen, 'plugins-0.ts'), 'utf8')
      expect(module).toContain(name + '-only')
      expect(module).not.toContain(sibling + '-only')
    }
  })
  test('a channel of the shared folder is built into the apps whose route lists keep it', async () => {
    const root = create({
      'fyrqo.config.ts': `export default { portable: false, services: {
  web: { routes: { exclude: ['/admin', '/_fyrqo/ch/ops'] } },
  admin: { routes: { include: ['/admin', '/_fyrqo/ch/ops'] } },
} }`,
      'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>',
      'src/routes/admin/+page.tsx': 'export default () => <h1>Admin</h1>',
      'src/channels/chat.ts': 'export const join = () => {}',
      'src/channels/ops.ts': 'export const join = () => {}',
    })
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const built = async (name: string) => {
      const { serverEntry } = await build(await loadConfig(root, 'production', {}, name))
      return Object.keys((await import(serverEntry)).channels)
    }
    const [web, admin] = [await built('web'), await built('admin')]
    const said = log.mock.calls.flat().join('\n')
    log.mockRestore()
    expect([web, admin]).toEqual([['chat'], ['ops']])
    expect(said).toContain('web: channels: 1 served, 1 left out (/_fyrqo/ch/ops)')
  })
  test('unknown options and ambiguous sources identify the named app', async () => {
    await expect(
      loadConfig(twoServices(rootConfig.replace('css:{split:', 'css:{splut:'))),
    ).rejects.toThrow('services.web.css.splut')
    await expect(
      loadConfig(
        twoServices(rootConfig.replace('web:{', "web:{entry:'src/server.ts',srcDir:'src',")),
      ),
    ).rejects.toThrow('either entry or srcDir')
  })
})

test('no-argument app selection is shared by dev, preview and build', async () => {
  const services = { web: {}, api: {} }
  const never = (): never => {
    throw new Error('unexpected prompt')
  }
  expect(chooseApps(services, 'api', never)).toEqual(['api'])
  expect(chooseApps({}, undefined, never)).toEqual([])
  expect(chooseApps({ web: {} }, undefined, never)).toEqual([])
  expect(chooseApps(services, undefined, () => null)).toBeUndefined()
  expect(chooseApps(services, undefined, () => '')).toEqual(['web'])
  expect(chooseApps(services, undefined, () => '0')).toEqual([])
  const answers = ['bad', '2']
  expect(chooseApps(services, undefined, () => answers.shift() ?? null)).toEqual(['api'])
  const root = twoServices(`export default {defaultService:'web',services:{web:{},api:{}}}`)
  expect((await loadConfig(root)).defaultService).toBe('web')
  await expect(
    loadConfig(twoServices(`export default {defaultService:'oops',services:{web:{}}}`)),
  ).rejects.toThrow('defaultService')
})

test('explicit parallelism, subsets and argument boundaries are independent of the default', async () => {
  expect(appArguments(['--all', '--parallel=3', '--port', '3917'])).toEqual({
    names: [],
    all: true,
    parallel: 3,
    flags: ['--port', '3917'],
  })
  expect(appArguments(['web', 'api', 'web', '--parallel'])).toMatchObject({
    names: ['web', 'api'],
    parallel: 2,
  })
  expect(appArguments(['--service', 'web', '--report', 'files'])).toMatchObject({
    names: ['web'],
    parallel: 1,
  })
  expect(() => appArguments(['--all', 'web'])).toThrow('Choose')
  expect(() => appArguments(['--parallel=0'])).toThrow('positive')
  let active = 0,
    peak = 0
  const visited: number[] = []
  await runApps([1, 2, 3, 4, 5], 2, async (n) => {
    peak = Math.max(peak, ++active)
    visited.push(n)
    await Promise.resolve()
    active--
  })
  expect(visited).toEqual([1, 2, 3, 4, 5])
  expect(peak).toBe(2)
  await expect(
    runApps([1, 2, 3], 2, async (n) => {
      if (n === 1) throw new Error('first')
      active++
      await Promise.resolve()
      active--
    }),
  ).rejects.toThrow('first')
  expect(active).toBe(0)
})
