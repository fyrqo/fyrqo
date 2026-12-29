/** What `Intl` writes: `new Intl.NumberFormat('en').format(n)`, a constant that holds such a format, and `toLocaleString()`. */

import { unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import type { Value } from '../targets/form.ts'
import {
  dateOptions,
  dateShape,
  type Format,
  type Language,
  namesShape,
  numberStyle,
  type Options,
} from '../targets/formats.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { memberName } from './members.ts'
import { literal } from './nodes.ts'
import { OPEN_FORMAT } from './rules/formats.ts'

/** What of the scope a format is read with. */
type Names = { get(name: string): unknown }

/** The options that an app may work out, by what they are to a number. */
const OPEN: Readonly<Record<string, 'least' | 'most'>> = {
  minimumFractionDigits: 'least',
  maximumFractionDigits: 'most',
}

interface Written {
  readonly language: Language
  readonly options: Options
  /** The options that the app works out. */
  readonly open: { readonly least?: Node; readonly most?: Node }
}

/** The language that `node` names, or several that are tried in turn. */
function languageIn(node: Node | undefined): Language | undefined {
  const e = node && unwrapTs(node)
  if (e?.type !== 'ArrayExpression') {
    const value = e && literal(e)?.value
    return typeof value === 'string' ? value : undefined
  }
  const all = e.elements.map((item: Node | null) => item && literal(unwrapTs(item))?.value)
  return all.length > 0 && all.every((one: unknown) => typeof one === 'string') ? all : undefined
}

/** What the arguments `(language, options)` say, or `undefined` when the code alone doesn't tell. */
function writtenIn(args: readonly Node[]): Written | undefined {
  const [first, second, more] = args
  const language = languageIn(first)
  const all = second && unwrapTs(second)
  if (language === undefined || more || (all && all.type !== 'ObjectExpression')) return undefined
  const options: Record<string, string | number | boolean> = {}
  const open: { least?: Node; most?: Node } = {}
  for (const field of all?.properties ?? []) {
    if (field.type !== 'Property' || field.computed || field.method) return undefined
    const name = String(field.key.name ?? field.key.value)
    const value: unknown = literal(unwrapTs(field.value))?.value
    const place = OPEN[name]
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      options[name] = value
    else if (place) open[place] = field.value
    else return undefined
  }
  return { language, options, open }
}

function formatOf(
  kind: string | undefined,
  { language, options }: Written,
  values: { least?: Value; most?: Value },
): Format | undefined {
  if (kind === 'NumberFormat') {
    const style = numberStyle(language, options, values)
    return style && { is: 'number', style }
  }
  const isDate = kind === 'DateTimeFormat'
  if (!isDate && kind !== 'DisplayNames') return undefined
  if (values.least || values.most) return undefined
  if (isDate) {
    const shape = dateShape(language, options)
    return shape && { is: 'date', shape }
  }
  const shape = namesShape(language, options)
  return shape && { is: 'names', shape }
}

/** The arguments of `new Intl.…(…)`, unless the app has an `Intl` of its own. */
function madeBy(node: Node, names: Names): { kind: string; args: readonly Node[] } | undefined {
  const e = unwrapTs(node)
  if (e.type !== 'NewExpression' && e.type !== 'CallExpression') return undefined
  const callee = unwrapTs(e.callee)
  const isIt = callee.type === 'MemberExpression' && nameOf(callee.object) === 'Intl'
  const kind = isIt && !names.get('Intl') ? memberName(callee) : undefined
  return kind ? { kind, args: e.arguments } : undefined
}

/** The format that `node` makes, with all that it needs written in it. */
export function writtenFormat(node: Node, names: Names): Format | undefined {
  const made = madeBy(node, names)
  const written = made && writtenIn(made.args)
  if (!written || written.open.least || written.open.most) return undefined
  return formatOf(made.kind, written, {})
}

/** Notes the `const` with the name `id` that holds a format. */
export function formatConst(id: Node, init: Node, scope: Scope): boolean {
  const format = id.type === 'Identifier' ? writtenFormat(init, scope) : undefined
  if (format) scope.set(id.name, { kind: 'format', format })
  return format !== undefined
}

type Emits = Pick<Emitter, 'value' | 'link' | 'fail'>

/** The options that the app works out, as values. */
const valuesOf = (em: Emits, { open }: Written, scope: Scope): { least?: Value; most?: Value } => ({
  ...(open.least ? { least: em.value(open.least, scope) } : {}),
  ...(open.most ? { most: em.value(open.most, scope) } : {}),
})

/** The format that `node` is: a name of one, or one that is made there. */
function formatAt(em: Emits, node: Node, scope: Scope): Format | undefined {
  const e = unwrapTs(node)
  const b = e.type === 'Identifier' ? scope.get(e.name) : undefined
  if (b?.kind === 'format') return b.format
  const made = madeBy(e, scope)
  if (!made) return undefined
  const written = writtenIn(made.args)
  const format = written && formatOf(made.kind, written, valuesOf(em, written, scope))
  return format ?? em.fail(node, OPEN_FORMAT())
}

/** The text of `e`, a call of `callee`, when it is one of these and the code says all that it depends on. */
export function localText(em: Emits, e: Node, callee: Node, scope: Scope): Value | undefined {
  const name = memberName(callee)
  if (name && /^toLocale(Date|Time)?String$/.test(name)) {
    const written = writtenIn(e.arguments)
    if (!written) return undefined
    const { language, options, open } = written
    const number =
      name === 'toLocaleString'
        ? numberStyle(language, options, valuesOf(em, written, scope))
        : undefined
    const isOpen = open.least || open.most
    const date = isOpen ? undefined : dateShape(language, dateOptions(name, options))
    if (!number && !date) return undefined
    const { value } = em.link(callee.object, callee.optional, scope, e)
    return { op: 'localText', of: value, number, date, at: e.start }
  }
  const [of, more] = e.arguments
  if (!of || more || of.type === 'SpreadElement') return undefined
  const format = name === 'format' || name === 'of' ? formatAt(em, callee.object, scope) : undefined
  if (!format || (format.is === 'names') !== (name === 'of')) return undefined
  return { op: 'formatted', of: em.value(of, scope), format, at: e.start }
}
