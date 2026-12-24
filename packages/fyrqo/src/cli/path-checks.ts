/** A warning for hooks that compare the request's path in an app whose pages have several addresses. */
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { pathChecks } from '#compiler'
import { hooksModule } from '../app-types.ts'
import { referencePages } from '../builtins.ts'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { importClosure } from '../fresh.ts'

/** Whether one page answers at more than one path: with a locale prefix, or translated. */
const severalPaths = (i18n: ResolvedI18n): boolean =>
  i18n.routing === 'prefix' ||
  (i18n.locales.length > 1 && (i18n.translatePaths || i18n.routing === 'prefix-except-source'))

/** What stands for each app, by its project: a dev server builds after every edit, and says a thing once. */
const said = new Map<string, Map<string, string | undefined>>()

/** What to say about `src/hooks.ts` and the app's files it imports, when it is news. */
export function pathCheckWarning(config: ResolvedConfig, i18n: ResolvedI18n): string | undefined {
  const warning = severalPaths(i18n) ? describe(config) : undefined
  // The services of a project build in one process, each with hooks of its own or with the project's.
  const apps = said.get(config.root) ?? new Map<string, string | undefined>()
  const isNews = ![...apps.values()].includes(warning)
  said.set(config.root, apps.set(config.workDir, warning))
  return isNews ? warning : undefined
}

function describe({ api, hooksFile, root }: ResolvedConfig): string | undefined {
  const reference = referencePages(api)
  const hooks = hooksModule(hooksFile)
  if (!hooks) return undefined
  const files = importClosure(hooks, root).filter((file) => /\.[cm]?[jt]sx?$/.test(file))
  const sources = files.map((file) => ({ file, source: readFileSync(file, 'utf8') }))
  const places = pathChecks(sources, reference).map(
    ({ file, line }) => `${relative(root, file)}:${line}`,
  )
  if (!places.length) return undefined
  const compare = places.length > 1 ? 'compare' : 'compares'
  const exception = reference.length
    ? ' No guard and no `before` hook runs for the OpenAPI document and the reference page: compare their address in `handle`.'
    : ''
  return `${places.join(', ')} ${compare} \`url.pathname\`. Here one page has several addresses, and those with a locale prefix or a translated path pass such a check. Protect a section with a \`guard\` in its +layout, or compare \`ctx.route.id\` in a \`before\` hook.${exception} See https://www.fyrqo.com/docs/middleware#protect-a-section`
}
