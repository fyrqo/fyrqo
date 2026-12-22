/**
 * Translation from plain code (RFC 0007 §2–3): finds the user-facing text of a TSX module and
 * rewrites each message into a compiled lookup, before the module is compiled for dom, ssr or
 * Rust. One sentence is one message, however it is split in JSX: inline elements become numbered
 * tags (`<0>…</0>`), expressions become slots (`{seats}`, `{0}`). Code and other non-language
 * content is never extracted.
 *
 *   <p>Start free, upgrade to <strong>{seats} seats</strong>.</p>
 *   → <p>{__fq_m(4, "Start free, upgrade to <0>{seats} seats</0>.", { seats: seats }, [(__c) => <strong>{__c}</strong>])}</p>
 *
 * The same pass runs without ids to extract only (`fyrqo i18n extract`).
 */
import { parseSync } from 'oxc-parser'
import { escapeMessage, scriptJson } from '#config/text'
import { type AnyNode, asNode, asNodes, isNode, jsxAttrName, jsxName } from './ast.ts'
import { cleanJsxText, decodeEntities } from './html.ts'
import { deferredData } from './i18n-data.ts'
import {
  ATTRIBUTES,
  attrLiteral,
  attrs,
  collapse,
  headExport,
  heuristic,
  inline,
  isComponent,
  LETTER,
  LINKS,
  letters,
  META_NAME,
  NOT_TEXT,
  type Piece,
  SKIPPED,
  Slots,
  sentencePieces,
  TEXT_ONLY,
  tagHasContent,
  trimmed,
  unwrap,
} from './i18n-nodes.ts'
import {
  type Directives,
  type LocalizeOptions,
  type LocalizeResult,
  MessageSource,
  merge,
  messageKey,
} from './i18n-source.ts'

export {
  type ExtractedMessage,
  type LocalizeOptions,
  type LocalizeResult,
  messageKey,
} from './i18n-source.ts'

type Node = AnyNode
class Localizer extends MessageSource {
  private protectedScript = false
  readonly deferred = new Map<string, string>()
  private scalars = new Set<number>()
  private fields = new Map<number, Node>()
  /** Local names of `plural` and `select` from fyrqo/i18n. */
  private plurals = new Set<string>()
  private selects = new Set<string>()
  private deferredNames = new Set<string>()
  private readers = new Map<string, string>()
  private attributes: Set<string>
  used = new Set<'m' | 't' | 'l'>()
  constructor(
    src: string,
    readonly file: string,
    body: Node[],
    options: LocalizeOptions,
    comments: { value: string; start: number; end: number }[],
  ) {
    super(src, options, comments)
    this.attributes = new Set([...ATTRIBUTES, ...(options.attributes ?? [])])
    for (const stmt of body) {
      if (stmt.type !== 'ImportDeclaration') continue
      const from = (stmt.source as Node).value
      if (from !== 'fyrqo/i18n' && from !== '@fyrqo/i18n') continue
      for (const spec of stmt.specifiers as Node[]) {
        if (spec.type !== 'ImportSpecifier') continue
        const imported = (spec.imported as Node).name ?? (spec.imported as Node).value
        const local = (spec.local as Node).name as string
        if (imported === 'plural') this.plurals.add(local)
        if (imported === 'select') this.selects.add(local)
        if (imported === 'message') this.deferredNames.add(local)
        if (
          typeof imported === 'string' &&
          ['resolveMessage', 'locale', 't', 'm', 'l', 'plural', 'select'].includes(imported)
        )
          this.readers.set(local, imported)
      }
    }
  }

  private frozen(node: Node): never {
    throw new Error(
      `${this.file}:${this.line(node.start)}: translation would be fixed at module initialization. Use a marked const or object field, or move the lookup into a render function, e.g. const label = () => /* @i18n */ 'Open'.`,
    )
  }

