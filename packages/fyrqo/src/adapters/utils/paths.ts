import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { SOURCEMAP_DIR } from '#config/defaults'
import { STATIC_DIR } from '#config/defaults-hosts'
import { within } from '#config/fs'
import { type TrailingSlash, trailingSlash } from '#config/paths'
import type { AdapterContext } from './index.ts'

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

/**
 * The folder in which a host's tools look for `output` by themselves: the project's root. An app writes there. A service
 * of `services` writes to its own `dist/<name>`, as two in the root would replace each other. The exception are the
 * host's own build machines (they set the variable `machine`): they read the root alone, and build one service per project.
 */
export function hostRoot(
  ctx: Pick<AdapterContext, 'root' | 'outDir' | 'service' | 'claim'>,
  machine: string,
  output: string,
): string {
  if (!ctx.service) return ctx.root
  if (!process.env[machine]) return ctx.outDir
  ctx.claim?.(
    output,
    "On the host's machines one project is for one service: set its build command to `fyrqo build <service>`.",
  )
  return ctx.root
}

// Loaded configuration can use a different copy of the package from the CLI.
// Keep this build detail off the public adapter interface and out of serialized config.
export const STATIC_OUTPUT = Symbol.for('fyrqo.adapter.static.output')

/** The same verified folder for the static adapter and its preview. */
export function staticFolder(outDir: string, adapter: object): string {
  const supplied = STATIC_OUTPUT in adapter ? adapter[STATIC_OUTPUT] : undefined
  const dir = typeof supplied === 'string' ? supplied : STATIC_DIR
  const out = outputFolder(outDir, dir, 'static adapter')
  const real = physicalPath(out)
  for (const name of ['client', 'server', 'security', SOURCEMAP_DIR]) {
    const kept = join(outDir, name)
    const reserved = physicalPath(kept)
    if (within(kept, out) || within(reserved, real) || within(real, reserved))
      throw new Error(`[fyrqo] static adapter: dir "${dir}" overlaps reserved output "${name}"`)
  }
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
