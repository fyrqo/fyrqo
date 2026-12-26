/**
 * Rust source as the build reads it, without compiling it: what is code, what a text, a character or a comment only
 * shows, and what Fyrqo's attributes (`#[fyrqo::export]`, `#[fyrqo::api(…)]`, …) stand on.
 */

import { leadingAttrs, matching, NOT_BUILT, splitTop } from './data-types.ts'
import type { System } from './languages/systems.ts'

/** Fyrqo's attributes, as `crates/fyrqo-macros` has them, each with what it stands on. */
export const RUST_MARKS = {
  export: 'a function',
  api: 'a public, non-generic function',
  before: 'a `pub async fn`',
  after: 'a `pub async fn`',
  plugin: 'a `pub fn`',
  scheduled: 'a `pub async fn`',
  queue: 'a `pub async fn`',
  codec: 'a `pub struct`',
} as const
export type RustMark = keyof typeof RUST_MARKS

/** One of those attributes, or `#[durable_object]` of the `worker` crate. */
export interface Marked {
  mark: RustMark | 'durable_object'
  /** What it has in its parentheses. A text is a JSON string, however Rust writes it. */
  args: string
  line: number
  /** The modules around it in its file, `mod a { mod b { … } }`: `a::b`. */
  module: string
  /** Where the item it stands on begins in `code`, after its other attributes. */
  item: number
  /** The macro that writes the item, when it stands in the body of one. */
  macro?: string
}

export interface RustSource {
  /** The source, place for place: comments and characters are spaces, a text is two quotes with spaces between. */
  code: string
  /** The code, with what the texts in its attributes say (`#[serde(rename = "…")]`), each as a JSON string. */
  attributed: string
  marked: Marked[]
  /** The modules it names that no build of the app has: `#[cfg(test)] mod tests;`. */
  absent: string[]
}

export interface RustFunction {
  name: string
  visibility: string
  async: boolean
  generic: boolean
  params: { name: string; rust: string }[]
  /** The type it gives, `()` when it names none. */
  ret: string
  /** Where its body begins, after the brace. */
  body: number
}

/** Where the block comment at `start` ends: one may hold others. */
function commentEnd(source: string, start: number): number {
  const mark = /\/\*|\*\//g
  mark.lastIndex = start
  let depth = 0
  for (let m = mark.exec(source); m; m = mark.exec(source)) {
    depth += m[0] === '/*' ? 1 : -1
    if (depth === 0) return mark.lastIndex
  }
  return source.length
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '0': '\0' }

/** What a text between quotes says: its escapes read, and a line that ends in `\` joined with the next. */
const unescaped = (text: string): string =>
  text.replace(
    /\\(?:u\{([^}]*)\}|x(\w\w)|(\r?\n\s*)|([\s\S]))/g,
    (_, unicode?: string, byte?: string, joined?: string, char = '') => {
      const code = unicode?.replaceAll('_', '') ?? byte
      if (code === undefined) return joined === undefined ? (ESCAPES[char] ?? char) : ''
      const point = Number.parseInt(code, 16)
      return point <= 0x10ffff ? String.fromCodePoint(point) : ''
    },
  )

