import { afterAll, expect, spyOn, test } from 'bun:test'
import { inspectCommand } from '../../src/cli/config-view.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** What `fyrqo config <operation> <names>` prints. */
async function printed(root: string, operation: string, ...names: string[]) {
  const log = spyOn(console, 'log').mockImplementation(() => {})
  try {
    await inspectCommand(root, operation, names, {}, true)
    return JSON.parse(String(log.mock.calls.at(-1)?.[0]))
  } finally {
    log.mockRestore()
  }
}

test('config diff compares what two apps have, plugins too, and prints no private value', async () => {
  const root = linkFyrqo(
    create({
      'fyrqo.config.ts': `import { compression, etag, health, securityHeaders } from 'fyrqo/plugins'
export default {
  plugins: [etag(), health({ path: '/healthz' })],
  app: { lang: 'en', head: '<meta name="a" content="never-print-me">' },
  services: {
    web: {
      plugins: [securityHeaders({ preset: 'strict' }), compression({ minBytes: 4096 }), { name: 'own' }],
      headers: { '/': { 'x-key': 'never-print-me' } },
    },
    api: { app: { lang: 'nl' }, excludePlugins: ['health'], headers: { '/': { 'x-key': 'nor-me' } } },
  },
}`,
    }),
  )
  const { web, api } = await printed(root, 'diff', 'web', 'api')
  const setting = (value: unknown, source: string) => ({ value, source })
  expect(web.plugins).toEqual(
    setting(['etag', 'health', 'securityHeaders', 'compression', 'own'], 'services.web'),
  )
  expect(api.plugins).toEqual(setting(['etag'], 'project'))
  expect([web.security, api.security]).toEqual([
    setting('differs', 'services.web'),
    setting({}, 'framework'),
  ])
  expect(web['server.compression.minBytes']).toEqual(setting(4096, 'services.web'))
  expect(web['server.health.path']).toEqual(setting('/healthz', 'project'))
  expect([web['app.lang'], api['app.lang']]).toEqual([
    setting('en', 'project'),
    setting('nl', 'services.api'),
  ])
  expect([web.headers, api.headers]).toEqual([
    setting('differs', 'services.web'),
    setting('differs', 'services.api'),
  ])
  // Both have these from the root.
  for (const path of ['app.head', 'app.etag', 'srcDir', 'env']) expect(web[path]).toBeUndefined()
  const all = await printed(root, 'show')
  expect(all.web['app.head']).toEqual(setting('[redacted]', 'project'))
  expect(all.web['images.widths'].value).toContain(640)
  expect([all.web.srcDir.value, all.api.stage.value]).toEqual(['src', 'production'])
  expect(JSON.stringify([web, api, all])).not.toMatch(/never-print-me|nor-me/)
})
