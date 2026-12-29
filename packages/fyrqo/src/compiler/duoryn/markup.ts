/**
 * The HTML of a page in Duoryn: the same bytes as `esc()` and `ssrAttr()` of the server give. All of a page is added to
 * one text where it belongs, as a text of its own for each row or side of a condition would be made and copied.
 */

import { KEPT_OUT } from '#config/raw-text'
import { booleanText, cssProperty, escapeHtml } from '#config/text'
import { filled } from '../rust/markup.ts'
import { type Field, held, type Piece, type Value } from '../targets/form.ts'
import {
  JSON_TEXT,
  MARKUP,
  missing,
  PART,
  present,
  TEXT,
  type Type,
  typeText,
} from '../targets/types.ts'
import { rowsWritten } from './each.ts'
import { jsonOfFields } from './json.ts'
import { originOf } from './origin.ts'
import { type Code, fieldName, type Printer, unread } from './print.ts'
import { record } from './records.ts'
import { REQUEST } from './request.ts'
import { DUORYN } from './rules.ts'
import { braces, returns, statements } from './steps.ts'
import { asText, literal, type Of, truth } from './values.ts'

/** How a value is written that stands between two tags, or in a list there. */
type Inside = Extract<Piece, { value: Value }>['is']

/** HTML as a value. */
export function markup(p: Printer, { pieces }: Of<'markup'>): Code {
  const [only, more] = pieces
  if (only?.is === 'html' && !more) return { code: own(p, only.html), type: MARKUP }
  const to = p.fresh('html')
  return {
    code: p.block([`var ${to} = ""`, ...p.scoped(() => pieced(p, pieces, to))], to),
    type: MARKUP,
  }
}

/** A script that a browser runs. One with JSON is none. */
const RUNS = /<script(?![^>]* type="application\/(?:ld\+)?json")/i

/** HTML that stands in the code. */
function own(p: Printer, html: string): string {
  if (p.around.compared && RUNS.test(html)) p.refuse(DUORYN.comparedScript())
  return literal(p, html)
}

const pieced = (p: Printer, pieces: readonly Piece[], to: string): string[] =>
  pieces.flatMap((piece) => written(p, piece, to))

function written(p: Printer, piece: Piece, to: string): string[] {
  switch (piece.is) {
    case 'html':
      return add(to, own(p, piece.html))
    case 'word': {
      const code = p.value(piece.value)
      return add(to, escaped(p, asText(p, code), code.type))
    }
    case 'raw': {
      const code = p.value(piece.value)
      // The islands of a page are found in its HTML, so there may be no other text that looks like one.
      const cut = (when: unknown, name: 'js_raw' | 'js_raw_script', html: string): string =>
        when ? p.cut(p.js(name, html)) : html
      const raw = (html: string): string =>
        cut(p.around.compared, 'js_raw_script', cut(p.around.islands, 'js_raw', html))
      const { inside } = piece
      const held = (html: string): string =>
        raw(
          inside
            ? `${html}.replace(${KEPT_OUT[inside].map((one) => literal(p, one)).join(', ')})`
            : html,
        )
      return some(p, code, (value) => add(to, held(asText(p, value))))
    }
    case 'attribute': {
      const { name, value } = piece
      const listed = name === 'class' && value.op === 'list' && !value.items.some((i) => i.spread)
      return listed
        ? classList(
            p,
            value.items.map((item) => item.value),
            to,
          )
        : attribute(p, name, p.value(value), to)
    }
    case 'rust':
      return p.refuse(DUORYN.unfinished())
    default: {
      const lines = child(p, piece.value, piece.is, to)
      // The browser tells what may change from what stands beside it by these marks.
      return piece.is === 'child' && p.around.live
        ? [...add(to, '"<!--[-->"'), ...lines, ...add(to, '"<!--]-->"')]
        : lines
    }
  }
}

const add = (to: string, code: string): string[] => (code === '""' ? [] : [`${to} += ${code}`])

/** `code`, a text made of a value of the type `type`, as HTML. Nothing in the text of a number or a flag is escaped. */
const escaped = (p: Printer, code: string, type: Type): string =>
  type.is === 'number' || type.is === 'flag' ? code : p.js('js_html', code)

/** Statements for the value when it is not missing. */
function some(p: Printer, code: Code, write: (value: Code) => string[]): string[] {
  const { type } = code
  if (type.is === 'nothing') return unread(code.code)
  if (!missing(type)) return write(code)
  const name = p.fresh('some')
  const lines = write({ ...code, code: name, type: present(type) })
  return [`match ${code.code} { Some(${name}) ${braces(lines)} None { } }`]
}