/** The code of a source, and its texts: where each is, and what it says when asked. */
function read(source: string) {
  // A comment; a raw text; a text; a character, which the lifetime `'a` is not.
  const other =
    /\/\*|\/\/[^\n]*|\b[bc]?r(#*)"([\s\S]*?)"\1|(?:\b[bc])?"((?:\\[\s\S]|[^"\\])*)"|'(?:\\(?:u\{[^}]*\}|x\w\w|[\s\S])|[^\\'\n])'/gu
  const texts: { start: number; end: number; says: () => string }[] = []
  let code = ''
  let at = 0
  for (let m = other.exec(source); m; m = other.exec(source)) {
    const { index: start } = m
    const [all, , raw, plain] = m
    if (all === '/*') other.lastIndex = commentEnd(source, start)
    const end = other.lastIndex
    const spaces = source.slice(start, end).replace(/[^\n]/g, ' ')
    const text = raw ?? plain
    code += source.slice(at, start) + (text === undefined ? spaces : `"${spaces.slice(1, -1)}"`)
    if (text !== undefined) texts.push({ start, end, says: () => raw ?? unescaped(text) })
    at = end
  }
  return { code: code + source.slice(at), texts }
}

/** Where the app's crates run: on a system like this computer's, or as WebAssembly. */
export type RustTarget = 'host' | 'wasm' | System

/** What cargo calls the second one. */
export const WASM_TARGET = 'wasm32-unknown-unknown'

/** The build that a crate is read for, as far as it is known: the crate's features, and where it runs. */
export interface RustBuildOf {
  features?: ReadonlySet<string> | undefined
  target?: RustTarget | undefined
}

const HOST_OS = new Map([
  ['darwin', 'macos'],
  ['win32', 'windows'],
])
const HOST_ARCH = new Map([
  ['x64', 'x86_64'],
  ['arm64', 'aarch64'],
])
const WASM_CFG = new Map([
  ['target_os', 'unknown'],
  ['target_arch', 'wasm32'],
  ['target_family', 'wasm'],
])

/** What `cfg` knows of a target. A system is the server's, when it is not this machine's. */
function cfgOf(target: RustTarget): ReadonlyMap<string, string> {
  if (target === 'wasm') return WASM_CFG
  const [os, arch] = target === 'host' ? [process.platform, process.arch] : target.split('-')
  return new Map([
    ['target_os', HOST_OS.get(os ?? '') ?? os ?? ''],
    ['target_arch', HOST_ARCH.get(arch ?? '') ?? arch ?? ''],
    ['target_family', os === 'win32' || os === 'windows' ? 'windows' : 'unix'],
    ...(target.endsWith('-musl') ? [['target_env', 'musl'] as const] : []),
  ])
}

/** Whether a `cfg` condition holds in a build. None: that is up to something else, such as the crate's build script. */
export function holds(condition: string, build: RustBuildOf = {}): boolean | undefined {
  const [, name = '', list = '', value = ''] =
    /^(\w+)\s*(?:\(([\s\S]*)\)|=\s*(".*"))?$/.exec(condition.trim()) ?? []
  if (name === 'true' || name === 'false') return name === 'true'
  if (name === 'test') return false
  if (name === 'feature') return build.features?.has(textOf(value) ?? '')
  const target = build.target && cfgOf(build.target)
  if (name === 'unix' || name === 'windows') return target && target.get('target_family') === name
  if (target?.has(name)) return target.get(name) === textOf(value)
  const parts = splitTop(list).map((part) => holds(part, build))
  if (name === 'not') return parts[0] === undefined ? undefined : !parts[0]
  if (name !== 'any' && name !== 'all') return undefined
  // One part that holds decides `any`, one that does not decides `all`.
  const decides = name === 'any'
  if (parts.includes(decides)) return decides
  return parts.includes(undefined) ? undefined : !decides
}

interface Attribute {
  /** `fyrqo::api`, without spaces. */
  path: string
  args: string
}

/** What stands between the brackets of `#[…]`: its path, and what is in its parentheses. */
function attributeIn(text: string): Attribute {
  const [, written = '', args = ''] =
    /^\s*((?:::\s*)?\w+(?:\s*::\s*\w+)*)\s*(?:[([{]([\s\S]*)[)\]}]\s*)?$/.exec(text) ?? []
  return { path: written.replace(/\s/g, ''), args }
}

/** What the build has for `#[text]`: `cfg_attr` gives what it adds, and a condition that never holds is `false`. */
function resolved(text: string, build?: RustBuildOf): string[] {
  const { path, args } = attributeIn(text)
  if (path === 'cfg') return [holds(args, build) === false ? NOT_BUILT : text]
  if (path !== 'cfg_attr') return [text]
  const [condition = '', ...added] = splitTop(args)
  if (holds(condition, build) === false) return []
  return added.flatMap((attribute) => resolved(attribute, build))
}

/** The attributes of one item, and where it begins. */
interface Group {
  item: number
  attributes: (Attribute & { at: number })[]
}

/** Every item with `#[…]` on it, and the code with what the texts in them say. */
function groups(
  { code, texts }: ReturnType<typeof read>,
  build?: RustBuildOf,
): { found: Group[]; attributed: string } {
  const found: Group[] = []
  let attributed = ''
  let at = 0
  let next = 0
  const open = /#\s*\[/g
  const thing = /\S|$/g
  for (let m = open.exec(code); m; m = open.exec(code)) {
    const end = matching(code, open.lastIndex - 1)
    let text = ''
    let from = open.lastIndex
    while ((texts[next]?.start ?? code.length) < from) next++
    for (let t = texts[next]; t && t.end <= end; t = texts[++next]) {
      text += code.slice(from, t.start) + JSON.stringify(t.says())
      from = t.end
    }
    text += code.slice(from, end)
    const written = resolved(text, build)
    attributed += code.slice(at, m.index) + written.map((a) => `#[${a}]`).join('')
    at = end + 1
    thing.lastIndex = at
    const item = thing.exec(code)?.index ?? code.length
    const own = written.map((a) => ({ ...attributeIn(a), at: m.index }))
    const last = found.at(-1)
    if (last?.item === m.index) {
      last.attributes.push(...own)
      last.item = item
    } else found.push({ item, attributes: own })
    open.lastIndex = at
  }
  return { found, attributed: attributed + code.slice(at) }
}

const isMark = (name: string): name is RustMark => Object.hasOwn(RUST_MARKS, name)

/** What a file calls Fyrqo's attributes besides `fyrqo::api`: `use fyrqo::{api, export as shared};`. */
function imported(code: string): Map<string, string> {
  const names = new Map([['export', 'export']])
  for (const [, list = ''] of code.matchAll(/\buse\s+(?:::\s*)?fyrqo\s*::\s*([^;]+);/g))
    for (const entry of splitTop(list.replace(/^\{([\s\S]*)\}\s*$/, '$1'))) {
      const [, name = '', alias = name] = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(entry) ?? []
      if (name) names.set(alias, name)
      if (entry === '*') for (const mark of Object.keys(RUST_MARKS)) names.set(mark, mark)
    }
  return names
}

function markOf(path: string, names: Map<string, string>): Marked['mark'] | undefined {
  if (/^(?:(?:::)?worker::)?durable_object$/.test(path)) return 'durable_object'
  const name = /^(?:::)?fyrqo::(\w+)$/.exec(path)?.[1] ?? names.get(path)
  return name !== undefined && isMark(name) ? name : undefined
}

/**
 * Reads one file for a build. What that build does not have is left out: items and modules under `#[cfg(test)]`, under a
 * feature that is off or for another target, and the code that a macro makes of tokens (`quote!`).
 */
export function readRust(source: string, build?: RustBuildOf): RustSource {
  const file = read(source)
  const { code } = file
  const { found, attributed } = groups(file, build)
  const names = imported(code)
  const gone = new Set(
    found
      .filter((g) => g.attributes.some((a) => a.path === 'cfg' && holds(a.args, build) === false))
      .map((g) => g.item),
  )
  const blocks = (head: RegExp) =>
    Array.from(code.matchAll(head), (m) => {
      const [all, name = ''] = m
      const last = m.index + all.length - 1
      const end = code[last] === ';' ? last : matching(code, last)
      return { name, start: m.index, end, gone: gone.has(m.index) }
    })
  const modules = blocks(/(?:\bpub\s*(?:\([^)]*\)\s*)?)?\bmod\s+((?:r#)?\p{XIDC}+)\s*[{;]/gu)
  const macros = blocks(/\bmacro_rules\s*!\s*(\w+)\s*[([{]/g)
  const quotes = blocks(/\b(?:parse_)?quote(?:_spanned)?\s*!\s*[([{]/g)
  const around = (item: number, all: typeof modules) =>
    all.filter((b) => b.start < item && item < b.end)
  const path = (item: number, name?: string): string =>
    [...around(item, modules).map((m) => m.name), name].filter(Boolean).join('::')
  const marked = found.flatMap(({ item, attributes }) => {
    const marks = attributes.flatMap(({ path, args, at }) => {
      const mark = markOf(path, names)
      return mark ? [{ mark, args, line: code.slice(0, at).split('\n').length }] : []
    })
    if (marks.length === 0 || gone.has(item) || around(item, quotes).length > 0) return []
    const [macro] = around(item, macros)
    if ([...around(item, modules), macro].some((b) => b?.gone)) return []
    return marks.map(
      (m): Marked => ({ ...m, module: path(item), item, ...(macro && { macro: macro.name }) }),
    )
  })
  const absent = modules.filter((m) => m.gone).map((m) => path(m.start, m.name))
  return { code, attributed, marked, absent }
}

/** The first text in an attribute's parentheses. */
export function textOf(args: string): string | undefined {
  const [json] = /"(?:[^"\\]|\\.)*"/.exec(args) ?? []
  return json === undefined ? undefined : String(JSON.parse(json))
}

/** Where the `<` at `open` is closed. The `>` of `->` closes nothing. */
function genericsEnd(code: string, open: number): number {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '<') depth++
    else if (code[i] === '>' && code[i - 1] !== '-' && --depth === 0) return i + 1
  }
  return code.length
}

/** The function that begins at `item`, when one does. */
export function functionAt(code: string, item: number): RustFunction | undefined {
  const head =
    /(pub\s*(?:\([^)]*\)\s*)?)?((?:(?:const|async|safe|unsafe|extern(?:\s*"\s*")?)\s+)*)fn\s+(?:r#)?(\p{XIDC}+)\s*/uy
  head.lastIndex = item
  const [all, visibility = '', qualifiers = '', name] = head.exec(code) ?? []
  if (all === undefined || name === undefined) return undefined
  const generic = code[head.lastIndex] === '<'
  const open = code.indexOf('(', generic ? genericsEnd(code, head.lastIndex) : head.lastIndex)
  if (open < 0) return undefined
  const close = matching(code, open)
  const tail = /\s*(?:->\s*([^{]+?))?\s*(?:\bwhere\b[^{]*)?\{/y
  tail.lastIndex = close + 1
  const gives = tail.exec(code)
  return {
    name,
    visibility: visibility.replace(/\s/g, ''),
    async: /\basync\b/.test(qualifiers),
    generic,
    params: splitTop(code.slice(open + 1, close)).map((written) => {
      const param = leadingAttrs(written).rest
      const colon = param.indexOf(':')
      return {
        name: param
          .slice(0, colon)
          .replace(/\bmut\b/, '')
          .trim(),
        rust: param.slice(colon + 1).trim(),
      }
    }),
    ret: gives?.[1]?.trim() ?? '()',
    body: gives ? tail.lastIndex : code.length,
  }
}

/** The name of the struct that begins at `item`, and whether other crates see it. */
export function structAt(code: string, item: number): { name: string; pub: boolean } | undefined {
  const head = /(pub\s+|pub\s*\([^)]*\)\s*)?struct\s+(?:r#)?(\p{XIDC}+)/uy
  head.lastIndex = item
  const [, visibility, name] = head.exec(code) ?? []
  return name === undefined ? undefined : { name, pub: visibility?.trim() === 'pub' }
}
