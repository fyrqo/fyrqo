/** Route files without the component they are there for: drawing one is an error. */
import { basename, relative } from 'node:path'
import type { BoundaryFile, ScanResult } from '#router/scan'
import { mayExport, mayHaveDefault } from './module-exports.ts'
import type { FileIssue } from './route-checks.ts'

/** What to write, by the kind of file. */
const COMPONENTS: Record<string, string> = {
  '+page': 'export default function Page() { … }. A file that only answers requests is +server.ts',
  '+layout': 'export default ({ children }: LayoutProps) => children',
  '+error': 'export default ({ status }: ErrorProps) => <h1>{status}</h1>',
  '+404': 'export default () => <h1>Not found</h1>',
  '+loading': 'export default () => <p>Loading…</p>',
}

/** What can answer for a page before it is drawn, with a redirect for one. */
const ANSWERS = ['loader', 'action', 'guard', 'before']

/**
 * The route files that have no component, by name; read from the sources, without running them. An `error` where each
 * request needs it, a `warning` where the app can do without it.
 */
export function withoutComponent(scan: ScanResult, root: string): FileIssue[] {
  const read = new Map<string, boolean>()
  const hasOne = (file: string): boolean => {
    const has = read.get(file) ?? mayHaveDefault(file)
    read.set(file, has)
    return has
  }
  const levels = new Map<string, FileIssue['level']>()
  const draw = (files: readonly string[], level: FileIssue['level']): void => {
    for (const file of files)
      if (!hasOne(file) && levels.get(file) !== 'error') levels.set(file, level)
  }
  // An error page that cannot be drawn: the server sends its plain one.
  const boundary = (b: BoundaryFile | undefined): void => {
    if (b) draw([b.file, ...b.layouts], 'warning')
  }
  for (const { page, layouts, error, notFound } of scan.routes) {
    if (page && hasOne(page)) draw(layouts, 'error')
    else if (page) draw([page], mayExport(page, ANSWERS).length > 0 ? 'warning' : 'error')
    boundary(error)
    boundary(notFound)
  }
  for (const { error, notFound } of scan.fallbacks) {
    boundary(error)
    boundary(notFound)
  }
  // The build draws these.
  for (const { file } of scan.loading) draw([file], 'error')
  return [...levels]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([file, level]) => {
      const name = relative(root, file).split('\\').join('/')
      const kind = basename(file).replace(/\.\w+$/, '')
      return { level, message: `${name} has no component, its default export: ${COMPONENTS[kind]}` }
    })
}
