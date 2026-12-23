/** Explicit document and Custom Elements Manifest inputs. Neither is ever evaluated as application code. */
import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import {
  type ComponentAttributes,
  type ExtractedMessage,
  LINK_ATTRIBUTES,
  messageKey,
} from '#compiler'
import { isRecord } from '#config/guards'
import { escapeMessage } from '#config/text'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { child, children, isNode, type Node } from '../config-ast.ts'
import { within } from '../services.ts'
import { readText } from './catalog.ts'

type Rule = ResolvedI18n['content'][number]
type Field = ReturnType<NonNullable<Rule['extract']>>[number]

/**
 * Bind each configured pattern once. Paths such as `[slug]` are literal inputs,
 * including when they came from a CLI root or an external content directory.
 */
export function pathMatcher(pattern: string): (path: string) => boolean {
  const glob = new Bun.Glob(pattern)
  return glob.match.bind(glob)
}

export function sourceLanguage(i18n: ResolvedI18n) {
  const rules = Object.entries(i18n.sourceByPath).map(([pattern, locale]) => ({
    test: pathMatcher(pattern),
    locale,
  }))
  return (file: string) => rules.find((rule) => rule.test(file))?.locale
}

const records = (values: unknown) => (Array.isArray(values) ? values.filter(isRecord) : [])
const protectedAttribute =
  /^(?:on.*|data-.*|id|class|style|slot|part|role|type|lang|dir|name|for|value|src|srcset|href|url|action|form|key|path|pattern|autocomplete|aria-(?:controls|owns|describedby|labelledby))$/i

/**
 * Each library declares labels and links for its own tags. A manifest cannot turn IDs and URLs into labels. An
 * attribute that is called what HTML calls a link's is one, unless it says `link: false`.
 */
export function componentAttributes(root: string, manifests: string[]): ComponentAttributes {
  const out = new Map<string, Map<string, 'text' | 'link'>>()
  for (const path of manifests) {
    const file = existsSync(resolve(root, path)) ? resolve(root, path) : Bun.resolveSync(path, root)
    const cem: unknown = JSON.parse(readText(file))
    if (!isRecord(cem) || !Array.isArray(cem.modules))
      throw new Error(`[fyrqo] ${path}: expected a Custom Elements Manifest with modules`)
    for (const module of records(cem.modules))
      for (const decl of records(module.declarations)) {
        const tag = decl.tagName
        if (typeof tag !== 'string' || !tag.includes('-')) continue
        const names = out.get(tag) ?? new Map<string, 'text' | 'link'>()
        for (const attr of records(decl.attributes)) {
          const name = attr.name
          if (typeof name !== 'string') continue
          if (attr.link === true || (attr.link !== false && LINK_ATTRIBUTES.has(name)))
            names.set(name, 'link')
          else if (attr.translatable === true && !protectedAttribute.test(name))
            names.set(name, 'text')
        }
        if (names.size) out.set(tag, names)
      }
  }
  return out
}

function jsonFields(source: string, file: string): Field[] {
  JSON.parse(source)
  const parsed = parseSync(file + '.ts', `(${source})`)
  const stmt = parsed.program.body[0]
  const out: Field[] = []
  let line = 1,
    start = 0
  function collect(node: Node | undefined, field: string) {
    if (!node) return
    if (node.type === 'ParenthesizedExpression') collect(child(node, 'expression'), field)
    if (node.type === 'ArrayExpression')
      for (const item of children(node, 'elements')) collect(item, field ? field + '.*' : '*')
    if (node.type === 'ObjectExpression')
      for (const p of children(node, 'properties')) {
        const k = child(p, 'key')?.value
        if (typeof k === 'string') collect(child(p, 'value'), field ? field + '.' + k : k)
      }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      for (; start < node.start - 1; start++) if (source[start] === '\n') line++
      out.push({ field, text: node.value, line })
    }
  }
  if (isNode(stmt)) collect(child(stmt, 'expression'), '')
  return out
}

