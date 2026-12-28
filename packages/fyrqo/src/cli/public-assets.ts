import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { STATIC_DOTFILES } from '#config/defaults'
import { HOST_DOT_FILES } from '#config/defaults-hosts'
import { realPath, within } from '#config/fs'
import { isHidden } from '#config/paths'
import type { Files } from '#serve/types'
import { warnOnce } from './warn-once.ts'

export interface PublicAssetsConfig {
  /** Globs relative to publicDir. Omit for all files, use [] for none. */
  include?: readonly string[]
  /** Files to omit even if explicitly included. */
  exclude?: readonly string[]
}

export interface PublicAssets extends PublicAssetsConfig {
  matches(path: string): boolean
  /** The patterns that select none of `paths`. Of those in `exclude`, only the ones that end in a name. */
  unused(paths: readonly string[]): { include: string[]; exclude: string[] }
}
export type PublicAssetEntry = { path: string; bytes: number; included: boolean }

/** How many of the files left out a build names. */
const HELD_SHOWN = 5

/** One pattern. If it ends in a name, it means that file, or everything in the folder of that name. */
function glob(pattern: string) {
  const relative = pattern.replace(/^(?:\.?\/)?/, '').replace(/\/$/, '')
  if (
    !relative ||
    /^[!/]/.test(relative) ||
    relative.includes('\\') ||
    relative.split('/').some((part) => part === '.' || part === '..')
  )
    throw new Error(
      `publicAssets: expected a glob relative to publicDir, got ${JSON.stringify(pattern)}`,
    )
  const named = !/[*?[][^/]*$/.test(relative)
  const globs = [relative, ...(named ? [`${relative}/**`] : [])].map((text) => new Bun.Glob(text))
  return { pattern, named, match: (path: string) => globs.some((g) => g.match(path)) }
}

/** Compile once after root and service settings have merged. */
export function publicAssets(config: PublicAssetsConfig): PublicAssets {
  const include = config.include?.map(glob)
  const exclude = config.exclude?.map(glob)
  return {
    ...config,
    matches: (path) =>
      (!include || include.some((g) => g.match(path))) && !exclude?.some((g) => g.match(path)),
    unused(paths) {
      const idle = (globs: ReturnType<typeof glob>[] = []): string[] =>
        globs.filter((g) => !paths.some(g.match)).map((g) => g.pattern)
      // `**/*.psd` may wait for its first file.
      return { include: idle(include), exclude: idle(exclude?.filter((g) => g.named)) }
    },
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
    async stat(file) {
      return allowedAsset(config.publicDir, file, allowed) ? files.stat(file) : null
    },
    open: (file) => (allowedAsset(config.publicDir, file, allowed) ? files.open(file) : null),
  }
}

/** Whether a file is only copied with `server.static.dotfiles`: hosts serve whatever is in the folder. */
const heldBack = (path: string): boolean =>
  isHidden(`/${path}`) && !HOST_DOT_FILES.some((name) => path === name || path.endsWith(`/${name}`))

/**
 * Copy selected files without creating excluded trees, optionally recording the selection. Names that begin with a dot
 * stay behind unless `dotfiles` is true, so no host serves what Fyrqo's own servers do not.
 */
export function copyPublic(
  dir: string,
  clientDir: string,
  allowed?: PublicAssets,
  report?: PublicAssetEntry[],
  dotfiles = STATIC_DOTFILES,
): void {
  if (!existsSync(dir)) return
  if (within(realPath(dir), realPath(clientDir)))
    throw new Error('publicDir cannot contain the build output')
  const paths: string[] = []
  const held: string[] = []
  function visit(root: string) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const file = join(root, entry.name)
      if (entry.isDirectory()) {
        visit(file)
        continue
      }
      const path = relative(dir, file).split(sep).join('/')
      paths.push(path)
      const chosen = !allowed || allowed.matches(path)
      const included = chosen && (dotfiles || !heldBack(path))
      if (chosen && !included) held.push(path)
      report?.push({ path: `/${path}`, bytes: lstatSync(file).size, included })
      if (!included) continue
      // A link can bypass an exclusion or point outside the deployed tree.
      if (!entry.isFile()) throw new Error(`publicAssets: ${path} must be a regular file`)
      const target = join(clientDir, path)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(file, target)
    }
  }
  visit(dir)
  report?.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const unused = allowed?.unused(paths)
  const says = (list: string, pattern: string, text: string): void =>
    warnOnce(dir, `publicAssets.${list}: ${JSON.stringify(pattern)} ${text}`)
  const folder = `${basename(dir)}/`
  if (held.length > 0)
    warnOnce(
      dir,
      `${folder}: ${held.sort().slice(0, HELD_SHOWN).join(', ')}${held.length > HELD_SHOWN ? ` and ${held.length - HELD_SHOWN} more` : ''} left out, as the name begins with a dot. server.static.dotfiles: true copies such files.`,
    )
  for (const pattern of unused?.include ?? [])
    says('include', pattern, `matches no file in ${folder}.`)
  for (const pattern of unused?.exclude ?? [])
    says('exclude', pattern, `is no file and no folder in ${folder}, so it leaves nothing out.`)
}
