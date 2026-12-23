/**
 * Route files without the component they are there for: drawing one is an error. `fyrqo build` refuses those that each
 * request draws and warns of the others, `fyrqo dev` warns of all (the other pages go on), and `fyrqo check` names them.
 */
import { basename, relative } from 'node:path'
import type { BoundaryFile, ScanResult } from '#router/scan'
import { mayExport, mayHaveDefault } from './module-exports.ts'
import { warnOnce } from './warn-once.ts'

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

/** `error`: each request needs the component. `warning`: the app can do without it. */
interface Missing {
  level: 'error' | 'warning'
  /** The file, and what to write in it. */
  message: string
}

/** The route files that have no component, by name; read from the sources, without running them. */
export function withoutComponent(scan: ScanResult, root: string): Missing[] {
  const read = new Map<string, boolean>()
  const hasOne = (file: string): boolean => {
    const has = read.get(file) ?? mayHaveDefault(file)
    read.set(file, has)
    return has
  }
  const levels = new Map<string, Missing['level']>()
  const draw = (files: readonly string[], level: Missing['level']): void => {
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

/** Stops a build at the files each request needs, and warns of the others. `fyrqo dev` only warns. */
export function checkComponents(scan: ScanResult, root: string, dev: boolean): void {
  const errors: string[] = []
  for (const { level, message } of withoutComponent(scan, root)) {
    if (level === 'error' && !dev) errors.push(message)
    else warnOnce(root, message)
  }
  if (errors.length > 0) throw new Error(errors.join('\n'))
}
