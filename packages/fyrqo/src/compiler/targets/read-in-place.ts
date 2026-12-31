/**
 * `<p title={() => name.value}>{() => name.value}</p>`: a function on a tag is a value that may change. A server reads it
 * once, where it stands, so it is a function that is called there. It stays a call, as what it gives gets the marks of a
 * value that changes in an island, which a text that never changes has not.
 */
import { type AnyNode, asNode, asNodes, isNode } from '../ast.ts'
import { called } from './made.ts'

/** What of a tag is no value: `ref`, an event, and what only loads an island. */
const NOT_READ = /^(ref$|client:|on[A-Z:])/

const nameOf = (attribute: AnyNode): string => {
  const name = asNode(attribute.name)
  const [space, own] = [asNode(name?.namespace), asNode(name?.name) ?? name]
  return `${space ? `${space.name}:` : ''}${own?.name}`
}

/** Calls the function in the braces of `of`, if there is one that only reads. */
function readsNow(of: AnyNode | undefined): void {
  const fn = of?.type === 'JSXExpressionContainer' ? asNode(of.expression) : undefined
  if (!of || fn?.type !== 'ArrowFunctionExpression') return
  if (fn.async !== true && asNodes(fn.params).length === 0) of.expression = called(fn, fn)
}

/** Writes them so in the whole `code` of a file. A component gets the function itself. */
export function readInPlace(code: unknown): void {
  if (Array.isArray(code)) for (const one of code) readInPlace(one)
  if (!isNode(code)) return
  const tag = asNode(code.openingElement)
  const name = asNode(tag?.name)
  const isTag = name?.type === 'JSXIdentifier' && !/^[A-Z]/.test(String(name.name))
  if (isTag || code.type === 'JSXFragment')
    for (const child of asNodes(code.children)) readsNow(child)
  if (isTag)
    for (const attribute of asNodes(tag?.attributes))
      if (attribute.type === 'JSXAttribute' && !NOT_READ.test(nameOf(attribute)))
        readsNow(asNode(attribute.value))
  for (const [key, part] of Object.entries(code)) if (key !== 'parent') readInPlace(part)
}