/** Only plain Markdown text. Rich markup needs a format-aware content extractor. */
function markdown(source: string): Field[] {
  const out: Field[] = []
  const lines = source.split(/\r?\n/)
  let fence = '',
    front = lines[0] === '---'
  let paragraph: Field | undefined
  for (const [index, raw] of lines.entries()) {
    const line = index + 1
    if (front) {
      if (index && raw === '---') front = false
      const field = /^([\w-]+):\s*(.+)$/.exec(raw)
      if (field?.[2])
        out.push({
          field: `frontmatter.${field[1]}`,
          text: field[2].replace(/^(['"])(.*)\1$/, '$2'),
          line,
        })
      continue
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
    if (marker || fence) {
      paragraph = undefined
      if (marker) fence = fence ? (marker.startsWith(fence) ? '' : fence) : marker
      continue
    }
    const text = raw.trim()
    if (!text || /^(?: {4}|\t)|[<>[\]`*_]|https?:\/\//.test(raw)) {
      paragraph = undefined
      continue
    }
    const title = /^#{1,6}\s+(.+)/.exec(text)?.[1]
    if (title) {
      out.push({ field: 'heading', text: title, line })
      paragraph = undefined
    } else if (paragraph) paragraph.text += ' ' + text
    else {
      paragraph = { field: 'paragraph', text, line }
      out.push(paragraph)
    }
  }
  return out
}

function document(file: string, rule: Rule, source: string): readonly Field[] {
  if (rule.extract) return rule.extract(source, file)
  if (file.endsWith('.json')) return jsonFields(source, file)
  if (/\.(md|markdown)$/.test(file)) return markdown(source)
  throw new Error('use JSON, Markdown or provide an extract function')
}

/** Build-only, opt-in field allowlist, with stable project-relative references. */
export function* contentMessages(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
): Generator<{ file: string; message: ExtractedMessage; routes?: readonly string[] }> {
  const language = sourceLanguage(i18n)
  for (const rule of i18n.content) {
    if (
      !rule.include ||
      !rule.fields?.length ||
      rule.include.split(/[\\/]/).includes('..') ||
      !within(config.root, resolve(config.root, rule.include))
    )
      throw new Error('[fyrqo] i18n.content needs a project-relative include glob and fields')
    const local = rule.include.includes('{locale}')
    const pattern = local ? rule.include.replaceAll('{locale}', '*') : rule.include
    const localeIndex = rule.include.split('/').indexOf('{locale}')
    if (
      local &&
      (localeIndex === -1 ||
        !/^(?:[^*?{}[\]]+\/)?\{locale\}\/.+$/.test(rule.include) ||
        rule.include.split('{locale}').length !== 2)
    )
      throw new Error('[fyrqo] i18n.content needs one {locale} directory under a fixed parent')
    const files = [
      ...new Bun.Glob(pattern).scanSync({
        cwd: config.root,
        onlyFiles: true,
        followSymlinks: false,
      }),
    ].sort()
    if (!files.length) throw new Error(`[fyrqo] i18n.content: no files match ${rule.include}`)
    for (const path of files) {
      const absolute = join(config.root, path)
      const file = relative(config.root, absolute).split('\\').join('/')
      const folder = local ? file.split('/')[localeIndex] : undefined
      if (local && (!folder || !i18n.locales.includes(folder))) continue
      if (
        /(^|\/)(node_modules|\.git|\.env[^/]*)(\/|$)/.test(file) ||
        within(i18n.dir, absolute) ||
        !within(config.root, absolute)
      )
        continue
      try {
        const source = readText(absolute)
        const lang = folder ?? language(file)
        let seen = false
        for (const f of document(file, rule, source)) {
          if (!rule.fields.includes(f.field)) continue
          if (typeof f.text !== 'string' || !Number.isSafeInteger(f.line) || f.line < 1)
            throw new Error(`invalid text or line in ${f.field}`)
          seen = true
          if (!/\p{L}/u.test(f.text) || /^(?:\/|(?:https?|mailto|tel|data):)/i.test(f.text))
            continue
          const msgid = escapeMessage(f.text)
          const routes = f.routes ?? rule.routes
          if (routes && (!routes.length || routes.some((r) => !r.startsWith('/'))))
            throw new Error(`expected route patterns beginning with / for ${f.field}`)
          yield {
            file,
            ...(routes ? { routes } : {}),
            message: {
              key: messageKey(msgid, f.context),
              msgid,
              line: f.line,
              notes: f.notes ?? [],
              ...(f.context ? { context: f.context } : {}),
              ...(lang ? { lang } : {}),
            },
          }
        }
        if (!seen)
          throw new Error(
            `no plain text in ${rule.fields.join(', ')}. Check field names or provide an extract function.`,
          )
      } catch (cause) {
        throw new Error(
          `[fyrqo] ${file}: cannot extract content: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        )
      }
    }
  }
}
