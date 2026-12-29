/**
 * How a page writes a value into its HTML (`__h`). A row of a list, the side of a condition and the parts of a template
 * are written where they belong: a text of their own for each would be made, copied into the page and thrown away.
 */

import { escapeHtml } from '#config/text'
import type { Piece, Step, Value } from '../targets/form.ts'
import { truth } from './numbers.ts'
import { block, going, refer, rust, rustStr } from './print.ts'

/** The function of the runtime that writes a value: a child of an element, any other, or the text of a `<title>`. */
export type Writer = 'r.hole' | 'fyrqo::html::esc_into' | 'fyrqo::html::text_into'

/** Statements that write `html` as it is. */
export const pushed = (html: string): string => (html ? `__h.push_str(${rustStr(html)});` : '')

/** HTML as a value. */
export const markup = (pieces: readonly Piece[]): string =>
  `{ let mut __h = String::new(); ${pieced(pieces)} fyrqo::Value::html(__h) }`

const WRITERS = {
  child: 'r.hole',
  inside: 'fyrqo::html::esc_into',
  text: 'fyrqo::html::text_into',
} as const satisfies Record<string, Writer>

/** Statements that write these pieces. */
const pieced = (pieces: readonly Piece[]): string => pieces.map(piece).join(' ')

function piece(of: Piece): string {
  switch (of.is) {
    case 'html':
      return pushed(of.html)
    case 'rust':
      return of.code
    case 'raw':
      return `__h.push_str(&fyrqo::html::raw(${refer(of.value)}));`
    case 'word':
      return word(of.value)
    case 'attribute':
      return `${of.own ? 'r.attr_into' : 'fyrqo::html::attr_into'}(&mut __h, ${rustStr(of.name)}, ${refer(of.value)});`
    case 'select':
    case 'textarea':
    case 'option':
      throw new Error(`The walk makes no \`${of.is}\` for Rust`)
    default:
      return written(of.value, WRITERS[of.is])
  }
}

const word = (value: Value): string => `fyrqo::html::string_into(&mut __h, ${refer(value)});`

/** Statements that write `value` into `__h`. */
export function written(value: Value, by: Writer): string {
  const code = inPlace(value, inside(by))
  if (code === undefined) return whole(value, by)
  return by === 'r.hole' ? `r.open(&mut __h); ${code} r.close(&mut __h);` : code
}

/** A value that is made first. */
const whole = (value: Value, by: Writer): string =>
  `${by}(&mut __h, ${value.op === 'helper' ? `&${value.name}` : refer(value)});`

/** How a part of a value is written: what marks a child of an element goes around all of it. */
const inside = (by: Writer): Writer => (by === 'r.hole' ? 'fyrqo::html::esc_into' : by)

/** The parts of one value, or `undefined` when all of them have to be made first. */
function parts(values: readonly Value[], by: Writer): string[] | undefined {
  const codes = values.map((value) => inPlace(value, by))
  if (codes.every((code) => code === undefined)) return undefined
  return values.map((value, i) => codes[i] ?? whole(value, by))
}

/** Statements that write `value` without making it first, where that saves something. */
function inPlace(value: Value, by: Writer): string | undefined {
  switch (value.op) {
    case 'undefined':
    case 'null':
    case 'boolean':
      return ''
    case 'rust':
      // What stands in a `<title>` has no marks in it, and `writes` may write some.
      return value.writes === undefined || by === 'fyrqo::html::text_into'
        ? undefined
        : `{ ${value.writes} }`
    case 'markup':
      return by === 'fyrqo::html::text_into' ? undefined : `{ ${pieced(value.pieces)} }`
    case 'text':
      return pushed(escapeHtml(value.value))
    case 'template':
      return filled(value).map(piece).join('')
    case 'list':
      if (value.items.some(({ spread }) => spread)) return undefined
      return parts(
        value.items.map((item) => item.value),
        by,
      )?.join(' ')
    case 'choice': {
      const [then, otherwise] = parts([value.then, value.otherwise], by) ?? []
      return then === undefined
        ? undefined
        : `if ${truth(value.test)} { ${then} } else { ${otherwise} }`
    }
    case 'logical': {
      const { operator, left, right, name } = value
      const [second] = parts([right], by) ?? []
      if (second === undefined) return undefined
      const first = whole({ op: 'helper', name, last: false }, by)
      const [yes, no] = operator === '||' ? [first, second] : [second, first]
      const test = operator === '??' ? 'is_nullish' : 'truthy'
      return `{ let ${name} = ${rust(left)}; if ${name}.${test}() { ${yes} } else { ${no} } }`
    }
    case 'each': {
      const [item] = (value.way === 'map' && parts([value.gives], by)) || []
      if (item === undefined) return undefined
      const { list, loop } = going(value)
      return `{ ${list} ${loop(item)} }`
    }
    case 'body': {
      const { made, steps } = returning(value.steps, value.label, by) ?? {}
      return made && steps ? `'${value.label}: { ${block(steps)} }` : undefined
    }
    default:
      return undefined
  }
}

/** The pieces of a template literal, its own text escaped. */
export const filled = ({ texts, values }: Extract<Value, { op: 'template' }>): Piece[] =>
  texts.flatMap((text, i): Piece[] => {
    const value = values[i]
    const html: Piece = { is: 'html', html: escapeHtml(text) }
    return value ? [html, { is: 'word', value }] : [html]
  })

/**
 * The statements of a callback that write what they return. `made`: that saves something. Only where each `return`
 * stands by itself or in an `if`: a loop or a `try` around one goes on in its own way after it.
 */
function returning(
  from: readonly Step[],
  label: string,
  by: Writer,
): { made: boolean; steps: Step[] } | undefined {
  const steps: Step[] = []
  let made = false
  const inner = (of: readonly Step[]): Step[] | undefined => {
    const found = returning(of, label, by)
    made ||= found?.made ?? false
    return found?.steps
  }
  for (const step of from) {
    switch (step.op) {
      case 'return': {
        if (step.ending.from !== 'body' || step.ending.label !== label) return undefined
        const [code] = parts([step.value], by) ?? []
        made ||= code !== undefined
        steps.push({ op: 'rust', code: `${code ?? whole(step.value, by)} break '${label};` })
        break
      }
      case 'if': {
        const then = inner(step.then)
        const otherwise = step.otherwise && inner(step.otherwise)
        if (!then || (step.otherwise && !otherwise)) return undefined
        steps.push({ ...step, then, otherwise })
        break
      }
      case 'group':
      case 'block': {
        const own = inner(step.steps)
        if (!own) return undefined
        steps.push({ ...step, steps: own })
        break
      }
      case 'let':
      case 'keep':
      case 'set':
      case 'do':
      case 'throw':
        steps.push(step)
        break
      default:
        return undefined
    }
  }
  return { made, steps }
}
