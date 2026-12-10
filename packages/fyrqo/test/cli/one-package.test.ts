import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  MOVED_IMPORTS,
  migrateImports,
  migrateOnePackage,
  migratePackageJson,
} from '../../src/cli/one-package.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-one-package-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

test('rewrites every kind of specifier to its new path', () => {
  const source = [
    "import { staticAdapter } from '@fyrqo/adapter-static'",
    'import { handler } from "@fyrqo/adapter-cloudflare/runtime"',
    "export * from '@fyrqo/server'",
    "const t = await import('@fyrqo/target-tauri/client')",
    "/** @jsxImportSource @fyrqo/core */ const x = '@fyrqo/core'",
  ].join('\n')
  const { text, internal } = migrateImports(source)
  expect(text).toBe(
    [
      "import { staticAdapter } from 'fyrqo/adapters/static'",
      'import { handler } from "fyrqo/adapters/cloudflare/runtime"',
      "export * from 'fyrqo/server'",
      "const t = await import('fyrqo/tauri/client')",
      // Only quoted specifiers change: a pragma's bare name is left for the author to read.
      "/** @jsxImportSource @fyrqo/core */ const x = 'fyrqo'",
    ].join('\n'),
  )
  expect(internal).toEqual([])
})

test('reports internal specifiers and leaves them', () => {
  const source = "import { compile } from '@fyrqo/compiler'\nimport '@fyrqo/core'"
  const { text, internal } = migrateImports(source)
  expect(text).toBe("import { compile } from '@fyrqo/compiler'\nimport 'fyrqo'")
  expect(internal).toEqual(['@fyrqo/compiler'])
  expect(migrateImports("import 'fyrqo/server'").text).toBeUndefined()
})

test('every new path is one of fyrqo exports', async () => {
  const pkg = await Bun.file(join(import.meta.dir, '../../package.json')).json()
  const exported = new Set(
    Object.keys(pkg.exports as Record<string, unknown>).map((k) => `fyrqo${k.slice(1)}`),
  )
  for (const to of Object.values(MOVED_IMPORTS)) expect(exported.has(to)).toBe(true)
})

test('package.json: drops @fyrqo/*, keeps the indent, depends on fyrqo at this version', () => {
  const before = `${JSON.stringify(
    {
      name: 'app',
      dependencies: { '@fyrqo/adapter-node': '^0.6.1', fyrqo: '^0.6.1', zod: '^4.0.0' },
      devDependencies: { '@fyrqo/spec': '0.6.1' },
    },
    null,
    '\t',
  )}\n`
  const { text, removed } = migratePackageJson(before, '0.7.0')
  expect(removed).toEqual(['@fyrqo/adapter-node', '@fyrqo/spec'])
  expect(text).toBe(
    `${JSON.stringify(
      { name: 'app', dependencies: { fyrqo: '^0.7.0', zod: '^4.0.0' }, devDependencies: {} },
      null,
      '\t',
    )}\n`,
  )
})

test('package.json: adds fyrqo only where @fyrqo/* was; keeps ranges and protocols that fit', () => {
  const added = migratePackageJson('{"dependencies":{"@fyrqo/core":"^0.6.1","a":"1"}}', '0.7.0')
  expect(JSON.parse(added.text ?? '')).toEqual({ dependencies: { a: '1', fyrqo: '^0.7.0' } })
  // No Fyrqo here at all (a scripts/ package): untouched.
  expect(migratePackageJson('{"dependencies":{"a":"1"}}', '0.7.0').text).toBeUndefined()
  // Already in range, or not a range: untouched.
  expect(migratePackageJson('{"dependencies":{"fyrqo":"^0.7.0"}}', '0.7.2').text).toBeUndefined()
  expect(
    migratePackageJson('{"dependencies":{"fyrqo":"workspace:*"}}', '0.7.0').text,
  ).toBeUndefined()
})

test('migrates an app in place, skipping dependencies and build output', () => {
  const write = (f: string, text: string) => {
    const file = join(root, f)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  write(
    'package.json',
    '{\n  "dependencies": {\n    "@fyrqo/adapter-bun": "^0.6.1",\n    "fyrqo": "^0.6.1"\n  }\n}\n',
  )
  write('fyrqo.config.ts', "import { bunAdapter } from '@fyrqo/adapter-bun'\n")
  write('tsconfig.json', '{ "compilerOptions": { "jsxImportSource": "@fyrqo/core" } }\n')
  write('src/routes/+page.tsx', "import { signal } from 'fyrqo'\n")
  write('src/lib/x.ts', "import '@fyrqo/compiler'\n")
  write('node_modules/@fyrqo/adapter-bun/index.js', "export * from '@fyrqo/server'\n")
  write('dist/server.js', "import '@fyrqo/server'\n")
  write('.fyrqo/types/x.d.ts', "import '@fyrqo/server'\n")

  const r = migrateOnePackage(root, '0.7.0')
  expect(r.changed).toEqual(['fyrqo.config.ts', 'package.json', 'tsconfig.json'])
  expect(r.removed).toEqual(['@fyrqo/adapter-bun'])
  expect(r.internal).toEqual([{ file: 'src/lib/x.ts', specifiers: ['@fyrqo/compiler'] }])
  expect(readFileSync(join(root, 'fyrqo.config.ts'), 'utf8')).toBe(
    "import { bunAdapter } from 'fyrqo/adapters/bun'\n",
  )
  expect(readFileSync(join(root, 'tsconfig.json'), 'utf8')).toContain('"jsxImportSource": "fyrqo"')
  expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(
    '{\n  "dependencies": {\n    "fyrqo": "^0.7.0"\n  }\n}\n',
  )
  expect(readFileSync(join(root, 'dist/server.js'), 'utf8')).toBe("import '@fyrqo/server'\n")
  // Running it again changes nothing.
  expect(migrateOnePackage(root, '0.7.0').changed).toEqual([])
})

test("adds og's packages where the app's config uses og, and nowhere else", () => {
  const app = join(root, 'og-app')
  mkdirSync(join(app, 'scripts'), { recursive: true })
  writeFileSync(
    join(app, 'fyrqo.config.ts'),
    "export default defineConfig({\n  og: { site: 'https://x.dev' },\n})\n",
  )
  writeFileSync(join(app, 'package.json'), '{"dependencies":{"@fyrqo/core":"^0.6.1"}}')
  writeFileSync(join(app, 'scripts', 'package.json'), '{"dependencies":{"a":"1"}}')
  const og = { satori: '^0.64.3', '@fontsource/inter': '^5.3.1' }
  migrateOnePackage(app, '0.7.0', og)
  expect(JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))).toEqual({
    dependencies: { fyrqo: '^0.7.0' },
    devDependencies: og,
  })
  expect(readFileSync(join(app, 'scripts', 'package.json'), 'utf8')).toBe(
    '{"dependencies":{"a":"1"}}',
  )
  // An app that already lists them keeps its own ranges.
  const kept = migratePackageJson(
    '{"dependencies":{"fyrqo":"^0.7.0","satori":"0.70.0"}}',
    '0.7.0',
    og,
  )
  expect(JSON.parse(kept.text ?? '')).toEqual({
    dependencies: { fyrqo: '^0.7.0', satori: '0.70.0' },
    devDependencies: { '@fontsource/inter': '^5.3.1' },
  })
})
