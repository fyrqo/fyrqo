import type { JSXElement } from 'oxc-parser'
import { isJsx, type JSXRoot, jsxAttrName, jsxName, type Spanned, walk } from './ast.ts'

/** Rejects structures that the HTML parser implicitly rewrites before hydration. `fail` throws. */
export function checkNesting(root: JSXRoot, fail: (node: Spanned, message: string) => never): void {
  const check = (el: JSXElement): void => {
    const tag = jsxName(el.openingElement.name)
    if (
      tag === 'script' &&
      el.children.some(
        (c) => c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression',
      ) &&
      !el.openingElement.attributes.some(
        (a) =>
          a.type === 'JSXAttribute' &&
          jsxAttrName(a) === 'type' &&
          a.value?.type === 'Literal' &&
          /^application\/(?:ld\+)?json$/i.test(String(a.value.value)),
      )
    )
      fail(
        el,
        'Use a static JSON script type for dynamic script children. For trusted executable code use explicit innerHTML.',
      )
    for (const child of el.children) {
      if (child.type !== 'JSXElement') continue
      const name = jsxName(child.openingElement.name)
      if (tag === 'table' && name === 'tr')
        fail(child, 'Wrap <tr> in an explicit <tbody>, <thead> or <tfoot> inside <table>.')
      if (
        (tag === 'a' && name === 'a') ||
        (tag === 'button' && name === 'button') ||
        (tag === 'p' &&
          /^(?:div|p|table|section|article|h[1-6]|ul|ol|form|header|footer|nav|main)$/.test(name))
      )
        fail(child, `Invalid HTML nesting, <${name}> cannot be a child of <${tag}>.`)
    }
  }
  if (root.type === 'JSXElement') check(root)
  walk(root, (n) => {
    if (isJsx(n) && n.type === 'JSXElement') check(n)
    if (n.type === 'AwaitExpression')
      fail(n, 'Move await above the JSX and pass its result as a value.')
    if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') return false
    return undefined
  })
}