/** Statements that add a child to the page, without making it first where it is written in the code. */
function child(p: Printer, value: Value, is: Inside, to: string): string[] {
  if ('at' in value) p.here = value.at
  const part = (of: Value): string[] => p.scoped(() => child(p, of, is, to))
  switch (value.op) {
    case 'undefined':
    case 'null':
    case 'boolean':
      return []
    case 'text':
      return add(to, literal(p, escapeHtml(value.value)))
    case 'template':
      return pieced(p, filled(value), to)
    case 'markup':
      return pieced(p, value.pieces, to)
    case 'choice': {
      const test = p.test(value.test)
      if (value.test.op === 'isError') return part(value.then)
      return either(test, part(value.then), part(value.otherwise))
    }
    case 'logical':
      return logical(p, value, part, to)
    case 'list':
      if (value.items.some(({ spread }) => spread)) break
      return value.items.flatMap((item) => part(item.value))
    case 'each':
      if (value.way === 'map') return rowsWritten(p, value, (gives) => child(p, gives, is, to))
      break
    case 'rows': {
      const none = part(value.none)
      if (value.rows.op !== 'each') break
      return rowsWritten(p, value.rows, (gives) => child(p, gives, is, to), none)
    }
    case 'shown':
      return shown(p, value, part)
    case 'body': {
      // The statements of a component, whose last one gives what it shows.
      const last = value.steps.at(-1)
      const before = value.steps.slice(0, -1)
      if (last?.op !== 'return' || before.some((step) => returns(step, value.label))) break
      return p.scoped(() => [...statements(p, before), ...child(p, last.value, is, to)])
    }
    default:
  }
  return added(p, p.value(value), to)
}

/** `if test`, without the sides that write nothing. */
function either(test: string, yes: readonly string[], no: readonly string[]): string[] {
  if (yes.length) return [`if ${test} ${braces(yes)}${no.length ? ` else ${braces(no)}` : ''}`]
  return no.length ? [`if !${test} ${braces(no)}`] : unread(test)
}

/** `a && <b/>`, `a || <b/>` and `a ?? <b/>`. */
function logical(
  p: Printer,
  { operator, left, right }: Of<'logical'>,
  part: (value: Value) => string[],
  to: string,
): string[] {
  const first = p.value(left)
  if (operator === '??') {
    if (!missing(first.type)) return added(p, first, to)
    if (first.type.is === 'nothing') return [...unread(first.code), ...part(right)]
    const name = p.fresh('some')
    const there = added(p, { ...first, code: name, type: present(first.type) }, to)
    return [`match ${first.code} { Some(${name}) ${braces(there)} None ${braces(part(right))} }`]
  }
  const kept = p.fresh('left')
  const code: Code = { ...first, code: kept, whole: undefined }
  const test = truth(p, code)
  const before = `let ${kept} = ${first.code}`
  if (operator === '||') return [before, ...either(test, added(p, code, to), part(right))]
  // Of what counts as false only a number shows. An object, which has no text, never does.
  const shows = present(first.type).is === 'number'
  return [before, ...either(test, part(right), shows ? added(p, code, to) : [])]
}

/** `<Show>` whose child takes the value. */
function shown(
  p: Printer,
  { when, name, takes, then, otherwise }: Of<'shown'>,
  part: (value: Value) => string[],
): string[] {
  const code = p.value(when)
  const kept = p.fresh('when')
  const test = truth(p, { ...code, code: kept, whole: undefined })
  const none = part(otherwise)
  const yes = p.scoped(() => {
    const sure = missing(code.type) && code.type.is !== 'nothing' ? p.js('js_sure', kept) : kept
    p.hold(name, { ...code, code: sure, whole: undefined, type: present(code.type) })
    return [...statements(p, takes), ...part(then)]
  })
  return [`let ${kept} = ${code.code}`, ...either(test, yes, none)]
}

/** Statements that add a value to the page as `esc()` does: `null`, `undefined` and flags show nothing. */
function added(p: Printer, code: Code, to: string): string[] {
  const { type } = code
  switch (type.is) {
    case 'markup':
      return add(to, code.code)
    case 'text':
    case 'number':
      return add(to, escaped(p, asText(p, code), type))
    case 'flag':
    case 'nothing':
    case 'never':
      return unread(code.code)
    case 'maybe':
      return some(p, code, (value) => added(p, value, to))
    case 'list': {
      if (type.of.is === 'never') return unread(code.code)
      const item = p.fresh('item')
      const lines = added(p, { code: item, type: type.of }, to)
      return lines.length ? [`for ${item} in ${code.code} ${braces(lines)}`] : unread(code.code)
    }
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    default:
      return p.refuse(DUORYN.asText(typeText(type)))
  }
}

