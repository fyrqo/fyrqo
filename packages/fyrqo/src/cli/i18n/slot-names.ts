/**
 * A message whose slots got other names (`{0} min read` → `{minutes} min read`, after a change of the code) says the
 * same: its translations stay as they are, with the new names in them.
 */
import type { PoEntry, SourceMessage } from './po.ts'

/** A slot, or an escaped character, whose brace opens none. */
const SLOT = /\\[\s\S]|\{([\w$]+)\}/g

/** The slot names of a message in order, and its text with every slot alike. */
function outline(message: string): { names: string[]; text: string } {
  const names: string[] = []
  const text = message.replace(SLOT, (all, name: string | undefined) => {
    if (name === undefined) return all
    names.push(name)
    return '{}'
  })
  return { names, text }
}

/**
 * The new name of each slot, when that is all that changed between two messages. Not when a name went to another
 * place (`{a} of {b}` → `{b} of {a}`): there the order changed, and with it what the message says.
 */
export function renamedSlots(before: string, after: string): Map<string, string> | undefined {
  const old = outline(before)
  const now = outline(after)
  if (old.text !== now.text || old.names.length === 0) return undefined
  const to = new Map<string, string>()
  const from = new Map<string, string>()
  for (const [i, was] of old.names.entries()) {
    const is = now.names[i] ?? ''
    if ((to.get(was) ?? is) !== is || (from.get(is) ?? was) !== was) return undefined
    to.set(was, is)
    from.set(is, was)
  }
  for (const [was, is] of to) if (was !== is && (to.has(is) || from.has(was))) return undefined
  return to
}

const withNames = (message: string, names: Map<string, string>): string =>
  message.replace(SLOT, (all, name: string | undefined) =>
    name === undefined ? all : `{${names.get(name) ?? name}}`,
  )

/** Both texts of a message, or of a catalog's entry, in one. */
const whole = (msgid: string, plural: string | undefined): string =>
  plural === undefined ? msgid : `${msgid}\u0000${plural}`

/**
 * Finds the entry of `gone` that a new message is with other slot names, its translation in the new names. Of several,
 * the one that stood at the same place, or any when they are translated alike.
 */
export function renames(gone: readonly PoEntry[]) {
  const byText = new Map<string, PoEntry[]>()
  const keyOf = (context: string | undefined, text: string): string =>
    `${context ?? ''}\u0004${outline(text).text}`
  for (const e of gone) {
    const key = keyOf(e.msgctxt, whole(e.msgid, e.msgid_plural))
    const alike = byText.get(key)
    if (alike) alike.push(e)
    else byText.set(key, [e])
  }
  return (m: SourceMessage): PoEntry | undefined => {
    const text = whole(m.msgid, m.plural)
    const found = (byText.get(keyOf(m.context, text)) ?? []).flatMap((e) => {
      const names = renamedSlots(whole(e.msgid, e.msgid_plural), text)
      return names ? [{ ...e, msgstr: e.msgstr.map((s) => withNames(s, names)) }] : []
    })
    const [first] = found
    const near = found.find((e) => e.references.some((ref) => m.references.includes(ref)))
    const same = found.every((e) => JSON.stringify(e.msgstr) === JSON.stringify(first?.msgstr))
    return near ?? (same ? first : undefined)
  }
}
