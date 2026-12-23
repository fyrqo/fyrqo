/** `plural(n, { one, other })` as one message of the catalogs. */
import { escapeMessage } from '#config/text'
import type { AnyNode as Node } from './ast.ts'
import { unwrap } from './i18n-nodes.ts'
import type { Directives, MessageSource } from './i18n-source.ts'

/** Records the forms of a `plural()` call and gives the call the id of the message. */
export function pluralForms(node: Node, l: MessageSource, d: Directives): void {
  const args = node.arguments as Node[]
  const forms = args[1] ? unwrap(args[1]) : undefined
  if (forms?.type !== 'ObjectExpression' || d.ignore) return
  const values: Record<string, string> = {}
  for (const p of forms.properties as Node[]) {
    const k = p.key as Node | undefined
    const v = p.value ? unwrap(p.value as Node) : undefined
    const name = k?.name ?? k?.value
    if (typeof name === 'string' && v?.type === 'Literal' && typeof v.value === 'string')
      values[name] = v.value
  }
  const other = values.other
  if (other === undefined) return
  const one = values.one ?? other
  // `#` is the count in plural forms, as written.
  const id = l.add(escapeMessage(one), node.start, d, { plural: escapeMessage(other) })
  if (id !== undefined && args.length === 2) {
    const lang = l.options.lang ? `, ${JSON.stringify(l.options.lang)}` : ''
    l.edit((args[1] as Node).end, (args[1] as Node).end, `, ${id}${lang}`)
  }
}
