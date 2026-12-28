import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildServices } from '../../src/cli/build-command.ts'
import { type FyrqoConfig, loadConfig } from '../../src/cli/config.ts'
import { appNames, expandForms, pluginPaths } from '../../src/cli/forms.ts'
import { listsPlugins } from '../../src/cli/plugin-source.ts'
import { writePluginsModule } from '../../src/cli/plugins.ts'
import { loadServices, writeServicesTypes } from '../../src/cli/service-run.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const project = (config: string, files: Record<string, string> = {}): string =>
  create({
    'fyrqo.config.ts': config,
    'src/routes/+page.tsx': 'export default function Home() {\n  return <p>home</p>\n}\n',
    ...files,
  })

/** The names and the values of the apps that a config has once it is read. */
const apps = (config: FyrqoConfig): NonNullable<FyrqoConfig['services']> =>
  expandForms(config).services ?? {}

describe('a form is a named app', () => {
  test("with the app's options and its own over them, in the app's place", () => {
    const services = apps({
      services: {
        before: {},
        store: {
          srcDir: 'src/store',
          app: { lang: 'en', head: '<meta name="a">' },
          excludePlugins: ['one'],
          forms: {
            web: {},
            desktop: { app: { head: '<meta name="b">' }, excludePlugins: ['two', 'one'] },
          },
        },
        after: {},
      },
    })
    expect(Object.keys(services)).toEqual(['before', 'store-web', 'store-desktop', 'after'])
    expect(services['store-web']).toEqual({
      srcDir: 'src/store',
      app: { lang: 'en', head: '<meta name="a">' },
      excludePlugins: ['one'],
    })
    expect(services['store-desktop']).toEqual({
      srcDir: 'src/store',
      app: { lang: 'en', head: '<meta name="b">' },
      excludePlugins: ['one', 'two'],
    })
  })

  test('at the root of a project with one app, by its own name', () => {
    const config: FyrqoConfig = {
      app: { lang: 'de' },
      forms: { web: {}, extension: { port: 3100 } },
    }
    expect(expandForms(config)).toEqual({
      app: { lang: 'de' },
      services: { web: {}, extension: { port: 3100 } },
    })
  })

  // Each of these can be written in two places, and a named app takes only one of them.
  test.each([
    [{ port: 1 }, { server: { port: 2 } }],
    [{ server: { port: 1 } }, { port: 2 }],
    [{ host: 'a' }, { server: { host: 'b' } }],
    [{ server: { tls: true } }, { tls: false }],
    [{ runtime: 'rust' }, { backend: { runtime: 'ts' } }],
    [{ backend: { runtime: 'rust' } }, { runtime: 'ts' }],
    [{ system: 'linux-x64' }, { backend: { system: 'linux-arm64' } }],
  ] as const)('a form replaces %j by %j', (app, form) => {
    expect(apps({ services: { a: { ...app, forms: { web: form } } } })['a-web']).toEqual(form)
  })

  test('its route lists join those of the app, wherever each is written', () => {
    const lists = (app: object, form: object) =>
      apps({ services: { a: { ...app, forms: { web: form } } } })['a-web']
    const [include, exclude] = [{ include: ['/a'] }, { exclude: ['/a/b'] }]
    const both = { ...include, ...exclude }
    expect(lists({ routes: include }, { routes: exclude })).toEqual({ routes: both })
    expect(lists({ routes: include }, { backend: { routes: exclude } })).toEqual({
      backend: { routes: both },
    })
    expect(lists({ backend: { routes: include } }, { routes: exclude })).toEqual({ routes: both })
  })

  test('what cannot be is refused with the place it is written', () => {
    expect(() => apps({ services: { a: {} }, forms: { web: {} } })).toThrow('`forms` next to')
    expect(() => apps({ services: { a: { forms: {} } } })).toThrow('services.a.forms has no form')
    expect(() => apps({ services: { 'a-web': {}, a: { forms: { web: {} } } } })).toThrow(
      'services.a.forms.web makes an app called "a-web", and there is one already',
    )
    expect(() => apps({ services: { a: { forms: { web: {} } }, 'a-web': {} } })).toThrow(
      'services.a-web makes an app called "a-web", and there is one already',
    )
  })

  test('the config takes the options of a named app but the source, which the forms share', async () => {
    const read = (form: string) =>
      loadConfig(project(`export default { services: { a: { forms: { web: ${form} } } } }`))
    await read("{ adapter: { name: 'x', adapt() {} }, routes: { include: ['/'] } }")
    for (const form of ["{ srcDir: 'x' }", "{ entry: 'x.ts' }", '{ forms: {} }', '{ outDir: "x" }'])
      await expect(read(form)).rejects.toThrow('services.a.forms.web')
  })
})

