/** JSX sentence boundaries, slots and language-bearing literals in a parsed module. */
import { isRecord } from '#config/guards'
import { escapeMessage } from '#config/text'
import { type AnyNode, asNode, asNodes, isNode, jsxAttrName, jsxName } from './ast.ts'
import { cleanJsxText, decodeEntities } from './html.ts'
import type { MessageSource } from './i18n-source.ts'

type Node = AnyNode
export const LETTER = /\p{L}/u

/** Elements whose content is never extracted (and that stay as they are inside a sentence). */
export const SKIPPED = new Set([
  'code',
  'pre',
  'kbd',
  'samp',
  'var',
  'script',
  'style',
  'template',
  'math',
])

/** Elements that are part of a sentence: they become numbered tags in its message. */
const INLINE = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'br',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'img',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
  'wbr',
])

/** Elements whose content is text only (`<title>`): one string message. */
export const TEXT_ONLY = new Set(['title', 'textarea', 'option'])

/** Attributes extracted on every element and component. */
export const ATTRIBUTES = new Set([
  'title',
  'alt',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
])

/** Attributes that are links, localized to the current locale (`data-locale="off"` opts out). */
export const LINKS: Record<string, string> = {
  a: 'href',
  area: 'href',
  form: 'action',
  button: 'formaction',
  input: 'formaction',
}

/** What HTML calls a link's address: a custom element that declares one of these means the same. */
export const LINK_ATTRIBUTES: ReadonlySet<string> = new Set(Object.values(LINKS))

