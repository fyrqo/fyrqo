/**
 * The fast path of `#[derive(fyrqo::Data)]`: the same TypeScript text the derive's `ts()` returns,
 * read from the source without compiling it, so `fyrqo sync` stays instant. The shared fixture
 * (`crates/fyrqo/tests/fixtures/data.rs` and `data.json`) keeps the two equal.
 */

/** A `#[derive(Data)]` struct or enum, as TypeScript. */
export interface DataType {
  name: string
  ts: string
  /** Type names it refers to (to declare the ones the crate does not define). */
  refs: string[]
}

/** The condition of an item, a field or an attribute that the build leaves out, as `readRust` writes it. */
export const NOT_BUILT = 'cfg(false)'
export const isBuilt = (attrs: string): boolean => !attrs.includes(`#[${NOT_BUILT}]`)

interface Serde {
  rename: string | undefined
  renameAll: string | undefined
  renameAllFields: string | undefined
  tag: string | undefined
  content: string | undefined
  untagged: boolean
  transparent: boolean
  skip: boolean
  /** Serde fills it in when it is not there. */
  default: boolean
  /** Serde can leave it out of what it writes. */
  skipIf: boolean
  flatten: boolean
}

/** Splits on top-level commas (outside `<([{` and strings; the `>` of `->` closes nothing). */
export function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  let str = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string
    if (str) {
      if (c === '\\') {
        cur += c + (s[++i] ?? '')
        continue
      }
      if (c === '"') str = false
    } else if (c === '"') str = true
    else if ('<([{'.includes(c)) depth++
    else if ('>)]}'.includes(c) && s[i - 1] !== '-') depth--
    if (c === ',' && depth === 0 && !str) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** `#[...]` attributes at the start of `s`, and the rest. */
export function leadingAttrs(s: string): { attrs: string; rest: string } {
  let i = 0
  let attrs = ''
  for (;;) {
    while (i < s.length && /\s/.test(s[i] as string)) i++
    if (s[i] !== '#' || s[i + 1] !== '[') break
    const end = matching(s, i + 1)
    attrs += `${s.slice(i, end + 1)}\n`
    i = end + 1
  }
  return { attrs, rest: s.slice(i).trim() }
}

/** The index of the bracket closing the one at `open`. */
export function matching(s: string, open: number): number {
  let depth = 0
  let str = false
  for (let i = open; i < s.length; i++) {
    const c = s[i] as string
    if (str) {
      if (c === '\\') i++
      else if (c === '"') str = false
      continue
    }
    if (c === '"') str = true
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c) && --depth === 0) return i
  }
  return s.length - 1
}

const ITEM = /^(\w+)\s*(?:=\s*("(?:[^"\\]|\\[\s\S])*")|\(([\s\S]*)\))?$/

interface Item {
  /** Of `name = "text"`. */
  text: string | undefined
  /** Of `name(…)`. */
  inner: string | undefined
}

/** The items of an attribute's list by name: a word inside a text is no name. */
function items(list: string): Map<string, Item> {
  const found = new Map<string, Item>()
  for (const item of splitTop(list)) {
    const [, name, text, inner] = ITEM.exec(item) ?? []
    if (name) found.set(name, { text: text && String(JSON.parse(text)), inner })
  }
  return found
}

/** What the `#[serde(…)]` of `attrs` say. */
export function serdeItems(attrs: string): Map<string, Item> {
  const lists = Array.from(attrs.matchAll(/#\[\s*serde\s*\(/g), ({ 0: head, index }) => {
    const open = index + head.length - 1
    return attrs.slice(open + 1, matching(attrs, open))
  })
  return items(lists.join(','))
}

function serde(attrs: string): Serde {
  const own = serdeItems(attrs)
  const text = (name: string): string | undefined => {
    const item = own.get(name)
    return item?.text ?? items(item?.inner ?? '').get('serialize')?.text
  }
  return {
    rename: text('rename'),
    renameAll: text('rename_all'),
    renameAllFields: text('rename_all_fields'),
    tag: text('tag'),
    content: text('content'),
    untagged: own.has('untagged'),
    transparent: own.has('transparent'),
    skip: own.has('skip') || own.has('skip_serializing') || !isBuilt(attrs),
    default: own.has('default'),
    skipIf: own.has('skip_serializing_if'),
    flatten: own.has('flatten'),
  }
}