/** A value as HTML of its own, where a component takes or gives one. */
export function asMarkup(p: Printer, code: Code): string {
  const { type } = code
  if (type.is === 'markup') return code.code
  if (type.is === 'text' || type.is === 'number') return escaped(p, asText(p, code), type)
  const to = p.fresh('html')
  return p.block([`var ${to} = ""`, ...added(p, code, to)], to)
}

/** What a page or a layout adds to the page. Its request may set headers in the loader, which the answer has to know. */
export function part(p: Printer, { data, loader, head, shown, island, at }: Of<'part'>): Code {
  const lines: string[] = []
  if (loader) {
    const gives = p.around.types.signature(loader.at)?.gives
    if (!gives || gives.is === 'unclear')
      return p.refuse(DUORYN.type(gives?.what ?? 'a function with several forms'), loader.at)
    const name = p.fresh('data')
    const { takes, gives: given } = loader.value
    const code = p.scoped((): Code => {
      const before = statements(p, takes)
      const value = p.value(given, gives)
      return { ...originOf(value), code: p.block(before, p.fit(value, gives)), type: gives }
    })
    lines.push(`let ${name} = ${code.code}`)
    p.hold(data, { ...code, code: name })
  }
  const fields = ['title: None<Text>()', 'description: None<Text>()', 'meta: ""', 'links: ""']
  if (head) {
    const name = p.fresh('head')
    p.scoped(() => {
      lines.push(...statements(p, head.takes))
      const code = p.value(head.gives)
      if (code.type.is !== 'record') return p.refuse(DUORYN.asText(typeText(code.type)))
      lines.push(`let ${name} = ${code.code}`)
      for (const [i, key] of ['title', 'description', 'meta', 'links'].entries()) {
        const type = code.type.fields.get(key)
        if (type)
          fields[i] = `${key}: ${headField(p, { code: `${name}.${fieldName(key)}`, type }, i < 2)}`
      }
    })
  }
  const to = p.fresh('html')
  const [open, close] = island ? pageIsland(p, island, loader && p.held(data), at) : ['""', []]
  lines.push(
    `var ${to} = ${open}`,
    ...p.scoped(() => [...statements(p, shown.takes), ...child(p, shown.gives, 'inside', to)]),
    ...close.map((html) => `${to} += ${html}`),
  )
  const given = p.sent ?? 'nothingGiven()'
  return {
    code: p.block(lines, `Shown { ${fields.join(', ')}, html: ${to}, given: ${given} }`),
    type: PART,
    made: true,
    own: true,
  }
}

/** What stands around a page that is an island itself: it has what every page is given. */
function pageIsland(
  p: Printer,
  { name, file }: NonNullable<Of<'part'>['island']>,
  data: Code | undefined,
  at: number,
): [string, string[]] {
  const url = p.around.urlOf(file) ?? p.refuse(DUORYN.pagePart('A page that is an island'), at)
  const props = jsonOfFields(p, [
    ['params', { code: `paramsJson(${REQUEST})`, type: JSON_TEXT }],
    ['url', { code: `askedHref(${REQUEST})`, type: TEXT }],
    ...(data ? [['data', data] as const] : []),
  ])
  const open = literal(p, opening(url, name))
  return [
    `${open} + ${p.js('js_html', props)} + ${literal(p, '" data-s="load" data-u="1">')}`,
    ['"</fyrqo-island>"'],
  ]
}

const opening = (url: string, name: string): string =>
  `<fyrqo-island data-c="${escapeHtml(url)}" data-e="${escapeHtml(name)}" data-p="`

/** A field of what `head` gives. `text`: a text that may be missing, and not elements. */
function headField(p: Printer, code: Code, text: boolean): string {
  const { type } = code
  if (!text) return type.is === 'markup' ? code.code : p.refuse(DUORYN.headList())
  if (present(type).is !== 'text' || missing(type) === 'null' || missing(type) === 'either')
    return type.is === 'nothing' && type.empty === 'undefined'
      ? 'None<Text>()'
      : p.refuse(DUORYN.asText(typeText(type)))
  return missing(type) ? code.code : `Some(${code.code})`
}

/** Any of the values whose HTML has another form than a text. */
export function flow(p: Printer, value: Of<'rows' | 'shown'>): Code {
  const to = p.fresh('html')
  const lines = p.scoped(() => child(p, value, 'inside', to))
  return { code: p.block([`var ${to} = ""`, ...lines], to), type: MARKUP }
}

