/** Pages as the index of a folder: the one form that every static host finds for an address that ends with a slash. */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { NativeRenderJob } from '#adapters/utils'
import { renderPath } from '#adapters/utils/paths'
import { fileFor, type TrailingSlash } from '#config/paths'

/** A page's file and the folder's index it becomes. */
interface Move {
  from: string
  file: string
  owner: string
}

/**
 * With `app.trailingSlash: 'always'`, `/about/` is the index of a folder: `about/index.html`. Files per language beside
 * a page (`about.es.html`) keep their names: a script in the page opens them by those.
 */
export function folderPages(
  jobs: readonly (NativeRenderJob & { owner: string })[],
  mode?: TrailingSlash,
): Move[] {
  if (mode !== 'always') return []
  return jobs
    .flatMap(({ path, file, page, anyStatus, owner }) => {
      const { pathname } = new URL(renderPath(path, mode), 'http://localhost')
      if (!page || anyStatus || pathname === '/' || !pathname.endsWith('/')) return []
      const own = fileFor(pathname.slice(0, -1))
      if (file !== own && !file.endsWith(`/${own}`)) return []
      return [{ from: file, file: file.replace(/\.html$/, '/index.html'), owner }]
    })
    .sort((a, b) => b.from.length - a.from.length) // `/docs/index` leaves its place before `/docs` takes it.
}

/** Puts the finished pages in `out` into their folders. Returns how many files there are to deploy. */
export function finishFiles(out: string, moves: readonly Move[]): number {
  for (const { from, file } of moves) {
    mkdirSync(dirname(join(out, file)), { recursive: true })
    renameSync(join(out, from), join(out, file))
  }
  // GitHub Pages leaves out every folder that begins with `_`, the build's own too, unless this file is there.
  writeFileSync(join(out, '.nojekyll'), '')
  // With copied public files, dotfiles, previews and host metadata. Reads no file and follows no link to a folder.
  const files = new Bun.Glob('**/*').scanSync({
    cwd: out,
    dot: true,
    onlyFiles: true,
    followSymlinks: false,
  })
  return [...files].length
}