/** serde's `rename_all` for a variant name (PascalCase in Rust). */
export function renameVariant(name: string, rule: string): string {
  const snake = name.replace(/(?!^)([A-Z])/g, '_$1').toLowerCase()
  switch (rule) {
    case 'lowercase':
      return name.toLowerCase()
    case 'UPPERCASE':
      return name.toUpperCase()
    case 'camelCase':
      return name.slice(0, 1).toLowerCase() + name.slice(1)
    case 'snake_case':
      return snake
    case 'SCREAMING_SNAKE_CASE':
      return snake.toUpperCase()
    case 'kebab-case':
      return snake.replace(/_/g, '-')
    case 'SCREAMING-KEBAB-CASE':
      return snake.toUpperCase().replace(/_/g, '-')
    default:
      return name
  }
}

/** serde's `rename_all` for a field name (snake_case in Rust). */
export function renameField(name: string, rule: string): string {
  const pascal = name
    .split('_')
    .filter(Boolean)
    .map((w) => w.slice(0, 1).toUpperCase() + w.slice(1))
    .join('')
  switch (rule) {
    case 'UPPERCASE':
    case 'SCREAMING_SNAKE_CASE':
      return name.toUpperCase()
    case 'PascalCase':
      return pascal
    case 'camelCase':
      return pascal.slice(0, 1).toLowerCase() + pascal.slice(1)
    case 'kebab-case':
      return name.replace(/_/g, '-')
    case 'SCREAMING-KEBAB-CASE':
      return name.toUpperCase().replace(/_/g, '-')
    default:
      return name
  }
}

/** An object key: bare when it is an identifier (`fyrqo::types::key`). */
const key = (name: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)

const wrap = (ts: string): string => (ts.includes(' | ') || ts.includes(' & ') ? `(${ts})` : ts)

const NUMBER = /^(?:[iu](?:8|16|32|64|128|size)|f32|f64)$/

/**
 * A field type as `Data::ts_ref()` writes it (serde's JSON mapping). A type name it cannot resolve goes through
 * `named`: by default added to `refs` and written as it is.
 */
