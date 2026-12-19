/**
 * Writes the `create-fyrqo` starters into a checkout of the templates repo (`fyrqo/templates`),
 * so they stay exactly what `bun create fyrqo` produces. `create-fyrqo` is the source of truth.
 *
 *   bun scripts/export-templates.ts ../templates          write them
 *   bun scripts/export-templates.ts ../templates --check  fail if the checkout differs
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { type Options, scaffold } from '../packages/create-fyrqo/src/index.ts'
import { FYRQO_VERSION } from '../packages/create-fyrqo/src/versions.ts'

export const TEMPLATES: (Omit<Options, 'name'> & { dir: string; title: string })[] = [
  { dir: 'bun-app', title: 'Bun server: pages, islands, API', adapter: 'bun', backend: 'ts' },
  { dir: 'app-only', title: 'Pages and islands', kind: 'app', adapter: 'bun', backend: 'ts' },
  { dir: 'api-only', title: 'API with contracts', kind: 'api', adapter: 'bun', backend: 'ts' },
  {
    dir: 'workspace',
    title: 'Web, API and shared contracts',
    layout: 'monorepo',
    adapter: 'bun',
    backend: 'ts',
  },
  {
    dir: 'services',
    title: 'Two service entries',
    layout: 'services',
    adapter: 'bun',
    backend: 'ts',
  },
  { dir: 'static-site', title: 'Static site, any static host', adapter: 'static', backend: 'ts' },
  {
    dir: 'rust-app',
    title: 'Compiled to Rust, with a Rust crate',
    adapter: 'rust',
    backend: 'rust',
  },
]

const files = (dir: string): Map<string, string> => {
  const out = new Map<string, string>()
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out.set(relative(dir, p), readFileSync(p, 'utf8'))
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

if (import.meta.main) {
  const target = process.argv[2]
  if (!target) {
    console.error('usage: bun scripts/export-templates.ts <templates checkout> [--check]')
    process.exit(1)
  }
  const out = resolve(target)
  // What `bun create fyrqo` writes: `^<fyrqo's version>`.
  const version = FYRQO_VERSION
  const check = process.argv.includes('--check')
  if (!check) mkdirSync(out, { recursive: true })
  // Stage on the destination filesystem so renaming installs the files without a second copy.
  // A check also works in a read-only checkout.
  const tmp = mkdtempSync(join(check ? tmpdir() : out, '.fyrqo-template-'))
  let stale = 0
  try {
    for (const t of TEMPLATES) {
      const dir = join(tmp, t.dir)
      const targetDir = join(out, t.dir)
      const { dir: name, title: _title, ...options } = t
      scaffold({ name, ...options }, dir, version)
      const want = files(dir)
      const have = files(targetDir)
      if (want.size === have.size && [...want].every(([k, v]) => have.get(k) === v)) continue
      if (check) {
        stale++
        console.error(`stale: ${t.dir}`)
      } else {
        rmSync(targetDir, { recursive: true, force: true })
        renameSync(dir, targetDir)
        console.log(`wrote ${t.dir}`)
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  if (stale) process.exit(1)
}
