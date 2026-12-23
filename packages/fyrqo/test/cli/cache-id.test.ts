import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The build a copy in `app.cache.store` belongs to, and the client router's own id. */
async function idOf(files: Record<string, string>): Promise<{ cacheId?: string; build?: string }> {
  const root = create(files)
  await buildApp(root)
  const manifest: { cacheId?: string; build?: string } = JSON.parse(
    readFileSync(join(root, 'dist/server/manifest.json'), 'utf8'),
  )
  // The TypeScript server and the Rust runtime read the same id.
  expect(readFileSync(join(root, 'dist/server/manifest.js'), 'utf8')).toContain(
    `"cacheId":"${manifest.cacheId}"`,
  )
  return manifest
}

const news = (text: string): Record<string, string> => ({
  'fyrqo.config.ts': "export default { app: { navigation: 'client' } }",
  'src/routes/+page.tsx': `export const revalidate = 60
export const loader = () => '${text}'
export default (p) => <p>{p.data}</p>
`,
})

test('the same app built twice keeps its cached copies; any change to it starts with none', async () => {
  const first = await idOf(news('one'))
  expect(first.cacheId).toMatch(/^[0-9a-z]{8,}$/)
  expect(await idOf(news('one'))).toEqual(first)
  // Code that runs on the server only: the browser's files are the same, the page is not.
  const server = await idOf(news('two'))
  expect(server.build).toBe(first.build as string)
  expect(server.cacheId).not.toBe(first.cacheId as string)
  const option = await idOf({
    ...news('one'),
    'fyrqo.config.ts': "export default { app: { navigation: 'client', lang: 'es' } }",
  })
  // The app's Rust code, which either runtime calls.
  const crate = (n: number): Record<string, string> => ({
    ...news('one'),
    'crates/shop/Cargo.toml': '[package]\nname = "shop"\nversion = "0.1.0"\nedition = "2024"\n',
    'crates/shop/src/lib.rs': `pub fn price() -> u32 { ${n} }\n`,
  })
  const config = { 'fyrqo.config.ts': "export default { backend: { crate: 'crates/shop' } }" }
  const rust = await idOf({ ...crate(1), ...config })
  const rust2 = await idOf({ ...crate(2), ...config })
  const all = [first, server, option, rust, rust2].map((m) => m.cacheId)
  expect(new Set(all).size).toBe(all.length)
}, 120_000)

test('a dev build has none: nothing is kept in dev', async () => {
  const root = create(news('one'))
  await build(await loadConfig(root), { dev: true })
  const manifest: object = JSON.parse(readFileSync(join(root, 'dist/server/manifest.json'), 'utf8'))
  expect(manifest).not.toHaveProperty('cacheId')
}, 60_000)
