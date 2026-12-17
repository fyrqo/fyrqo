import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { within } from '#config/fs'
import { type TrailingSlash, trailingSlash } from '#config/paths'

/** A file or folder a recursive removal must leave alone, with the name to report it by. */
export interface Kept {
  name: string
  path: string
}

const SYMLINK_HOPS = 40

/**
 * `path` as the file system has it: every symlink on the way followed. What does not exist yet is
 * kept as written under its nearest existing parent, so a folder the build is about to create is
 * placed where it would really be made.
 */
export function physicalPath(path: string): string {
  let at = resolve(path)
  const rest: string[] = []
  for (let hops = 0; ; ) {
    try {
      return join(realpathSync(at), ...rest)
    } catch {
      let link: string | undefined
      try {
        // A symlink to nothing: what is created through it lands at its target.
        if (lstatSync(at).isSymbolicLink() && hops++ < SYMLINK_HOPS) link = readlinkSync(at)
      } catch {}
      if (link !== undefined) {
        at = resolve(dirname(at), link)
        continue
      }
      const parent = dirname(at)
      if (parent === at) return join(at, ...rest)
      rest.unshift(relative(parent, at))
      at = parent
    }
  }
}

export { within }

/** The first of `kept` that removing `dest` would take with it, judged by where each really is. */
export function taken(dest: string, kept: readonly Kept[]): Kept | undefined {
  const real = physicalPath(dest)
  return kept.find((k) => within(real, physicalPath(k.path)))
}

/**
 * The folder `dir` of `outDir` for an adapter to empty and fill: a folder of its own inside
 * `outDir` (never `outDir` itself or one outside it, by name or through a symlink).
 */
export function outputFolder(outDir: string, dir: string, label: string): string {
  const out = join(outDir, dir)
  const real = physicalPath(out)
  const base = physicalPath(outDir)
  if (
    real === base ||
    !within(base, real) ||
    !within(outDir, out) ||
    resolve(out) === resolve(outDir)
  )
    throw new Error(`[fyrqo] ${label}: dir "${dir}" must be a folder inside outDir`)
  return out
}

/** The renderer requests the canonical page directly. The output file and cache key stay slashless. */
export function renderPath(path: string, mode?: TrailingSlash): string {
  if (mode !== 'always') return path
  const url = new URL(path, 'http://localhost')
  const next = trailingSlash(url.pathname, mode)
  if (!next || !('redirect' in next)) return path
  return (path.startsWith('http') ? url.origin : '') + next.redirect + url.search
}
