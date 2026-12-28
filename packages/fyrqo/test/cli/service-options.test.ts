import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { writePluginsModule } from '../../src/cli/plugins.ts'
import { loadServices, writeServicesTypes } from '../../src/cli/service-run.ts'
import { resolveService, serviceConfig } from '../../src/cli/services.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
const project = (body: string, files: Record<string, string> = {}) =>
  create({ 'fyrqo.config.ts': `export default ${body}`, ...files })

test('named overrides inherit unmodified nested fields and do not share mutable arrays', () => {
  const config = {
    server: { limits: { bodyBytes: 4096, requestTimeout: 5000 }, reserve: 0.1 },
    backend: { routes: { include: ['/x'], exclude: ['/admin'] } },
    services: { one: { routes: { include: [] }, server: { reserve: 0 } }, two: {} },
  }
  const read = (name: string) =>
    serviceConfig('.', config, resolveService('.', config, name), {
      server: { limits: { bodyBytes: 8192 } },
    })
  const one = read('one')
  expect(one.server).toEqual({ limits: { bodyBytes: 8192, requestTimeout: 5000 }, reserve: 0 })
  expect(one.backend?.routes?.include).toEqual([])
  expect(one.backend?.routes?.exclude).not.toBe(config.backend.routes.exclude)
  expect(read('two').backend?.routes).toEqual({ include: ['/x'], exclude: ['/admin'] })
  expect(config.backend.routes.exclude).toEqual(['/admin'])
})

test('nested defaults, plugin replacement, selective reset, generated modules and types agree', async () => {
  const root = project(
    `{
    plugins:[{name:'base'},{name:'audit', value:'old'},{name:'omitted'}],
    resources:{memory:'1GiB',workers:2,usage:'95%'},
    deploy:{target:'test',readiness:{successes:2,timeout:1000}},
    services:{
      a:{entry:'src/server.ts',plugins:[{name:'audit',value:'new'}],excludePlugins:['omitted'],deploy:{readiness:{successes:3}}},
      b:{inherit:{plugins:false},plugins:[{name:'alone'}],deploy:false},
      c:{inherit:false},
      d:{}
    }
 }`,
    { 'src/server.ts': "export default {resources:{usage:'full'},plugins:[{name:'start'}]}" },
  )
  const { app, services } = await loadServices(root, 'dev')
  const [a, b, c, d] = services
  if (!a || !b || !c || !d) throw new Error('missing services')
  expect(a.resources).toEqual({ memory: '1GiB', workers: 2, usage: 'full' })
  expect(a.server.reserve).toBe(0)
  expect(a.deploy).toEqual({ target: 'test', readiness: { successes: 3, timeout: 1000 } })
  expect(b.deploy).toBe(false)
  expect(c.deploy).toBeUndefined()
  expect(c.resources).toBeUndefined()
  expect(c.outDir).toBe(join(root, 'dist', 'c'))
  expect(d.resources?.usage).toBe('95%')
  expect(d.plugins.map((p) => p.name)).toEqual(['base', 'audit', 'omitted'])
  expect(b.plugins.map((p) => p.name)).toEqual(['alone'])
  expect(a.plugins.map((p) => p.name)).toEqual(['base', 'start', 'audit'])
  await writeServicesTypes(app, services)
  const gen = join(a.workDir, 'gen')
  writePluginsModule(root, gen, {
    entry: a.service?.entry,
    own: [['services', 'a', 'plugins']],
    selection: a.service?.pluginSelection,
  })
  const actual = await import(join(gen, 'plugins.ts'))
  expect(actual.plugins).toEqual(a.plugins)
  const types = readFileSync(join(a.workDir, 'types/plugins.d.ts'), 'utf8')
  expect(types).toContain("['plugins']>[0]")
  expect(types).not.toContain("['plugins']>[1]")
  expect(readFileSync(join(gen, 'plugins-0.ts'), 'utf8')).not.toContain('omitted')
})

test('a service that leaves a plugin out inherits the rules without the key of that plugin', async () => {
  const root = project(
    `{
    plugins:[{name:'tenant'},{name:'audit'}],
    rules:{'/shop/**':{tenant:'eu',audit:true,timeout:100}},
    services:{
      all:{},
      some:{excludePlugins:['tenant'],rules:{'/shop/**':{timeout:200}}},
      none:{inherit:{plugins:false}},
      own:{excludePlugins:['tenant'],rules:{'/shop/**':{tenant:'us'}}}
    }
 }`,
  )
  const rules = async (name: string) =>
    (await loadConfig(root, 'dev', {}, name)).app.rules?.map(({ rules }) => rules)
  expect(await rules('all')).toMatchObject([
    { timeout: 100, plugins: { tenant: 'eu', audit: true } },
  ])
  const [some] = (await rules('some')) ?? []
  expect(some).toMatchObject({ timeout: 200 })
  expect(some?.plugins).toEqual({ audit: true })
  const [none] = (await rules('none')) ?? []
  expect(none).toMatchObject({ timeout: 100 })
  expect(none?.plugins).toBeUndefined()
  // A rule of its own for a plugin it leaves out is a mistake.
  await expect(rules('own')).rejects.toThrow('`rules.tenant` is not a rule')
})

test('invalid exclusions, groups, aliases, duplicate definitions and unsafe values identify their service', async () => {
  for (const [field, expected] of [
    ["excludePlugins:['missing']", 'inherited plugin'],
    ['inherit:{resourcez:false}', 'inherit'],
    ["plugins:[{name:'test'},{name:'test'}]", 'listed twice'],
    ['port:8080,server:{port:9090}', 'server.port'],
    ["resources:{usage:'101%'}", 'resources.usage'],
  ]) {
    const root = project(`{services:{a:{${field}}}}`)
    await expect(loadConfig(root, 'dev', {}, 'a')).rejects.toThrow(expected)
  }
})

test('an inherited localization callback does not turn its entire group into an opaque value', () => {
  const protect = (text: string) => [text]
  const config = {
    i18n: { source: 'en', locales: ['en', 'de'], protect, aliases: { 'en-GB': 'en' } },
    services: { one: { i18n: { locales: ['en'] } }, two: {} },
  }
  const read = (name: string) =>
    serviceConfig('.', config, resolveService('.', config, name), {}).i18n
  const one = read('one')
  expect(one?.protect).toBe(protect)
  expect(one?.aliases).toEqual(config.i18n.aliases)
  expect(one?.aliases).not.toBe(config.i18n.aliases)
  expect(one?.locales).toEqual(['en'])
  expect(read('two')?.locales).toEqual(['en', 'de'])
})