export function dataRef(
  rust: string,
  refs: Set<string>,
  named: (name: string) => string = (name) => {
    refs.add(name)
    return name
  },
): string {
  const t = rust
    .trim()
    .replace(/^&\s*(?:'\w+\s+)?(?:mut\s+)?/, '')
    .replace(/^(?:::)?(?:std|core|alloc)::(?:\w+::)*/, '')
  if (t === 'str' || t === 'String' || t === 'char') return 'string'
  if (NUMBER.test(t)) return 'number'
  if (t === 'bool') return 'boolean'
  if (t === '()') return 'null'
  if (/^(?:(?:::)?(?:fyrqo::)?serde_json::)?Value$/.test(t)) return 'unknown'
  const generic = /^([\w:]+)\s*<(.*)>$/s.exec(t)
  if (generic) {
    const name = (generic[1] as string).split('::').pop() as string
    const args = splitTop(generic[2] as string).filter((a) => !a.startsWith("'"))
    const arg = (i: number): string => dataRef(args[i] ?? '', refs, named)
    if (['Vec', 'VecDeque', 'HashSet', 'BTreeSet', 'IndexSet'].includes(name))
      return `${wrap(arg(0))}[]`
    if (name === 'Option') return `${arg(0)} | null`
    if (['Box', 'Arc', 'Rc', 'Cow'].includes(name)) return arg(0)
    if (['HashMap', 'BTreeMap', 'IndexMap'].includes(name)) return `Record<string, ${arg(1)}>`
  }
  const slice = /^\[(.+?)(?:;\s*[^\]]+)?\]$/s.exec(t)
  if (slice) return `${wrap(dataRef(slice[1] as string, refs, named))}[]`
  const tuple = /^\((.*)\)$/s.exec(t)
  if (tuple) {
    const items = splitTop(tuple[1] as string)
    return items.length === 1
      ? dataRef(items[0] as string, refs, named)
      : `[${items.map((x) => dataRef(x, refs, named)).join(', ')}]`
  }
  const last = t.split('::').pop() as string
  return /^[A-Za-z_]\w*$/.test(last) ? named(last) : 'unknown'
}

/** `pub(crate) r#type: Type`: the name and the type. */
const FIELD = /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:r#)?([\p{XIDS}_]\p{XIDC}*)\s*:\s*([\s\S]+)$/u

/** Whether each field between a struct's braces can be read. */
export const readable = (body: string): boolean =>
  splitTop(body).every((field) => FIELD.test(leadingAttrs(field).rest))

function namedFields(body: string, rule: string | undefined, allDefault: boolean) {
  const fields = []
  for (const field of splitTop(body)) {
    const { attrs, rest } = leadingAttrs(field)
    const s = serde(attrs)
    if (s.skip) continue
    const m = FIELD.exec(rest)
    if (!m) continue
    const rust = m[2] as string
    const raw = m[1] as string
    const name = s.rename ?? (rule ? renameField(raw, rule) : raw)
    const missing =
      /^(?:(?:::)?(?:std|core)::option::)?Option\s*</.test(rust) || s.default || allDefault
    fields.push({
      name,
      rust,
      optional: missing || s.skipIf,
      missing,
      skipIf: s.skipIf,
      flatten: s.flatten,
      public: /^pub\s/.test(rest),
    })
  }
  return fields
}

/** Named fields in their JSON form, shared by endpoint schemas and TypeScript declarations. */
export function dataFields(attrs: string, body: string) {
  const s = serde(attrs)
  return namedFields(body, s.renameAll, s.default)
}

/** `{ a: string; b?: number }` (with the tag first), `&` flattened fields. */
function object(
  body: string,
  rule: string | undefined,
  allDefault: boolean,
  refs: Set<string>,
  tag?: [string, string],
): string {
  const parts: string[] = []
  const flat: string[] = []
  if (tag) parts.push(`${key(tag[0])}: ${JSON.stringify(tag[1])}`)
  for (const { name, rust, optional, flatten } of namedFields(body, rule, allDefault)) {
    if (flatten) {
      flat.push(dataRef(rust, refs))
      continue
    }
    parts.push(`${key(name)}${optional ? '?' : ''}: ${dataRef(rust, refs)}`)
  }
  const all: string[] = []
  if (parts.length || !flat.length)
    all.push(parts.length ? `{ ${parts.join('; ')} }` : 'Record<string, never>')
  return [...all, ...flat].join(' & ')
}

/** `(A, B)` fields: `[A, B]`, or the inner type for one. */
function tuple(body: string, refs: Set<string>): string {
  const tys = splitTop(body).map((f) =>
    leadingAttrs(f).rest.replace(/^pub(?:\s*\([^)]*\))?\s+/, ''),
  )
  if (tys.length === 1) return dataRef(tys[0] as string, refs)
  return `[${tys.map((t) => dataRef(t, refs)).join(', ')}]`
}

type Shape = { kind: 'named' | 'tuple'; body: string } | { kind: 'unit' }

/** The fields after a struct or variant name. */
function shape(s: string): { shape: Shape; end: number } {
  let i = 0
  while (i < s.length && /\s/.test(s[i] as string)) i++
  if (s[i] === '{' || s[i] === '(') {
    const end = matching(s, i)
    return {
      shape: { kind: s[i] === '{' ? 'named' : 'tuple', body: s.slice(i + 1, end) },
      end: end + 1,
    }
  }
  return { shape: { kind: 'unit' }, end: i }
}

