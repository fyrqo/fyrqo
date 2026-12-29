/**
 * The children of an island. Its code gets them with marks around them, by which the browser finds them, and its data
 * say that there are some. Children that turn out to be nothing (`{open && <b />}`) have no marks: the data say what
 * stands in their place.
 */
import type { Value } from '../targets/form.ts'
import { MARKUP, missing, present, type Type } from '../targets/types.ts'
import type { Code } from './code.ts'
import { rowsWritten } from './each.ts'
import { child, choice, either } from './markup.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { isMissing, literal, type Of, truth } from './values.ts'

const OPEN = '<!--{-->'
const CLOSE = '<!--}-->'

/** `children` between their marks. */
const marked = (children: Value, at: number): Value => ({
  op: 'markup',
  pieces: [
    { is: 'html', html: OPEN },
    { is: 'inside', value: children },
    { is: 'html', html: CLOSE },
  ],
  at,
})

export interface Children {
  /** The statements that make them. */
  lines: string[]
  code: Code
  /** Holds the JSON of what stands in their place, and is empty while there are some. Not there: there always are. */
  gone?: string
}

/** The children of an island at `at`, in a value of the name `to`. */
export function islandChildren(p: Printer, value: Value, to: string, at: number): Children {
  const code: Code = { code: to, type: MARKUP, made: true }
  if (p.around.draws(value)) {
    const own = p.value(marked(value, at), MARKUP)
    return { lines: [p.bound(to, own)], code: { ...own, code: to, whole: undefined } }
  }
  const gone = p.fresh('gone')
  const lines = p.scoped(() => filled(p, value, { to, gone, at }))
  return { lines: [`var ${to} = ""`, `var ${gone} = ""`, ...lines], code, gone }
}

interface Places {
  to: string
  gone: string
  at: number
}

/** Statements that write the children to `to`, or say in `gone` what is there instead. */
function filled(p: Printer, value: Value, places: Places): string[] {
  const { to, gone, at } = places
  const none = (json: string): string[] => [`${gone} = ${literal(p, json)}`]
  const write = (of: Value) => (): string[] => p.scoped(() => filled(p, of, places))
  const side = (of: Value): string[] => p.side(write(of), (lines) => lines)
  if (p.around.draws(value)) return child(p, marked(value, at), 'inside', to)
  switch (value.op) {
    case 'lost':
      throw value.error
    case 'null':
    case 'undefined':
      return none(value.op)
    case 'boolean':
      return none(String(value.value))
    case 'choice': {
      if (value.test.op === 'isError') break
      if (isMissing(p, value.test)) return side(value.otherwise)
      return choice(p, p.test(value.test), [write(value.then), write(value.otherwise)])
    }
    case 'logical':
      return guarded(p, value, side, none) ?? refused(p, at)
    case 'each':
      if (value.way === 'map')
        return [
          ...rowsWritten(p, value, (gives) =>
            p.around.draws(gives) ? child(p, gives, 'inside', to) : refused(p, at),
          ),
          `if ${to} == "" { ${none('[]').join()} } else { ${to} = ${literal(p, OPEN)} + ${to} + ${literal(p, CLOSE)} }`,
        ]
      break
    default:
  }
  return refused(p, at)
}

const refused = (p: Printer, at: number): never =>
  p.refuse(DUORYN.pagePart('An island with children that may be nothing'), at)

/** `a && <b/>`, when what `a` leaves behind is known. */
function guarded(
  p: Printer,
  { operator, left, right }: Of<'logical'>,
  side: (value: Value) => string[],
  none: (json: string) => string[],
): string[] | undefined {
  if (operator !== '&&') return undefined
  const first = p.value(left)
  const json = falsy(first.type)
  if (json === undefined) return undefined
  const kept = p.fresh('left')
  const test = truth(p, { ...first, code: kept, whole: undefined })
  return [`let ${kept} = ${first.code}`, ...either(test, side(right), none(json))]
}

/** The JSON of the only value of the type that counts as false, if there is one alone. */
function falsy(type: Type): string | undefined {
  if (type.is === 'flag') return 'false'
  if (type.is === 'text') return '""'
  return /^(?:record|list)$/.test(present(type).is) ? missing(type) : undefined
}
