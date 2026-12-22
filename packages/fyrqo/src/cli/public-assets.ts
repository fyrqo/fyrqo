import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { realPath, within } from '#config/fs'
import type { Files } from '#serve'

export interface PublicAssetsConfig {
  /** Globs relative to publicDir. Omit for all files, use [] for none. */
  include?: readonly string[]
  /** Files to omit even if explicitly included. */
  exclude?: readonly string[]
}

export interface PublicAssets extends PublicAssetsConfig {
  matches(path: string): boolean
}
export type PublicAssetEntry = { path: string; bytes: number; included: boolean }

function glob(pattern: string): Bun.Glob {
  const relative = pattern.replace(/^\//, '')
  if (
    !relative ||
    /^[!/]/.test(relative) ||
    relative.includes('\\') ||
    relative.split('/').includes('..')
  )
    throw new Error(
      `publicAssets: expected a glob relative to publicDir, got ${JSON.stringify(pattern)}`,
    )
  return new Bun.Glob(relative)
}

/** Compile once after root and service settings have merged. */
export function publicAssets(config: PublicAssetsConfig): PublicAssets {
  const include = config.include?.map(glob)
  const exclude = config.exclude?.map(glob)
  return {
    ...config,
    matches: (path) =>
      (!include || include.some((g) => g.match(path))) && !exclude?.some((g) => g.match(path)),
  }
}

/** Apply the same file boundary to dev reads and image discovery as to the production copy. */
export function allowedAsset(dir: string, file: string, allowed: PublicAssets): boolean {
  const rel = relative(dir, file)
  return (
    within(dir, file) &&
    allowed.matches(rel.split(sep).join('/')) &&
    realPath(file) === join(realPath(dir), rel)
  )
}

/** Filter after decoding and pretty-URL expansion, so `/info` also checks `info.html`. */
export function publicFiles(
  config: { publicDir: string; publicAssets?: PublicAssets },
  files: Files,
): Files {
  const allowed = config.publicAssets
  if (!allowed) return files
  return {
    body: files.body,
    async stat(file) {
      return allowedAsset(config.publicDir, file, allowed) ? files.stat(file) : null
    },
  }
}

/** Copy selected files without creating excluded trees, optionally recording the selection. */
export function copyPublic(
  dir: string,
  clientDir: string,
  allowed?: PublicAssets,
  report?: PublicAssetEntry[],
): void {
  if (!existsSync(dir)) return
  if (!allowed) {
    cpSync(dir, clientDir, { recursive: true })
    if (!report) return
  }
  if (within(realPath(dir), realPath(clientDir)))
    throw new Error('publicDir cannot contain the build output')
  function visit(root: string) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const file = join(root, entry.name)
      if (entry.isDirectory()) {
        visit(file)
        continue
      }
      const path = relative(dir, file).split(sep).join('/')
      const included = !allowed || allowed.matches(path)
      report?.push({ path: `/${path}`, bytes: lstatSync(file).size, included })
      if (!allowed || !included) continue
      // A link can bypass an exclusion or point outside the deployed tree.
      if (!entry.isFile()) throw new Error(`publicAssets: ${path} must be a regular file`)
      const target = join(clientDir, path)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(file, target)
    }
  }
  visit(dir)
  report?.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
