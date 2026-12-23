/** What the children of a JSX element are for the compiler. */
import type { JSXChild, JSXElementName } from 'oxc-parser'
import { cleanJsxText } from './html.ts'

/** Whether a tag names a component (`<Card>`, `<ui.Card>`), not an element. */
export function isComponentName(name: JSXElementName): boolean {
  if (name.type === 'JSXMemberExpression') return true
  if (name.type !== 'JSXIdentifier') return false
  const first = name.name[0] ?? ''
  return first !== first.toLowerCase() || name.name.includes('.')
}

/** A child that can show something. */
export interface ChildPart {
  kind: 'text' | 'element' | 'expr' | 'component'
  node: JSXChild
  text?: string
}

/** Removes comments and empty whitespace children, decoding the remaining text. */
export function meaningfulChildren(children: JSXChild[]): ChildPart[] {
  const out: ChildPart[] = []
  for (const child of children) {
    if (child.type === 'JSXText') {
      const text = cleanJsxText(child.raw ?? child.value)
      if (text) out.push({ kind: 'text', node: child, text })
    } else if (child.type === 'JSXExpressionContainer') {
      if (child.expression.type !== 'JSXEmptyExpression') out.push({ kind: 'expr', node: child })
    } else if (child.type === 'JSXElement') {
      out.push({
        kind: isComponentName(child.openingElement.name) ? 'component' : 'element',
        node: child,
      })
    } else if (child.type === 'JSXFragment') {
      out.push({ kind: 'expr', node: child })
    } else {
      out.push({ kind: 'expr', node: child })
    }
  }
  return out
}
