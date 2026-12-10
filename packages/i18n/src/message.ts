/**
 * The message format (RFC 0007 §3): text with `{name}` slots, numbered tags `<0>…</0>` and `<0/>`,
 * `#` (the count, in plurals) and `\` escaping the next character. Rendering a message is the same
 * in every runtime: the Rust runtime (`fyrqo::i18n`) mirrors these functions byte for byte.
 */
import { isSignal } from '@fyrqo/core'

/** A message's tag: renders its content (`<0>…</0>`), or itself (`<0/>`). Attributes stay in code. */
export type Tag = (children?: unknown[]) => unknown

const TOKEN = /\\([\s\S])|\{([\w$]+)\}|<(\/?)(\d+)(\/?)>|#/g

/**
 * The parts of a message: text, slot values and what its tags render, in order. `count` replaces
 * `#` (plurals); elsewhere `#` is text.
 */
export function parts(
  message: string,
  slots?: Record<string, unknown>,
  tags?: Tag[],
  count?: string,
): unknown[] {
  const stack: unknown[][] = []
  let out: unknown[] = []
  let last = 0
  const text = (s: string): void => {
    if (!s) return
    const i = out.length - 1
    if (typeof out[i] === 'string') out[i] += s
    else out.push(s)
  }
  for (const m of message.matchAll(TOKEN)) {
    text(message.slice(last, m.index))
    last = m.index + m[0].length
    if (m[1] !== undefined) text(m[1])
    else if (m[2] !== undefined) out.push(slots?.[m[2]])
    else if (m[4] === undefined) text(count ?? '#')
    else if (m[5]) out.push(tags?.[+m[4]]?.())
    else if (!m[3]) {
      stack.push(out)
      out = []
    } else if (stack.length) {
      const inner = out
      out = stack.pop() as unknown[]
      out.push(tags?.[+m[4]]?.(inner))
    }
  }
  text(message.slice(last))
  // An unclosed tag: its content stays, without the tag.
  while (stack.length) out = [...(stack.pop() as unknown[]), ...out]
  return out
}

/** Plain text of message parts (attributes, titles): slots as strings, nothing for null and booleans. */
export function plain(p: unknown[]): string {
  let s = ''
  for (let v of p) {
    while (typeof v === 'function' || isSignal(v))
      v = typeof v === 'function' ? (v as () => unknown)() : (v as { value: unknown }).value
    if (Array.isArray(v)) s += plain(v)
    else if (v != null && typeof v !== 'boolean') s += String(v)
  }
  return s
}

/** CLDR's order of plural categories: `msgstr[i]` of a plural holds the i-th category its language has. */
export const PLURAL_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other'] as const

/** The plural categories of a language, in CLDR order. */
export function pluralCategories(locale: string): string[] {
  const own = new Intl.PluralRules(locale).resolvedOptions().pluralCategories as string[]
  return PLURAL_ORDER.filter((c) => own.includes(c))
}

/** The category of `n` (an integer; anything else is `other`, the same on the Rust runtime). */
export function pluralCategory(locale: string, n: number): string {
  return Number.isInteger(n) ? new Intl.PluralRules(locale).select(n) : 'other'
}

/** Escapes text so it reads as itself in a message (`plural`: `#` too). */
export function escapeMessage(text: string, plural = false): string {
  return text.replace(plural ? /[\\{<#]/g : /[\\{<]/g, '\\$&')
}
