/**
 * What is wrong with the files that Fyrqo finds by their name: the route files, the hooks, the channels and the jobs.
 * `fyrqo build` stops at an error and warns of the rest, `fyrqo dev` warns of all, and `fyrqo check` lists them.
 */
import type { ScanResult } from '#router/scan'
import { hooksModule } from './app-types.ts'
import type { ResolvedConfig } from './config.ts'
import { mayExport } from './module-exports.ts'
import { moduleFiles } from './modules.ts'
import { type FileIssue, moduleIssues, routeFiles } from './route-checks.ts'
import { withoutComponent } from './route-components.ts'
import { strayFiles } from './stray-files.ts'
import { warnOnce } from './warn-once.ts'

export function fileIssues(config: ResolvedConfig, scan: ScanResult): FileIssue[] {
  const files = routeFiles(scan)
  const hooks = hooksModule(config.hooksFile)
  if (hooks) files.set(hooks, 'hooks')
  for (const { file } of moduleFiles(config.channelsDir)) files.set(file, 'channel')
  const plugins = config.plugins.map((p) => p.name)
  const writesData = hooks !== undefined && mayExport(hooks, ['codecs']).length > 0
  return [
    ...withoutComponent(scan, config.root),
    ...moduleIssues(files, config.root, plugins, writesData),
    ...strayFiles(config),
  ]
}

/** Stops a build at the errors, and warns of the rest. A dev server only warns: its other pages go on. */
export function checkFiles(config: ResolvedConfig, scan: ScanResult, dev: boolean): void {
  const errors: string[] = []
  for (const { level, message } of fileIssues(config, scan)) {
    if (level === 'error' && !dev) errors.push(message)
    else warnOnce(config.root, message)
  }
  if (errors.length > 0) throw new Error(errors.join('\n'))
}