/**
 * Whether the properties have another order than their type. A component can't tell: no code sees the names of an object
 * that it was given.
 */
function isMixed({ parts }: Of<'record'>, type: Type | undefined): boolean {
  if (type?.is !== 'record') return false
  const names = parts.flatMap((part) =>
    'fields' in part ? part.fields.map(({ name }) => name) : [],
  )
  const order = [...type.fields.keys()].filter((name) => names.includes(name))
  return names.some((name, i) => name !== order[i])
}

/** The call of a component with its properties. */
export function component(p: Printer, { to, props, at }: Of<'component'>): Code {
  const { name, params, gives, throws } = p.around.called(to, at)
  const [type, more] = params
  if (more) p.refuse(DUORYN.unfinished(), at)
  const own = (): Code =>
    props.op === 'record'
      ? record(p, props, type, { unseen: isMixed(props, type), given: true })
      : p.value(props, type)
  const given = type ? p.fit(own(), type, true) : ''
  p.here = at
  if (p.tries && p.around.recurses(to)) p.refuse(DUORYN.triedRecursion())
  const code = `${name}(${given})`
  return { code: throws ? p.risky(code) : code, type: gives }
}

/** The children of an island between the marks that the browser, which has no code of them, finds them by. */
const marked = (children: Value, at: number): Value => ({
  op: 'markup',
  pieces: [
    { is: 'html', html: '<!--{-->' },
    { is: 'inside', value: children },
    { is: 'html', html: '<!--}-->' },
  ],
  at,
})

/** A component that the browser brings to life, in the element that has its code and its properties. */
export function island(p: Printer, value: Of<'island'>): Code {
  const { to, name, file, strategy, at } = value
  const url = p.around.urlOf(file) ?? p.refuse(DUORYN.pagePart(`The island \`<${name}>\``), at)
  const { params } = p.around.called(to, at)
  const type = params[0]?.is === 'record' ? params[0] : undefined
  return p.scoped(() => {
    const before: string[] = []
    const shown: [string, Code][] = []
    let children = false
    // The component and the JSON both have each value, which is made once.
    const fields = value.props.map((field): Field => {
      if (typeof field.name !== 'string') return p.refuse(DUORYN.computedField(), at)
      const isChildren = field.name === 'children'
      if (isChildren && !p.around.draws(field.value))
        p.refuse(DUORYN.pagePart('An island with children that may be nothing'), at)
      children ||= isChildren
      const code = p.value(
        isChildren ? marked(field.value, at) : field.value,
        type?.fields.get(field.name),
      )
      const kept = p.fresh('prop')
      before.push(`let ${kept} = ${code.code}`)
      const own = { ...code, code: kept, whole: undefined }
      p.hold(kept, own)
      if (!isChildren) shown.push([field.name, own])
      return { name: field.name, value: held(kept) }
    })
    const props: Of<'record'> = { op: 'record', parts: [{ fields }], at }
    const drawn = asMarkup(p, component(p, { op: 'component', to, props, at }))
    const [html, kids] = [p.fresh('drawn'), p.fresh('kids')]
    before.push(`let ${html} = ${drawn}`)
    if (children) before.push(`let ${kids} = islandChildren(${html})`)
    const last: Code = { code: `${kids}.json`, type: JSON_TEXT, made: true }
    const data = jsonOfFields(p, children ? [...shown, ['children', last]] : shown)
    const close = `"${strategy === 'visible' ? '' : ` data-s="${strategy}"`}`
    const parts = [literal(p, opening(url, name)), p.js('js_html', data)]
    if (children) parts.push(literal(p, close), `${kids}.tag`, '">"', html)
    else parts.push(literal(p, `${close}>`), html)
    return {
      code: p.block(before, `(${[...parts, '"</fyrqo-island>"'].join(' + ')})`),
      type: MARKUP,
      made: true,
      own: true,
    }
  })
}

/* ------------------------------------------------------------ attributes */

