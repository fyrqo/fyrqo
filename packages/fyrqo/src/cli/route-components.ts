/**
 * Route files without the component they are there for: the server would import them and answer 500 where they are
 * drawn. `fyrqo build` refuses them, `fyrqo dev` warns (the other pages go on), and `fyrqo check` names them.
 */
import { basename, relative } from 'node:path'
import type { BoundaryFile, ScanResult } from '#router/scan'
import { mayHaveDefault } from './module-exports.ts'
import { warnOnce } from './warn-once.ts'

/** What to write, by the kind of file. */
const COMPONENTS: Record<string, string> = {
  '+page': 'export default function Page() { … }. A file that only answers requests is +server.ts',
  '+layout': 'export default ({ children }: LayoutProps) => children',
  '+error': 'export default ({ status }: ErrorProps) => <h1>{status}</h1>',
  '+404': 'export default () => <h1>Not found</h1>',
  '+loading': 'export default () => <p>Loading…</p>',
}

/** The files the server draws: pages, the layouts around them, error, not-found and loading pages. */
function drawn(scan: ScanResult): Set<string> {
  const files = new Set<string>()
  const add = (file: string | undefined): void => void (file && files.add(file))
  const boundary = (b: BoundaryFile | undefined): void => {
    if (b) for (const file of [b.file, ...b.layouts]) add(file)
  }
  for (const route of scan.routes) {
    for (const file of [route.page, ...route.layouts]) add(file)
    boundary(route.error)
    boundary(route.notFound)
  }
  for (const fallback of scan.fallbacks) {
    boundary(fallback.error)
    boundary(fallback.notFound)
  }
  for (const { file } of scan.loading) add(file)
  return files
}

/** One line for each file that has no component, with what to write; read from the sources, without running them. */
export function withoutComponent(scan: ScanResult, root: string): string[] {
  return [...drawn(scan)].sort().flatMap((file) => {
    if (mayHaveDefault(file)) return []
    const name = relative(root, file).split('\\').join('/')
    const kind = basename(file).replace(/\.\w+$/, '')
    return [`${name} has no component, its default export: ${COMPONENTS[kind]}`]
  })
}

/** Stops a build at such files. `fyrqo dev` warns: only what draws them fails. */
export function checkComponents(scan: ScanResult, root: string, dev: boolean): void {
  const missing = withoutComponent(scan, root)
  if (missing.length > 0 && !dev) throw new Error(missing.join('\n'))
  for (const line of missing) warnOnce(root, line)
}