  prepare(body: Node[]): void {
    const key = (node: Node): string | undefined => {
      if (node.type !== 'Literal' || typeof node.value !== 'string' || !LETTER.test(node.value))
        return undefined
      const d = this.leading(node.start)
      if (!d.force || d.ignore) return undefined
      return messageKey(escapeMessage(node.value), d.context)
    }
    deferredData(body, {
      key,
      ...(this.options.imported ? { imported: this.options.imported } : {}),
      scalar: (node, name) => {
        this.scalars.add(node.start)
        const k = key(node)
        if (name && k) this.deferred.set(name, k)
      },
      field: (node, prop) => this.fields.set(node.start, prop),
      fail: (n) => this.frozen(n),
      read: (node, k, shorthand) => {
        const id = this.options.id?.(k)
        if (id === undefined) return
        const name = this.src.slice(node.start, node.end)
        const text = k.slice(k.indexOf('\u0004') + 1)
        const arg = this.options.native || /\\/.test(text) ? JSON.stringify(text) : name
        this.used.add('t')
        this.edit(node.start, node.end, `${shorthand ? `${name}: ` : ''}__fq_t(${id}, ${arg})`)
      },
    })
  }

  // ------------------------------------------------------------ the walk

  /** Walks any code: JSX roots, `plural`/`select` calls, forced and heuristic strings. */
  walk(node: Node, inFunction: boolean): void {
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
      this.root(node)
      return
    }
    if (
      node.type.startsWith('TS') &&
      node.type !== 'TSAsExpression' &&
      node.type !== 'TSSatisfiesExpression' &&
      node.type !== 'TSNonNullExpression'
    )
      return
    if (
      node.type === 'ImportDeclaration' ||
      (node.type.startsWith('Export') && node.type === 'ExportAllDeclaration')
    )
      return
    if (node.type === 'CallExpression' && this.call(node, inFunction)) return
    if (node.type === 'Literal' || node.type === 'TemplateLiteral') {
      this.script(node, inFunction)
      return
    }
    const fn =
      inFunction ||
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    for (const key in node) {
      if (key === 'parent') continue
      const v = node[key]
      if (Array.isArray(v)) {
        for (const item of v) if (isNode(item)) this.child(node, key, item, fn)
      } else if (isNode(v)) this.child(node, key, v, fn)
    }
  }

  private child(parent: Node, key: string, node: Node, fn: boolean): void {
    // Keys, types and what is compared are not text.
    if (
      (parent.type === 'Property' || parent.type === 'PropertyDefinition') &&
      key === 'key' &&
      !parent.computed
    )
      return
    if (parent.type === 'MemberExpression' && key === 'property') return
    if (parent.type === 'BinaryExpression' && /^[!=]==?$/.test(parent.operator as string)) return
    if (parent.type === 'SwitchCase' && key === 'test') return
    if (parent.type === 'ImportExpression' || parent.type === 'ImportDeclaration') return
    // Call arguments are often protocol strings or payloads. Only explicit marks opt them in.
    const previous = this.protectedScript
    if (key === 'arguments' || key === 'callee') this.protectedScript = true
    if (key === 'body' && /Function/.test(parent.type)) this.protectedScript = false
    const binding =
      parent.type === 'VariableDeclarator'
        ? asNode(parent.id)
        : parent.type === 'Property'
          ? asNode(parent.key)
          : undefined
    const name = binding?.name ?? binding?.value
    if (
      typeof name === 'string' &&
      /^(?:id|key|value|url|path|method|name|class|className|style|color|lang|dir|role|type|src|href|pattern|token|password|secret|authorization|rpc)$/i.test(
        name,
      )
    )
      this.protectedScript = true
    this.walk(node, fn)
    this.protectedScript = previous
  }

  /** `plural(n, { one, other })`, `select(v, { … })`; calls whose arguments are not text. */
  private call(node: Node, inFunction: boolean): boolean {
    const callee = unwrap(node.callee as Node)
    const args = node.arguments as Node[]
    if (callee.type === 'Identifier' && typeof callee.name === 'string') {
      if (this.deferredNames.has(callee.name)) {
        const d = this.leading(node.start)
        if (d.ignore) return true
        const [value, context] = args
        if (
          value?.type !== 'Literal' ||
          typeof value.value !== 'string' ||
          (context && typeof context.value !== 'string') ||
          args.length > 2
        )
          throw new Error(
            `${this.file}:${this.line(node.start)}: message() needs literal text and optional literal context.`,
          )
        if (typeof context?.value === 'string') d.context = context.value
        const source = escapeMessage(value.value)
        const id = this.add(source, node.start, d)
        if (id !== undefined)
          this.edit(
            node.start,
            node.end,
            `(${JSON.stringify({ key: messageKey(source, d.context), source, id })})`,
          )
        return true
      }
      if (
        !inFunction &&
        this.readers.has(callee.name) &&
        !(this.readers.get(callee.name) === 'resolveMessage' && args.length === 2)
      )
        this.frozen(node)
    }
    if (callee.type === 'Identifier' && this.plurals.has(callee.name as string)) {
      const forms = args[1] ? unwrap(args[1]) : undefined
      const d = this.leading(node.start)
      if (forms?.type === 'ObjectExpression' && !d.ignore) {
        const values: Record<string, string> = {}
        for (const p of forms.properties as Node[]) {
          const k = p.key as Node | undefined
          const v = p.value ? unwrap(p.value as Node) : undefined
          const name = k?.name ?? k?.value
          if (typeof name === 'string' && v?.type === 'Literal' && typeof v.value === 'string')
            values[name] = v.value
        }
        const other = values.other
        if (other !== undefined) {
          const one = values.one ?? other
          // `#` is the count in plural forms, as written.
          const id = this.add(escapeMessage(one), node.start, d, {
            plural: escapeMessage(other),
          })
          if (id !== undefined && args.length === 2) {
            const lang = this.options.lang ? `, ${JSON.stringify(this.options.lang)}` : ''
            this.edit((args[1] as Node).end, (args[1] as Node).end, `, ${id}${lang}`)
          }
        }
      }
      if (args[0]) this.walk(args[0], inFunction)
      return true
    }
    if (callee.type === 'Identifier' && this.selects.has(callee.name as string)) {
      const forms = args[1] ? unwrap(args[1]) : undefined
      if (forms?.type === 'ObjectExpression')
        for (const p of forms.properties as Node[])
          if (p.value) this.value(p.value as Node, this.leading(node.start))
      if (args[0]) this.walk(args[0], inFunction)
      return true
    }
    // Arguments of these are code, not text.
    const name =
      callee.type === 'Identifier'
        ? (callee.name as string)
        : callee.type === 'MemberExpression'
          ? `${(unwrap(callee.object as Node) as Node).name ?? ''}.${(callee.property as Node).name ?? ''}`
          : ''
    if (
      /^(console\.\w+|fetch|JSON\.\w+|require|\w*\.?querySelector(All)?|\w*\.?addEventListener|\w*\.?removeEventListener|\w*\.?getElementById|\w*\.?setAttribute|\w*\.?getAttribute)$/.test(
        name,
      ) ||
      /\.(querySelector|querySelectorAll|addEventListener|removeEventListener|closest|matches|getAttribute|setAttribute|toggleAttribute|getItem|setItem)$/.test(
        `.${(callee.property as Node | undefined)?.name ?? ''}`,
      )
    ) {
      for (const a of args)
        if (a.type !== 'Literal' && a.type !== 'TemplateLiteral') this.walk(a, inFunction)
      return true
    }
    return false
  }

  /** A string in script code: extracted when forced (`/* @i18n *\/`) or by the heuristic (`i18n.scripts`). */
  private script(node: Node, inFunction: boolean): void {
    const d = this.leading(node.start)
    if (d.ignore) return
    if (
      !d.force &&
      !(this.options.scripts && inFunction && !this.protectedScript && heuristic(node))
    )
      return
    if (this.scalars.has(node.start) && typeof node.value === 'string') {
      this.add(escapeMessage(node.value), node.start, d)
      return
    }
    const field = this.fields.get(node.start)
    if (!field && !inFunction) this.frozen(node)
    this.literal(node, d)
    if (field && !this.options.native && this.options.id) {
      const key = asNode(field.key)
      if (!key) this.frozen(node)
      const expr = this.code(node.start, node.end)
      this.edit(
        field.start,
        field.end,
        `get ${this.src.slice(key.start, key.end)}(){return ${expr}}`,
      )
    }
  }

  // ------------------------------------------------------------ JSX

  private root(node: Node): void {
    if (node.type === 'JSXFragment') this.container(node.children as Node[], { notes: [] })
    else this.element(node)
  }

  private element(el: Node, d: Directives = { notes: [] }): void {
    const tag = jsxName((el.openingElement as Node).name as Node)
    const component = isComponent(el)
    if (!component && (SKIPPED.has(tag) || attrLiteral(el, 'translate') === 'no')) {
      // No text in here, but its links still go to the current locale.
      this.links(el)
      return
    }
    if (!component && tag === 'svg') {
      this.svg(el)
      return
    }
    this.attributes_(el, tag, component)
    const children = el.children as Node[]
    if (!component && TEXT_ONLY.has(tag)) this.textOnly(children, d)
    else this.container(children, d)
  }

  /** Links of an element whose text is not extracted, and of everything inside it. */
  private links(el: Node): void {
    const tag = jsxName((el.openingElement as Node).name as Node)
    const link = isComponent(el) ? undefined : LINKS[tag]
    if (link && attrLiteral(el, 'data-locale') !== 'off')
      for (const a of attrs(el))
        if (jsxAttrName(a) === link && a.value) this.link(el, a.value as Node)
    for (const c of el.children as Node[]) if (c.type === 'JSXElement') this.links(c)
  }

  /** `<svg>`: only `<title>` and `<desc>` are text. */
  private svg(el: Node): void {
    for (const c of el.children as Node[]) {
      if (c.type !== 'JSXElement') continue
      const tag = jsxName((c.openingElement as Node).name as Node)
      if (tag === 'title' || tag === 'desc') this.textOnly(c.children as Node[])
      else this.svg(c)
    }
  }

  private attributes_(el: Node, tag: string, component: boolean): void {
    const link = component ? undefined : LINKS[tag]
    const off = attrLiteral(el, 'data-locale') === 'off'
    for (const a of (el.openingElement as Node).attributes as Node[]) {
      if (a.type === 'JSXSpreadAttribute') {
        this.walk(a.argument as Node, true)
        continue
      }
      const name = jsxAttrName(a)
      const value = a.value as Node | null
      if (!value) continue
      const d = this.leading(a.start)
      if (d.ignore) continue
      if (name === link && !off) {
        this.link(el, value)
        continue
      }
      const translatable =
        this.attributes.has(name) ||
        this.options.componentAttributes?.get(tag)?.has(name) ||
        (name === 'label' &&
          (component || tag === 'option' || tag === 'track' || tag === 'optgroup')) ||
        (name === 'value' &&
          tag === 'input' &&
          /^(button|submit|reset)$/.test(attrLiteral(el, 'type') ?? '')) ||
        (name === 'content' &&
          tag === 'meta' &&
          META_NAME.test(attrLiteral(el, 'name') ?? attrLiteral(el, 'property') ?? ''))
      if (value.type === 'Literal') {
        if (!translatable || typeof value.value !== 'string') continue
        const text = decodeEntities(value.value)
        if (!LETTER.test(text) || (name === 'content' && NOT_TEXT.test(text))) continue
        const id = this.add(escapeMessage(text), value.start, d)
        if (id !== undefined) {
          this.used.add('t')
          this.edit(
            value.start,
            value.end,
            `{__fq_t(${id}, ${JSON.stringify(escapeMessage(text))})}`,
          )
        }
      } else if (value.type === 'JSXExpressionContainer') {
        const e = value.expression as Node
        if (e.type === 'JSXEmptyExpression') continue
        if (translatable) this.value(e, d)
        else this.walk(e, true)
      } else this.walk(value, true)
    }
  }

  /** `href`, `action`: localized (to `hreflang`'s locale when it has one). */
  private link(el: Node, value: Node): void {
    const lang = attrs(el).find((a) => jsxAttrName(a) === 'hreflang')?.value as
      | Node
      | null
      | undefined
    const target = !lang
      ? ''
      : lang.type === 'Literal'
        ? `, ${JSON.stringify(lang.value)}`
        : lang.type === 'JSXExpressionContainer'
          ? `, ${this.code((lang.expression as Node).start, (lang.expression as Node).end)}`
          : ''
    if (!this.options.id) {
      if (value.type === 'JSXExpressionContainer') this.walk(value.expression as Node, true)
      return
    }
    if (value.type === 'Literal') {
      const href = String(value.value)
      if (!href.startsWith('/') || href.startsWith('//')) return
      this.used.add('l')
      this.edit(value.start, value.end, `{__fq_l(${JSON.stringify(href)}${target})}`)
    } else if (value.type === 'JSXExpressionContainer') {
      const e = value.expression as Node
      if (e.type === 'JSXEmptyExpression') return
      this.walk(e, true)
      this.used.add('l')
      this.edit(e.start, e.end, `__fq_l(${this.code(e.start, e.end)}${target})`)
    }
  }

  /** Literals whose value is rendered (a child or a translated attribute) become `t()` lookups. */
  private value(node: Node, d: Directives): void {
    const e = unwrap(node)
    if (e.type === 'Literal' || e.type === 'TemplateLiteral') {
      this.literal(e, d)
      return
    }
    if (e.type === 'BinaryExpression' && e.operator === '+' && this.concat(e, d)) return
    if (e.type === 'ConditionalExpression') {
      this.walk(e.test as Node, true)
      this.value(e.consequent as Node, d)
      this.value(e.alternate as Node, d)
      return
    }
    if (e.type === 'LogicalExpression') {
      if (e.operator === '&&') this.walk(e.left as Node, true)
      else this.value(e.left as Node, d)
      this.value(e.right as Node, d)
      return
    }
    this.walk(e, true)
  }

  /** A string or template literal (`Hello ${name}`) as one `t()` message with slots. */
  private literal(node: Node, d: Directives): void {
    if (d.ignore) return
    if (node.type === 'Literal') {
      if (typeof node.value !== 'string' || !LETTER.test(node.value)) return
      if (!d.force && NOT_TEXT.test(node.value)) return
      const msg = escapeMessage(node.value)
      const id = this.add(msg, node.start, d)
      if (id !== undefined) {
        this.used.add('t')
        this.edit(node.start, node.end, `__fq_t(${id}, ${JSON.stringify(msg)})`)
      }
      return
    }
    const quasis = node.quasis as Node[]
    const exprs = node.expressions as Node[]
    let msg = ''
    let has = false
    const slots = new Slots()
    for (const [i, q] of quasis.entries()) {
      const cooked = ((q.value as Node).cooked as string | null) ?? ''
      if (LETTER.test(cooked)) has = true
      msg += escapeMessage(cooked)
      const x = exprs[i]
      if (x) msg += `{${slots.add(x, this.code(x.start, x.end))}}`
    }
    if (!has) {
      for (const x of exprs) this.walk(x, true)
      return
    }
    const id = this.add(msg, node.start, d)
    if (id !== undefined) {
      this.used.add('t')
      this.edit(node.start, node.end, `__fq_t(${id}, ${JSON.stringify(msg)}${slots.object()})`)
    }
  }

  /** `'Hello ' + name + '!'`: one message with slots, when a literal with letters is in it. */
  private concat(node: Node, d: Directives): boolean {
    const operands: Node[] = []
    const flat = (n: Node): void => {
      const e = unwrap(n)
      if (e.type === 'BinaryExpression' && e.operator === '+') {
        flat(e.left as Node)
        // The right operand can be a parenthesised sum. JS adds it before coercing to text.
        operands.push(unwrap(e.right as Node))
      } else operands.push(e)
    }
    flat(node)
    if (
      !operands.some(
        (o) => o.type === 'Literal' && typeof o.value === 'string' && LETTER.test(o.value),
      )
    )
      return false
    if (
      !(operands[0]?.type === 'Literal' && typeof operands[0].value === 'string') &&
      !(operands[1]?.type === 'Literal' && typeof operands[1].value === 'string')
    )
      return false
    let msg = ''
    const slots = new Slots()
    for (const o of operands) {
      if (o.type === 'Literal' && typeof o.value === 'string') msg += escapeMessage(o.value)
      else msg += `{${slots.add(o, this.code(o.start, o.end))}}`
    }
    const id = this.add(msg, node.start, d)
    if (id !== undefined) {
      this.used.add('t')
      this.edit(node.start, node.end, `__fq_t(${id}, ${JSON.stringify(msg)}${slots.object()})`)
    }
    return true
  }

  /** `<title>`, `<option>`: the text as one string message; expressions are slots. */
  private textOnly(children: Node[], outer: Directives = { notes: [] }): void {
    const pieces = children.filter((c) => !(c.type === 'JSXText' && !cleanJsxText(c.raw as string)))
    if (pieces.length === 0) return
    let msg = ''
    let letters = false
    const slots = new Slots()
    for (const c of pieces) {
      if (c.type === 'JSXText') {
        const text = decodeEntities(cleanJsxText(c.raw as string))
        if (LETTER.test(text)) letters = true
        msg += escapeMessage(text)
      } else if (c.type === 'JSXExpressionContainer') {
        const e = c.expression as Node
        if (e.type === 'JSXEmptyExpression') continue
        const lit = unwrap(e)
        if (lit.type === 'Literal' && typeof lit.value === 'string') {
          if (LETTER.test(lit.value)) letters = true
          msg += escapeMessage(lit.value)
        } else {
          this.walk(e, true)
          msg += `{${slots.add(e, this.code(e.start, e.end))}}`
        }
      } else return
    }
    msg = collapse(msg).trim()
    if (!letters || !msg) return
    const first = pieces[0] as Node
    const last = pieces[pieces.length - 1] as Node
    const inner = this.directives(first.start, last.end)
    if (inner.ignore) return
    const d = merge(outer, inner)
    const id = this.add(msg, first.start, d)
    if (id === undefined) return
    this.used.add('t')
    const [start, end] = trimmed(first, last)
    this.edit(start, end, `{__fq_t(${id}, ${JSON.stringify(msg)}${slots.object()})}`)
  }

  /** The children of an element: split into sentences at blocks and components. */
  private container(children: Node[], outer: Directives): void {
    let pending: Directives = { notes: [] }
    let unit = !!outer.unit
    for (const c of children)
      if (
        c.type === 'JSXExpressionContainer' &&
        (c.expression as Node).type === 'JSXEmptyExpression'
      )
        if (this.directives(c.start, c.end).unit) unit = true
    let sentence: Piece[] = []
    // The element's own directives (a comment before it) go to its first sentence.
    let sentenceDirectives: Directives = {
      notes: outer.notes,
      ...(outer.context ? { context: outer.context } : {}),
    }
    const flush = (): void => {
      if (sentence.length > 0) this.sentence(sentence, sentenceDirectives)
      sentence = []
      sentenceDirectives = { notes: [] }
    }
    for (const c of children) {
      if (
        c.type === 'JSXExpressionContainer' &&
        (c.expression as Node).type === 'JSXEmptyExpression'
      ) {
        const d = this.directives(c.start, c.end)
        if (d.ignore || d.context || d.notes.length) pending = d
        continue
      }
      const d = pending
      pending = { notes: [] }
      if (d.ignore) {
        flush()
        continue
      }
      const block = c.type === 'JSXFragment' || (c.type === 'JSXElement' && !inline(c, unit))
      if ((d.context || d.notes.length) && !block) sentenceDirectives = merge(sentenceDirectives, d)
      if (c.type === 'JSXText') {
        sentence.push({ kind: 'text', node: c, text: c.raw as string })
      } else if (c.type === 'JSXExpressionContainer') {
        sentence.push({ kind: 'expr', node: c })
      } else if (c.type === 'JSXElement') {
        if (!block) sentence.push({ kind: 'element', node: c })
        else {
          flush()
          this.element(c, d)
        }
      } else if (c.type === 'JSXFragment') {
        flush()
        this.container(c.children as Node[], { notes: [] })
      }
    }
    flush()
  }

  /** One sentence: a message with slots and tags, compiled to `m()`. */
  private sentence(all: Piece[], d: Directives): void {
    // Whitespace-only text at the edges stays where it is.
    const pieces = [...all]
    const blank = (p: Piece | undefined): boolean =>
      p?.kind === 'text' && !/[^ \t\n\r]/.test(p.text)
    while (blank(pieces[0])) pieces.shift()
    while (blank(pieces[pieces.length - 1])) pieces.pop()
    if (pieces.length === 0) return
    if (!letters(pieces)) {
      for (const p of pieces) this.plain(p)
      return
    }
    // One element alone is its own content's message (`<a>Home</a>` → "Home").
    const only = pieces[0] as Piece
    if (pieces.length === 1 && only.kind === 'element') {
      this.element(only.node, d)
      return
    }
    // Elements side by side with no text of their own between them (`<a>Home</a><a>About</a>`
    // in a nav) are separate items, not one sentence.
    const between = pieces.some(
      (p) =>
        (p.kind === 'text' && LETTER.test(decodeEntities(cleanJsxText(p.text)))) ||
        (p.kind === 'expr' && letters([p])),
    )
    if (!between && pieces.filter((p) => p.kind === 'element').length > 1) {
      for (const p of pieces) this.plain(p)
      return
    }
    const slots = new Slots()
    const tags: string[] = []
    // Inner edits first: attributes of tags, nested JSX in slots.
    const build = (list: Piece[]): string => {
      let msg = ''
      for (const p of list) {
        if (p.kind === 'text') {
          msg += escapeMessage(decodeEntities(cleanJsxText(p.text)))
          continue
        }
        if (p.kind === 'expr') {
          const e = p.node.expression as Node
          const lit = unwrap(e)
          if (lit.type === 'Literal' && typeof lit.value === 'string') {
            msg += escapeMessage(lit.value)
            continue
          }
          this.value(e, { notes: [] })
          msg += `{${slots.add(e, this.code(e.start, e.end))}}`
          continue
        }
        const el = p.node
        const tag = jsxName((el.openingElement as Node).name as Node)
        const i = tags.length
        tags.push('')
        if (tagHasContent(el)) {
          this.attributes_(el, tag, false)
          const opening = el.openingElement as Node
          const inner = build(sentencePieces(el.children as Node[]))
          const open = this.code(opening.start, opening.end)
          tags[i] = `(__c) => ${open}{__c}</${tag}>`
          msg += `<${i}>${inner}</${i}>`
        } else {
          if (!SKIPPED.has(tag) && attrLiteral(el, 'translate') !== 'no') {
            this.attributes_(el, tag, false)
            for (const c of el.children as Node[])
              if (
                c.type === 'JSXExpressionContainer' &&
                (c.expression as Node).type !== 'JSXEmptyExpression'
              )
                this.walk(c.expression as Node, true)
          } else this.links(el)
          tags[i] = `() => ${this.code(el.start, el.end)}`
          msg += `<${i}/>`
        }
      }
      return msg
    }
    const msg = collapse(build(pieces)).trim()
    const first = pieces[0] as Piece
    const last = pieces[pieces.length - 1] as Piece
    const id = this.add(msg, first.node.start, d)
    if (id === undefined) return
    const [start, end] = trimmed(first.node, last.node)
    // The pieces' own edits were taken into the slots and tags; drop anything left inside.
    this.code(start, end)
    this.used.add('m')
    const args = [String(id), JSON.stringify(msg)]
    if (slots.size > 0 || tags.length > 0)
      args.push(slots.size > 0 ? slots.object().slice(2) : 'undefined')
    if (tags.length > 0) args.push(`[${tags.join(', ')}]`)
    this.edit(start, end, `{__fq_m(${args.join(', ')})}`)
  }

  /** A piece of a sentence with no text: only what is nested in it. */
  private plain(p: Piece): void {
    if (p.kind === 'expr') this.value(p.node.expression as Node, { notes: [] })
    else if (p.kind === 'element') this.element(p.node)
  }
}