test('a command takes a form, or the app for all of them', async () => {
  const services = apps({ services: { store: { forms: { web: {}, desktop: {} } }, api: {} } })
  expect(appNames(services, ['store'])).toEqual(['store-web', 'store-desktop'])
  expect(appNames(services, ['api', 'store-desktop', 'store'])).toEqual([
    'api',
    'store-desktop',
    'store-web',
  ])
  expect(() => appNames(services, ['shop'])).toThrow(
    'No service "shop": the config has store-web, store-desktop, api.',
  )
  const root = project(
    "export default { defaultService: 'store', services: { store: { forms: { web: {}, desktop: {} } } } }",
  )
  expect((await loadConfig(root)).defaultService).toBe('store')
  await expect(loadConfig(root, 'production', {}, 'store')).rejects.toThrow(
    '"store" has several forms: name one of store-web, store-desktop.',
  )
})

test('the forms of an app share its translations, and none takes away what another needs', async () => {
  const i18n = "i18n: { source: 'en', locales: ['en', 'de'] }"
  const forms = 'forms: { web: {}, desktop: {} }'
  const named = await loadServices(
    project(`export default { ${i18n}, services: { a: { ${forms} }, b: {} } }`),
    'production',
  )
  const dirs = named.services.map((s) => [s.i18n?.dir.slice(s.root.length + 1), s.i18n?.shared])
  expect(dirs).toEqual([
    [join('src', 'locales', 'a'), true],
    [join('src', 'locales', 'a'), true],
    [join('src', 'locales', 'b'), false],
  ])
  const alone = await loadServices(project(`export default { ${i18n}, ${forms} }`), 'production')
  expect(alone.services.map((s) => [s.i18n?.dir.slice(s.root.length + 1), s.i18n?.shared])).toEqual(
    [
      [join('src', 'locales'), true],
      [join('src', 'locales'), true],
    ],
  )
})

