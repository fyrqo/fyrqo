/**
 * Code written before 0.7 imports `@fyrqo/*`; `fyrqo migrate one-package` rewrites those imports to the paths in
 * MOVED_IMPORTS. So wherever the source recognises a module by name (the compiler's import lists: what `href` is,
 * what is portable to Rust, what is reactive), an old name must come with its new one, or migrated apps lose the
 * feature. `fyrqo/router` was missing from two lists in 0.7.0.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MOVED_IMPORTS } from '../packages/fyrqo/src/cli/one-package.ts'

const SRC = join(import.meta.dir, '..', 'packages', 'fyrqo', 'src')
const moved: Record<string, string> = MOVED_IMPORTS

test('every old @fyrqo/* name the source recognises sits next to its new name', () => {
  const missing: string[] = []
  const files = readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('one-package.ts'))
  for (const f of files) {
    const text = readFileSync(join(SRC, f), 'utf8')
    // A list of module names (`new Set([...])`, `[...]`) or a comparison (`src === 'x' || src === '@fyrqo/x'`).
    // Adapter names (`adapter.name === 'fyrqo/adapters/static'`) are checked by the next test.
    const groups = [
      ...text.matchAll(/\[([^[\]]*'@fyrqo\/[^[\]]*)\]/g),
      ...text.matchAll(/([^\n]*=== '@fyrqo\/[^\n]*)/g),
    ].filter(([line = '']) => !/\.name ===/.test(line))
    for (const [, group = ''] of groups) {
      const names = new Set([...group.matchAll(/'([^']+)'/g)].map((m) => m[1]))
      for (const name of names) {
        const next = name && moved[name]
        if (next && !names.has(next)) missing.push(`${f}: '${name}' without '${next}'`)
      }
    }
  }
  expect(missing).toEqual([])
})

test('an adapter is named by the path an app imports it from, in messages and comparisons', () => {
  const wrong: string[] = []
  const targets = [
    ...readdirSync(join(SRC, 'adapters'))
      .filter((d) => d !== 'utils')
      .map((d) => ({ file: join('adapters', d, 'index.ts'), name: `fyrqo/adapters/${d}` })),
    { file: join('targets', 'tauri', 'index.ts'), name: 'fyrqo/tauri' },
    { file: join('targets', 'extension', 'index.ts'), name: 'fyrqo/extension' },
  ]
  for (const { file, name } of targets) {
    if (!readFileSync(join(SRC, file), 'utf8').includes(`name: '${name}',`))
      wrong.push(`${file}: ${name}`)
  }
  // Only the migration (one-package.ts) and the resolver's note about it still speak of the old packages.
  const files = readdirSync(SRC, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('one-package.ts') && !f.endsWith('resolve.ts'))
  for (const f of files) {
    for (const [old] of readFileSync(join(SRC, f), 'utf8').matchAll(
      /@fyrqo\/(?:adapter|target)-[a-z-]+/g,
    )) {
      wrong.push(`${f}: ${old}`)
    }
  }
  expect(wrong).toEqual([])
})