/** `class={['card', wide && 'wide']}`: each name is added where its condition holds, without a list of them. */
function classList(p: Printer, items: readonly Value[], to: string): string[] {
  const open = `${to} += ${literal(p, ' class="')}`
  const close = `${to} += "\\""`
  /** The name that `value` gives, or an empty text. */
  const name = (value: Value): string => {
    if (value.op === 'text') return literal(p, value.value)
    if (value.op === 'null' || value.op === 'undefined') return '""'
    // What does not count as true gives no name, so the left side never does.
    if (value.op === 'logical' && value.operator === '&&')
      return `(if ${p.test(value.left)} { ${name(value.right)} } else { "" })`
    if (value.op === 'choice')
      return `(if ${p.test(value.test)} { ${name(value.then)} } else { ${name(value.otherwise)} })`
    const kept = p.fresh('name')
    const code = p.value(value)
    const one = { ...code, code: kept, whole: undefined }
    if (code.type.is === 'list' || code.type.is === 'record')
      return p.refuse(DUORYN.asText(typeText(code.type)))
    return p.block(
      [`let ${kept} = ${code.code}`],
      `(if ${truth(p, one)} { ${asText(p, one)} } else { "" })`,
    )
  }
  /** Statements that add the name behind another one. */
  const more = (value: Value): string[] => {
    if (value.op === 'text')
      return value.value ? add(to, literal(p, ` ${escapeHtml(value.value)}`)) : []
    if (value.op === 'null' || value.op === 'undefined') return []
    if (value.op === 'logical' && value.operator === '&&')
      return either(p.test(value.left), more(value.right), [])
    if (value.op === 'choice')
      return either(p.test(value.test), more(value.then), more(value.otherwise))
    const kept = p.fresh('name')
    return [
      `let ${kept} = ${name(value)}`,
      `if ${kept} != "" { ${to} += " " + ${p.js('js_html', kept)} }`,
    ]
  }
  const [first, ...rest] = items
  if (first?.op === 'text' && first.value)
    return [open, ...add(to, literal(p, escapeHtml(first.value))), ...rest.flatMap(more), close]
  const part = p.fresh('part')
  const all = `[${items.map(name).join(', ')}].filter(${part} => ${part} != "").join(" ")`
  return items.length ? [open, `${to} += ${p.js('js_html', all)}`, close] : [open, close]
}

function attribute(p: Printer, written: string, code: Code, to: string): string[] {
  const { type } = code
  const name = literal(p, ` ${written}`).slice(0, -1)
  const quoted = (text: string): string[] => [`${to} += ${name}=\\"" + ${text} + "\\""`]
  switch (type.is) {
    case 'text':
    case 'number':
      return quoted(escaped(p, asText(p, code), type))
    case 'flag':
      return booleanText(written)
        ? quoted(asText(p, code))
        : [`if ${code.code} { ${to} += ${name}" }`]
    case 'nothing':
      return unread(code.code)
    case 'maybe':
      return some(p, code, (value) => attribute(p, written, value, to))
    case 'list':
    case 'record': {
      const parts = written === 'class' ? classes(p, code) : styles(p, written, code)
      return parts ?? p.refuse(DUORYN.asText(typeText(type)))
    }
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    default:
      return p.refuse(DUORYN.asText(typeText(type)))
  }

  /** Names or rules, each a text or empty, between quotes. */
  function joined(before: readonly string[], list: string, between: string): string[] {
    const part = p.fresh('part')
    return [
      ...before,
      ...quoted(
        p.js('js_html', `${list}.filter(${part} => ${part} != "").join(${literal(p, between)})`),
      ),
    ]
  }

  function classes(p: Printer, { code: from, type: of }: Code): string[] | undefined {
    if (of.is === 'list') {
      if (of.of.is === 'never') return quoted('""')
      const item = p.fresh('item')
      const one = { code: item, type: of.of }
      const text = `if ${truth(p, one)} { ${asText(p, one)} } else { "" }`
      return joined([], `${from}.map(${item} => ${text})`, ' ')
    }
    if (of.is !== 'record') return undefined
    const all = p.fresh('all')
    const names = [...of.fields].map(([key, type]) => {
      const test = truth(p, { code: `${all}.${fieldName(key)}`, type })
      return `if ${test} { ${literal(p, key)} } else { "" }`
    })
    return names.length
      ? joined([`let ${all} = ${from}`], `[${names.join(', ')}]`, ' ')
      : quoted('""')
  }

  function styles(p: Printer, attribute: string, { code: from, type: of }: Code) {
    if (attribute !== 'style' || of.is !== 'record') return undefined
    const all = p.fresh('all')
    const rules = [...of.fields].map(([key, type]) => {
      const rule = (value: Code): string => {
        if (value.type.is !== 'text' && value.type.is !== 'number')
          return p.refuse(DUORYN.asText(typeText(value.type)))
        return `(${literal(p, `${cssProperty(key)}:`)} + ${asText(p, value)})`
      }
      const value: Code = { code: `${all}.${fieldName(key)}`, type }
      if (type.is === 'nothing') return '""'
      return missing(type) ? p.match(value, rule, '""') : rule(value)
    })
    return rules.length
      ? joined([`let ${all} = ${from}`], `[${rules.join(', ')}]`, ';')
      : quoted('""')
  }
}