describe('the plugins of a form', () => {
  const named = `export default {
  plugins: [{ name: 'project' }],
  services: {
    store: {
      plugins: [{ name: 'app' }, { name: 'left-out' }],
      forms: {
        web: { plugins: [{ name: 'web' }] },
        desktop: { excludePlugins: ['left-out', 'project'], plugins: [{ name: 'app', by: 'desktop' }] },
      },
    },
  },
}`
  const alone = `export default {
  plugins: [{ name: 'project' }],
  forms: { web: { plugins: [{ name: 'web' }] }, desktop: {} },
}`
  test.each([
    ['store-web', named, ['project', 'app', 'left-out', 'web']],
    ['store-desktop', named, ['app']],
    ['web', alone, ['project', 'web']],
    ['desktop', alone, ['project']],
  ])('%s has its own after those of its app and the project', async (name, config, expected) => {
    const root = project(config)
    const app = await loadConfig(root, 'production', {}, name)
    expect(app.plugins.map((p) => p.name)).toEqual(expected)
    // The server has the same ones, from the source of the config.
    const gen = join(root, 'gen')
    const { service } = app
    if (!service) throw new Error('no named app')
    writePluginsModule(root, gen, {
      own: pluginPaths(service),
      selection: service.pluginSelection,
    })
    expect((await import(join(gen, 'plugins.ts'))).plugins).toEqual([...app.plugins])
  })

  test('one that a form leaves out takes its rules along, also those of the app', async () => {
    const root = project(`export default { services: { store: {
      plugins: [{ name: 'shop' }],
      rules: { '/': { shop: true, timeout: 100 } },
      forms: { web: {}, desktop: { excludePlugins: ['shop'] } },
    } } }`)
    const rules = async (name: string) => (await loadConfig(root, 'production', {}, name)).app.rules
    expect(JSON.stringify(await rules('store-web'))).toContain('"shop":true')
    expect(JSON.stringify(await rules('store-desktop'))).not.toContain('shop')
    expect(JSON.stringify(await rules('store-desktop'))).toContain('"timeout":100')
  })

  test('two lists of one file beside the project’s keep apart', async () => {
    const root = project(named)
    const paths = [
      ['services', 'store', 'plugins'],
      ['services', 'store', 'forms', 'web', 'plugins'],
    ]
    for (const path of paths) expect(listsPlugins(join(root, 'fyrqo.config.ts'), path)).toBe(true)
    const gen = join(root, 'gen')
    writePluginsModule(root, gen, { own: paths })
    const names = (await import(join(gen, 'plugins.ts'))).plugins.map(
      (p: { name: string }) => p.name,
    )
    expect(names).toEqual(['project', 'app', 'left-out', 'web'])
  })
})

const FORM_PAGE = `import { env } from '../env.ts'
export default function Home() {
  return <main>{import.meta.env.FORM === 'web' ? <p>only on the site</p> : <p>only elsewhere</p>}<i>{env}</i></main>
}
`

test('each form is built with its own constant, into a folder of its own, and nothing is said of shared code', async () => {
  const root = project(
    "export default { isolation: 'error', services: { store: { forms: { web: {}, desktop: { routes: { include: ['/'] } } } }, other: {} } }",
    {
      'src/routes/+page.tsx': FORM_PAGE,
      'src/env.ts': "export const env = 'built for ' + String(import.meta.env.FORM)\n",
    },
  )
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await buildServices(root, {}, appNames((await loadConfig(root)).services, ['store']), {
      sbom: false,
      version: '0.0.0',
    })
    expect(warn.mock.calls.flat().join('\n')).not.toContain('isolation')
  } finally {
    warn.mockRestore()
  }
  expect(readdirSync(join(root, 'dist')).sort()).toEqual(['store-desktop', 'store-web'])
  const server = (name: string): string => {
    const dir = join(root, 'dist', name, 'server')
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.js'))
      .map((file) => readFileSync(join(dir, file), 'utf8'))
      .join('\n')
  }
  const [web, desktop] = [server('store-web'), server('store-desktop')]
  expect(web).toContain('only on the site')
  expect(web).not.toContain('only elsewhere')
  expect(desktop).toContain('only elsewhere')
  expect(desktop).not.toContain('only on the site')
})

test('import.meta.env.FORM is typed by the forms that share the code', async () => {
  const root = project(
    'export default { services: { store: { forms: { web: {}, desktop: {} } }, other: {} } }',
  )
  const { app, services } = await loadServices(root, 'dev')
  await writeServicesTypes(app, services)
  const typed = (dir: string): string | undefined => {
    const file = join(dir, 'types', 'env.d.ts')
    return existsSync(file)
      ? /readonly FORM: (.*)/.exec(readFileSync(file, 'utf8'))?.[1]
      : undefined
  }
  expect(services.map((s) => typed(s.workDir))).toEqual([
    '"web" | "desktop"',
    '"web" | "desktop"',
    undefined,
  ])
  expect(typed(app.workDir)).toBe('"web" | "desktop" | undefined')
})
