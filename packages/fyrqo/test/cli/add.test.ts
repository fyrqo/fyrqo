import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setupCloudflare, wranglerStarter } from '../../src/cli/add.ts'

const app = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-add-'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
  return root
}

const CONFIG = `import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  app: { lang: 'en' },
})
`

test('fyrqo add cloudflare writes wrangler.jsonc and sets the adapter', () => {
  const root = app({ 'package.json': '{"name":"@acme/My Shop"}', 'fyrqo.config.ts': CONFIG })
  const notes = setupCloudflare(root)
  expect(readFileSync(join(root, 'wrangler.jsonc'), 'utf8')).toBe(wranglerStarter('my-shop'))
  expect(
    readFileSync(join(root, 'fyrqo.config.ts'), 'utf8'),
  ).toBe(`import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  adapter: cloudflareAdapter(),
  app: { lang: 'en' },
})
`)
  expect(notes).toEqual([
    'wrote wrangler.jsonc: put your bindings there',
    'fyrqo.config.ts: adapter: cloudflareAdapter()',
  ])
  // Running it again changes nothing.
  setupCloudflare(root)
  expect(
    readFileSync(join(root, 'fyrqo.config.ts'), 'utf8').match(/cloudflareAdapter\(/g),
  ).toHaveLength(1)
})

test('an existing Wrangler config is kept, with the keys Fyrqo owns pointed out', () => {
  const toml = 'name = "x"\nmain = "src/index.ts"\npages_build_output_dir = "dist"\n'
  const root = app({ 'wrangler.toml': toml })
  const [note, config] = setupCloudflare(root)
  expect(readFileSync(join(root, 'wrangler.toml'), 'utf8')).toBe(toml)
  expect(note).toContain('wrangler.toml: remove main, pages_build_output_dir')
  expect(config).toContain('set adapter: cloudflareAdapter()')

  const json = app({
    'wrangler.json': '{ "name": "x", "assets": { "directory": "dist" } }',
    'fyrqo.config.ts': CONFIG.replace('app:', 'adapter: bunAdapter(),\n  app:'),
  })
  const [jsonNote, kept] = setupCloudflare(json)
  expect(jsonNote).toContain('remove assets.directory')
  expect(kept).toContain('set adapter')
  expect(readFileSync(join(json, 'fyrqo.config.ts'), 'utf8')).not.toContain('cloudflareAdapter')
})

test('a clean existing config is kept as is', () => {
  const root = app({ 'wrangler.jsonc': '{ "name": "x" }' })
  expect(setupCloudflare(root)[0]).toBe('kept wrangler.jsonc')
})
