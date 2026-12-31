/** Regular expressions in Duoryn. The names here are those of its standard module `pattern`. */

import type { Value } from '../targets/form.ts'
import { FLAG, type FunctionType, listOf, maybe, nothing, TEXT } from '../targets/types.ts'
import { type Code, NOTHING } from './code.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { tuple } from './tuples.ts'
import { there } from './values.ts'

/** The most steps that all repetitions of a pattern may come to. Duoryn takes 10,000 of its own kind, some more to a sign. */
const STEPS = 2000

/** What takes one step, how often it is there, and the brackets of a part. */
const TOKEN = /\{(\d+)(?:,(\d*))?\}|\\[pPu]\{[^}]*\}|\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]|[\s\S]/g

/** How many steps a pattern has when each part is written out as often as it repeats. */
function stepsOf(source: string): number {
  const outside: number[] = []
  let [all, last] = [0, 0]
  for (const [token, least, most] of source.matchAll(TOKEN)) {
    if (token === '(') {
      outside.push(all)
      all = 0
    } else if (token === ')') {
      last = all + 2
      all = (outside.pop() ?? 0) + last
    } else if (least === undefined) {
      last = 1
      all += 1
    } else all += last * (Math.max(1, Number(most || least)) - 1)
  }
  return all
}

/** Whether Duoryn takes a pattern with so many steps. */
export const isShort = (source: string): boolean => stepsOf(source) <= STEPS

/** That the Text `value` matches. The program prepares a pattern that is written out once. */
export const fits = (source: string, value: string): string =>
  `matches(${prepared(source)}, ${value})`

const prepared = (source: string): string => `pattern(${text(source)})`

/** The syntax of `translate`, which is that of Rust, as Duoryn has it. */
const inDuoryn = (rust: string): string =>
  rust
    .replaceAll('(?-u:\\b)', '\\b')
    .replaceAll('(?-u:\\B)', '\\B')
    .replaceAll('(?P<', '(?<')
    .replaceAll(/\\x\{([\dA-F]+)\}/g, (_, code) => `\\u{${code}}`)

/** What gives the text that takes the place of another one. */
const CHANGE: FunctionType = { is: 'function', params: [TEXT], gives: TEXT }

/** A match some of whose groups may be `undefined`: a list whose places have types of their own. */
function partsOf(p: Printer, found: string, lacks: readonly boolean[]): Code {
  const items = [false, ...lacks].map(
    (lack, i): Code =>
      lack
        ? { code: p.js('js_group_at', found, String(i)), type: maybe(TEXT, 'undefined') }
        : { code: `${found}[${i}]`, type: TEXT },
  )
  const fields = new Map(items.map(({ type }, i) => [String(i), type]))
  return tuple(p, items, { is: 'record', name: undefined, fields, tuple: true })
}

function partly(p: Printer, groups: string, lacks: readonly boolean[]): Code {
  const found = p.fresh('found')
  const parts = partsOf(p, found, lacks)
  const type = maybe(parts.type, 'null')
  const none = p.fit({ code: NOTHING, type: nothing('null') }, type)
  const code = `(match ${groups} { Some(${found}) { ${p.fit(parts, type)} } None { ${none} } })`
  return { code, type, made: true, own: true }
}

function allPartly(p: Printer, all: string, lacks: readonly boolean[]): Code {
  const found = p.fresh('found')
  const parts = partsOf(p, found, lacks)
  const code = `${all}.map(${found} => ${parts.code})`
  return { code, type: listOf(parts.type), made: true, own: true }
}

export function matching(p: Printer, value: Extract<Value, { op: 'matching' }>): Code {
  const { way, halves, lacks, at } = value
  if (!isShort(value.source)) p.refuse(DUORYN.longPattern(), at)
  const of = there(p, p.value(value.text))
  if (of.type.is !== 'text') p.refuse(DUORYN.builtin('a regular expression on what is no text'), at)
  // Without the flag `u` an emoji is two characters for such an expression.
  const on = halves ? p.cut(p.js('js_halves', of.code)) : of.code
  const pattern = prepared(inDuoryn(value.pattern))
  switch (way) {
    case 'test':
      return { code: p.js('js_matches', pattern, on), type: FLAG }
    case 'first':
      if (lacks) return partly(p, p.js('js_groups', pattern, on), lacks)
      return { code: p.js('js_groups', pattern, on), type: maybe(listOf(TEXT, 1), 'null') }
    case 'every':
      return { code: p.js('js_found', pattern, on), type: maybe(listOf(TEXT, 1), 'null') }
    case 'all':
      if (lacks) return allPartly(p, p.js('js_all', pattern, on), lacks)
      return { code: p.js('js_all', pattern, on), type: listOf(listOf(TEXT, 1)) }
    case 'split':
      return { code: p.js('js_parts', pattern, on), type: listOf(TEXT) }
    case 'replace':
    case 'replaceFirst': {
      const { by, takes = 0 } = value
      const all = String(way === 'replace')
      if (!by) return p.refuse(DUORYN.unfinished(), at)
      if (takes > value.sure) return p.refuse(DUORYN.groupsTaken(), at)
      if (takes && by.op === 'function') {
        const wants = { ...CHANGE, params: [listOf(TEXT, takes + 1)] }
        const code = p.js('js_changed_by', pattern, on, p.value(by, wants).code, all)
        return { code: p.risky(code), type: TEXT }
      }
      // One of the module has the types that a call gives it.
      const named = by.op === 'function' ? (by.fn?.params.length ?? 1) : undefined
      if (named !== undefined && named > value.sure + 1) return p.refuse(DUORYN.groupsTaken(), at)
      const wants = named === undefined ? undefined : { ...CHANGE, params: Array(named).fill(TEXT) }
      const other = there(p, p.value(by, wants))
      if (other.type.is === 'function') {
        const { params, gives } = other.type
        const isText = [...params, gives].every((type) => type.is === 'text')
        if (!isText || params.length > value.sure + 1) return p.refuse(DUORYN.groupsTaken(), at)
        if (params.length === 1)
          return { code: p.risky(p.js('js_changed', pattern, on, other.code, all)), type: TEXT }
        const [change, found] = [p.fresh('change'), p.fresh('found')]
        const given = params.map((_, i) => `${found}[${i}]`).join(', ')
        const code = p.js('js_changed_by', pattern, on, `${found} => ${change}(${given})`, all)
        return {
          code: p.risky(p.block([`let ${change}: ${p.typed(other.type)} = ${other.code}`], code)),
          type: TEXT,
        }
      }
      if (other.type.is !== 'text') return p.refuse(DUORYN.unfinished(), at)
      const code = p.js('js_replaced', pattern, on, other.code, all)
      // `$1` and `$&` in it stand for what was found.
      return {
        code:
          by.op === 'text' && !by.value.includes('$')
            ? code
            : p.cut(p.js('js_given', other.code, code)),
        type: TEXT,
      }
    }
  }
}
