import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { movedPackages, packageFiles } from './publish-moved.ts'

const fyrqo = JSON.parse(
  readFileSync(join(import.meta.dir, '..', 'packages', 'fyrqo', 'package.json'), 'utf8'),
) as { exports: Record<string, unknown> }
const publicPaths = new Set(
  Object.keys(fyrqo.exports).map((k) => (k === '.' ? 'fyrqo' : `fyrqo${k.slice(1)}`)),
)

test('the 26 packages on npm get a last release that depends on fyrqo alone', () => {
  const moved = movedPackages()
  expect(moved).toHaveLength(26)
  expect(moved.map((m) => m.name)).not.toContain('@fyrqo/i18n')
  for (const m of moved) {
    const pkg = JSON.parse(packageFiles(m, '0.7.0')['package.json'] as string)
    expect(pkg.version).toBe('0.7.0')
    expect(pkg.dependencies).toEqual({ fyrqo: '^0.7.0' })
  }
})

test('every entry re-exports a public path of fyrqo, or says it is internal now', () => {
  for (const m of movedPackages()) {
    const files = packageFiles(m, '0.7.0')
    for (const [entry, target] of Object.entries(m.entries)) {
      const f = entry === '.' ? 'index' : entry.slice(2)
      if (target) {
        expect(publicPaths.has(target)).toBe(true)
        expect(files[`${f}.js`]).toBe(`export * from '${target}'\n`)
      } else expect(files[`${f}.js`]).toContain('internal')
    }
  }
  const node = movedPackages().find((m) => m.name === '@fyrqo/adapter-node')
  expect(node?.message).toBe("Moved into fyrqo: import from 'fyrqo/adapters/node'")
  expect(packageFiles(node as never, '0.7.0')['README.md']).toContain('`fyrqo/adapters/node`')
})