export const META_NAME = /^(description|og:.+|twitter:.+)$/
/** URLs, paths, emails: not language. */
export const NOT_TEXT = /^(\w+:|\/|\.\.?\/|#|www\.|[\w.+-]+@[\w-]+\.)/

export const unwrap = (n: Node): Node => {
  let e = n
  while (
    e.type === 'TSAsExpression' ||
    e.type === 'TSSatisfiesExpression' ||
    e.type === 'TSNonNullExpression' ||
    e.type === 'ParenthesizedExpression'
  )
    e = e.expression as Node
  return e
}

export const isComponent = (el: Node): boolean => {
  const name = (el.openingElement as Node).name as Node
  if (name.type === 'JSXMemberExpression') return true
  const n = jsxName(name)
  return /^[A-Z]/.test(n)
}

export function attrs(el: Node): Node[] {
  return ((el.openingElement as Node).attributes as Node[]).filter((a) => a.type === 'JSXAttribute')
}

export function attrLiteral(el: Node, name: string): string | undefined {
  const a = attrs(el).find((x) => jsxAttrName(x) === name)
  const v = a?.value as Node | null | undefined
  if (!v) return undefined
  if (v.type === 'Literal') return String(v.value)
  if (v.type === 'JSXExpressionContainer') {
    const e = unwrap(v.expression as Node)
    if (e.type === 'Literal' && typeof e.value === 'string') return e.value
  }
  return undefined
}

/** Whether a form field called `name` is in here, between the elements too. */
function hasField(node: Node, name: string): boolean {
  if (node.type === 'JSXElement' && attrLiteral(node, 'name') === name) return true
  return Object.entries(node).some(
    ([key, v]) =>
      key !== 'parent' && [v].flat().some((child) => isNode(child) && hasField(child, name)),
  )
}

/**
 * Where a form ends that needs the language as a field called `name`: one the browser sends with GET, whose fields
 * take the place of the query of its `action`. At its end an app's own field of that name comes first and counts,
 * also one that a component renders. A form that leads to another site has nothing to say there.
 */
export function endOfQueryForm(el: Node, name: string | undefined): number | undefined {
  const opening = el.openingElement as Node
  if (!name || jsxName(opening.name as Node) !== 'form') return undefined
  const method = attrs(el).find((a) => jsxAttrName(a) === 'method')
  const get = method
    ? /^get$/i.test(attrLiteral(el, 'method') ?? '')
    : attrs(el).length === (opening.attributes as Node[]).length
  const away = /^(?:[a-z][\w+.-]*:|[/\\]{2})/i.test(attrLiteral(el, 'action')?.trim() ?? '')
  if (!get || away || attrLiteral(el, 'data-locale') === 'off' || hasField(el, name))
    return undefined
  return (el.closingElement as Node | null)?.start
}

/** Collapses whitespace runs (not `&nbsp;`, which is kept as the character it stands for). */
export const collapse = (s: string): string => s.replace(/[ \t\n\r\f]+/g, ' ')

/** A part of a sentence: text, a slot (expression) or an element (tag). */
export type Piece =
  | { kind: 'text'; node: Node; text: string }
  | { kind: 'expr'; node: Node }
  | { kind: 'element'; node: Node }

/** Whether an element is part of the sentence around it (a tag) rather than a boundary. */
export function inline(el: Node, unit: boolean): boolean {
  if (isComponent(el)) return false
  const tag = jsxName((el.openingElement as Node).name as Node)
  if (SKIPPED.has(tag) || attrLiteral(el, 'translate') === 'no') return INLINE.has(tag) || unit
  if (!unit && !INLINE.has(tag)) return false
  // Everything inside must be part of the sentence too.
  for (const c of el.children as Node[])
    if (c.type === 'JSXElement' && !inline(c, unit)) return false
  for (const c of el.children as Node[]) if (c.type === 'JSXFragment') return false
  return true
}

/** Whether a piece holds text a reader sees (letters), tags' content included. */
export function letters(pieces: Piece[]): boolean {
  for (const p of pieces) {
    if (p.kind === 'text' && LETTER.test(decodeEntities(cleanJsxText(p.text)))) return true
    if (p.kind === 'expr') {
      const e = unwrap((p.node.expression as Node) ?? p.node)
      if (
        e.type === 'Literal' &&
        typeof e.value === 'string' &&
        LETTER.test(e.value) &&
        !NOT_TEXT.test(e.value)
      )
        return true
    }
    if (p.kind === 'element' && tagHasText(p.node)) return true
  }
  return false
}

function tagHasText(el: Node): boolean {
  const tag = jsxName((el.openingElement as Node).name as Node)
  if (SKIPPED.has(tag) || attrLiteral(el, 'translate') === 'no') return false
  return letters(sentencePieces(el.children as Node[]))
}

/** A tag with content (`<0>…</0>`): text or slots inside; else it is `<0/>`. */
export function tagHasContent(el: Node): boolean {
  const tag = jsxName((el.openingElement as Node).name as Node)
  if (SKIPPED.has(tag) || attrLiteral(el, 'translate') === 'no') return false
  return sentencePieces(el.children as Node[]).some(
    (p) => p.kind !== 'text' || /[^ \t\n\r]/.test(p.text),
  )
}

export function sentencePieces(children: Node[]): Piece[] {
  const out: Piece[] = []
  for (const c of children) {
    if (c.type === 'JSXText') out.push({ kind: 'text', node: c, text: c.raw as string })
    else if (c.type === 'JSXExpressionContainer') {
      if ((c.expression as Node).type !== 'JSXEmptyExpression') out.push({ kind: 'expr', node: c })
    } else if (c.type === 'JSXElement') out.push({ kind: 'element', node: c })
  }
  return out
}

/** Where a sentence starts and ends in the source, without the whitespace around it. */
export function trimmed(first: Node, last: Node): [number, number] {
  let start = first.start
  let end = last.end
  if (first.type === 'JSXText') start += (first.raw as string).search(/[^ \t\n\r]/)
  if (last.type === 'JSXText') {
    const raw = last.raw as string
    end = last.start + raw.replace(/[ \t\n\r]+$/, '').length
  }
  return [start, end]
}

/** A string, a template or a sum that is text from its first or second operand on: its texts and values in order. */
export function textParts(node: Node): (string | Node)[] | undefined {
  const e = unwrap(node)
  if (e.type === 'Literal') return typeof e.value === 'string' ? [e.value] : undefined
  if (e.type === 'TemplateLiteral') {
    const values = asNodes(e.expressions)
    return asNodes(e.quasis).flatMap((quasi, i) => {
      const cooked = isRecord(quasi.value) ? quasi.value.cooked : undefined
      const value = values[i]
      return [typeof cooked === 'string' ? cooked : '', ...(value ? [value] : [])]
    })
  }
  const parts = operands(e).map((o) =>
    o.type === 'Literal' && typeof o.value === 'string' ? o.value : o,
  )
  return parts.length > 1 && parts.slice(0, 2).some((o) => typeof o === 'string')
    ? parts
    : undefined
}

/** What a sum adds, from left to right. A parenthesised sum on the right is one: JS adds it before it is text. */
function operands(node: Node): Node[] {
  const [left, right] = [asNode(node.left), asNode(node.right)]
  return node.type === 'BinaryExpression' && node.operator === '+' && left && right
    ? [...operands(unwrap(left)), unwrap(right)]
    : [node]
}

/** Slots of one message: simple names keep their last name (`{seats}`), anything else is numbered. */
export class Slots {
  private names = new Map<string, string>()
  private n = 0
  get size(): number {
    return this.names.size
  }
  add(expr: Node, code: string): string {
    let e = unwrap(expr)
    while (e.type === 'ChainExpression') e = unwrap(e.expression as Node)
    let name: string | undefined
    if (e.type === 'Identifier') name = e.name as string
    else if (e.type === 'MemberExpression' && !e.computed)
      name = (e.property as Node).name as string
    if (name && (!this.names.has(name) || this.names.get(name) === code)) {
      this.names.set(name, code)
      return name
    }
    const key = String(this.n++)
    this.names.set(key, code)
    return key
  }
  /** `, { name: code, … }`, or nothing. */
  object(): string {
    if (this.names.size === 0) return ''
    return `, { ${[...this.names].map(([k, v]) => `${k}: ${v}`).join(', ')} }`
  }
}

/** The heuristic for script strings (`i18n.scripts`, RFC 0007 §2). */
export function heuristic(node: Node): boolean {
  if (node.type !== 'Literal' || typeof node.value !== 'string') return false
  const s = node.value
  if (!LETTER.test(s)) return false
  if (!(/\p{L}.*\s|\s.*\p{L}/u.test(s.trim()) || /^\p{Lu}/u.test(s))) return false
  if (NOT_TEXT.test(s)) return false
  // Identifiers, CSS, selectors, MIME types, date formats.
  if (/^[\w$-]+$/.test(s) && !/^\p{Lu}\p{Ll}+$/u.test(s)) return false
  if (/^[.#[][\w-]|[{};]|^[\w-]+\/[\w.+-]+$|^(YYYY|yyyy|MM|DD|dd|HH|hh|mm|ss)\b/.test(s))
    return false
  return true
}

/** `export const head = { title, description, meta }` (or a function returning one): its text. */
export function headExport(stmt: Node, l: MessageSource): boolean {
  if (stmt.type !== 'ExportNamedDeclaration') return false
  const decl = stmt.declaration as Node | null
  let body: Node | undefined
  if (decl?.type === 'FunctionDeclaration' && (decl.id as Node | null)?.name === 'head') body = decl
  if (decl?.type === 'VariableDeclaration')
    for (const v of decl.declarations as Node[])
      if ((v.id as Node).name === 'head' && v.init) body = v.init as Node
  if (!body) return false
  const objects: Node[] = []
  const find = (n: Node): void => {
    if (n.type === 'ObjectExpression') objects.push(n)
    for (const key in n) {
      if (key === 'parent') continue
      const v = n[key]
      if (Array.isArray(v)) for (const item of v) isNode(item) && find(item)
      else if (isNode(v)) find(v)
    }
  }
  find(body)
  const text = (v: Node | undefined): v is Node =>
    !!v &&
    v.type === 'Literal' &&
    typeof v.value === 'string' &&
    LETTER.test(v.value) &&
    !NOT_TEXT.test(v.value)
  for (const o of objects) {
    const props = new Map<string, Node>()
    for (const p of o.properties as Node[]) {
      const k = (p.key as Node | undefined)?.name ?? (p.key as Node | undefined)?.value
      if (typeof k === 'string' && p.value) props.set(k, unwrap(p.value as Node))
    }
    for (const key of ['title', 'description']) {
      const v = props.get(key)
      if (text(v))
        l.add(escapeMessage(v.value as string), v.start, l.leading(v.start), { head: true })
    }
    const name = props.get('name') ?? props.get('property')
    const content = props.get('content')
    if (name?.type === 'Literal' && META_NAME.test(String(name.value)) && text(content))
      l.add(escapeMessage(content.value as string), content.start, l.leading(content.start), {
        head: true,
      })
    // Nested objects (`meta: [{ … }]`) were found by `find` too.
  }
  return true
}
