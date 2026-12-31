/**
 * Apps of a project whose typed client says nothing, although another app is there to call them: an API that answers
 * in its hooks, or whose handlers all return a plain `Response`. `fyrqo sync` and `fyrqo check` say it, once an app.
 */
import { asNode, nameOf, unwrapTs, visit } from '#compiler'
import type { ScanResult } from '#router/scan'
import { hooksModule } from './app-types.ts'
import type { ResolvedConfig } from './config.ts'
import type { Finding } from './doctor.ts'
import { mayExport, readExports } from './module-exports.ts'

/** What the guide has for the callers of an API that Fyrqo can't see. */
export const UNSEEN = 'https://www.fyrqo.com/docs/existing-api#types-for-its-callers'

type AnyNode = NonNullable<ReturnType<typeof asNode>>
const METHOD = /^(?:GET|POST|PUT|PATCH|DELETE)$/
/** What hands a request on to another API, as Hono's `app.fetch(request)`. */
const PASSES_ON = new Set(['fetch', 'handle', 'request'])

/** Whether requests are answered in the hooks of an app alone: an API that no route shows. */
export function answersUnseen(target: ResolvedConfig, scan: ScanResult): boolean {
  const hooks = hooksModule(target.hooksFile)
  return !!hooks && scan.routes.length === 0 && mayExport(hooks, ['handle']).length > 0
}

/** Whether an expression is certainly a `Response` with nothing said of its data. */
function plain(value: AnyNode | undefined): boolean {
  const node = value && unwrapTs(value)
  if (node?.type === 'AwaitExpression') return plain(asNode(node.argument))
  if (node?.type === 'NewExpression') return nameOf(node.callee) === 'Response'
  const callee = node?.type === 'CallExpression' ? asNode(node.callee) : undefined
  if (callee?.type !== 'MemberExpression') return nameOf(callee) === 'fetch'
  return nameOf(callee.object) === 'Response' || PASSES_ON.has(nameOf(callee.property) ?? '')
}

/** Whether a handler certainly returns only such answers. One that is made by a call may have types. */
function untyped(handler: AnyNode | undefined): boolean {
  if (!handler || !/^(?:Arrow)?Function/.test(handler.type)) return false
  const body = asNode(handler.body)
  if (body?.type !== 'BlockStatement') return plain(body)
  const answers: (AnyNode | undefined)[] = []
  visit(body, (node) => {
    if (node.type === 'ReturnStatement') answers.push(asNode(node.argument))
    // What a function inside returns is its own.
    return !/Function/.test(node.type)
  })
  return answers.length > 0 && answers.every(plain)
}

/**
 * Whether no endpoint of an API tells its callers anything, as far as its source says for certain. An app with pages is
 * one that calls: its `/robots.txt` or `/health` needs no types.
 */
function noneTyped(scan: ScanResult): boolean {
  if (scan.routes.some((r) => r.page)) return false
  const files = scan.routes.flatMap((r) => r.endpoint ?? [])
  return (
    files.length > 0 &&
    files.every((file) => {
      if (!/\.tsx?$/.test(file)) return false
      const { named, open } = readExports(file)
      const handlers = named.filter((e) => METHOD.test(e.name))
      return !open && handlers.length > 0 && handlers.every((e) => untyped(e.value))
    })
  )
}

/** One note for each app that others can call and learn nothing about. */
export function untypedApps(
  apps: readonly { target: ResolvedConfig; scan: ScanResult }[],
): Finding[] {
  if (apps.length < 2) return []
  return apps.flatMap(({ target, scan }) => {
    const service = target.service?.name ?? ''
    const why = answersUnseen(target, scan)
      ? `its hooks answer and it has no routes, so Services['${service}'] is empty and its client knows no paths`
      : noneTyped(scan)
        ? `its endpoints return a plain Response, so createClient<Services['${service}']>() knows its paths and not its answers`
        : undefined
    if (!why) return []
    const fix = `Answer with json() or route(), or name its OpenAPI document: ${UNSEEN}`
    return [{ service, level: 'note' as const, message: `${service}: ${why}`, fix }]
  })
}
