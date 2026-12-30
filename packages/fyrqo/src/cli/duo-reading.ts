/** What a build says of a server in Duoryn: who answers each route, and why the JavaScript does. */
import { relative } from 'node:path'
import type { ServerText } from '#compiler/duoryn'
import { isRoute, nameOf, uncheckedOf } from './duo-halves.ts'
import type { ServedRoute } from './duo-routes.ts'
import type { DuoReading } from './duo-server.ts'

/** What is known of the routes before their code is read. */
interface Known {
  readonly routes: readonly ServedRoute[]
  /** Those whose code was read. */
  readonly tried: readonly ServedRoute[]
  /** Why an operation can't be checked in Duoryn. */
  readonly without: ReadonlyMap<string, string>
  /** The files whose time to answer can be over, by the route. */
  readonly timed: ReadonlyMap<string, string>
  /** Why the rules of a page leave its forms to the JavaScript. */
  readonly closedTo: (file: string) => string | undefined
}

export function readingOf(
  root: string,
  compiled: ServerText,
  { routes, tried, without, timed, closedTo }: Known,
): DuoReading {
  const { endpoints, stays, drawn = [], around, closed } = compiled
  const calledBy = (of: string): string => {
    const route = tried.find((r) => r.file === of)
    return route ? nameOf(route) : of
  }
  const [first] = around ?? []
  return {
    given: compiled.given,
    losses: [
      ...new Set(
        [...compiled.losses]
          .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
          .map((error) => `${relative(root, error.file)}, line ${error.line}: ${error.reason}`),
      ),
    ],
    around:
      first &&
      `${relative(root, first.file)}, line ${first.line}: ${first.reason.replace(/\.$/, '')}`,
    answers: endpoints.flatMap((e) =>
      e.after
        ? []
        : isRoute(calledBy(e.file))
          ? `${e.method} ${calledBy(e.file)}`
          : calledBy(e.file),
    ),
    stays: [
      ...[...timed.values()].map((pattern) => ({
        pattern,
        why: 'a rule for `timeout`, and it waits for a call',
      })),
      ...routes.flatMap((route) => {
        const { file: of, page, kept } = route
        const pattern = nameOf(route)
        const why = kept ? undefined : uncheckedOf(without, route)
        if (why) return [{ pattern, why }]
        // The first reason of a file that has no other: one is enough to know where to look.
        const files = page ? page.parts.map((part) => part.file) : [of]
        const at = (error: ServerText['stays'][number]): string => {
          const where = error.file === of ? '' : `${relative(root, error.file)}, `
          return `${where}line ${error.line}: ${error.reason}`
        }
        const error = stays.find((e) => files.includes(e.file)) ?? closed?.get(of)
        if (!error) {
          const rule = closedTo(of)
          if (rule) return [{ pattern: `POST ${pattern}`, why: rule }]
          const acts = endpoints.some((e) => e.file === of && e.action)
          const behind = acts ? drawn.find((e) => files.includes(e.file)) : undefined
          return behind
            ? [{ pattern: `POST ${pattern}`, why: `the page behind it, ${at(behind)}` }]
            : []
        }
        // A page is drawn by the program also when its action is not.
        const own = page && endpoints.some((e) => e.file === of && !e.action) ? 'POST ' : ''
        return [{ pattern: own + pattern, why: at(error) }]
      }),
    ],
  }
}
