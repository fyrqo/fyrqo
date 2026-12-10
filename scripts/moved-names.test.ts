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
    // Adapter names (`adapter.name === '@fyrqo/adapter-static'`) are identifiers, not import paths: skipped.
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
