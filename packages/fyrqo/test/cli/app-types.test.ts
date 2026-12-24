import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ASSETS_DTS, writeAppTypes } from '../../src/cli/app-types.ts'

describe('writeAppTypes', () => {
  test('declares CSS imports in .fyrqo/types, and leaves an unchanged file alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'fyrqo-types-'))
    try {
      writeAppTypes(join(root, '.fyrqo'))
      const file = join(root, '.fyrqo', 'types', 'assets.d.ts')
      expect(readFileSync(file, 'utf8')).toBe(ASSETS_DTS)
      expect(ASSETS_DTS).toContain("declare module '*.css'")
      for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'svg'])
        expect(ASSETS_DTS).toContain(`declare module '*.${ext}' {
  const image: import('fyrqo/image').ImageSource`)
      const before = statSync(file).mtimeMs
      writeAppTypes(join(root, '.fyrqo'))
      expect(statSync(file).mtimeMs).toBe(before)
      // The work folder is the app's choice (`workDir`): the types go where it is.
      writeAppTypes(join(root, 'generated'))
      expect(readFileSync(join(root, 'generated', 'types', 'assets.d.ts'), 'utf8')).toBe(ASSETS_DTS)
      // The types of the app's OpenAPI document go with it.
      const api = join(root, '.fyrqo', 'types', 'api.d.ts')
      writeFileSync(api, 'export {}')
      writeAppTypes(join(root, '.fyrqo'))
      expect(existsSync(api)).toBe(true)
      writeAppTypes(join(root, '.fyrqo'), undefined, [], false)
      expect(existsSync(api)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