function enumTs(body: string, attrs: Serde, refs: Set<string>): string {
  const out: string[] = []
  for (const variant of splitTop(body)) {
    const { attrs: va, rest } = leadingAttrs(variant)
    const vs = serde(va)
    if (vs.skip) continue
    const m = /^([A-Za-z_]\w*)/.exec(rest)
    if (!m) continue
    const raw = m[1] as string
    const name = vs.rename ?? (attrs.renameAll ? renameVariant(raw, attrs.renameAll) : raw)
    const rule = vs.renameAll ?? attrs.renameAllFields
    const { shape: f } = shape(rest.slice(raw.length))
    const inner = (): string =>
      f.kind === 'named'
        ? object(f.body, rule, false, refs)
        : f.kind === 'tuple'
          ? tuple(f.body, refs)
          : 'null'
    const tag = attrs.untagged ? undefined : attrs.tag
    if (attrs.untagged) out.push(inner())
    else if (tag && attrs.content === undefined) {
      if (f.kind === 'named') out.push(object(f.body, rule, false, refs, [tag, name]))
      else if (f.kind === 'unit') out.push(`{ ${key(tag)}: ${JSON.stringify(name)} }`)
      else out.push(`{ ${key(tag)}: ${JSON.stringify(name)} } & ${inner()}`)
    } else if (tag && attrs.content !== undefined) {
      out.push(
        f.kind === 'unit'
          ? `{ ${key(tag)}: ${JSON.stringify(name)} }`
          : `{ ${key(tag)}: ${JSON.stringify(name)}; ${key(attrs.content)}: ${inner()} }`,
      )
    } else if (f.kind === 'unit') out.push(JSON.stringify(name))
    else out.push(`{ ${key(name)}: ${inner()} }`)
  }
  return out.length ? out.join(' | ') : 'never'
}

/**
 * The `#[…]` attributes (one level of nested brackets, string literals whole) that end a text. Each part starts with
 * its own character (`"`, `[`, anything else), so there is one way to match: `[^\]]*` beside `\[…\]` was exponential.
 */
const ATTRS =
  /((?:#\[(?:[^[\]"]|"(?:[^"\\]|\\[\s\S])*"|\[(?:[^[\]"]|"(?:[^"\\]|\\[\s\S])*")*\])*\]\s*)*)$/

/** The attributes right before the item at `index`. */
export const attributesBefore = (code: string, index: number): string =>
  ATTRS.exec(code.slice(Math.max(0, index - 4000), index))?.[1] ?? ''

/** Every non-generic `#[derive(..., Data)]` item in one (comment-free) source file. */
export function scanDataTypes(code: string): DataType[] {
  const out: DataType[] = []
  const item = /(?:pub(?:\s*\([^)]*\))?\s+)?(struct|enum)\s+([A-Za-z_]\w*)\s*(<)?/g
  for (let m = item.exec(code); m; m = item.exec(code)) {
    const attrs = attributesBefore(code, m.index)
    const derive = [...attrs.matchAll(/#\[\s*derive\s*\(([^)]*)\)/g)].map((d) => d[1]).join(',')
    if (!/(?:^|[\s,:])Data\s*(?:,|$)/.test(derive) || m[3] || !isBuilt(attrs)) continue
    const s = serde(attrs)
    const refs = new Set<string>()
    const { shape: f } = shape(code.slice(m.index + m[0].length))
    let ts: string
    if (m[1] === 'enum') ts = f.kind === 'named' ? enumTs(f.body, s, refs) : 'never'
    else if (f.kind === 'named' && s.transparent) {
      const field = splitTop(f.body)
        .map(leadingAttrs)
        .find((x) => !serde(x.attrs).skip)
      const fm = field && FIELD.exec(field.rest)
      ts = fm ? dataRef(fm[2] as string, refs) : 'unknown'
    } else if (f.kind === 'named') ts = object(f.body, s.renameAll, s.default, refs)
    else if (f.kind === 'tuple') ts = tuple(f.body, refs)
    else ts = 'null'
    out.push({ name: m[2] as string, ts, refs: [...refs] })
  }
  return out
}
