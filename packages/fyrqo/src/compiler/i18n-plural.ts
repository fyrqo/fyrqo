/** `plural(n, { one, other })` as one message of the catalogs. */

import { LETTER } from '#config/language-rules'
import { escapeMessage } from '#config/text'
import { asNode, asNodes, type AnyNode as Node } from './ast.ts'
import { Slots, textParts, unwrap } from './i18n-nodes.ts'
import type { Directives, MessageSource } from './i18n-source.ts'

const UNREAD =
  '`plural()` is not translated here. Write its forms in the call, `other` among them, as texts, templates or sums of them, or mark it with /* @i18n-ignore */.'

/** The forms of the call: name, the node of the value, and its texts and values in order. */
function readForms(node: Node): [name: string, form: Node, parts: (string | Node)[]][] | undefined {
  const object = unwrap(node)
  if (object.type !== 'ObjectExpression') return undefined
  const forms: [string, Node, (string | Node)[]][] = []
  for (const p of asNodes(object.properties)) {
    const key = p.computed ? undefined : asNode(p.key)
    const name = key?.name ?? key?.value
    const form = asNode(p.value)
    const parts = form && textParts(form)
    if (typeof name !== 'string' || !parts) return undefined
    forms.push([name, form, parts])
  }
  return forms.some(([name]) => name === 'other') ? forms : undefined
}

/**
 * Records the forms of a `plural()` call as one message. With the build's ids they are compiled: each to the text of a
 * message, then the id and the values in them (`{ folder: folder }`).
 */
export function pluralForms(
  node: Node,
  l: MessageSource,
  d: Directives,
  walk: (value: Node) => void,
): void {
  const [, object, ...rest] = asNodes(node.arguments)
  if (!object || rest.length || d.ignore) return
  const forms = readForms(object)
  if (!forms) {
    l.warn(node.start, UNREAD)
    return
  }
  // Only values: their words are translated where they come from.
  const texts = forms.flatMap(([, , parts]) => parts.filter((p) => typeof p === 'string'))
  if (forms.some(([, , parts]) => parts.length > 1) && !texts.some((t) => LETTER.test(t))) return
  const slots = new Slots()
  // One value is one slot, in every form.
  const names = new Map<string, string>()
  const message = (parts: (string | Node)[]): string =>
    parts
      .map((part) => {
        // `#` is the count in plural forms, as written.
        if (typeof part === 'string') return escapeMessage(part)
        walk(part)
        const code = l.code(part.start, part.end)
        const name = names.get(code) ?? slots.add(part, code)
        names.set(code, name)
        return `{${name}}`
      })
      .join('')
  const compiled = new Map(forms.map(([name, , parts]) => [name, message(parts)]))
  const other = compiled.get('other') ?? ''
  const id = l.add(compiled.get('one') ?? other, node.start, d, { plural: other })
  if (id === undefined) return
  for (const [name, form] of forms) {
    const text = compiled.get(name)
    if (unwrap(form).value !== text) l.edit(form.start, form.end, JSON.stringify(text))
  }
  const lang = l.options.lang ?? ''
  const more = slots.size ? slots.object() : ''
  l.edit(object.end, object.end, `, ${id}${lang || more ? `, ${JSON.stringify(lang)}` : ''}${more}`)
}
