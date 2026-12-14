/**
 * File helpers the build-time areas share (compiler, CLI, adapters). Node APIs: nothing the server or the
 * browser loads imports this entry.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative } from 'node:path'

/** Writes `text` to `file` (creating its folder) unless it already holds it; whether it wrote. */
export function writeIfChanged(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return true
}

/** Where `path` really is (symlinks resolved), or `path` when it doesn't exist. */
export function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Whether `child` is `parent` or inside it, as the paths are written. */
export function within(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
