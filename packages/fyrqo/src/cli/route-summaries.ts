/** The `summary` of an endpoint's methods, for `fyrqo routes`: read from the source, without running the app. */
import { readFileSync } from 'node:fs'
import { parseSync } from 'oxc-parser'
import { asNode, asNodes, findExport, nameOf, unwrapTs } from '#compiler'
import { ENDPOINT_METHODS } from '#router/rules'
import { readExports } from './module-exports.ts'
import { appModules } from './reactive-modules.ts'

type AnyNode = NonNullable<ReturnType<typeof asNode>>

/** The `summary` of `route({ summary: '…' }, …)` or `contract({ summary: '…' })`. */
function written(spec: AnyNode | undefined): string | undefined {
  if (spec?.type !== 'ObjectExpression') return undefined
  const own = asNodes(spec.properties).find((p) => nameOf(p.key) === 'summary')
  const value = asNode(own?.value)
  return value?.type === 'Literal' && typeof value.value === 'string' ? value.value : undefined
}

/** What a call is made with first: `spec` of `route(spec, handler)`, `getUser` of `implement(getUser, handler)`. */
function first(call: AnyNode | undefined): AnyNode | undefined {
  const node = call?.type === 'CallExpression' ? asNodes(call.arguments)[0] : undefined
  return node && unwrapTs(node)
}

/** Reads the summaries of endpoint files. Make one for each report: it keeps what it has read. */
export function endpointSummaries(): (file: string) => Record<string, string> {
  const files = appModules()
  /** The summary of a contract that `file` imports, or exports itself, as `name`. */
  const contract = (file: string, name: string): string | undefined => {
    const { staticImports } = parseSync(file, readFileSync(file, 'utf8')).module
    const from = staticImports
      .flatMap(({ entries, moduleRequest }) => entries.map((e) => ({ ...e, moduleRequest })))
      .find((e) => e.localName.value === name)
    const source = from && files.resolve(from.moduleRequest.value, file)
    const at = source
      ? findExport(files, source, from.importName.name ?? 'default')
      : { file, name }
    if (!at || !/\.[cm]?tsx?$/.test(at.file)) return undefined
    return written(first(readExports(at.file).named.find((e) => e.name === at.name)?.value))
  }
  return (file) => {
    const out: Record<string, string> = {}
    if (!/\.tsx?$/.test(file)) return out
    for (const { name, value } of readExports(file).named) {
      if (!ENDPOINT_METHODS.some((method) => method === name)) continue
      const spec = first(value)
      const other = nameOf(spec)
      const summary = other ? contract(file, other) : written(spec)
      if (summary) out[name] = summary
    }
    return out
  }
}
