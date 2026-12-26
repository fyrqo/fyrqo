/** Every `any` that the app's own code writes, as a warning: the Rust build has no type to go by there. */
import { parseSync } from 'oxc-parser'
import { WORK_DIR } from '#config/defaults'
import { asNode, walk } from '../ast.ts'
import { position } from '../targets/errors.ts'
import type { ModuleScan } from './module.ts'
import { WRITTEN_ANY } from './rules/compiled.ts'

/** Whether the path `id` is of a package, or of what `fyrqo sync` and builds wrote. */
const isForeign = (id: string): boolean =>
  id.split('/').some((part) => part === 'node_modules' || part === WORK_DIR)

/**
 * A line for each `any` in the `source` of a module, as it is on disk: a build changes the text before it compiles it.
 * The component of a page with `ssr = false` is left out, because it is not compiled.
 */
export function writtenAny(scan: ModuleScan, source: string): string[] {
  const { file, id } = scan
  const page = scan.clientOnly ? scan.exports.get('default') : undefined
  if (isForeign(id) || !/\bany\b/.test(source)) return []
  const out: string[] = []
  walk(parseSync(file, source).program, (node) => {
    if (page && asNode(node.id)?.name === page) return false
    if (node.type !== 'TSAnyKeyword') return true
    const { line, column } = position(source, node.start)
    out.push(`${file}:${line}:${column}: ${WRITTEN_ANY().text}`)
    return false
  })
  return out
}
