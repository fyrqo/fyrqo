import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve } from 'node:path'
import { WORK_DIR } from '#config/defaults'
import type { BuildEnv } from './env.ts'
import { CONFIG_FILE } from './out-dir.ts'

interface Member {
  dir: string
  name: string
  contracts: boolean
}

function manifest(dir: string): Record<string, unknown> {
  const file = join(dir, 'package.json')
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return {}
  const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Invalid ${file}`)
  return Object.fromEntries(Object.entries(data))
}

function patterns(dir: string): string[] {
  const value = manifest(dir).workspaces
  const list: unknown =
    value && typeof value === 'object' && 'packages' in value ? value.packages : value
  if (!Array.isArray(list)) return []
  return list.map((item: unknown) => {
    if (typeof item !== 'string') throw new Error('Expected workspace paths in package.json')
    const path = item.replace(/^!?(\.\/)?/, '').replace(/\/$/, '')
    if (
      !path ||
      isAbsolute(path) ||
      path.includes('\\') ||
      path.split('/').some((part) => !part || part === '..' || part === '.')
    )
      throw new Error(`Invalid workspace pattern: ${item}`)
    return (item.startsWith('!') ? '!' : '') + path
  })
}

/** Walk just the workspace patterns. Never traverse a symlink, dependency or a build cache. */
function directories(root: string, paths: string[]) {
  const found = new Set<string>()
  const excluded = paths.filter((p) => p.startsWith('!')).map((p) => p.slice(1))
  const seen = new Set<string>()
  const visit = (dir: string, parts: string[]) => {
    const [pattern, ...rest] = parts
    const key = JSON.stringify([dir, parts])
    if (seen.has(key)) return
    seen.add(key)
    if (!pattern) {
      const path = relative(root, dir).replaceAll('\\', '/')
      if (path && !excluded.some((glob) => matchesGlob(path, glob))) found.add(dir)
      return
    }
    if (pattern === '**') visit(dir, rest)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith('.') ||
        entry.name === 'node_modules' ||
        entry.name === 'target' ||
        entry.name === 'dist'
      )
        continue
      if (pattern === '**' || matchesGlob(entry.name, pattern))
        visit(join(dir, entry.name), pattern === '**' ? parts : rest)
    }
  }
  for (const path of paths) if (!path.startsWith('!')) visit(root, path.split('/'))
  return [...found].sort()
}

function members(root: string): Member[] {
  const result: Member[] = []
  for (const dir of directories(root, patterns(root))) {
    const pkg = manifest(dir)
    if (!Object.keys(pkg).length) continue
    const meta = pkg.fyrqo
    const contracts =
      !!meta && typeof meta === 'object' && 'contracts' in meta && meta.contracts === true
    result.push({ dir, contracts, name: typeof pkg.name === 'string' ? pkg.name : basename(dir) })
  }
  return result
}

/** A named contract package must be declared in the same workspace as the app. */
export function contractMember(app: string, name: string) {
  for (let dir = dirname(app); dir !== dirname(dir); dir = dirname(dir)) {
    if (!patterns(dir).length) continue
    const list = members(dir)
    const targets = list.filter((p) => p.name === name && p.contracts)
    const [target] = targets
    if (!list.some((p) => p.dir === resolve(app)) || targets.length !== 1 || !target) break
    return target.dir
  }
  throw new Error(`Expected a unique workspace package "${name}" with fyrqo.contracts set to true`)
}

async function run(dir: string, args: string[], env: BuildEnv) {
  const status = await Bun.spawn(args, { cwd: dir, env, stdio: ['ignore', 'inherit', 'inherit'] })
    .exited
  if (status) throw new Error(`[fyrqo] sync failed in ${dir} (${status})`)
}

/**
 * Emit contracts before app declarations, one process at a time to isolate .env files and compiler state. `env` is
 * the environment without the variables of the workspace's own `.env` files: each package reads its own.
 */
export async function syncWorkspace(root: string, env: BuildEnv = process.env) {
  const packages = members(root)
  if (!packages.length)
    throw new Error('No workspace packages found. Check workspaces in package.json.')
  for (const { dir, contracts } of packages) {
    if (!contracts) continue
    const out = join(dir, WORK_DIR)
    if (
      [out, join(out, 'types')].some((p) =>
        lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink(),
      )
    )
      throw new Error(`Refusing symlink inside ${out}`)
    console.log(`  ${relative(root, dir)} (contracts)`)
    const bin = process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
    const tsc = [dir, root].map((p) => join(p, 'node_modules', '.bin', bin)).find(existsSync)
    if (!tsc) throw new Error('Install TypeScript in the workspace before syncing contracts.')
    const emit = ['--declaration', '--emitDeclarationOnly', '--noEmit', 'false']
    await run(dir, [tsc, '-p', 'tsconfig.json', ...emit, '--outDir', join(out, 'types')], env)
  }
  for (const { dir } of packages) {
    if (!lstatSync(join(dir, CONFIG_FILE), { throwIfNoEntry: false })?.isFile()) continue
    console.log(`  ${relative(root, dir)}`)
    const bin = join(import.meta.dir, '../../bin/fyrqo.ts')
    await run(dir, [process.execPath, bin, 'sync', '--workspace-member'], env)
  }
}
