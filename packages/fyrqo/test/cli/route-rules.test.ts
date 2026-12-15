import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { ruleCacheRules, ruleHeaderRules } from '../../src/cli/headers.ts'

const dirs: string[] = []
const project = (config: string): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-cdn-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'fyrqo.config.ts'), config)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

test('app.cdn is off unless the app names a host: never inferred from the adapter', async () => {
  const hosts: ('cloudflare' | 'vercel' | 'netlify')[] = ['cloudflare', 'vercel', 'netlify']
  for (const host of hosts) {
    const adapter = `adapter: { name: 'fyrqo/adapters/${host}', build: async () => {} }`
    const off = await loadConfig(project(`export default { ${adapter} }`), 'production')
    expect(off.app.cdn).toBeUndefined()
    const on = await loadConfig(
      project(`export default { ${adapter}, app: { cdn: { host: '${host}' } } }`),
      'production',
    )
    expect(on.app.cdn).toEqual({ host })
  }
  const named = project(`export default { app: { cdn: { host: 'vercel', env: { token: 'VT' } } } }`)
  expect((await loadConfig(named, 'production')).app.cdn).toEqual({
    host: 'vercel',
    env: { token: 'VT' },
  })
})

test('a purge function in app.cdn is refused with where it goes: src/hooks.ts', async () => {
  const root = project(`export default { app: { cdn: { purge: async () => {} } } }`)
  await expect(loadConfig(root)).rejects.toThrow('export it from src/hooks.ts instead')
})

test("the path rules' headers are header rules; headers: null removes what earlier rules set", () => {
  const rules = ruleHeaderRules(
    { '/api/**': { headers: { 'X-A': '1', 'X-B': null } }, '/api/open/**': { headers: null } },
    [{ path: '/*', set: { 'X-Frame-Options': 'DENY' } }],
  )
  expect(rules).toEqual([
    { path: '/api/**', set: { 'X-A': '1' }, remove: ['X-B'] },
    { path: '/api/open/**', set: {}, remove: ['X-Frame-Options', 'X-A'] },
  ])
})

test("the path rules' cache for the files a host serves, the hashed assets kept immutable", () => {
  expect(
    ruleCacheRules(
      { '/**': { cache: { public: true, maxAge: 60 } }, '/docs/**': { cache: null } },
      { prefix: '/_fyrqo/', cacheControl: 'public, max-age=31536000, immutable' },
    ),
  ).toEqual([
    { path: '/**', set: { 'Cache-Control': 'public, max-age=60' }, remove: [] },
    {
      path: '/_fyrqo/*',
      set: { 'Cache-Control': 'public, max-age=31536000, immutable' },
      remove: [],
    },
  ])
})
