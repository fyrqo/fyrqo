/**
 * Every package declares what its source imports. An undeclared import works in this workspace (every package is
 * linked) and in most installs (another package pulls it in), then fails in an app whose install happens not to
 * have it: `fyrqo` imported `@fyrqo/spec` without declaring it (0.6.1). Dynamic imports are left out: they are the
 * optional ones (`fyrqo tauri` loads the Tauri target and prints how to install it when it is missing).
 */
import { expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'

const ROOT = join(import.meta.dir, '..')
const GROUPS = ['packages', 'packages/adapters', 'packages/targets']
const BUILTIN = new Set(builtinModules)

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
const packageOf = (spec: string): string =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/')

const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
    .map((f) => join(dir, f))

/** What a file imports or re-exports statically, read by the parser (code inside template strings is not imports). */
const staticImports = (file: string): string[] => {
  const { module } = parseSync(file, readFileSync(file, 'utf8'))
  return [
    ...module.staticImports.map((i) => i.moduleRequest.value),
    ...module.staticExports.flatMap((e) =>
      e.entries.flatMap((x) => (x.moduleRequest ? [x.moduleRequest.value] : [])),
    ),
  ]
}

test('every package declares the packages its source imports', () => {
  const missing: string[] = []
  for (const group of GROUPS) {
    for (const name of readdirSync(join(ROOT, group))) {
      const dir = join(ROOT, group, name)
      if (!existsSync(join(dir, 'package.json')) || !existsSync(join(dir, 'src'))) continue
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      const declared = new Set([
        pkg.name,
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}),
      ])
      for (const file of sources(join(dir, 'src'))) {
        for (const spec of staticImports(file)) {
          if (spec.startsWith('.') || spec.startsWith('#') || spec.startsWith('node:')) continue
          if (spec === 'bun' || spec.startsWith('bun:')) continue
          const dep = packageOf(spec)
          if (BUILTIN.has(dep) || declared.has(dep)) continue
          missing.push(`${pkg.name}: ${dep} (${file.slice(ROOT.length + 1)})`)
        }
      }
    }
  }
  expect([...new Set(missing)]).toEqual([])
})
