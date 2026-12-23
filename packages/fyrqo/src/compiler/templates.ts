import type { Program } from 'oxc-parser'
import { type AnyNode, anyNode, some, unwrapTs } from './ast.ts'
import { escapeAttr, SVG_ELEMENTS } from './html.ts'

/** Stands for the `<!>` of a value that is alone in its element. Most templates have none there. */
export const ALONE = '\0'

/** Goes around the name of an attribute whose value the browser sets. Most templates do not have it. */
const BOUND = '\x01'

/** A fixed attribute. The browser finds the tags and the `<!>` of a template by their `<`, so none is in a value. */
export const templateAttr = (name: string, value: string): string =>
  ` ${name}="${escapeAttr(value).replaceAll('<', '&lt;')}"`

/** An attribute with a value that the browser sets, unless one without that value does something already. */
export const boundAttr = (name: string, tag: string): string =>
  /^(?:class|style)$/.test(name) ||
  !(
    tag === 'svg' ||
    SVG_ELEMENTS.has(tag) ||
    tag.includes('-') ||
    /^(?:src|srcset|srcdoc|poster|data|type|open)$/.test(name)
  )
    ? `${BOUND}${name}${BOUND}`
    : ''

/**
 * The HTML of a module's templates. If some have the same tags, but not the same attributes with a value that the
 * browser sets, these are in it with a space as their value: `compare` tells the templates apart by them.
 */
export function templateTexts(templates: Iterable<string>): string[] {
  const all = [...templates]
  const tags = (html: string): string => `${html.match(/<\/?\w+/g)}`
  const bound = new Map<string, Set<string>>()
  for (const html of all) {
    const kinds = bound.get(tags(html)) ?? new Set()
    // biome-ignore lint/suspicious/noControlCharactersInRegex: BOUND, which no source has.
    bound.set(tags(html), kinds.add(`${html.match(/<\/?\w+|\x01[^\x01]+\x01/g)}`))
  }
  return all.map((html) => {
    const keep = (bound.get(tags(html))?.size ?? 0) > 1
    // biome-ignore lint/suspicious/noControlCharactersInRegex: BOUND, which no source has.
    return html.replace(/\x01([^\x01]+)\x01/g, keep ? ' $1=" "' : '')
  })
}

/**
 * Whether elements of other files can be where those of this module are. It uses a component that is not its own (those
 * of `fyrqo`, such as `<Show>`, only show what they are given), or it exports elements other than in a component.
 */
export function meetsOthers(program: Program, components: ReadonlySet<string>): boolean {
  const own = new Map<string, AnyNode>()
  const exported = new Set<string>()
  const known = new Set<string>()
  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration' && stmt.source.value === 'fyrqo')
      for (const { local } of stmt.specifiers) known.add(local.name)
    const named = stmt.type === 'ExportNamedDeclaration'
    if (named)
      for (const { local } of stmt.specifiers)
        if (local.type === 'Identifier') exported.add(local.name)
    const decl = named || stmt.type === 'ExportDefaultDeclaration' ? stmt.declaration : stmt
    const add = (name: string, value: AnyNode): void => {
      own.set(name, value)
      if (named) exported.add(name)
      if (/^[A-Z]/.test(name) && value.type.includes('Function')) known.add(name)
    }
    if (decl?.type === 'FunctionDeclaration' && decl.id) add(decl.id.name, anyNode(decl))
    if (decl?.type !== 'VariableDeclaration') continue
    for (const { id, init } of decl.declarations)
      if (id.type === 'Identifier' && init) add(id.name, anyNode(unwrapTs(init)))
  }
  const elements = (name: string): boolean => {
    const value = own.get(name)
    return !!value && some(value, (n) => n.type === 'JSXElement' || n.type === 'JSXFragment')
  }
  return (
    [...components].some((name) => !known.has(name)) ||
    [...exported].some((name) => !known.has(name) && elements(name))
  )
}