/** Finds the messages of a module and, with `options.id`, compiles them to lookups. */
export function localize(
  source: string,
  filename: string,
  options: LocalizeOptions = {},
): LocalizeResult {
  const parsed = parseSync(filename, source, {
    lang: filename.endsWith('.jsx') ? 'jsx' : /\.[cm]?[jt]s$/.test(filename) ? 'ts' : 'tsx',
  })
  const body = asNodes(parsed.program.body)
  const comments = (parsed.comments ?? []) as { value: string; start: number; end: number }[]
  if (comments.some((c) => c.value.trim() === '@i18n-ignore-file'))
    return { code: source, messages: [] }
  const l = new Localizer(source, filename, body, options, comments)
  const error = parsed.errors[0]
  if (error)
    throw new Error(
      `${filename}:${l.line(error.labels[0]?.start ?? 0)}: cannot extract translations: ${error.message}`,
    )
  if (options.imported || comments.some((c) => c.value.includes('@i18n'))) l.prepare(body)
  const data = l.deferred.size ? { deferred: l.deferred } : {}
  for (const stmt of body) {
    if (l.leading(stmt.start).ignore) continue
    if (headExport(stmt, l)) continue
    l.walk(stmt, false)
  }
  if (!options.id || !l.changed) return { code: source, messages: l.messages, ...data }
  const names = [...l.used].sort().map((n) => `${n} as __fq_${n}`)
  const runtime = scriptJson(options.runtime ?? '@fyrqo/i18n')
  const code = names.length
    ? `${l.result()}\nimport { ${names.join(', ')} } from ${runtime};\n`
    : l.result()
  return { code, messages: l.messages, ...data }
}
